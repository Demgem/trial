/**
 * Unit tests for Parallel Downloader.
 *
 * Tests concurrent download slot management, sequential chunk assignment,
 * pause/resume/cancel operations, and progress tracking.
 *
 * Requirements: 3.1, 3.6
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ParallelDownloader,
  assignNextChunk,
  DownloadSlot,
  DownloaderEvent,
} from './parallel-downloader';
import { Chunk, ChunkPlan, ChunkStatus } from '@shared/types';

/** Helper to create a mock chunk */
function createMockChunk(
  index: number,
  status: ChunkStatus = 'pending',
  downloadId = 'dl-1'
): Chunk {
  return {
    id: `${downloadId}-chunk-${index}`,
    downloadId,
    index,
    startTime: index * 30,
    endTime: (index + 1) * 30,
    byteRangeStart: index * 1000,
    byteRangeEnd: (index + 1) * 1000 - 1,
    status,
    bytesDownloaded: 0,
    totalBytes: 1000,
    retryCount: 0,
  };
}

/** Helper to create a mock chunk plan */
function createMockChunkPlan(
  numChunks: number,
  downloadId = 'dl-1',
  sourceUrl = 'http://example.com/video.mp4'
): ChunkPlan & { sourceUrl: string } {
  const chunks: Chunk[] = [];
  for (let i = 0; i < numChunks; i++) {
    chunks.push(createMockChunk(i, 'pending', downloadId));
  }

  return {
    downloadId,
    videoId: 'video-1',
    totalChunks: numChunks,
    totalDuration: numChunks * 30,
    totalExpectedBytes: numChunks * 1000,
    chunks,
    chunkingMethod: 'byteRange',
    sourceUrl,
  };
}

/** Helper to create a mock fetch that resolves successfully with streaming */
function createSuccessfulFetch(chunkSize = 1000, delayMs = 0): typeof fetch {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const data = new Uint8Array(chunkSize);
    const stream = new ReadableStream({
      async start(controller) {
        if (delayMs > 0) {
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }
        controller.enqueue(data);
        controller.close();
      },
    });

    return new Response(stream, { status: 200, statusText: 'OK' });
  }) as unknown as typeof fetch;
}

/** Helper to create a mock fetch that fails */
function createFailingFetch(statusCode = 500): typeof fetch {
  return vi.fn(async () => {
    return new Response(null, { status: statusCode, statusText: 'Error' });
  }) as unknown as typeof fetch;
}

/** Helper to create a mock fetch that never resolves (for testing abort) */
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

describe('assignNextChunk', () => {
  it('should return null for an empty array', () => {
    expect(assignNextChunk([])).toBeNull();
  });

  it('should return null when no chunks are pending', () => {
    const chunks = [
      createMockChunk(0, 'completed'),
      createMockChunk(1, 'downloading'),
      createMockChunk(2, 'failed'),
    ];
    expect(assignNextChunk(chunks)).toBeNull();
  });

  it('should return the lowest-indexed pending chunk', () => {
    const chunks = [
      createMockChunk(0, 'completed'),
      createMockChunk(1, 'downloading'),
      createMockChunk(2, 'pending'),
      createMockChunk(3, 'pending'),
    ];
    const result = assignNextChunk(chunks);
    expect(result).not.toBeNull();
    expect(result!.index).toBe(2);
  });

  it('should return the only pending chunk even if not in order', () => {
    const chunks = [
      createMockChunk(0, 'completed'),
      createMockChunk(1, 'completed'),
      createMockChunk(2, 'completed'),
      createMockChunk(3, 'pending'),
    ];
    const result = assignNextChunk(chunks);
    expect(result).not.toBeNull();
    expect(result!.index).toBe(3);
  });

  it('should handle unsorted chunks and still pick the lowest index', () => {
    const chunks = [
      createMockChunk(3, 'pending'),
      createMockChunk(1, 'pending'),
      createMockChunk(5, 'pending'),
      createMockChunk(0, 'completed'),
    ];
    const result = assignNextChunk(chunks);
    expect(result).not.toBeNull();
    expect(result!.index).toBe(1);
  });

  it('should return the single pending chunk in a one-element array', () => {
    const chunks = [createMockChunk(0, 'pending')];
    const result = assignNextChunk(chunks);
    expect(result).not.toBeNull();
    expect(result!.index).toBe(0);
  });
});

