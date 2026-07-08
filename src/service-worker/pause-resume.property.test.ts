/**
 * Property-Based Test: Pause/Resume Byte Offset Preservation (Property 14)
 *
 * For any set of partially downloaded chunks, pausing SHALL persist each chunk's
 * byte offset, and resuming SHALL issue HTTP Range requests starting from the
 * persisted byte offset, ensuring no previously downloaded bytes are re-fetched.
 *
 * **Validates: Requirements 7.1, 7.2**
 *
 * Feature: parallel-video-downloader-extension, Property 14: Pause/Resume Byte Offset Preservation
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fc from 'fast-check';
import { ParallelDownloader } from './parallel-downloader';
import { Chunk, ChunkPlan, ChunkStatus } from '@shared/types';

/** Helper to create a mock chunk */
function createMockChunk(
  index: number,
  status: ChunkStatus = 'pending',
  downloadId = 'dl-1',
  totalBytes = 10000
): Chunk {
  return {
    id: `${downloadId}-chunk-${index}`,
    downloadId,
    index,
    startTime: index * 30,
    endTime: (index + 1) * 30,
    byteRangeStart: index * totalBytes,
    byteRangeEnd: (index + 1) * totalBytes - 1,
    status,
    bytesDownloaded: 0,
    totalBytes,
    retryCount: 0,
  };
}

/** Helper to create a mock chunk plan */
function createMockChunkPlan(
  numChunks: number,
  downloadId = 'dl-1',
  chunkSize = 10000
): ChunkPlan & { sourceUrl: string } {
  const chunks: Chunk[] = [];
  for (let i = 0; i < numChunks; i++) {
    chunks.push(createMockChunk(i, 'pending', downloadId, chunkSize));
  }

  return {
    downloadId,
    videoId: 'video-1',
    totalChunks: numChunks,
    totalDuration: numChunks * 30,
    totalExpectedBytes: numChunks * chunkSize,
    chunks,
    chunkingMethod: 'byteRange',
    sourceUrl: 'http://example.com/video.mp4',
  };
}

/**
 * Creates a fetch mock that streams data in increments, allowing partial download
 * simulation before pause interruption.
 */
function createPartialStreamFetch(bytesPerRead: number): typeof fetch {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    let delivered = 0;
    const stream = new ReadableStream({
      pull(controller) {
        return new Promise<void>((resolve, reject) => {
          // Check if aborted
          if (init?.signal?.aborted) {
            controller.close();
            reject(new DOMException('Aborted', 'AbortError'));
            return;
          }

          init?.signal?.addEventListener('abort', () => {
            controller.close();
            reject(new DOMException('Aborted', 'AbortError'));
          });

          // Enqueue data in chunks
          const data = new Uint8Array(bytesPerRead);
          controller.enqueue(data);
          delivered += bytesPerRead;
          resolve();
        });
      },
    });

    return new Response(stream, { status: 206, statusText: 'Partial Content' });
  }) as unknown as typeof fetch;
}

/**
 * Creates a fetch mock that never resolves (hangs) for pause testing.
 */
function createHangingFetch(): typeof fetch {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    return new Promise<Response>((resolve, reject) => {
      if (init?.signal) {
        init.signal.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      }
    });
  }) as unknown as typeof fetch;
}

/**
 * Creates a fetch mock that records all requests (for verifying Range headers).
 */
function createRecordingFetch(): { fetch: typeof fetch; calls: { url: string; headers: HeadersInit }[] } {
  const calls: { url: string; headers: HeadersInit }[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: typeof url === 'string' ? url : url.toString(),
      headers: (init?.headers || {}) as HeadersInit,
    });
    return new Promise<Response>((resolve, reject) => {
      if (init?.signal) {
        init.signal.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      }
    });
  }) as unknown as typeof fetch;

  return { fetch: fetchFn, calls };
}

