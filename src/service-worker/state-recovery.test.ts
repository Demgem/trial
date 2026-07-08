/**
 * Unit tests for State Recovery module.
 *
 * Tests persist/recover round-trip, validation of recovered state,
 * and cleanup of orphaned data.
 *
 * Requirements: 7.6
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  persistDownloadState,
  recoverDownloadState,
  recoverAllDownloads,
  validateRecoveredState,
  cleanupOrphanedData,
  PersistedDownloadState,
} from './state-recovery';
import * as db from '@shared/db';

// Mock the database module
vi.mock('@shared/db', () => ({
  downloadsTable: {
    create: vi.fn().mockResolvedValue('id'),
    getById: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(1),
    delete: vi.fn().mockResolvedValue(undefined),
    getByStatus: vi.fn().mockResolvedValue([]),
    getAll: vi.fn().mockResolvedValue([]),
  },
  chunksTable: {
    create: vi.fn().mockResolvedValue('id'),
    bulkCreate: vi.fn().mockResolvedValue([]),
    getById: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(1),
    delete: vi.fn().mockResolvedValue(undefined),
    getByDownloadId: vi.fn().mockResolvedValue([]),
    getByStatus: vi.fn().mockResolvedValue([]),
    deleteByDownloadId: vi.fn().mockResolvedValue(0),
  },
  chunkDataTable: {
    getByDownloadId: vi.fn().mockResolvedValue([]),
    deleteByDownloadId: vi.fn().mockResolvedValue(0),
  },
}));

/** Helper to create a valid PersistedDownloadState */
function createValidState(overrides?: Partial<PersistedDownloadState>): PersistedDownloadState {
  return {
    downloadId: 'dl-test-1',
    sourceUrl: 'https://example.com/video.mp4',
    videoType: 'mp4',
    quality: {
      id: 'q-1',
      resolution: '1920x1080',
      bitrate: 5000000,
      streamUrl: 'https://example.com/stream.mp4',
    },
    chunkOffsets: [
      {
        chunkId: 'dl-test-1-chunk-0',
        index: 0,
        byteOffset: 0,
        bytesDownloaded: 1000,
        totalBytes: 1000,
        status: 'completed',
      },
      {
        chunkId: 'dl-test-1-chunk-1',
        index: 1,
        byteOffset: 1000,
        bytesDownloaded: 500,
        totalBytes: 1000,
        status: 'downloading',
      },
      {
        chunkId: 'dl-test-1-chunk-2',
        index: 2,
        byteOffset: 2000,
        bytesDownloaded: 0,
        totalBytes: 1000,
        status: 'pending',
      },
    ],
    totalBytesReceived: 1500,
    totalExpectedBytes: 3000,
    status: 'downloading',
    createdAt: Date.now(),
    ...overrides,
  };
}

describe('validateRecoveredState', () => {
  it('should validate a correct state as valid', () => {
    const state = createValidState();
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('should reject empty downloadId', () => {
    const state = createValidState({ downloadId: '' });
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('downloadId is empty or missing');
  });

  it('should reject empty sourceUrl', () => {
    const state = createValidState({ sourceUrl: '' });
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('sourceUrl is empty or missing');
  });

  it('should reject missing quality', () => {
    const state = createValidState({ quality: undefined as any });
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('quality is missing');
  });

  it('should reject quality with missing id', () => {
    const state = createValidState({
      quality: { id: '', resolution: '1080p', bitrate: 5000000, streamUrl: 'http://x' },
    });
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('quality.id is missing');
  });

  it('should reject quality with invalid bitrate', () => {
    const state = createValidState({
      quality: { id: 'q-1', resolution: '1080p', bitrate: -100, streamUrl: 'http://x' },
    });
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('quality.bitrate must be a positive number');
  });

  it('should reject negative totalExpectedBytes', () => {
    const state = createValidState({ totalExpectedBytes: -1 });
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('totalExpectedBytes'))).toBe(true);
  });

  it('should reject duplicate chunk indices', () => {
    const state = createValidState({
      chunkOffsets: [
        { chunkId: 'c-0', index: 0, byteOffset: 0, bytesDownloaded: 100, totalBytes: 100, status: 'completed' },
        { chunkId: 'c-1', index: 0, byteOffset: 100, bytesDownloaded: 0, totalBytes: 100, status: 'pending' },
      ],
      totalBytesReceived: 100,
    });
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('duplicated'))).toBe(true);
  });

  it('should reject bytesDownloaded exceeding totalBytes', () => {
    const state = createValidState({
      chunkOffsets: [
        { chunkId: 'c-0', index: 0, byteOffset: 0, bytesDownloaded: 2000, totalBytes: 1000, status: 'completed' },
      ],
      totalBytesReceived: 2000,
      totalExpectedBytes: 1000,
    });
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('exceeds totalBytes'))).toBe(true);
  });

  it('should reject when totalBytesReceived does not match chunk sum', () => {
    const state = createValidState({ totalBytesReceived: 9999 });
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('does not match sum'))).toBe(true);
  });

  it('should reject invalid chunk status', () => {
    const state = createValidState({
      chunkOffsets: [
        { chunkId: 'c-0', index: 0, byteOffset: 0, bytesDownloaded: 0, totalBytes: 100, status: 'invalid_status' },
      ],
      totalBytesReceived: 0,
    });
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('not valid'))).toBe(true);
  });

  it('should reject invalid download status', () => {
    const state = createValidState({ status: 'bogus' });
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('status "bogus" is not valid'))).toBe(true);
  });

  it('should reject negative createdAt', () => {
    const state = createValidState({ createdAt: -1 });
    const result = validateRecoveredState(state);
    expect(result.valid).toBe(false);
    expect(result.errors.some(e => e.includes('createdAt'))).toBe(true);
  });
});

