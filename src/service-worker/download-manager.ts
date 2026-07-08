/**
 * Download Manager - orchestrates the full download lifecycle.
 *
 * Coordinates:
 * - VideoRegistry (to get video info)
 * - ChunkManager (to create chunk plans)
 * - ParallelDownloader (to manage downloads)
 * - IndexedDB persistence (to persist state on every status change)
 * - chrome.alarms (to keep service worker alive during active downloads)
 *
 * Requirements: 7.1, 7.2, 7.3, 7.4
 */

import type {
  DownloadEntry,
  DownloadStats,
  ChunkPlan,
  QualityOption,
  DetectedVideo,
  Chunk,
} from '@shared/types';
import type { DownloadRecord, ChunkRecord } from '@shared/db';
import { downloadsTable, chunksTable, chunkDataTable } from '@shared/db';
import { getVideoById } from './video-registry';
import {
  createChunkPlanCBR,
  createChunkPlanVBR,
  createChunkPlanHLS,
  createChunkPlanDASH,
} from './chunk-manager';
import { ParallelDownloader } from './parallel-downloader';
import type { DownloaderEvent } from './parallel-downloader';

/** Alarm name prefix for keeping the service worker alive */
const KEEP_ALIVE_ALARM_PREFIX = 'download-keep-alive-';

/** Interval for the keep-alive alarm in minutes (chrome.alarms minimum is 1 minute) */
const KEEP_ALIVE_INTERVAL_MINUTES = 1;

/**
 * Generate a unique download ID based on timestamp and random component.
 */
function generateDownloadId(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 10);
  return `dl-${timestamp}-${random}`;
}

/**
 * DownloadManager is the central orchestrator that coordinates
 * all download lifecycle operations across components.
 */
export class DownloadManager {
  private activeDownloads: Map<string, DownloadEntry> = new Map();
  private downloader: ParallelDownloader;

  constructor(downloader?: ParallelDownloader) {
    this.downloader = downloader ?? new ParallelDownloader();
    this.setupDownloaderEvents();
  }

  /**
   * Start a new download for a detected video at a specific quality.
   *
   * Steps:
   * 1. Get video from registry
   * 2. Get quality option
   * 3. Create chunk plan (CBR, VBR, HLS, or DASH based on video type)
   * 4. Persist download record and chunk records to IndexedDB
   * 5. Start parallel downloader
   * 6. Set chrome.alarms for keep-alive
   * 7. Return downloadId
   *
   * @param videoId - The detected video's unique ID
   * @param qualityId - The selected quality option's ID
   * @returns The download ID for the new download
   */
  async startDownload(videoId: string, qualityId: string): Promise<string> {
    // Step 1: Get video from registry
    const video = getVideoById(videoId);
    if (!video) {
      throw new Error(`Video not found: ${videoId}`);
    }

    // Step 2: Get quality option
    const quality = video.qualities.find((q) => q.id === qualityId);
    if (!quality) {
      throw new Error(`Quality option not found: ${qualityId}`);
    }

    // Step 3: Create chunk plan based on video type
    const downloadId = generateDownloadId();
    const chunkPlan = this.createChunkPlanForVideo(downloadId, video, quality);

    // Step 4: Build the DownloadEntry
    const now = Date.now();
    const stats: DownloadStats = {
      downloadId,
      totalChunks: chunkPlan.totalChunks,
      completedChunks: 0,
      failedChunks: 0,
      activeSlots: 0,
      bytesDownloaded: 0,
      totalExpectedBytes: chunkPlan.totalExpectedBytes,
      currentSpeedBps: 0,
      estimatedTimeRemaining: 0,
      status: 'downloading',
    };

    const downloadEntry: DownloadEntry = {
      id: downloadId,
      videoId,
      videoTitle: undefined,
      quality,
      chunkPlan,
      stats,
      createdAt: now,
      updatedAt: now,
    };

    // Store in memory
    this.activeDownloads.set(downloadId, downloadEntry);

    // Persist download record to IndexedDB
    await this.persistDownloadRecord(downloadEntry, video);

    // Persist chunk records to IndexedDB
    await this.persistChunkRecords(chunkPlan);

    // Step 5: Start parallel downloader
    this.downloader.startDownload(chunkPlan);

    // Step 6: Set chrome.alarms for keep-alive
    this.setKeepAliveAlarm(downloadId);

    return downloadId;
  }

