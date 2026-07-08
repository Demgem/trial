/**
 * Unit tests for Pause/Resume Handler.
 *
 * Tests byte offset persistence, 416 Range Not Satisfiable handling,
 * timeout mechanisms, and cancel cleanup.
 *
 * Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.7
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  withTimeout,
  handleRangeRejection,
  persistPauseState,
  restorePauseState,
  buildResumeRangeHeader,
  isRangeRejection,
  performCancelCleanup,
  PAUSE_TIMEOUT_MS,
  CANCEL_TIMEOUT_MS,
  PauseState,
} from './pause-resume-handler';
import type { Chunk, ChunkStatus } from '@shared/types';

// Mock the database module
vi.mock('@shared/db', () => ({
  chunksTable: {
    update: vi.fn().mockResolvedValue(1),
    getByDownloadId: vi.fn().mockResolvedValue([]),
    deleteByDownloadId: vi.fn().mockResolvedValue(0),
  },
  chunkDataTable: {
    delete: vi.fn().mockResolvedValue(undefined),
    deleteByDownloadId: vi.fn().mockResolvedValue(0),
  },
}));

import { chunksTable, chunkDataTable } from '@shared/db';

/** Helper to create a mock chunk */
function createMockChunk(
  index: number,
  status: ChunkStatus = 'downloading',
  bytesDownloaded = 500,
  downloadId = 'dl-1'
): Chunk {
  return {
    id: `${downloadId}-chunk-${index}`,
    downloadId,
    index,
    startTime: index * 30,
    endTime: (index + 1) * 30,
    byteRangeStart: index * 10000,
    byteRangeEnd: (index + 1) * 10000 - 1,
    status,
    bytesDownloaded,
    totalBytes: 10000,
    retryCount: 0,
  };
}

describe('withTimeout', () => {
  it('should resolve when operation completes before timeout', async () => {
    const operation = Promise.resolve('success');
    const result = await withTimeout(operation, 1000, 'test-op');
    expect(result).toBe('success');
  });

  it('should reject with timeout error when operation exceeds timeout', async () => {
    const operation = new Promise<string>((resolve) => {
      setTimeout(() => resolve('late'), 5000);
    });

    await expect(
      withTimeout(operation, 50, 'slow-op')
    ).rejects.toThrow('Operation timed out after 50ms: slow-op');
  });

  it('should reject with original error when operation fails before timeout', async () => {
    const operation = Promise.reject(new Error('original error'));

    await expect(
      withTimeout(operation, 1000, 'failing-op')
    ).rejects.toThrow('original error');
  });

  it('should resolve with typed result', async () => {
    const operation = Promise.resolve(42);
    const result = await withTimeout<number>(operation, 1000, 'numeric');
    expect(result).toBe(42);
  });

  it('should define correct timeout constants', () => {
    expect(PAUSE_TIMEOUT_MS).toBe(2000);
    expect(CANCEL_TIMEOUT_MS).toBe(5000);
  });
});

describe('handleRangeRejection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should delete partial chunk data from IndexedDB', async () => {
    await handleRangeRejection('dl-1', 'dl-1-chunk-2');

    expect(chunkDataTable.delete).toHaveBeenCalledWith('dl-1-chunk-2');
  });

  it('should reset chunk bytesDownloaded to 0 in chunks table', async () => {
    await handleRangeRejection('dl-1', 'dl-1-chunk-2');

    expect(chunksTable.update).toHaveBeenCalledWith('dl-1-chunk-2', {
      bytesDownloaded: 0,
      status: 'pending',
      retryCount: 0,
    });
  });

  it('should handle multiple chunk rejections independently', async () => {
    await handleRangeRejection('dl-1', 'dl-1-chunk-0');
    await handleRangeRejection('dl-1', 'dl-1-chunk-3');

    expect(chunkDataTable.delete).toHaveBeenCalledTimes(2);
    expect(chunksTable.update).toHaveBeenCalledTimes(2);
    expect(chunkDataTable.delete).toHaveBeenCalledWith('dl-1-chunk-0');
    expect(chunkDataTable.delete).toHaveBeenCalledWith('dl-1-chunk-3');
  });
});