describe('persistDownloadState', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should create a new download record when it does not exist', async () => {
    vi.mocked(db.downloadsTable.getById).mockResolvedValue(undefined);
    vi.mocked(db.chunksTable.getById).mockResolvedValue(undefined);

    const state = createValidState();
    await persistDownloadState(state);

    expect(db.downloadsTable.create).toHaveBeenCalledTimes(1);
    const createArg = vi.mocked(db.downloadsTable.create).mock.calls[0][0];
    expect(createArg.id).toBe('dl-test-1');
    expect(createArg.sourceUrl).toBe('https://example.com/video.mp4');
    expect(createArg.status).toBe('downloading');
  });

  it('should update an existing download record', async () => {
    vi.mocked(db.downloadsTable.getById).mockResolvedValue({
      id: 'dl-test-1',
      videoId: 'dl-test-1',
      pageUrl: '',
      sourceUrl: 'https://example.com/video.mp4',
      videoType: 'mp4',
      quality: { id: 'q-1', resolution: '1080p', bitrate: 5000000, streamUrl: 'http://x' },
      totalChunks: 3,
      totalExpectedBytes: 3000,
      totalDuration: 0,
      status: 'downloading',
      bytesDownloaded: 0,
      completedChunks: 0,
      failedChunks: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    vi.mocked(db.chunksTable.getById).mockResolvedValue(undefined);

    const state = createValidState();
    await persistDownloadState(state);

    expect(db.downloadsTable.update).toHaveBeenCalledTimes(1);
    expect(db.downloadsTable.create).not.toHaveBeenCalled();
  });

  it('should persist all chunk records', async () => {
    vi.mocked(db.downloadsTable.getById).mockResolvedValue(undefined);
    vi.mocked(db.chunksTable.getById).mockResolvedValue(undefined);

    const state = createValidState();
    await persistDownloadState(state);

    // 3 chunks should each be created
    expect(db.chunksTable.create).toHaveBeenCalledTimes(3);
  });

  it('should update existing chunk records', async () => {
    vi.mocked(db.downloadsTable.getById).mockResolvedValue(undefined);
    vi.mocked(db.chunksTable.getById).mockResolvedValue({
      id: 'dl-test-1-chunk-0',
      downloadId: 'dl-test-1',
      index: 0,
      startTime: 0,
      endTime: 30,
      byteRangeStart: 0,
      byteRangeEnd: 999,
      status: 'pending',
      bytesDownloaded: 0,
      totalBytes: 1000,
      retryCount: 0,
    });

    const state = createValidState();
    await persistDownloadState(state);

    // Chunks should be updated, not created
    expect(db.chunksTable.update).toHaveBeenCalledTimes(3);
    expect(db.chunksTable.create).not.toHaveBeenCalled();
  });
});

