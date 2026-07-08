/**
 * Parallel Downloader for the Parallel Video Downloader Extension.
 *
 * Implements concurrent chunk downloading with configurable concurrency (6-24 slots),
 * sequential chunk assignment (lowest-indexed pending chunk first), progress tracking,
 * and retry logic with network timeout handling.
 *
 * Requirements: 3.1, 3.3, 3.4, 3.6
 */

import { Chunk, ChunkPlan, ChunkStatus, DownloadStats } from '@shared/types';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { ErrorCode } from '@shared/errors';

/** Represents an active download slot with its abort controller and progress */
export interface DownloadSlot {
  chunkId: string;
  chunkIndex: number;
  controller: AbortController;
  startedAt: number;
  bytesReceived: number;
}

/** Events emitted by the parallel downloader */
export type DownloaderEvent =
  | { type: 'chunk_progress'; downloadId: string; chunkIndex: number; bytesReceived: number; totalBytes: number }
  | { type: 'chunk_completed'; downloadId: string; chunkIndex: number }
  | { type: 'chunk_failed'; downloadId: string; chunkIndex: number; error: string }
  | { type: 'download_completed'; downloadId: string }
  | { type: 'download_progress'; downloadId: string; stats: DownloadStats };

/** Listener function for downloader events */
export type DownloaderEventListener = (event: DownloaderEvent) => void;

/** Result of a retry attempt */
export interface RetryResult {
  success: boolean;
  totalAttempts: number;
  lastError?: string;
  errorCode?: ErrorCode;
}

/** Options for retryChunkDownload */
export interface RetryOptions {
  maxRetries: number;
  retryDelayMs: number;
  networkTimeoutMs: number;
  fetchFn: typeof fetch;
  onAttempt?: (attemptNumber: number) => void;
  onProgress?: (bytesReceived: number) => void;
}

/**
 * Classifies a fetch error into an ErrorCode.
 */
function classifyError(error: unknown, httpStatus?: number): { code: ErrorCode; message: string } {
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    if (msg.includes('timeout') || msg.includes('network timeout')) {
      return { code: 'NETWORK_TIMEOUT', message: error.message };
    }
    if (msg.includes('reset') || msg.includes('econnreset') || msg.includes('connection reset')) {
      return { code: 'CONNECTION_RESET', message: error.message };
    }
    if (msg.includes('abort') && error.name === 'AbortError') {
      return { code: 'NETWORK_TIMEOUT', message: 'Network timeout: no data received' };
    }
  }
  if (httpStatus === 416) {
    return { code: 'RANGE_NOT_SATISFIABLE', message: `HTTP 416: Range Not Satisfiable` };
  }
  if (httpStatus && httpStatus >= 400) {
    return { code: 'HTTP_ERROR', message: `HTTP ${httpStatus}` };
  }
  const message = error instanceof Error ? error.message : 'Unknown error';
  return { code: 'NETWORK_TIMEOUT', message };
}

/**
 * Delays execution for a given number of milliseconds.
 * Exported for testability (can be mocked in tests).
 */
export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Attempts to download a chunk with retry logic.
 *
 * - Retries up to `maxRetries` times (so total attempts = maxRetries + 1)
 * - Waits `retryDelayMs` between attempts
 * - Implements network timeout: if no data received for `networkTimeoutMs`, aborts and retries
 * - Handles: network timeout, connection reset, HTTP error responses
 *
 * Exported as a testable function for Property 6 testing.
 *
 * @param url - The URL to fetch
 * @param headers - Request headers (e.g., Range header)
 * @param options - Retry configuration options
 * @returns RetryResult indicating success/failure and attempt count
 */