describe('ParallelDownloader', () => {
  let downloader: ParallelDownloader;
  let events: DownloaderEvent[];

  beforeEach(() => {
    events = [];
  });

  describe('startDownload', () => {
    it('should start downloading with default concurrency of 6', async () => {
      const mockFetch = createSuccessfulFetch();
      downloader = new ParallelDownloader(mockFetch);
      downloader.addEventListener(e => events.push(e));

      const plan = createMockChunkPlan(10);
      downloader.startDownload(plan);

      // Wait for fetches to be initiated
      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(6);
      });

      expect(downloader.getActiveSlotCount('dl-1')).toBeLessThanOrEqual(6);
    });

    it('should start downloading with custom concurrency', async () => {
      const mockFetch = createHangingFetch();
      downloader = new ParallelDownloader(mockFetch);

      const plan = createMockChunkPlan(10);
      downloader.startDownload(plan, 3);

      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(3);
      });

      expect(downloader.getActiveSlotCount('dl-1')).toBe(3);
    });

    it('should clamp concurrency to max 24', async () => {
      const mockFetch = createHangingFetch();
      downloader = new ParallelDownloader(mockFetch);

      const plan = createMockChunkPlan(30);
      downloader.startDownload(plan, 50);

      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(24);
      });

      expect(downloader.getActiveSlotCount('dl-1')).toBe(24);
    });

    it('should clamp concurrency to min 1', async () => {
      const mockFetch = createHangingFetch();
      downloader = new ParallelDownloader(mockFetch);

      const plan = createMockChunkPlan(5);
      downloader.startDownload(plan, 0);

      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      expect(downloader.getActiveSlotCount('dl-1')).toBe(1);
    });

    it('should assign chunks in sequential order (lowest index first)', async () => {
      const fetchCalls: string[] = [];
      const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const rangeHeader = (init?.headers as Record<string, string>)?.Range || '';
        fetchCalls.push(rangeHeader);
        return new Promise<Response>((resolve, reject) => {
          if (init?.signal) {
            init.signal.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }
        });
      }) as unknown as typeof fetch;

      downloader = new ParallelDownloader(mockFetch);
      const plan = createMockChunkPlan(5);
      downloader.startDownload(plan, 3);

      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(3);
      });

      // The chunks should be assigned in order: 0, 1, 2
      const chunks = downloader.getChunks('dl-1');
      const downloadingChunks = chunks
        .filter(c => c.status === 'downloading')
        .map(c => c.index)
        .sort();
      expect(downloadingChunks).toEqual([0, 1, 2]);

      downloader.cancelDownload('dl-1');
    });

    it('should fill slots with next pending chunk when a download completes', async () => {
      let resolvers: Array<(value: void) => void> = [];
      const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        return new Promise<Response>((resolve, reject) => {
          if (init?.signal) {
            init.signal.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }
          resolvers.push(() => {
            const data = new Uint8Array(1000);
            const stream = new ReadableStream({
              start(controller) {
                controller.enqueue(data);
                controller.close();
              },
            });
            resolve(new Response(stream, { status: 200 }));
          });
        });
      }) as unknown as typeof fetch;

      downloader = new ParallelDownloader(mockFetch);
      downloader.addEventListener(e => events.push(e));

      const plan = createMockChunkPlan(5);
      downloader.startDownload(plan, 2);

      // Wait for 2 initial fetches
      await vi.waitFor(() => {
        expect(resolvers.length).toBe(2);
      });

      // Complete the first download
      resolvers[0]();
      await vi.waitFor(() => {
        expect(resolvers.length).toBe(3);
      });

      // Chunk 0 should be completed, chunk 2 should be started
      const chunks = downloader.getChunks('dl-1');
      expect(chunks[0].status).toBe('completed');
      expect(chunks[2].status).toBe('downloading');

      downloader.cancelDownload('dl-1');
    });
  });

  describe('pauseDownload', () => {
    it('should abort all active downloads when paused', async () => {
      const mockFetch = createHangingFetch();
      downloader = new ParallelDownloader(mockFetch);

      const plan = createMockChunkPlan(5);
      downloader.startDownload(plan, 3);

      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(3);
      });

      downloader.pauseDownload('dl-1');

      expect(downloader.getActiveSlotCount('dl-1')).toBe(0);
      const stats = downloader.getStats('dl-1');
      expect(stats.status).toBe('paused');
    });

    it('should mark active chunks as paused', async () => {
      const mockFetch = createHangingFetch();
      downloader = new ParallelDownloader(mockFetch);

      const plan = createMockChunkPlan(5);
      downloader.startDownload(plan, 3);

      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(3);
      });

      downloader.pauseDownload('dl-1');

      const chunks = downloader.getChunks('dl-1');
      const pausedChunks = chunks.filter(c => c.status === 'paused');
      expect(pausedChunks.length).toBe(3);
    });

    it('should do nothing for a non-existent download', () => {
      downloader = new ParallelDownloader(createSuccessfulFetch());
      expect(() => downloader.pauseDownload('non-existent')).not.toThrow();
    });
  });

  describe('resumeDownload', () => {
    it('should resume a paused download and refill slots', async () => {
      const mockFetch = createHangingFetch();
      downloader = new ParallelDownloader(mockFetch);

      const plan = createMockChunkPlan(5);
      downloader.startDownload(plan, 3);

      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(3);
      });

      downloader.pauseDownload('dl-1');
      expect(downloader.getActiveSlotCount('dl-1')).toBe(0);

      downloader.resumeDownload('dl-1');

      await vi.waitFor(() => {
        // Should issue 3 more fetch calls for previously paused chunks + pending
        expect(mockFetch).toHaveBeenCalledTimes(6);
      });

      expect(downloader.getActiveSlotCount('dl-1')).toBe(3);
      const stats = downloader.getStats('dl-1');
      expect(stats.status).toBe('downloading');

      downloader.cancelDownload('dl-1');
    });

    it('should do nothing for a non-paused download', async () => {
      const mockFetch = createHangingFetch();
      downloader = new ParallelDownloader(mockFetch);

      const plan = createMockChunkPlan(5);
      downloader.startDownload(plan, 2);

      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(2);
      });

      // Try to resume while already downloading
      downloader.resumeDownload('dl-1');

      // No additional fetches should be made
      expect(mockFetch).toHaveBeenCalledTimes(2);

      downloader.cancelDownload('dl-1');
    });
  });

  describe('cancelDownload', () => {
    it('should abort all active downloads and remove state', async () => {
      const mockFetch = createHangingFetch();
      downloader = new ParallelDownloader(mockFetch);

      const plan = createMockChunkPlan(5);
      downloader.startDownload(plan, 3);

      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(3);
      });

      downloader.cancelDownload('dl-1');

      expect(downloader.getActiveSlotCount('dl-1')).toBe(0);
      const stats = downloader.getStats('dl-1');
      expect(stats.status).toBe('failed');
      expect(stats.totalChunks).toBe(0); // State has been removed
    });
  });

  describe('getStats', () => {
    it('should return correct stats during download', async () => {
      const mockFetch = createHangingFetch();
      downloader = new ParallelDownloader(mockFetch);

      const plan = createMockChunkPlan(10);
      downloader.startDownload(plan, 4);

      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(4);
      });

      const stats = downloader.getStats('dl-1');
      expect(stats.totalChunks).toBe(10);
      expect(stats.activeSlots).toBe(4);
      expect(stats.completedChunks).toBe(0);
      expect(stats.failedChunks).toBe(0);
      expect(stats.totalExpectedBytes).toBe(10000);
      expect(stats.status).toBe('downloading');

      downloader.cancelDownload('dl-1');
    });

    it('should return failed status for non-existent download', () => {
      downloader = new ParallelDownloader(createSuccessfulFetch());
      const stats = downloader.getStats('non-existent');
      expect(stats.status).toBe('failed');
      expect(stats.totalChunks).toBe(0);
    });
  });

  describe('progress tracking', () => {
    it('should emit chunk_progress events with bytes received', async () => {
      const mockFetch = createSuccessfulFetch(500);
      downloader = new ParallelDownloader(mockFetch);
      downloader.addEventListener(e => events.push(e));

      const plan = createMockChunkPlan(2);
      downloader.startDownload(plan, 2);

      await vi.waitFor(() => {
        const progressEvents = events.filter(e => e.type === 'chunk_progress');
        expect(progressEvents.length).toBeGreaterThanOrEqual(2);
      });

      const progressEvents = events.filter(e => e.type === 'chunk_progress');
      expect(progressEvents[0]).toMatchObject({
        type: 'chunk_progress',
        downloadId: 'dl-1',
      });
    });

    it('should emit chunk_completed events', async () => {
      const mockFetch = createSuccessfulFetch(1000);
      downloader = new ParallelDownloader(mockFetch);
      downloader.addEventListener(e => events.push(e));

      const plan = createMockChunkPlan(2);
      downloader.startDownload(plan, 2);

      await vi.waitFor(() => {
        const completedEvents = events.filter(e => e.type === 'chunk_completed');
        expect(completedEvents.length).toBe(2);
      });

      const completedEvents = events.filter(e => e.type === 'chunk_completed');
      expect(completedEvents[0]).toMatchObject({
        type: 'chunk_completed',
        downloadId: 'dl-1',
      });
    });

    it('should emit download_completed when all chunks finish', async () => {
      const mockFetch = createSuccessfulFetch(1000);
      downloader = new ParallelDownloader(mockFetch);
      downloader.addEventListener(e => events.push(e));

      const plan = createMockChunkPlan(3);
      downloader.startDownload(plan, 3);

      await vi.waitFor(() => {
        const completedEvents = events.filter(e => e.type === 'download_completed');
        expect(completedEvents.length).toBe(1);
      });

      const downloadCompleted = events.find(e => e.type === 'download_completed');
      expect(downloadCompleted).toMatchObject({
        type: 'download_completed',
        downloadId: 'dl-1',
      });
    });

    it('should emit chunk_failed events on fetch errors', async () => {
      const mockFetch = createFailingFetch(500);
      downloader = new ParallelDownloader(mockFetch, { retryAttempts: 0, retryDelayMs: 0, networkTimeoutMs: 5000 });
      downloader.addEventListener(e => events.push(e));

      const plan = createMockChunkPlan(2);
      downloader.startDownload(plan, 2);

      await vi.waitFor(() => {
        const failedEvents = events.filter(e => e.type === 'chunk_failed');
        expect(failedEvents.length).toBe(2);
      });

      const failedEvent = events.find(e => e.type === 'chunk_failed');
      expect(failedEvent).toMatchObject({
        type: 'chunk_failed',
        downloadId: 'dl-1',
        error: expect.stringContaining('500'),
      });
    });
  });

  describe('concurrency management', () => {
    it('should allow updating concurrency via setConcurrency', async () => {
      const mockFetch = createHangingFetch();
      downloader = new ParallelDownloader(mockFetch);

      const plan = createMockChunkPlan(10);
      downloader.startDownload(plan, 2);

      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(2);
      });

      expect(downloader.getConcurrency('dl-1')).toBe(2);

      downloader.setConcurrency('dl-1', 4);
      expect(downloader.getConcurrency('dl-1')).toBe(4);

      // Should fill additional slots
      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(4);
      });

      downloader.cancelDownload('dl-1');
    });

    it('should clamp setConcurrency to valid range', () => {
      const mockFetch = createHangingFetch();
      downloader = new ParallelDownloader(mockFetch);

      const plan = createMockChunkPlan(10);
      downloader.startDownload(plan, 6);

      downloader.setConcurrency('dl-1', 100);
      expect(downloader.getConcurrency('dl-1')).toBe(24);

      downloader.setConcurrency('dl-1', -5);
      expect(downloader.getConcurrency('dl-1')).toBe(1);

      downloader.cancelDownload('dl-1');
    });
  });

  describe('byte-range requests', () => {
    it('should send Range header based on chunk byte ranges', async () => {
      const fetchCalls: RequestInit[] = [];
      const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        fetchCalls.push(init || {});
        const data = new Uint8Array(1000);
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(data);
            controller.close();
          },
        });
        return new Response(stream, { status: 206 });
      }) as unknown as typeof fetch;

      downloader = new ParallelDownloader(mockFetch);
      const plan = createMockChunkPlan(2);
      downloader.startDownload(plan, 1);

      await vi.waitFor(() => {
        expect(fetchCalls.length).toBeGreaterThanOrEqual(1);
      });

      const headers = fetchCalls[0].headers as Record<string, string>;
      // First chunk: byteRangeStart=0, bytesDownloaded=0, byteRangeEnd=999
      expect(headers.Range).toBe('bytes=0-999');

      downloader.cancelDownload('dl-1');
    });
  });
});