describe('recoverDownloadState', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should return null for non-existent download', async () => {
    vi.mocked(db.downloadsTable.getById).mockResolvedValue(undefined);

    const result = await recoverDownloadState('non-existent');
    expect(result).toBeNull();
  });

  it('should reconstruct state from IndexedDB records', async () => {
    vi.mocked(db.downloadsTable.getById).mockResolvedValue({
      id: 'dl-recover-1',
      videoId: 'v-1',
      pageUrl: 'https://example.com',
      sourceUrl: 'https://example.com/video.mp4',
      videoType: 'mp4',
      quality: {
        id: 'q-1',
        resolution: '1080p',
        bitrate: 5000000,
        streamUrl: 'https://example.com/stream.mp4',
      },
      totalChunks: 2,
      totalExpectedBytes: 2000,
      totalDuration: 60,
      status: 'downloading',
      bytesDownloaded: 1200,
      completedChunks: 1,
      failedChunks: 0,
      createdAt: 1000000,
      updatedAt: 2000000,
    });

    vi.mocked(db.chunksTable.getByDownloadId).mockResolvedValue([
      {
        id: 'dl-recover-1-chunk-1',
        downloadId: 'dl-recover-1',
        index: 1,
        startTime: 30,
        endTime: 60,
        byteRangeStart: 1000,
        byteRangeEnd: 1999,
        status: 'downloading',
        bytesDownloaded: 200,
        totalBytes: 1000,
        retryCount: 1,
      },
      {
        id: 'dl-recover-1-chunk-0',
        downloadId: 'dl-recover-1',
        index: 0,
        startTime: 0,
        endTime: 30,
        byteRangeStart: 0,
        byteRangeEnd: 999,
        status: 'completed',
        bytesDownloaded: 1000,
        totalBytes: 1000,
        retryCount: 0,
      },
    ]);

    const result = await recoverDownloadState('dl-recover-1');

    expect(result).not.toBeNull();
    expect(result!.downloadId).toBe('dl-recover-1');
    expect(result!.sourceUrl).toBe('https://example.com/video.mp4');
    expect(result!.videoType).toBe('mp4');
    expect(result!.quality.id).toBe('q-1');
    expect(result!.totalExpectedBytes).toBe(2000);
    expect(result!.status).toBe('downloading');
    expect(result!.createdAt).toBe(1000000);

    // Chunks should be sorted by index
    expect(result!.chunkOffsets[0].index).toBe(0);
    expect(result!.chunkOffsets[1].index).toBe(1);

    // Total bytes received should be sum of chunk bytesDownloaded
    expect(result!.totalBytesReceived).toBe(1200);
  });
});

describe('recoverAllDownloads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should return empty array when no incomplete downloads exist', async () => {
    vi.mocked(db.downloadsTable.getByStatus).mockResolvedValue([]);

    const results = await recoverAllDownloads();
    expect(results).toEqual([]);
  });

  it('should recover all downloading and paused downloads', async () => {
    vi.mocked(db.downloadsTable.getByStatus).mockImplementation(async (status) => {
      if (status === 'downloading') {
        return [{
          id: 'dl-1',
          videoId: 'v-1',
          pageUrl: 'https://example.com',
          sourceUrl: 'https://example.com/video1.mp4',
          videoType: 'mp4' as const,
          quality: { id: 'q-1', resolution: '720p', bitrate: 3000000, streamUrl: 'http://x' },
          totalChunks: 1,
          totalExpectedBytes: 1000,
          totalDuration: 30,
          status: 'downloading' as const,
          bytesDownloaded: 500,
          completedChunks: 0,
          failedChunks: 0,
          createdAt: 1000,
          updatedAt: 2000,
        }];
      }
      if (status === 'paused') {
        return [{
          id: 'dl-2',
          videoId: 'v-2',
          pageUrl: 'https://example.com',
          sourceUrl: 'https://example.com/video2.mp4',
          videoType: 'mp4' as const,
          quality: { id: 'q-2', resolution: '1080p', bitrate: 5000000, streamUrl: 'http://y' },
          totalChunks: 1,
          totalExpectedBytes: 2000,
          totalDuration: 30,
          status: 'paused' as const,
          bytesDownloaded: 1000,
          completedChunks: 0,
          failedChunks: 0,
          createdAt: 1000,
          updatedAt: 2000,
        }];
      }
      return [];
    });

    vi.mocked(db.downloadsTable.getById).mockImplementation(async (id) => {
      if (id === 'dl-1') {
        return {
          id: 'dl-1',
          videoId: 'v-1',
          pageUrl: 'https://example.com',
          sourceUrl: 'https://example.com/video1.mp4',
          videoType: 'mp4' as const,
          quality: { id: 'q-1', resolution: '720p', bitrate: 3000000, streamUrl: 'http://x' },
          totalChunks: 1,
          totalExpectedBytes: 1000,
          totalDuration: 30,
          status: 'downloading' as const,
          bytesDownloaded: 500,
          completedChunks: 0,
          failedChunks: 0,
          createdAt: 1000,
          updatedAt: 2000,
        };
      }
      if (id === 'dl-2') {
        return {
          id: 'dl-2',
          videoId: 'v-2',
          pageUrl: 'https://example.com',
          sourceUrl: 'https://example.com/video2.mp4',
          videoType: 'mp4' as const,
          quality: { id: 'q-2', resolution: '1080p', bitrate: 5000000, streamUrl: 'http://y' },
          totalChunks: 1,
          totalExpectedBytes: 2000,
          totalDuration: 30,
          status: 'paused' as const,
          bytesDownloaded: 1000,
          completedChunks: 0,
          failedChunks: 0,
          createdAt: 1000,
          updatedAt: 2000,
        };
      }
      return undefined;
    });

    vi.mocked(db.chunksTable.getByDownloadId).mockResolvedValue([]);

    const results = await recoverAllDownloads();
    expect(results.length).toBe(2);
    expect(results[0].downloadId).toBe('dl-1');
    expect(results[1].downloadId).toBe('dl-2');
  });
});