export async function retryChunkDownload(
  url: string,
  headers: HeadersInit,
  options: RetryOptions
): Promise<{ result: RetryResult; data?: Uint8Array }> {
  const { maxRetries, retryDelayMs, networkTimeoutMs, fetchFn, onAttempt, onProgress } = options;
  let lastError: string | undefined;
  let errorCode: ErrorCode | undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    onAttempt?.(attempt);

    // Wait before retrying (not on the first attempt)
    if (attempt > 0) {
      await delay(retryDelayMs);
    }

    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let dataReceived = false;

    try {
      // Set up network timeout: abort if no data received within networkTimeoutMs
      timeoutId = setTimeout(() => {
        if (!dataReceived) {
          controller.abort();
        }
      }, networkTimeoutMs);

      const response = await fetchFn(url, {
        signal: controller.signal,
        headers,
      });

      if (!response.ok) {
        // Handle 416 Range Not Satisfiable: discard partial data and restart from byte 0
        if (response.status === 416) {
          if (timeoutId) clearTimeout(timeoutId);
          return {
            result: {
              success: false,
              totalAttempts: attempt + 1,
              lastError: 'HTTP 416: Range Not Satisfiable - restart from byte 0',
              errorCode: 'RANGE_NOT_SATISFIABLE',
            },
          };
        }
        const classified = classifyError(null, response.status);
        lastError = classified.message;
        errorCode = classified.code;
        if (timeoutId) clearTimeout(timeoutId);
        continue; // Retry on HTTP error
      }

      const reader = response.body?.getReader();
      if (!reader) {
        lastError = 'Response body is not readable';
        errorCode = 'NETWORK_TIMEOUT';
        if (timeoutId) clearTimeout(timeoutId);
        continue;
      }

      // Read the stream with network timeout monitoring
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      while (true) {
        // Reset network timeout on each data chunk received
        if (timeoutId) clearTimeout(timeoutId);
        timeoutId = setTimeout(() => {
          controller.abort();
        }, networkTimeoutMs);

        const { done, value } = await reader.read();
        if (done) break;

        if (value) {
          dataReceived = true;
          chunks.push(value);
          totalBytes += value.byteLength;
          onProgress?.(totalBytes);
        }
      }

      // Success: clear timeout and return data
      if (timeoutId) clearTimeout(timeoutId);

      // Combine all received chunks into a single Uint8Array
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }

      return {
        result: { success: true, totalAttempts: attempt + 1 },
        data: combined,
      };
    } catch (error: unknown) {
      if (timeoutId) clearTimeout(timeoutId);

      // If this was an abort due to our network timeout
      if (error instanceof Error && error.name === 'AbortError') {
        lastError = `Network timeout: no data received for ${networkTimeoutMs}ms`;
        errorCode = 'NETWORK_TIMEOUT';
        continue; // Retry
      }

      const classified = classifyError(error);
      lastError = classified.message;
      errorCode = classified.code;
      continue; // Retry on any network error
    }
  }

  // All retries exhausted
  return {
    result: {
      success: false,
      totalAttempts: maxRetries + 1,
      lastError,
      errorCode,
    },
  };
}

/** Internal state for a managed download */
interface ManagedDownload {
  plan: ChunkPlan;
  chunks: Chunk[];
  status: 'downloading' | 'paused' | 'completed' | 'failed';
  activeSlots: Map<string, DownloadSlot>;
  concurrency: number;
  startedAt: number;
  bytesDownloaded: number;
}

/**
 * Returns the lowest-indexed chunk with status 'pending' from the given array.
 * Used to ensure sequential chunk assignment (Property 8).
 *
 * @param chunks - Array of chunks to search
 * @returns The lowest-indexed pending chunk, or null if none are pending
 */
export function assignNextChunk(chunks: Chunk[]): Chunk | null {
  let lowestPending: Chunk | null = null;

  for (const chunk of chunks) {
    if (chunk.status === 'pending') {
      if (lowestPending === null || chunk.index < lowestPending.index) {
        lowestPending = chunk;
      }
    }
  }

  return lowestPending;
}

/**
 * Parallel Downloader manages concurrent chunk downloads with configurable concurrency.
 *
 * Features:
 * - Configurable concurrency from 1 to 24 slots (default 6)
 * - Sequential chunk assignment (lowest-indexed pending chunk first)
 * - Byte-range requests for partial downloads
 * - AbortController for clean cancellation
 * - Progress tracking per chunk and overall
 * - Retry logic: up to 3 retries with 2s delay between attempts
 * - Network timeout: aborts if no data received for 30s
 * - Handles: network timeout, connection reset, HTTP errors
 * - On retry exhaustion: marks chunk as failed, continues with remaining chunks
 * - Emits notifications about chunk failure with chunk number and reason
 */
