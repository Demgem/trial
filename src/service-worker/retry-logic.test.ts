/**
 * Unit tests for retry logic in Parallel Downloader.
 *
 * Tests the retryChunkDownload function which handles:
 * - Retry up to 3 times (4 total attempts) with 2s delay
 * - Network timeout (30s no data received)
 * - Connection reset handling
 * - HTTP error responses
 * - Marking chunk as failed after retry exhaustion
 * - Continuing with remaining chunks after failure
 *
 * Requirements: 3.3, 3.4
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  retryChunkDownload,
  delay,
  RetryOptions,
  RetryResult,
  ParallelDownloader,
  DownloaderEvent,
} from './parallel-downloader';
import { Chunk, ChunkPlan, ChunkStatus } from '@shared/types';
import { DEFAULT_SETTINGS } from '@shared/constants';

/** Helper to create mock fetch that fails N times then succeeds */
function createFetchFailingNTimes(failCount: number, dataSize = 1000): typeof fetch {
  let callCount = 0;
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    callCount++;
    if (callCount <= failCount) {
      throw new Error('Connection reset');
    }
    const data = new Uint8Array(dataSize);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(data);
        controller.close();
      },
    });
    return new Response(stream, { status: 200, statusText: 'OK' });
  }) as unknown as typeof fetch;
}

/** Helper to create mock fetch that always returns HTTP error */
function createHttpErrorFetch(status = 500): typeof fetch {
  return vi.fn(async () => {
    return new Response(null, { status, statusText: 'Internal Server Error' });
  }) as unknown as typeof fetch;
}

/** Helper to create mock fetch that always throws network error */
function createNetworkErrorFetch(errorMessage = 'Connection reset'): typeof fetch {
  return vi.fn(async () => {
    throw new Error(errorMessage);
  }) as unknown as typeof fetch;
}

/** Helper to create mock fetch that never responds (for timeout testing) */
function createTimeoutFetch(): typeof fetch {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    return new Promise<Response>((resolve, reject) => {
      if (init?.signal) {
        init.signal.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      }
      // Never resolves on its own - simulates timeout
    });
  }) as unknown as typeof fetch;
}

/** Helper to create mock fetch that starts streaming but stalls mid-stream */
function createStallingFetch(): typeof fetch {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const stream = new ReadableStream({
      start(controller) {
        // Send some data, then stall
        controller.enqueue(new Uint8Array(100));
        // Never close - simulates stall after initial data
      },
    });
    return new Response(stream, { status: 200, statusText: 'OK' });
  }) as unknown as typeof fetch;
}

/** Helper: default retry options for tests */
function createTestOptions(fetchFn: typeof fetch, overrides?: Partial<RetryOptions>): RetryOptions {
  return {
    maxRetries: DEFAULT_SETTINGS.retryAttempts, // 3
    retryDelayMs: 0, // Use 0 delay for fast tests
    networkTimeoutMs: 100, // Short timeout for tests
    fetchFn,
    ...overrides,
  };
}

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