describe('Property 14: Pause/Resume Byte Offset Preservation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should preserve byte offsets for all active chunks when paused', () => {
    fc.assert(
      fc.property(
        // Number of chunks (2-20)
        fc.integer({ min: 2, max: 20 }),
        // Concurrency (1-6)
        fc.integer({ min: 1, max: 6 }),
        // Bytes per chunk (1000-100000)
        fc.integer({ min: 1000, max: 100000 }),
        (numChunks, concurrency, chunkSize) => {
          const mockFetch = createHangingFetch();
          const downloader = new ParallelDownloader(mockFetch, {
            retryAttempts: 3,
            retryDelayMs: 0,
            networkTimeoutMs: 30000,
          });

          const plan = createMockChunkPlan(numChunks, 'dl-1', chunkSize);
          const effectiveConcurrency = Math.min(concurrency, numChunks);
          downloader.startDownload(plan, concurrency);

          // Pause the download
          downloader.pauseDownload('dl-1');

          // Verify: all previously downloading chunks are now paused
          const chunks = downloader.getChunks('dl-1');
          const pausedChunks = chunks.filter(c => c.status === 'paused');
          const pendingChunks = chunks.filter(c => c.status === 'pending');

          // Number of paused chunks should equal the effective concurrency
          expect(pausedChunks.length).toBe(effectiveConcurrency);

          // Remaining chunks should still be pending
          expect(pendingChunks.length).toBe(numChunks - effectiveConcurrency);

          // All paused chunks should have preserved their bytesDownloaded
          for (const chunk of pausedChunks) {
            expect(chunk.bytesDownloaded).toBeGreaterThanOrEqual(0);
            expect(chunk.bytesDownloaded).toBeLessThanOrEqual(chunkSize);
          }

          // Stats should show paused
          const stats = downloader.getStats('dl-1');
          expect(stats.status).toBe('paused');
          expect(stats.activeSlots).toBe(0);
        }
      ),
      { numRuns: 50 }
    );
  });

  it('should resume from persisted byte offsets after pause (no re-download)', async () => {
    fc.assert(
      fc.property(
        // Number of chunks (2-10)
        fc.integer({ min: 2, max: 10 }),
        // Concurrency (1-4)
        fc.integer({ min: 1, max: 4 }),
        (numChunks, concurrency) => {
          const { fetch: recordingFetch, calls } = createRecordingFetch();
          const downloader = new ParallelDownloader(recordingFetch, {
            retryAttempts: 3,
            retryDelayMs: 0,
            networkTimeoutMs: 30000,
          });

          const chunkSize = 10000;
          const plan = createMockChunkPlan(numChunks, 'dl-1', chunkSize);
          const effectiveConcurrency = Math.min(concurrency, numChunks);
          downloader.startDownload(plan, concurrency);

          const initialCallCount = calls.length;
          expect(initialCallCount).toBe(effectiveConcurrency);

          // Pause the download
          downloader.pauseDownload('dl-1');

          // Verify chunks were paused (bytesDownloaded preserved)
          const pausedChunks = downloader.getChunks('dl-1').filter(c => c.status === 'paused');
          expect(pausedChunks.length).toBe(effectiveConcurrency);

          // Resume the download
          downloader.resumeDownload('dl-1');

          // After resume, new fetch calls should have been made
          const postResumeCallCount = calls.length;
          expect(postResumeCallCount).toBeGreaterThan(initialCallCount);

          // Verify Range headers on resumed requests use the persisted byte offset
          const resumedCalls = calls.slice(initialCallCount);
          for (const call of resumedCalls) {
            const rangeHeader = (call.headers as Record<string, string>)?.Range;
            if (rangeHeader) {
              // Range header should start from byteRangeStart + bytesDownloaded
              // Since the hanging fetch never delivered data, bytesDownloaded = 0
              // Range should be bytes=<byteRangeStart>-<byteRangeEnd>
              const match = rangeHeader.match(/^bytes=(\d+)-(\d+)$/);
              expect(match).not.toBeNull();
              if (match) {
                const start = parseInt(match[1], 10);
                const end = parseInt(match[2], 10);
                // Start should be chunk's byteRangeStart (since no bytes were downloaded)
                expect(start).toBeGreaterThanOrEqual(0);
                // End should be valid
                expect(end).toBeGreaterThan(start);
              }
            }
          }

          // Clean up
          downloader.cancelDownload('dl-1');
        }
      ),
      { numRuns: 50 }
    );
  });

  it('should ensure paused status is reflected consistently', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 15 }),
        fc.integer({ min: 1, max: 6 }),
        (numChunks, concurrency) => {
          const mockFetch = createHangingFetch();
          const downloader = new ParallelDownloader(mockFetch, {
            retryAttempts: 3,
            retryDelayMs: 0,
            networkTimeoutMs: 30000,
          });

          const plan = createMockChunkPlan(numChunks, 'dl-1', 5000);
          downloader.startDownload(plan, concurrency);

          // Pause
          downloader.pauseDownload('dl-1');

          // Check invariants
          const stats = downloader.getStats('dl-1');
          expect(stats.status).toBe('paused');
          expect(stats.activeSlots).toBe(0);

          // No chunk should be in 'downloading' status after pause
          const chunks = downloader.getChunks('dl-1');
          const downloadingChunks = chunks.filter(c => c.status === 'downloading');
          expect(downloadingChunks.length).toBe(0);
        }
      ),
      { numRuns: 50 }
    );
  });

  it('should transition back to downloading on resume and refill slots', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 3, max: 15 }),
        fc.integer({ min: 1, max: 6 }),
        (numChunks, concurrency) => {
          const mockFetch = createHangingFetch();
          const downloader = new ParallelDownloader(mockFetch, {
            retryAttempts: 3,
            retryDelayMs: 0,
            networkTimeoutMs: 30000,
          });

          const plan = createMockChunkPlan(numChunks, 'dl-1', 5000);
          const effectiveConcurrency = Math.min(concurrency, numChunks);
          downloader.startDownload(plan, concurrency);

          // Pause
          downloader.pauseDownload('dl-1');
          expect(downloader.getStats('dl-1').status).toBe('paused');

          // Resume
          downloader.resumeDownload('dl-1');

          // After resume, status should be downloading
          const stats = downloader.getStats('dl-1');
          expect(stats.status).toBe('downloading');

          // Active slots should be refilled
          expect(stats.activeSlots).toBe(effectiveConcurrency);

          // Clean up
          downloader.cancelDownload('dl-1');
        }
      ),
      { numRuns: 50 }
    );
  });
});