export class ParallelDownloader {
  private downloads: Map<string, ManagedDownload> = new Map();
  private listeners: DownloaderEventListener[] = [];
  private progressIntervalIds: Map<string, ReturnType<typeof setInterval>> = new Map();

  /** Custom fetch function for testability */
  private fetchFn: typeof fetch;

  /** Retry settings (overridable for testing) */
  private retryAttempts: number;
  private retryDelayMs: number;
  private networkTimeoutMs: number;

  constructor(fetchFn?: typeof fetch, settings?: Partial<{ retryAttempts: number; retryDelayMs: number; networkTimeoutMs: number }>) {
    this.fetchFn = fetchFn || globalThis.fetch.bind(globalThis);
    this.retryAttempts = settings?.retryAttempts ?? DEFAULT_SETTINGS.retryAttempts;
    this.retryDelayMs = settings?.retryDelayMs ?? DEFAULT_SETTINGS.retryDelayMs;
    this.networkTimeoutMs = settings?.networkTimeoutMs ?? DEFAULT_SETTINGS.networkTimeoutMs;
  }

  /**
   * Register an event listener for downloader events.
   */
  addEventListener(listener: DownloaderEventListener): void {
    this.listeners.push(listener);
  }

  /**
   * Remove an event listener.
   */
  removeEventListener(listener: DownloaderEventListener): void {
    this.listeners = this.listeners.filter(l => l !== listener);
  }