describe('retryChunkDownload', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('successful downloads', () => {
    it('should succeed on first attempt when fetch works', async () => {
      const mockFetch = createFetchFailingNTimes(0);
      const options = createTestOptions(mockFetch);

      const promise = retryChunkDownload('http://example.com/video.mp4', {}, options);
      await vi.runAllTimersAsync();
      const { result, data } = await promise;

      expect(result.success).toBe(true);
      expect(result.totalAttempts).toBe(1);
      expect(data).toBeDefined();
      expect(data!.byteLength).toBe(1000);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should succeed after 1 failure (2 total attempts)', async () => {
      const mockFetch = createFetchFailingNTimes(1);
      const options = createTestOptions(mockFetch);

      const promise = retryChunkDownload('http://example.com/video.mp4', {}, options);
      await vi.runAllTimersAsync();
      const { result, data } = await promise;

      expect(result.success).toBe(true);
      expect(result.totalAttempts).toBe(2);
      expect(data).toBeDefined();
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('should succeed after 2 failures (3 total attempts)', async () => {
      const mockFetch = createFetchFailingNTimes(2);
      const options = createTestOptions(mockFetch);

      const promise = retryChunkDownload('http://example.com/video.mp4', {}, options);
      await vi.runAllTimersAsync();
      const { result, data } = await promise;

      expect(result.success).toBe(true);
      expect(result.totalAttempts).toBe(3);
      expect(data).toBeDefined();
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('should succeed after 3 failures (4 total attempts, last one succeeds)', async () => {
      const mockFetch = createFetchFailingNTimes(3);
      const options = createTestOptions(mockFetch);

      const promise = retryChunkDownload('http://example.com/video.mp4', {}, options);
      await vi.runAllTimersAsync();
      const { result, data } = await promise;

      expect(result.success).toBe(true);
      expect(result.totalAttempts).toBe(4);
      expect(data).toBeDefined();
      expect(mockFetch).toHaveBeenCalledTimes(4);
    });
  });

  describe('retry exhaustion', () => {
    it('should fail after 4 failed attempts (1 initial + 3 retries)', async () => {
      const mockFetch = createNetworkErrorFetch('Connection reset');
      const options = createTestOptions(mockFetch);

      const promise = retryChunkDownload('http://example.com/video.mp4', {}, options);
      await vi.runAllTimersAsync();
      const { result } = await promise;

      expect(result.success).toBe(false);
      expect(result.totalAttempts).toBe(4); // 1 initial + 3 retries
      expect(result.lastError).toContain('Connection reset');
      expect(mockFetch).toHaveBeenCalledTimes(4);
    });

    it('should fail after all retries for HTTP 500 errors', async () => {
      const mockFetch = createHttpErrorFetch(500);
      const options = createTestOptions(mockFetch);

      const promise = retryChunkDownload('http://example.com/video.mp4', {}, options);
      await vi.runAllTimersAsync();
      const { result } = await promise;

      expect(result.success).toBe(false);
      expect(result.totalAttempts).toBe(4);
      expect(result.errorCode).toBe('HTTP_ERROR');
      expect(result.lastError).toContain('HTTP 500');
      expect(mockFetch).toHaveBeenCalledTimes(4);
    });

    it('should fail after all retries for HTTP 403 errors', async () => {
      const mockFetch = createHttpErrorFetch(403);
      const options = createTestOptions(mockFetch);

      const promise = retryChunkDownload('http://example.com/video.mp4', {}, options);
      await vi.runAllTimersAsync();
      const { result } = await promise;

      expect(result.success).toBe(false);
      expect(result.totalAttempts).toBe(4);
      expect(result.errorCode).toBe('HTTP_ERROR');
    });

    it('should immediately return RANGE_NOT_SATISFIABLE on HTTP 416 without retrying', async () => {
      const mockFetch = createHttpErrorFetch(416);
      const options = createTestOptions(mockFetch);

      const promise = retryChunkDownload('http://example.com/video.mp4', { Range: 'bytes=5000-9999' }, options);
      await vi.runAllTimersAsync();
      const { result } = await promise;

      expect(result.success).toBe(false);
      expect(result.totalAttempts).toBe(1); // Only 1 attempt, no retries
      expect(result.errorCode).toBe('RANGE_NOT_SATISFIABLE');
      expect(result.lastError).toContain('416');
      // Should have only called fetch once (no retries for 416)
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('error classification', () => {
    it('should classify connection reset errors', async () => {
      const mockFetch = createNetworkErrorFetch('ECONNRESET: connection reset by peer');
      const options = createTestOptions(mockFetch);

      const promise = retryChunkDownload('http://example.com/video.mp4', {}, options);
      await vi.runAllTimersAsync();
      const { result } = await promise;

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe('CONNECTION_RESET');
    });

    it('should classify timeout errors', async () => {
      const mockFetch = createNetworkErrorFetch('network timeout exceeded');
      const options = createTestOptions(mockFetch);

      const promise = retryChunkDownload('http://example.com/video.mp4', {}, options);
      await vi.runAllTimersAsync();
      const { result } = await promise;

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe('NETWORK_TIMEOUT');
    });
  });

  describe('network timeout mechanism', () => {
    it('should abort and retry when no response received within timeout', async () => {
      const mockFetch = createTimeoutFetch();
      const options = createTestOptions(mockFetch, { networkTimeoutMs: 50 });

      const promise = retryChunkDownload('http://example.com/video.mp4', {}, options);
      await vi.runAllTimersAsync();
      const { result } = await promise;

      expect(result.success).toBe(false);
      expect(result.totalAttempts).toBe(4);
      expect(result.errorCode).toBe('NETWORK_TIMEOUT');
      expect(mockFetch).toHaveBeenCalledTimes(4);
    });
  });

  describe('onAttempt callback', () => {
    it('should call onAttempt for each attempt with correct attempt number', async () => {
      const mockFetch = createNetworkErrorFetch();
      const attempts: number[] = [];
      const options = createTestOptions(mockFetch, {
        onAttempt: (n) => attempts.push(n),
      });

      const promise = retryChunkDownload('http://example.com/video.mp4', {}, options);
      await vi.runAllTimersAsync();
      await promise;

      expect(attempts).toEqual([0, 1, 2, 3]);
    });
  });

  describe('delay between retries', () => {
    it('should delay between retry attempts', async () => {
      const mockFetch = createNetworkErrorFetch();
      const options = createTestOptions(mockFetch, { retryDelayMs: 2000 });

      const promise = retryChunkDownload('http://example.com/video.mp4', {}, options);
      
      // Advance timers step-by-step
      // First attempt: no delay (immediate), then fails
      await vi.advanceTimersByTimeAsync(0);
      // First retry: needs 2000ms delay
      expect(mockFetch).toHaveBeenCalledTimes(1);
      
      await vi.advanceTimersByTimeAsync(2000);
      // Second retry: needs 2000ms delay
      expect(mockFetch).toHaveBeenCalledTimes(2);
      
      await vi.advanceTimersByTimeAsync(2000);
      expect(mockFetch).toHaveBeenCalledTimes(3);
      
      await vi.advanceTimersByTimeAsync(2000);
      expect(mockFetch).toHaveBeenCalledTimes(4);

      await vi.runAllTimersAsync();
      const { result } = await promise;
      expect(result.totalAttempts).toBe(4);
    });
  });

  describe('headers passthrough', () => {
    it('should pass headers (Range) to each fetch attempt', async () => {
      const mockFetch = createFetchFailingNTimes(1, 500);
      const options = createTestOptions(mockFetch);
      const headers = { 'Range': 'bytes=1000-1999' };

      const promise = retryChunkDownload('http://example.com/video.mp4', headers, options);
      await vi.runAllTimersAsync();
      await promise;

      // Both attempts should receive the headers
      expect(mockFetch).toHaveBeenCalledTimes(2);
      const firstCall = (mockFetch as any).mock.calls[0];
      expect(firstCall[1].headers).toEqual(headers);
      const secondCall = (mockFetch as any).mock.calls[1];
      expect(secondCall[1].headers).toEqual(headers);
    });
  });
});

describe('ParallelDownloader retry integration', () => {
  let downloader: ParallelDownloader;
  let events: DownloaderEvent[];

  beforeEach(() => {
    vi.useFakeTimers();
    events = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should retry failed chunks and emit chunk_failed with retry info', async () => {
    const mockFetch = createHttpErrorFetch(500);
    downloader = new ParallelDownloader(mockFetch);
    downloader.addEventListener(e => events.push(e));

    const plan = createMockChunkPlan(1);
    downloader.startDownload(plan, 1);

    // Let all retries and delays play out
    await vi.runAllTimersAsync();

    // Wait for the chunk_failed event
    const failedEvents = events.filter(e => e.type === 'chunk_failed');
    expect(failedEvents.length).toBe(1);
    expect(failedEvents[0].type === 'chunk_failed' && failedEvents[0].error).toContain('failed after');
    expect(failedEvents[0].type === 'chunk_failed' && failedEvents[0].error).toContain('Chunk 0');

    // Chunk should be marked as failed
    const chunks = downloader.getChunks('dl-1');
    expect(chunks[0].status).toBe('failed');
  });

  it('should continue downloading remaining chunks after one chunk fails', async () => {
    let callCount = 0;
    // First chunk always fails (4 attempts), second chunk succeeds on first try
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      callCount++;
      // The first 4 calls are for chunk 0 (all fail)
      if (callCount <= 4) {
        return new Response(null, { status: 500, statusText: 'Error' });
      }
      // After that, chunk 1 succeeds
      const data = new Uint8Array(1000);
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(data);
          controller.close();
        },
      });
      return new Response(stream, { status: 200, statusText: 'OK' });
    }) as unknown as typeof fetch;

    downloader = new ParallelDownloader(mockFetch);
    downloader.addEventListener(e => events.push(e));

    const plan = createMockChunkPlan(2);
    // Use concurrency 1 so chunks are processed sequentially
    downloader.startDownload(plan, 1);

    await vi.runAllTimersAsync();

    // Chunk 0 should be failed
    const chunks = downloader.getChunks('dl-1');
    expect(chunks[0].status).toBe('failed');
    // Chunk 1 should be completed
    expect(chunks[1].status).toBe('completed');

    // Should have download_completed event
    const completedEvents = events.filter(e => e.type === 'download_completed');
    expect(completedEvents.length).toBe(1);
  });

  it('should succeed after retries if fetch recovers', async () => {
    // Fails 2 times then succeeds
    let callCount = 0;
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      callCount++;
      if (callCount <= 2) {
        throw new Error('Connection reset');
      }
      const data = new Uint8Array(1000);
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(data);
          controller.close();
        },
      });
      return new Response(stream, { status: 200, statusText: 'OK' });
    }) as unknown as typeof fetch;

    downloader = new ParallelDownloader(mockFetch);
    downloader.addEventListener(e => events.push(e));

    const plan = createMockChunkPlan(1);
    downloader.startDownload(plan, 1);

    await vi.runAllTimersAsync();

    // Chunk 0 should be completed after retries
    const chunks = downloader.getChunks('dl-1');
    expect(chunks[0].status).toBe('completed');

    // Should have chunk_completed event
    const completedEvents = events.filter(e => e.type === 'chunk_completed');
    expect(completedEvents.length).toBe(1);

    // fetch should have been called 3 times (2 failures + 1 success)
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('should report total attempts = 4 (3 retries + 1 initial) when all fail', async () => {
    const mockFetch = createNetworkErrorFetch('Connection reset');
    downloader = new ParallelDownloader(mockFetch);
    downloader.addEventListener(e => events.push(e));

    const plan = createMockChunkPlan(1);
    downloader.startDownload(plan, 1);

    await vi.runAllTimersAsync();

    // Should have called fetch exactly 4 times
    expect(mockFetch).toHaveBeenCalledTimes(4);

    // Chunk should be failed with retryCount = 3
    const chunks = downloader.getChunks('dl-1');
    expect(chunks[0].status).toBe('failed');
    expect(chunks[0].retryCount).toBe(3);
  });

  it('should discard partial data and restart from byte 0 on 416 response', async () => {
    let callCount = 0;
    // First call returns 416 (range not satisfiable), second call succeeds from byte 0
    const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      callCount++;
      if (callCount === 1) {
        // Return 416 Range Not Satisfiable
        return new Response(null, { status: 416, statusText: 'Range Not Satisfiable' });
      }
      // Subsequent calls succeed (chunk restarted from byte 0)
      const data = new Uint8Array(1000);
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(data);
          controller.close();
        },
      });
      return new Response(stream, { status: 200, statusText: 'OK' });
    }) as unknown as typeof fetch;

    downloader = new ParallelDownloader(mockFetch);
    downloader.addEventListener(e => events.push(e));

    // Create a chunk plan where chunk 0 has some bytesDownloaded (simulating resume)
    const plan = createMockChunkPlan(1);
    plan.chunks[0].bytesDownloaded = 500; // Simulate partial download
    downloader.startDownload(plan, 1);

    await vi.runAllTimersAsync();

    // The chunk should have been restarted and eventually completed
    const chunks = downloader.getChunks('dl-1');
    expect(chunks[0].status).toBe('completed');
    expect(chunks[0].bytesDownloaded).toBe(1000); // Full download after restart

    // fetch should have been called at least twice (1 for 416, then restart)
    expect(mockFetch).toHaveBeenCalledTimes(2);

    // Verify: the second call should NOT have a Range header starting from 500
    const secondCall = (mockFetch as any).mock.calls[1];
    const headers = secondCall[1]?.headers as Record<string, string>;
    // After 416, bytesDownloaded is reset to 0, so Range should start from byteRangeStart (0)
    if (headers?.Range) {
      expect(headers.Range).toBe('bytes=0-999');
    }
  });
});