describe('persistPauseState', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should persist byte offsets for all chunks', async () => {
    const chunks = [
      createMockChunk(0, 'downloading', 3000),
      createMockChunk(1, 'downloading', 7500),
      createMockChunk(2, 'pending', 0),
      createMockChunk(3, 'completed', 10000),
    ];

    const result = await persistPauseState('dl-1', chunks);

    expect(result.downloadId).toBe('dl-1');
    expect(result.pausedAt).toBeGreaterThan(0);
    expect(result.chunkOffsets).toHaveLength(4);
    expect(result.chunkOffsets[0]).toEqual({
      chunkId: 'dl-1-chunk-0',
      index: 0,
      bytesDownloaded: 3000,
    });
    expect(result.chunkOffsets[1]).toEqual({
      chunkId: 'dl-1-chunk-1',
      index: 1,
      bytesDownloaded: 7500,
    });
  });

  it('should update downloading chunks to paused status in IndexedDB', async () => {
    const chunks = [
      createMockChunk(0, 'downloading', 3000),
      createMockChunk(1, 'completed', 10000),
      createMockChunk(2, 'pending', 0),
    ];

    await persistPauseState('dl-1', chunks);

    // First chunk (downloading) should be updated to paused
    expect(chunksTable.update).toHaveBeenCalledWith('dl-1-chunk-0', {
      status: 'paused',
      bytesDownloaded: 3000,
    });
    // Second chunk (completed) should keep its status
    expect(chunksTable.update).toHaveBeenCalledWith('dl-1-chunk-1', {
      status: 'completed',
      bytesDownloaded: 10000,
    });
    // Third chunk (pending) should keep its status
    expect(chunksTable.update).toHaveBeenCalledWith('dl-1-chunk-2', {
      status: 'pending',
      bytesDownloaded: 0,
    });
  });

  it('should return PauseState with correct structure', async () => {
    const chunks = [createMockChunk(0, 'downloading', 5000)];
    const result = await persistPauseState('dl-1', chunks);

    expect(result).toMatchObject({
      downloadId: 'dl-1',
      chunkOffsets: [{ chunkId: 'dl-1-chunk-0', index: 0, bytesDownloaded: 5000 }],
    });
    expect(typeof result.pausedAt).toBe('number');
  });
});

describe('restorePauseState', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should return null when no chunk records found', async () => {
    vi.mocked(chunksTable.getByDownloadId).mockResolvedValue([]);

    const result = await restorePauseState('dl-1');
    expect(result).toBeNull();
  });

  it('should return null when no chunks have paused state or partial bytes', async () => {
    vi.mocked(chunksTable.getByDownloadId).mockResolvedValue([
      {
        id: 'dl-1-chunk-0',
        downloadId: 'dl-1',
        index: 0,
        startTime: 0,
        endTime: 30,
        byteRangeStart: 0,
        byteRangeEnd: 9999,
        status: 'pending',
        bytesDownloaded: 0,
        totalBytes: 10000,
        retryCount: 0,
      },
    ]);

    const result = await restorePauseState('dl-1');
    expect(result).toBeNull();
  });

  it('should restore pause state from paused chunks', async () => {
    vi.mocked(chunksTable.getByDownloadId).mockResolvedValue([
      {
        id: 'dl-1-chunk-0',
        downloadId: 'dl-1',
        index: 0,
        startTime: 0,
        endTime: 30,
        byteRangeStart: 0,
        byteRangeEnd: 9999,
        status: 'paused',
        bytesDownloaded: 5000,
        totalBytes: 10000,
        retryCount: 0,
        lastAttemptAt: 1700000000000,
      },
      {
        id: 'dl-1-chunk-1',
        downloadId: 'dl-1',
        index: 1,
        startTime: 30,
        endTime: 60,
        byteRangeStart: 10000,
        byteRangeEnd: 19999,
        status: 'paused',
        bytesDownloaded: 2500,
        totalBytes: 10000,
        retryCount: 0,
        lastAttemptAt: 1700000001000,
      },
    ]);

    const result = await restorePauseState('dl-1');

    expect(result).not.toBeNull();
    expect(result!.downloadId).toBe('dl-1');
    expect(result!.pausedAt).toBe(1700000001000);
    expect(result!.chunkOffsets).toHaveLength(2);
    expect(result!.chunkOffsets[0]).toEqual({
      chunkId: 'dl-1-chunk-0',
      index: 0,
      bytesDownloaded: 5000,
    });
    expect(result!.chunkOffsets[1]).toEqual({
      chunkId: 'dl-1-chunk-1',
      index: 1,
      bytesDownloaded: 2500,
    });
  });

  it('should detect paused state from bytesDownloaded > 0', async () => {
    vi.mocked(chunksTable.getByDownloadId).mockResolvedValue([
      {
        id: 'dl-1-chunk-0',
        downloadId: 'dl-1',
        index: 0,
        startTime: 0,
        endTime: 30,
        byteRangeStart: 0,
        byteRangeEnd: 9999,
        status: 'pending', // Not explicitly paused, but has partial data
        bytesDownloaded: 3000,
        totalBytes: 10000,
        retryCount: 0,
      },
    ]);

    const result = await restorePauseState('dl-1');
    expect(result).not.toBeNull();
    expect(result!.chunkOffsets[0].bytesDownloaded).toBe(3000);
  });
});