  /**
   * Pause a download.
   *
   * Delegates to ParallelDownloader.pauseDownload() and updates IndexedDB state.
   *
   * @param downloadId - The download to pause
   */
  async pauseDownload(downloadId: string): Promise<void> {
    const entry = this.activeDownloads.get(downloadId);
    if (!entry) {
      return;
    }

    // Delegate to parallel downloader
    this.downloader.pauseDownload(downloadId);

    // Update download status
    entry.stats.status = 'paused';
    entry.updatedAt = Date.now();

    // Persist download status to IndexedDB
    await downloadsTable.update(downloadId, {
      status: 'paused',
      updatedAt: entry.updatedAt,
      bytesDownloaded: entry.stats.bytesDownloaded,
    });

    // Persist chunk statuses to IndexedDB
    await this.persistCurrentChunkStatuses(downloadId);
  }

  /**
   * Resume a paused download.
   *
   * Delegates to ParallelDownloader.resumeDownload() and updates IndexedDB state.
   *
   * @param downloadId - The download to resume
   */
  async resumeDownload(downloadId: string): Promise<void> {
    const entry = this.activeDownloads.get(downloadId);
    if (!entry) {
      return;
    }

    // Delegate to parallel downloader
    this.downloader.resumeDownload(downloadId);

    // Update download status
    entry.stats.status = 'downloading';
    entry.updatedAt = Date.now();

    // Persist download status to IndexedDB
    await downloadsTable.update(downloadId, {
      status: 'downloading',
      updatedAt: entry.updatedAt,
    });

    // Ensure keep-alive alarm is active
    this.setKeepAliveAlarm(downloadId);
  }

  /**
   * Cancel a download.
   *
   * Delegates to ParallelDownloader.cancelDownload(), deletes all IndexedDB records,
   * and clears chrome.alarms.
   *
   * @param downloadId - The download to cancel
   */
  async cancelDownload(downloadId: string): Promise<void> {
    // Delegate to parallel downloader
    this.downloader.cancelDownload(downloadId);

    // Remove from active downloads
    this.activeDownloads.delete(downloadId);

    // Delete download record from IndexedDB
    await downloadsTable.delete(downloadId);

    // Delete all chunk records for this download from IndexedDB
    await chunksTable.deleteByDownloadId(downloadId);

    // Delete all chunk data for this download from IndexedDB
    await chunkDataTable.deleteByDownloadId(downloadId);

    // Clear keep-alive alarm
    this.clearKeepAliveAlarm(downloadId);
  }