describe('cleanupOrphanedData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should return zero counts when no orphans exist', async () => {
    vi.mocked(db.downloadsTable.getAll).mockResolvedValue([]);
    vi.mocked(db.chunksTable.getByStatus).mockResolvedValue([]);
    vi.mocked(db.downloadsTable.getByStatus).mockResolvedValue([]);

    const result = await cleanupOrphanedData();
    expect(result.removedChunks).toBe(0);
    expect(result.removedData).toBe(0);
  });

  it('should remove chunks whose downloadId does not exist', async () => {
    vi.mocked(db.downloadsTable.getAll).mockResolvedValue([
      {
        id: 'dl-existing',
        videoId: 'v-1',
        pageUrl: '',
        sourceUrl: '',
        videoType: 'mp4',
        quality: { id: 'q-1', resolution: '720p', bitrate: 3000000, streamUrl: 'http://x' },
        totalChunks: 1,
        totalExpectedBytes: 1000,
        totalDuration: 30,
        status: 'downloading',
        bytesDownloaded: 0,
        completedChunks: 0,
        failedChunks: 0,
        createdAt: 1000,
        updatedAt: 2000,
      },
    ]);

    // Return orphan chunks for one status
    vi.mocked(db.chunksTable.getByStatus).mockImplementation(async (status) => {
      if (status === 'pending') {
        return [
          {
            id: 'orphan-chunk-1',
            downloadId: 'dl-non-existent',
            index: 0,
            startTime: 0,
            endTime: 30,
            byteRangeStart: 0,
            byteRangeEnd: 999,
            status: 'pending',
            bytesDownloaded: 0,
            totalBytes: 1000,
            retryCount: 0,
          },
        ];
      }
      return [];
    });

    vi.mocked(db.downloadsTable.getByStatus).mockResolvedValue([]);

    const result = await cleanupOrphanedData();
    expect(result.removedChunks).toBe(1);
    expect(db.chunksTable.delete).toHaveBeenCalledWith('orphan-chunk-1');
  });

  it('should remove chunk data for cancelled downloads', async () => {
    vi.mocked(db.downloadsTable.getAll).mockResolvedValue([]);
    vi.mocked(db.chunksTable.getByStatus).mockResolvedValue([]);

    vi.mocked(db.downloadsTable.getByStatus).mockImplementation(async (status) => {
      if (status === 'cancelled') {
        return [{
          id: 'dl-cancelled',
          videoId: 'v-1',
          pageUrl: '',
          sourceUrl: '',
          videoType: 'mp4' as const,
          quality: { id: 'q-1', resolution: '720p', bitrate: 3000000, streamUrl: 'http://x' },
          totalChunks: 2,
          totalExpectedBytes: 2000,
          totalDuration: 60,
          status: 'cancelled' as const,
          bytesDownloaded: 0,
          completedChunks: 0,
          failedChunks: 0,
          createdAt: 1000,
          updatedAt: 2000,
        }];
      }
      return [];
    });

    vi.mocked(db.chunkDataTable.getByDownloadId).mockResolvedValue([
      { id: 'data-1', downloadId: 'dl-cancelled', index: 0, data: new ArrayBuffer(10) },
    ]);
    vi.mocked(db.chunkDataTable.deleteByDownloadId).mockResolvedValue(2);

    const result = await cleanupOrphanedData();
    expect(result.removedData).toBe(2);
    expect(db.chunkDataTable.deleteByDownloadId).toHaveBeenCalledWith('dl-cancelled');
  });
});
