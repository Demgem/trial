/**
 * Unit tests for Download Manager.
 *
 * Tests the download lifecycle orchestration: start, pause, resume, cancel,
 * recovery, and IndexedDB persistence coordination.
 *
 * Requirements: 7.1, 7.2, 7.3, 7.4
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DownloadManager } from './download-manager';
import { ParallelDownloader } from './parallel-downloader';
import type { DetectedVideo, QualityOption, Chunk, ChunkPlan } from '@shared/types';
import * as videoRegistry from './video-registry';
import * as db from '@shared/db';

// Mock video registry
vi.mock('./video-registry', () => ({
  getVideoById: vi.fn(),
}));

// Mock the database module
vi.mock('@shared/db', () => ({
  downloadsTable: {
    create: vi.fn().mockResolvedValue('id'),
    getById: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(1),
    delete: vi.fn().mockResolvedValue(undefined),
    getByStatus: vi.fn().mockResolvedValue([]),
  },
  chunksTable: {
    bulkCreate: vi.fn().mockResolvedValue([]),
    update: vi.fn().mockResolvedValue(1),
    deleteByDownloadId: vi.fn().mockResolvedValue(0),
    getByDownloadId: vi.fn().mockResolvedValue([]),
  },
  chunkDataTable: {
    deleteByDownloadId: vi.fn().mockResolvedValue(0),
  },
}));

// Mock chrome.alarms
const mockChromeAlarms = {
  create: vi.fn(),
  clear: vi.fn(),
};

Object.defineProperty(globalThis, 'chrome', {
  value: {
    alarms: mockChromeAlarms,
  },
  writable: true,
});

/** Creates a mock detected video */
function createMockVideo(overrides?: Partial<DetectedVideo>): DetectedVideo {
  return {
    id: 'video-1',
    tabId: 1,
    pageUrl: 'https://example.com/page',
    sourceUrl: 'https://example.com/video.mp4',
    type: 'mp4',
    duration: 120,
    estimatedSize: 15000000,
    qualities: [
      {
        id: 'quality-1',
        resolution: '1920x1080',
        bitrate: 1000000,
        streamUrl: 'https://example.com/video.mp4',
        estimatedSize: 15000000,
        codec: 'avc1.640028',
      },
    ],
    detectedAt: Date.now(),
    status: 'available',
    ...overrides,
  };
}