  /**
   * Recover incomplete downloads from IndexedDB after browser restart.
   *
   * Loads incomplete downloads from IndexedDB, reconstructs download state,
   * and resumes them via the ParallelDownloader.
   */
  async recoverDownloads(): Promise<void> {
    // Load downloads with 'downloading' or 'paused' status
    const downloadingRecords = await downloadsTable.getByStatus('downloading');
    const pausedRecords = await downloadsTable.getByStatus('paused');
    const incompleteRecords = [...downloadingRecords, ...pausedRecords];

    for (const record of incompleteRecords) {
      try {
        // Load chunk records for this download
        const chunkRecords = await chunksTable.getByDownloadId(record.id);

        // Reconstruct chunk plan
        const chunks: Chunk[] = chunkRecords.map((cr) => ({
          id: cr.id,
          downloadId: cr.downloadId,
          index: cr.index,
          startTime: cr.startTime,
          endTime: cr.endTime,
          byteRangeStart: cr.byteRangeStart,
          byteRangeEnd: cr.byteRangeEnd,
          status: cr.status,
          bytesDownloaded: cr.bytesDownloaded,
          totalBytes: cr.totalBytes,
          retryCount: cr.retryCount,
        }));

        // Sort chunks by index
        chunks.sort((a, b) => a.index - b.index);

        const chunkPlan: ChunkPlan = {
          downloadId: record.id,
          videoId: record.videoId,
          totalChunks: record.totalChunks,
          totalDuration: record.totalDuration,
          totalExpectedBytes: record.totalExpectedBytes,
          chunks,
          chunkingMethod: 'byteRange', // Default; may need refinement for HLS/DASH
        };

        // Calculate current stats
        const completedChunks = chunks.filter((c) => c.status === 'completed').length;
        const failedChunks = chunks.filter((c) => c.status === 'failed').length;
        const bytesDownloaded = chunks.reduce((sum, c) => sum + c.bytesDownloaded, 0);

        const stats: DownloadStats = {
          downloadId: record.id,
          totalChunks: record.totalChunks,
          completedChunks,
          failedChunks,
          activeSlots: 0,
          bytesDownloaded,
          totalExpectedBytes: record.totalExpectedBytes,
          currentSpeedBps: 0,
          estimatedTimeRemaining: 0,
          status: record.status === 'paused' ? 'paused' : 'downloading',
        };

        const downloadEntry: DownloadEntry = {
          id: record.id,
          videoId: record.videoId,
          quality: record.quality,
          chunkPlan,
          stats,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
        };

        // Store in memory
        this.activeDownloads.set(record.id, downloadEntry);

        // Resume downloads that were actively downloading (not paused)
        if (record.status === 'downloading') {
          // Reset downloading chunks to pending for re-download
          for (const chunk of chunks) {
            if (chunk.status === 'downloading') {
              chunk.status = 'pending';
            }
          }

          this.downloader.startDownload(chunkPlan);
          this.setKeepAliveAlarm(record.id);
        }
      } catch (error) {
        console.error(
          `[DownloadManager] Failed to recover download ${record.id}:`,
          error
        );
      }
    }
  }

  /**
   * Get all active (non-completed, non-cancelled) downloads.
   *
   * @returns Array of DownloadEntry objects for all active downloads
   */
  getActiveDownloads(): DownloadEntry[] {
    return Array.from(this.activeDownloads.values());
  }

  /**
   * Get a specific download entry by ID.
   *
   * @param downloadId - The download ID to look up
   * @returns The DownloadEntry or null if not found
   */
  getDownload(downloadId: string): DownloadEntry | null {
    return this.activeDownloads.get(downloadId) ?? null;
  }

  /**
   * Get the underlying ParallelDownloader instance (for testing/inspection).
   */
  getDownloader(): ParallelDownloader {
    return this.downloader;
  }

  // ─── Private Methods ──────────────────────────────────────────────────────

  /**
   * Create a chunk plan based on the video type and quality option.
   */
  private createChunkPlanForVideo(
    downloadId: string,
    video: DetectedVideo,
    quality: QualityOption
  ): ChunkPlan {
    const duration = video.duration;
    const bitrate = quality.bitrate;

    switch (video.type) {
      case 'mp4':
      case 'webm':
        // For direct files, use CBR chunking (VBR requires keyframe info which
        // would be supplied externally in a more complete implementation)
        if (!duration || !bitrate) {
          throw new Error(
            `Cannot create chunk plan: missing metadata (duration: ${duration}, bitrate: ${bitrate})`
          );
        }
        return createChunkPlanCBR(downloadId, video.id, duration, bitrate);

      case 'hls':
        // For HLS, we'd normally parse the manifest segments
        // As a fallback, use CBR if we have duration and bitrate
        if (!duration || !bitrate) {
          throw new Error(
            `Cannot create chunk plan for HLS: missing metadata (duration: ${duration}, bitrate: ${bitrate})`
          );
        }
        return createChunkPlanCBR(downloadId, video.id, duration, bitrate);

      case 'dash':
        // For DASH, we'd normally parse the MPD segments
        // As a fallback, use CBR if we have duration and bitrate
        if (!duration || !bitrate) {
          throw new Error(
            `Cannot create chunk plan for DASH: missing metadata (duration: ${duration}, bitrate: ${bitrate})`
          );
        }
        return createChunkPlanCBR(downloadId, video.id, duration, bitrate);

      default:
        throw new Error(`Unsupported video type: ${video.type}`);
    }
  }