describe('buildResumeRangeHeader', () => {
  it('should build Range header starting from beginning when no bytes downloaded', () => {
    const chunk = createMockChunk(0, 'pending', 0);
    // byteRangeStart = 0, byteRangeEnd = 9999, bytesDownloaded = 0
    const header = buildResumeRangeHeader(chunk);
    expect(header).toBe('bytes=0-9999');
  });

  it('should build Range header from persisted byte offset', () => {
    const chunk = createMockChunk(0, 'paused', 5000);
    // byteRangeStart = 0, bytesDownloaded = 5000 → resume from 5000
    // byteRangeEnd = 9999
    const header = buildResumeRangeHeader(chunk);
    expect(header).toBe('bytes=5000-9999');
  });

  it('should account for chunk byte range start offset', () => {
    const chunk = createMockChunk(2, 'paused', 3000);
    // byteRangeStart = 20000, bytesDownloaded = 3000 → resume from 23000
    // byteRangeEnd = 29999
    const header = buildResumeRangeHeader(chunk);
    expect(header).toBe('bytes=23000-29999');
  });

  it('should handle chunk that is almost complete', () => {
    const chunk = createMockChunk(1, 'paused', 9999);
    // byteRangeStart = 10000, bytesDownloaded = 9999 → resume from 19999
    // byteRangeEnd = 19999
    const header = buildResumeRangeHeader(chunk);
    expect(header).toBe('bytes=19999-19999');
  });
});

describe('isRangeRejection', () => {
  it('should return true for HTTP 416', () => {
    expect(isRangeRejection(416)).toBe(true);
  });

  it('should return false for other status codes', () => {
    expect(isRangeRejection(200)).toBe(false);
    expect(isRangeRejection(206)).toBe(false);
    expect(isRangeRejection(404)).toBe(false);
    expect(isRangeRejection(500)).toBe(false);
  });
});

describe('performCancelCleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should delete all chunk data and chunk records', async () => {
    await performCancelCleanup('dl-1');

    expect(chunkDataTable.deleteByDownloadId).toHaveBeenCalledWith('dl-1');
    expect(chunksTable.deleteByDownloadId).toHaveBeenCalledWith('dl-1');
  });

  it('should complete within CANCEL_TIMEOUT_MS for fast operations', async () => {
    const start = Date.now();
    await performCancelCleanup('dl-1');
    const elapsed = Date.now() - start;

    expect(elapsed).toBeLessThan(CANCEL_TIMEOUT_MS);
  });

  it('should reject if cleanup exceeds timeout', async () => {
    // Make deleteByDownloadId hang indefinitely
    vi.mocked(chunkDataTable.deleteByDownloadId).mockImplementation(
      () => new Promise(() => {}) // Never resolves
    );

    await expect(
      performCancelCleanup('dl-slow')
    ).rejects.toThrow(/Operation timed out after 5000ms/);
  });
});