describe('DownloadManager', () => {
  let manager: DownloadManager;
  let mockDownloader: ParallelDownloader;

  beforeEach(() => {
    vi.clearAllMocks();
    // Create a real downloader with a mock fetch
    const mockFetch = vi.fn(async () => {
      return new Promise<Response>(() => {}); // Never resolves (hanging fetch)
    }) as unknown as typeof fetch;
    mockDownloader = new ParallelDownloader(mockFetch);
    manager = new DownloadManager(mockDownloader);
  });

  describe('startDownload', () => {
    it('should create a download for a valid video and quality', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');

      expect(downloadId).toBeDefined();
      expect(downloadId).toContain('dl-');
      expect(videoRegistry.getVideoById).toHaveBeenCalledWith('video-1');
    });

    it('should persist download record to IndexedDB', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      await manager.startDownload('video-1', 'quality-1');

      expect(db.downloadsTable.create).toHaveBeenCalledTimes(1);
      const createCall = vi.mocked(db.downloadsTable.create).mock.calls[0][0];
      expect(createCall.videoId).toBe('video-1');
      expect(createCall.status).toBe('downloading');
      expect(createCall.totalChunks).toBeGreaterThan(0);
    });

    it('should persist chunk records to IndexedDB', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      await manager.startDownload('video-1', 'quality-1');

      expect(db.chunksTable.bulkCreate).toHaveBeenCalledTimes(1);
      const chunkRecords = vi.mocked(db.chunksTable.bulkCreate).mock.calls[0][0];
      expect(chunkRecords.length).toBeGreaterThan(0);
      // All chunks should be pending
      expect(chunkRecords.every((r: any) => r.status === 'pending')).toBe(true);
    });

    it('should set a keep-alive alarm', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');

      expect(mockChromeAlarms.create).toHaveBeenCalledWith(
        expect.stringContaining('download-keep-alive-'),
        expect.objectContaining({ periodInMinutes: 1 })
      );
    });

    it('should throw when video is not found', async () => {
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(null);

      await expect(
        manager.startDownload('non-existent', 'quality-1')
      ).rejects.toThrow('Video not found');
    });

    it('should throw when quality is not found', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      await expect(
        manager.startDownload('video-1', 'non-existent-quality')
      ).rejects.toThrow('Quality option not found');
    });

    it('should throw when video has no duration', async () => {
      const video = createMockVideo({ duration: undefined });
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      await expect(
        manager.startDownload('video-1', 'quality-1')
      ).rejects.toThrow('missing metadata');
    });

    it('should store the download entry in active downloads', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');

      const entry = manager.getDownload(downloadId);
      expect(entry).not.toBeNull();
      expect(entry!.videoId).toBe('video-1');
      expect(entry!.stats.status).toBe('downloading');
    });
  });

  describe('pauseDownload', () => {
    it('should pause a downloading entry and persist to IndexedDB', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');
      await manager.pauseDownload(downloadId);

      const entry = manager.getDownload(downloadId);
      expect(entry!.stats.status).toBe('paused');
      expect(db.downloadsTable.update).toHaveBeenCalledWith(
        downloadId,
        expect.objectContaining({ status: 'paused' })
      );
    });

    it('should do nothing for a non-existent download', async () => {
      await expect(manager.pauseDownload('non-existent')).resolves.not.toThrow();
    });
  });

  describe('resumeDownload', () => {
    it('should resume a paused download and persist to IndexedDB', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');
      await manager.pauseDownload(downloadId);
      await manager.resumeDownload(downloadId);

      const entry = manager.getDownload(downloadId);
      expect(entry!.stats.status).toBe('downloading');
      expect(db.downloadsTable.update).toHaveBeenCalledWith(
        downloadId,
        expect.objectContaining({ status: 'downloading' })
      );
    });

    it('should re-set the keep-alive alarm', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');
      vi.mocked(mockChromeAlarms.create).mockClear();

      await manager.pauseDownload(downloadId);
      await manager.resumeDownload(downloadId);

      expect(mockChromeAlarms.create).toHaveBeenCalledWith(
        expect.stringContaining('download-keep-alive-'),
        expect.objectContaining({ periodInMinutes: 1 })
      );
    });
  });

  describe('cancelDownload', () => {
    it('should remove download from active downloads', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');
      await manager.cancelDownload(downloadId);

      expect(manager.getDownload(downloadId)).toBeNull();
    });

    it('should delete all IndexedDB records', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');
      await manager.cancelDownload(downloadId);

      expect(db.downloadsTable.delete).toHaveBeenCalledWith(downloadId);
      expect(db.chunksTable.deleteByDownloadId).toHaveBeenCalledWith(downloadId);
      expect(db.chunkDataTable.deleteByDownloadId).toHaveBeenCalledWith(downloadId);
    });

    it('should clear the keep-alive alarm', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');
      await manager.cancelDownload(downloadId);

      expect(mockChromeAlarms.clear).toHaveBeenCalledWith(
        expect.stringContaining('download-keep-alive-')
      );
    });
  });

  describe('recoverDownloads', () => {
    it('should load incomplete downloads from IndexedDB and resume them', async () => {
      const mockDownloadRecord: db.DownloadRecord = {
        id: 'dl-recovered-1',
        videoId: 'video-1',
        pageUrl: 'https://example.com/page',
        sourceUrl: 'https://example.com/video.mp4',
        videoType: 'mp4',
        quality: {
          id: 'quality-1',
          resolution: '1920x1080',
          bitrate: 1000000,
          streamUrl: 'https://example.com/video.mp4',
        },
        totalChunks: 4,
        totalExpectedBytes: 15000000,
        totalDuration: 120,
        status: 'downloading',
        bytesDownloaded: 5000000,
        completedChunks: 2,
        failedChunks: 0,
        createdAt: Date.now() - 10000,
        updatedAt: Date.now() - 5000,
      };

      const mockChunkRecords: db.ChunkRecord[] = [
        {
          id: 'dl-recovered-1-chunk-0',
          downloadId: 'dl-recovered-1',
          index: 0,
          startTime: 0,
          endTime: 30,
          byteRangeStart: 0,
          byteRangeEnd: 3749999,
          status: 'completed',
          bytesDownloaded: 3750000,
          totalBytes: 3750000,
          retryCount: 0,
        },
        {
          id: 'dl-recovered-1-chunk-1',
          downloadId: 'dl-recovered-1',
          index: 1,
          startTime: 30,
          endTime: 60,
          byteRangeStart: 3750000,
          byteRangeEnd: 7499999,
          status: 'completed',
          bytesDownloaded: 3750000,
          totalBytes: 3750000,
          retryCount: 0,
        },
        {
          id: 'dl-recovered-1-chunk-2',
          downloadId: 'dl-recovered-1',
          index: 2,
          startTime: 60,
          endTime: 90,
          byteRangeStart: 7500000,
          byteRangeEnd: 11249999,
          status: 'downloading',
          bytesDownloaded: 1000000,
          totalBytes: 3750000,
          retryCount: 0,
        },
        {
          id: 'dl-recovered-1-chunk-3',
          downloadId: 'dl-recovered-1',
          index: 3,
          startTime: 90,
          endTime: 120,
          byteRangeStart: 11250000,
          byteRangeEnd: 14999999,
          status: 'pending',
          bytesDownloaded: 0,
          totalBytes: 3750000,
          retryCount: 0,
        },
      ];

      vi.mocked(db.downloadsTable.getByStatus).mockImplementation(async (status: string) => {
        if (status === 'downloading') return [mockDownloadRecord];
        return [];
      });
      vi.mocked(db.chunksTable.getByDownloadId).mockResolvedValue(mockChunkRecords);

      await manager.recoverDownloads();

      const entry = manager.getDownload('dl-recovered-1');
      expect(entry).not.toBeNull();
      expect(entry!.id).toBe('dl-recovered-1');
      expect(entry!.stats.completedChunks).toBe(2);
    });

    it('should handle paused downloads without resuming them', async () => {
      const mockDownloadRecord: db.DownloadRecord = {
        id: 'dl-paused-1',
        videoId: 'video-1',
        pageUrl: 'https://example.com/page',
        sourceUrl: 'https://example.com/video.mp4',
        videoType: 'mp4',
        quality: {
          id: 'quality-1',
          resolution: '1920x1080',
          bitrate: 1000000,
          streamUrl: 'https://example.com/video.mp4',
        },
        totalChunks: 4,
        totalExpectedBytes: 15000000,
        totalDuration: 120,
        status: 'paused',
        bytesDownloaded: 5000000,
        completedChunks: 2,
        failedChunks: 0,
        createdAt: Date.now() - 10000,
        updatedAt: Date.now() - 5000,
      };

      vi.mocked(db.downloadsTable.getByStatus).mockImplementation(async (status: string) => {
        if (status === 'paused') return [mockDownloadRecord];
        return [];
      });
      vi.mocked(db.chunksTable.getByDownloadId).mockResolvedValue([]);

      await manager.recoverDownloads();

      const entry = manager.getDownload('dl-paused-1');
      expect(entry).not.toBeNull();
      expect(entry!.stats.status).toBe('paused');
    });
  });

  describe('getActiveDownloads', () => {
    it('should return all active downloads', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      await manager.startDownload('video-1', 'quality-1');
      const activeDownloads = manager.getActiveDownloads();

      expect(activeDownloads.length).toBe(1);
      expect(activeDownloads[0].videoId).toBe('video-1');
    });

    it('should return empty array when no active downloads', () => {
      expect(manager.getActiveDownloads()).toEqual([]);
    });
  });

  describe('getDownload', () => {
    it('should return null for non-existent download', () => {
      expect(manager.getDownload('non-existent')).toBeNull();
    });

    it('should return the download entry for a valid ID', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');
      const entry = manager.getDownload(downloadId);

      expect(entry).not.toBeNull();
      expect(entry!.id).toBe(downloadId);
      expect(entry!.quality.id).toBe('quality-1');
    });
  });

  describe('pause/resume byte offset preservation', () => {
    it('should persist byte offsets to IndexedDB when pausing', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');
      await manager.pauseDownload(downloadId);

      // Should have persisted chunk statuses (bytesDownloaded preserved)
      expect(db.chunksTable.update).toHaveBeenCalled();
      // Each chunk should have been persisted with its bytesDownloaded
      const updateCalls = vi.mocked(db.chunksTable.update).mock.calls;
      for (const [, changes] of updateCalls) {
        expect(changes).toHaveProperty('status');
        expect(changes).toHaveProperty('bytesDownloaded');
        expect((changes as any).bytesDownloaded).toBeGreaterThanOrEqual(0);
      }
    });

    it('should show frozen percentage when paused', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');
      const entryBefore = manager.getDownload(downloadId);
      const bytesBefore = entryBefore!.stats.bytesDownloaded;

      await manager.pauseDownload(downloadId);

      const entryAfter = manager.getDownload(downloadId);
      expect(entryAfter!.stats.status).toBe('paused');
      // Bytes downloaded should be frozen (no increase after pause)
      expect(entryAfter!.stats.bytesDownloaded).toEqual(bytesBefore);
    });

    it('should persist download status with bytesDownloaded on pause', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');
      await manager.pauseDownload(downloadId);

      // Verify the download record was persisted with bytesDownloaded
      expect(db.downloadsTable.update).toHaveBeenCalledWith(
        downloadId,
        expect.objectContaining({
          status: 'paused',
          bytesDownloaded: expect.any(Number),
        })
      );
    });
  });

  describe('cancel cleanup', () => {
    it('should delete all IndexedDB records including chunk data on cancel', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');
      await manager.cancelDownload(downloadId);

      // All tables should be cleaned up
      expect(db.downloadsTable.delete).toHaveBeenCalledWith(downloadId);
      expect(db.chunksTable.deleteByDownloadId).toHaveBeenCalledWith(downloadId);
      expect(db.chunkDataTable.deleteByDownloadId).toHaveBeenCalledWith(downloadId);
    });

    it('should remove the download from active downloads after cancel', async () => {
      const video = createMockVideo();
      vi.mocked(videoRegistry.getVideoById).mockReturnValue(video);

      const downloadId = await manager.startDownload('video-1', 'quality-1');
      expect(manager.getDownload(downloadId)).not.toBeNull();

      await manager.cancelDownload(downloadId);
      expect(manager.getDownload(downloadId)).toBeNull();
      expect(manager.getActiveDownloads()).toEqual([]);
    });
  });
});