  /**
   * Persist a download record to IndexedDB.
   */
  private async persistDownloadRecord(
    entry: DownloadEntry,
    video: DetectedVideo
  ): Promise<void> {
    const record: DownloadRecord = {
      id: entry.id,
      videoId: entry.videoId,
      pageUrl: video.pageUrl,
      sourceUrl: video.sourceUrl,
      videoType: video.type,
      quality: entry.quality,
      totalChunks: entry.chunkPlan.totalChunks,
      totalExpectedBytes: entry.chunkPlan.totalExpectedBytes,
      totalDuration: entry.chunkPlan.totalDuration,
      status: 'downloading',
      bytesDownloaded: 0,
      completedChunks: 0,
      failedChunks: 0,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    };

    await downloadsTable.create(record);
  }

  /**
   * Persist chunk records to IndexedDB.
   */
  private async persistChunkRecords(chunkPlan: ChunkPlan): Promise<void> {
    const records: ChunkRecord[] = chunkPlan.chunks.map((chunk) => ({
      id: chunk.id,
      downloadId: chunk.downloadId,
      index: chunk.index,
      startTime: chunk.startTime,
      endTime: chunk.endTime,
      byteRangeStart: chunk.byteRangeStart,
      byteRangeEnd: chunk.byteRangeEnd,
      status: chunk.status,
      bytesDownloaded: chunk.bytesDownloaded,
      totalBytes: chunk.totalBytes,
      retryCount: chunk.retryCount,
    }));

    await chunksTable.bulkCreate(records);
  }

  /**
   * Persist current chunk statuses to IndexedDB (used after pause).
   */
  private async persistCurrentChunkStatuses(downloadId: string): Promise<void> {
    const chunks = this.downloader.getChunks(downloadId);

    for (const chunk of chunks) {
      await chunksTable.update(chunk.id, {
        status: chunk.status,
        bytesDownloaded: chunk.bytesDownloaded,
        retryCount: chunk.retryCount,
      });
    }
  }

  /**
   * Set a chrome.alarms keep-alive for the service worker during active downloads.
   */
  private setKeepAliveAlarm(downloadId: string): void {
    if (typeof chrome !== 'undefined' && chrome.alarms) {
      const alarmName = `${KEEP_ALIVE_ALARM_PREFIX}${downloadId}`;
      chrome.alarms.create(alarmName, {
        periodInMinutes: KEEP_ALIVE_INTERVAL_MINUTES,
      });
    }
  }

  /**
   * Clear the chrome.alarms keep-alive for a download.
   */
  private clearKeepAliveAlarm(downloadId: string): void {
    if (typeof chrome !== 'undefined' && chrome.alarms) {
      const alarmName = `${KEEP_ALIVE_ALARM_PREFIX}${downloadId}`;
      chrome.alarms.clear(alarmName);
    }
  }

  /**
   * Set up event listeners on the parallel downloader to persist state changes.
   */
  private setupDownloaderEvents(): void {
    this.downloader.addEventListener((event: DownloaderEvent) => {
      this.handleDownloaderEvent(event);
    });
  }

  /**
   * Handle events from the ParallelDownloader and persist to IndexedDB.
   */
  private handleDownloaderEvent(event: DownloaderEvent): void {
    switch (event.type) {
      case 'chunk_completed':
        this.onChunkCompleted(event.downloadId, event.chunkIndex);
        break;
      case 'chunk_failed':
        this.onChunkFailed(event.downloadId, event.chunkIndex, event.error);
        break;
      case 'chunk_progress':
        this.onChunkProgress(
          event.downloadId,
          event.chunkIndex,
          event.bytesReceived,
          event.totalBytes
        );
        break;
      case 'download_completed':
        this.onDownloadCompleted(event.downloadId);
        break;
      case 'download_progress':
        this.onDownloadProgress(event.downloadId, event.stats);
        break;
    }
  }