  private emit(event: DownloaderEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  /**
   * Start downloading a chunk plan with the configured concurrency.
   *
   * Assigns chunks to free slots in sequential order (lowest-indexed pending chunk first).
   * Uses fetch() with AbortController for cancelable requests.
   * Supports byte-range requests via Range header.
   *
   * @param plan - The chunk plan to download
   * @param concurrency - Number of concurrent slots (default from settings, clamped to 1-24)
   */
  startDownload(plan: ChunkPlan, concurrency?: number): void {
    const effectiveConcurrency = this.clampConcurrency(
      concurrency ?? DEFAULT_SETTINGS.defaultConcurrency
    );

    // Create deep copy of chunks so we can mutate status independently
    const chunks = plan.chunks.map(chunk => ({ ...chunk }));

    const managedDownload: ManagedDownload = {
      plan,
      chunks,
      status: 'downloading',
      activeSlots: new Map(),
      concurrency: effectiveConcurrency,
      startedAt: Date.now(),
      bytesDownloaded: 0,
    };

    this.downloads.set(plan.downloadId, managedDownload);

    // Start progress reporting interval
    const intervalId = setInterval(() => {
      if (managedDownload.status === 'downloading') {
        this.emit({
          type: 'download_progress',
          downloadId: plan.downloadId,
          stats: this.getStats(plan.downloadId),
        });
      }
    }, 1000);
    this.progressIntervalIds.set(plan.downloadId, intervalId);

    // Fill available slots
    this.fillSlots(plan.downloadId);
  }

  /**
   * Pause all active downloads for a given downloadId.
   * Aborts all in-flight fetch requests and preserves chunk byte offsets.
   */
  pauseDownload(downloadId: string): void {
    const download = this.downloads.get(downloadId);
    if (!download || download.status !== 'downloading') {
      return;
    }

    download.status = 'paused';

    // Abort all active slots
    for (const [chunkId, slot] of download.activeSlots) {
      slot.controller.abort();
      // Mark downloading chunks as paused, preserving bytesReceived
      const chunk = download.chunks.find(c => c.id === chunkId);
      if (chunk) {
        chunk.status = 'paused';
        chunk.bytesDownloaded = slot.bytesReceived;
      }
    }
    download.activeSlots.clear();

    // Clear progress interval
    this.clearProgressInterval(downloadId);
  }

  /**
   * Resume a paused download from persisted byte offsets.
   * Issues Range requests from the last recorded byte offset for each paused chunk.
   */
  resumeDownload(downloadId: string): void {
    const download = this.downloads.get(downloadId);
    if (!download || download.status !== 'paused') {
      return;
    }

    download.status = 'downloading';

    // Mark paused chunks back to pending so they can be reassigned
    for (const chunk of download.chunks) {
      if (chunk.status === 'paused') {
        chunk.status = 'pending';
      }
    }

    // Restart progress interval
    const intervalId = setInterval(() => {
      if (download.status === 'downloading') {
        this.emit({
          type: 'download_progress',
          downloadId,
          stats: this.getStats(downloadId),
        });
      }
    }, 1000);
    this.progressIntervalIds.set(downloadId, intervalId);

    // Fill slots again
    this.fillSlots(downloadId);
  }

  /**
   * Cancel a download, aborting all active requests and cleaning up state.
   */
  cancelDownload(downloadId: string): void {
    const download = this.downloads.get(downloadId);
    if (!download) {
      return;
    }

    // Abort all active slots
    for (const [, slot] of download.activeSlots) {
      slot.controller.abort();
    }
    download.activeSlots.clear();
    download.status = 'failed';

    // Clear progress interval
    this.clearProgressInterval(downloadId);

    // Remove download state
    this.downloads.delete(downloadId);
  }

  /**
   * Get current download statistics.
   */
  getStats(downloadId: string): DownloadStats {
    const download = this.downloads.get(downloadId);
    if (!download) {
      return {
        downloadId,
        totalChunks: 0,
        completedChunks: 0,
        failedChunks: 0,
        activeSlots: 0,
        bytesDownloaded: 0,
        totalExpectedBytes: 0,
        currentSpeedBps: 0,
        estimatedTimeRemaining: 0,
        status: 'failed',
      };
    }

    const completedChunks = download.chunks.filter(c => c.status === 'completed').length;
    const failedChunks = download.chunks.filter(c => c.status === 'failed').length;
    const bytesDownloaded = this.calculateTotalBytesDownloaded(download);

    let status: DownloadStats['status'];
    if (download.status === 'paused') {
      status = 'paused';
    } else if (completedChunks + failedChunks === download.chunks.length) {
      status = failedChunks > 0 && completedChunks === 0 ? 'failed' : 'completed';
    } else {
      status = 'downloading';
    }

    const elapsedSeconds = (Date.now() - download.startedAt) / 1000;
    const currentSpeedBps = elapsedSeconds > 0 ? bytesDownloaded / elapsedSeconds : 0;
    const remainingBytes = download.plan.totalExpectedBytes - bytesDownloaded;
    const estimatedTimeRemaining = currentSpeedBps > 0 ? remainingBytes / currentSpeedBps : 0;

    return {
      downloadId,
      totalChunks: download.chunks.length,
      completedChunks,
      failedChunks,
      activeSlots: download.activeSlots.size,
      bytesDownloaded,
      totalExpectedBytes: download.plan.totalExpectedBytes,
      currentSpeedBps,
      estimatedTimeRemaining,
      status,
    };
  }

  /**
   * Get the current concurrency level for a download.
   */
  getConcurrency(downloadId: string): number {
    const download = this.downloads.get(downloadId);
    return download?.concurrency ?? DEFAULT_SETTINGS.defaultConcurrency;
  }

  /**
   * Update the concurrency level for a download (used by bandwidth adaptation).
   * Clamps the value to [1, 24].
   */
  setConcurrency(downloadId: string, concurrency: number): void {
    const download = this.downloads.get(downloadId);
    if (!download) return;

    download.concurrency = this.clampConcurrency(concurrency);

    // If downloading, try to fill newly available slots
    if (download.status === 'downloading') {
      this.fillSlots(downloadId);
    }
  }

  /**
   * Get chunks state (for testing/inspection).
   */
  getChunks(downloadId: string): Chunk[] {
    const download = this.downloads.get(downloadId);
    return download?.chunks ?? [];
  }

  /**
   * Get active slot count.
   */
  getActiveSlotCount(downloadId: string): number {
    const download = this.downloads.get(downloadId);
    return download?.activeSlots.size ?? 0;
  }

  /**
   * Fill available download slots with pending chunks in sequential order.
   */
  private fillSlots(downloadId: string): void {
    const download = this.downloads.get(downloadId);
    if (!download || download.status !== 'downloading') {
      return;
    }

    while (download.activeSlots.size < download.concurrency) {
      const nextChunk = assignNextChunk(download.chunks);
      if (!nextChunk) {
        break; // No more pending chunks
      }

      // Mark chunk as downloading
      nextChunk.status = 'downloading';
      this.startChunkDownload(downloadId, nextChunk);
    }
  }

  /**
   * Start downloading a single chunk using fetch with AbortController.
   */
  private startChunkDownload(downloadId: string, chunk: Chunk): void {
    const download = this.downloads.get(downloadId);
    if (!download) return;

    const controller = new AbortController();
    const slot: DownloadSlot = {
      chunkId: chunk.id,
      chunkIndex: chunk.index,
      controller,
      startedAt: Date.now(),
      bytesReceived: chunk.bytesDownloaded, // Resume from previous bytes if any
    };

    download.activeSlots.set(chunk.id, slot);

    // Build the fetch request with Range header for byte-range requests
    const url = this.getChunkUrl(download.plan, chunk);
    const headers: HeadersInit = {};

    // Use Range header for byte-range requests
    const rangeStart = chunk.byteRangeStart + chunk.bytesDownloaded;
    const rangeEnd = chunk.byteRangeEnd;
    if (rangeStart > 0 || rangeEnd > 0) {
      headers['Range'] = `bytes=${rangeStart}-${rangeEnd}`;
    }

    this.fetchChunk(downloadId, chunk, controller, url, headers);
  }

  /**
   * Execute the actual fetch for a chunk with retry logic and network timeout.
   *
   * Wraps the fetch in retryChunkDownload which:
   * - Retries up to 3 times (4 total attempts) with 2s delay
   * - Implements 30s network timeout (abort if no data received)
   * - Handles: network timeout, connection reset, HTTP errors
   * - On retry exhaustion: marks chunk as failed, continues downloading remaining chunks
   * - Emits notification about chunk number and failure reason
   */
  private async fetchChunk(
    downloadId: string,
    chunk: Chunk,
    controller: AbortController,
    url: string,
    headers: HeadersInit
  ): Promise<void> {
    const download = this.downloads.get(downloadId);
    if (!download) return;

    // Listen for slot abort (pause/cancel) to handle early exit
    let abortedExternally = false;
    const onAbort = () => {
      abortedExternally = true;
    };
    controller.signal.addEventListener('abort', onAbort);

    try {
      const { result, data } = await retryChunkDownload(url, headers, {
        maxRetries: this.retryAttempts,
        retryDelayMs: this.retryDelayMs,
        networkTimeoutMs: this.networkTimeoutMs,
        fetchFn: async (input, init) => {
          // Check if externally aborted before each attempt
          if (abortedExternally || controller.signal.aborted) {
            throw new DOMException('The operation was aborted.', 'AbortError');
          }
          return this.fetchFn(input, init);
        },
        onAttempt: (attemptNumber) => {
          chunk.retryCount = attemptNumber;
        },
        onProgress: (bytesReceived) => {
          const slot = download.activeSlots.get(chunk.id);
          if (slot) {
            slot.bytesReceived = bytesReceived;
          }
          chunk.bytesDownloaded = bytesReceived;
          this.emit({
            type: 'chunk_progress',
            downloadId,
            chunkIndex: chunk.index,
            bytesReceived,
            totalBytes: chunk.totalBytes,
          });
        },
      });

      // If externally aborted (pause/cancel), don't mark as failed
      if (abortedExternally || controller.signal.aborted) {
        return;
      }

      if (result.success && data) {
        // Chunk download completed successfully
        const slot = download.activeSlots.get(chunk.id);
        if (slot) {
          slot.bytesReceived = data.byteLength;
        }
        chunk.status = 'completed';
        chunk.bytesDownloaded = data.byteLength;
        download.activeSlots.delete(chunk.id);

        this.emit({
          type: 'chunk_completed',
          downloadId,
          chunkIndex: chunk.index,
        });
      } else if (result.errorCode === 'RANGE_NOT_SATISFIABLE') {
        // Server rejected range request (416): discard partial data and restart from byte 0
        download.activeSlots.delete(chunk.id);
        chunk.bytesDownloaded = 0;
        chunk.status = 'pending';
        chunk.retryCount = 0;

        // Re-assign this chunk to be downloaded from the beginning
        // fillSlots will pick it up since it's now 'pending' again
      } else {
        // All retries exhausted - mark chunk as failed and continue
        chunk.status = 'failed';
        chunk.retryCount = result.totalAttempts - 1; // retries = totalAttempts - 1
        download.activeSlots.delete(chunk.id);

        const errorMessage = result.lastError || 'Unknown error';
        this.emit({
          type: 'chunk_failed',
          downloadId,
          chunkIndex: chunk.index,
          error: `Chunk ${chunk.index} failed after ${result.totalAttempts} attempts: ${errorMessage}`,
        });
      }
    } catch (error: unknown) {
      // Handle abort (pause/cancel) - don't mark as failed
      if (error instanceof Error && error.name === 'AbortError') {
        return;
      }
      if (abortedExternally || controller.signal.aborted) {
        return;
      }

      // Unexpected error - mark chunk as failed
      chunk.status = 'failed';
      download.activeSlots.delete(chunk.id);

      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.emit({
        type: 'chunk_failed',
        downloadId,
        chunkIndex: chunk.index,
        error: `Chunk ${chunk.index} failed: ${errorMessage}`,
      });
    } finally {
      controller.signal.removeEventListener('abort', onAbort);
    }

    // Check if all chunks are done
    this.checkCompletion(downloadId);

    // Fill the freed slot with the next pending chunk
    this.fillSlots(downloadId);
  }

  /**
   * Check if all chunks have been processed (completed or failed).
   */
  private checkCompletion(downloadId: string): void {
    const download = this.downloads.get(downloadId);
    if (!download) return;

    const allDone = download.chunks.every(
      c => c.status === 'completed' || c.status === 'failed'
    );

    if (allDone) {
      download.status = 'completed';
      this.clearProgressInterval(downloadId);
      this.emit({
        type: 'download_completed',
        downloadId,
      });
    }
  }

  /**
   * Get the URL for downloading a specific chunk.
   * For byte-range downloads, this is the source URL from the plan.
   * For HLS/DASH segments, this would be the segment-specific URL.
   */
  private getChunkUrl(plan: ChunkPlan, chunk: Chunk): string {
    // For HLS/DASH, each chunk might have its own URL (segment URL)
    // For byte-range downloads, all chunks use the same source URL
    // The sourceUrl is stored in the plan's first chunk or inferred from the videoId
    // For this implementation, we use a convention that the URL is derived from the plan
    // In integration, this would come from the detected video's sourceUrl
    return plan.chunks[0]?.id
      ? (plan as ChunkPlan & { sourceUrl?: string }).sourceUrl || ''
      : '';
  }

  /**
   * Calculate total bytes downloaded across all chunks.
   */
  private calculateTotalBytesDownloaded(download: ManagedDownload): number {
    let total = 0;
    for (const chunk of download.chunks) {
      total += chunk.bytesDownloaded;
    }
    // Also include bytes from active slots that haven't been persisted to chunks yet
    for (const [chunkId, slot] of download.activeSlots) {
      const chunk = download.chunks.find(c => c.id === chunkId);
      if (chunk) {
        // slot.bytesReceived is already synced to chunk.bytesDownloaded in fetchChunk
        // so we don't double count
      }
    }
    return total;
  }

  /**
   * Clamp concurrency to the valid range [1, maxConcurrency].
   */
  private clampConcurrency(value: number): number {
    return Math.max(1, Math.min(DEFAULT_SETTINGS.maxConcurrency, Math.floor(value)));
  }

  /**
   * Clear the progress reporting interval for a download.
   */
  private clearProgressInterval(downloadId: string): void {
    const intervalId = this.progressIntervalIds.get(downloadId);
    if (intervalId) {
      clearInterval(intervalId);
      this.progressIntervalIds.delete(downloadId);
    }
  }
}