  /**
   * Handle chunk completed event - persist to IndexedDB.
   */
  private async onChunkCompleted(
    downloadId: string,
    chunkIndex: number
  ): Promise<void> {
    const entry = this.activeDownloads.get(downloadId);
    if (!entry) return;

    // Update stats
    entry.stats.completedChunks++;
    entry.updatedAt = Date.now();

    // Persist chunk status
    const chunkId = `${downloadId}-chunk-${chunkIndex}`;
    await chunksTable.update(chunkId, {
      status: 'completed',
      bytesDownloaded: entry.chunkPlan.chunks[chunkIndex]?.totalBytes ?? 0,
    });

    // Persist download progress
    await downloadsTable.update(downloadId, {
      completedChunks: entry.stats.completedChunks,
      bytesDownloaded: entry.stats.bytesDownloaded,
      updatedAt: entry.updatedAt,
    });
  }

  /**
   * Handle chunk failed event - persist to IndexedDB.
   */
  private async onChunkFailed(
    downloadId: string,
    chunkIndex: number,
    error: string
  ): Promise<void> {
    const entry = this.activeDownloads.get(downloadId);
    if (!entry) return;

    // Update stats
    entry.stats.failedChunks++;
    entry.updatedAt = Date.now();

    // Persist chunk status
    const chunkId = `${downloadId}-chunk-${chunkIndex}`;
    await chunksTable.update(chunkId, {
      status: 'failed',
      lastAttemptAt: Date.now(),
    });

    // Persist download progress
    await downloadsTable.update(downloadId, {
      failedChunks: entry.stats.failedChunks,
      updatedAt: entry.updatedAt,
    });
  }

  /**
   * Handle chunk progress event - persist periodically to IndexedDB.
   */
  private async onChunkProgress(
    downloadId: string,
    chunkIndex: number,
    bytesReceived: number,
    totalBytes: number
  ): Promise<void> {
    const entry = this.activeDownloads.get(downloadId);
    if (!entry) return;

    // Update in-memory stats
    const chunks = this.downloader.getChunks(downloadId);
    entry.stats.bytesDownloaded = chunks.reduce(
      (sum, c) => sum + c.bytesDownloaded,
      0
    );

    // Persist chunk progress to IndexedDB
    const chunkId = `${downloadId}-chunk-${chunkIndex}`;
    await chunksTable.update(chunkId, {
      status: 'downloading',
      bytesDownloaded: bytesReceived,
    });
  }

  /**
   * Handle download completed event - update IndexedDB and clear keep-alive alarm.
   */
  private async onDownloadCompleted(downloadId: string): Promise<void> {
    const entry = this.activeDownloads.get(downloadId);
    if (!entry) return;

    // Update status
    entry.stats.status = 'completed';
    entry.updatedAt = Date.now();

    // Persist final status to IndexedDB
    await downloadsTable.update(downloadId, {
      status: 'completed',
      completedChunks: entry.stats.completedChunks,
      failedChunks: entry.stats.failedChunks,
      bytesDownloaded: entry.stats.bytesDownloaded,
      updatedAt: entry.updatedAt,
    });

    // Clear keep-alive alarm since download is done
    this.clearKeepAliveAlarm(downloadId);
  }

  /**
   * Handle download progress event - sync stats to DownloadEntry.
   */
  private onDownloadProgress(
    downloadId: string,
    stats: DownloadStats
  ): void {
    const entry = this.activeDownloads.get(downloadId);
    if (!entry) return;

    // Sync stats
    entry.stats = stats;
    entry.updatedAt = Date.now();
  }
}
