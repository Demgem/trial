/**
 * Unit tests for the Retry Handler module.
 *
 * Tests retry logic, retryable error detection, and retry exhaustion behavior.
 *
 * Requirements: 3.3, 3.4
 */

import { describe, it, expect, vi } from 'vitest';
import {
  retryOperation,
  isRetryableError,
  isRetryableStatus,
  simulateRetry,
  DEFAULT_RETRY_CONFIG,
} from './retry-handler';

describe('isRetryableStatus', () => {
  it('should consider 5xx errors retryable', () => {
    expect(isRetryableStatus(500)).toBe(true);
    expect(isRetryableStatus(502)).toBe(true);
    expect(isRetryableStatus(503)).toBe(true);
    expect(isRetryableStatus(504)).toBe(true);
  });

  it('should consider 408 and 429 retryable', () => {
    expect(isRetryableStatus(408)).toBe(true);
    expect(isRetryableStatus(429)).toBe(true);
  });

  it('should not consider 4xx (except 408, 429) retryable', () => {
    expect(isRetryableStatus(400)).toBe(false);
    expect(isRetryableStatus(401)).toBe(false);
    expect(isRetryableStatus(403)).toBe(false);
    expect(isRetryableStatus(404)).toBe(false);
    expect(isRetryableStatus(416)).toBe(false);
  });

  it('should not consider 2xx or 3xx retryable', () => {
    expect(isRetryableStatus(200)).toBe(false);
    expect(isRetryableStatus(301)).toBe(false);
  });
});

describe('isRetryableError', () => {
  it('should not retry AbortError', () => {
    const error = new DOMException('Aborted', 'AbortError');
    expect(isRetryableError(error)).toBe(false);
  });

  it('should retry network-related errors', () => {
    expect(isRetryableError(new Error('network error'))).toBe(true);
    expect(isRetryableError(new Error('timeout exceeded'))).toBe(true);
    expect(isRetryableError(new Error('ECONNRESET'))).toBe(true);
    expect(isRetryableError(new Error('fetch failed'))).toBe(true);
  });

  it('should retry HTTP 5xx errors encoded in message', () => {
    expect(isRetryableError(new Error('HTTP 500: Internal Server Error'))).toBe(true);
    expect(isRetryableError(new Error('HTTP 503: Service Unavailable'))).toBe(true);
  });

  it('should not retry HTTP 4xx errors encoded in message', () => {
    expect(isRetryableError(new Error('HTTP 404: Not Found'))).toBe(false);
    expect(isRetryableError(new Error('HTTP 403: Forbidden'))).toBe(false);
  });

  it('should retry unknown errors as a safe default', () => {
    expect(isRetryableError(new Error('something unexpected'))).toBe(true);
    expect(isRetryableError('string error')).toBe(true);
  });
});

describe('retryOperation', () => {
  const instantSleep = async (_ms: number) => {};

  it('should succeed on first attempt without retry', async () => {
    const operation = vi.fn().mockResolvedValue('success');
    const result = await retryOperation(operation, DEFAULT_RETRY_CONFIG, instantSleep);

    expect(result.success).toBe(true);
    expect(result.attempts).toBe(1);
    expect(result.result).toBe('success');
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('should retry and succeed on second attempt', async () => {
    const operation = vi.fn()
      .mockRejectedValueOnce(new Error('HTTP 500: Server Error'))
      .mockResolvedValue('success');

    const result = await retryOperation(operation, DEFAULT_RETRY_CONFIG, instantSleep);

    expect(result.success).toBe(true);
    expect(result.attempts).toBe(2);
    expect(result.result).toBe('success');
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it('should retry and succeed on third attempt', async () => {
    const operation = vi.fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValue('success');

    const result = await retryOperation(operation, DEFAULT_RETRY_CONFIG, instantSleep);

    expect(result.success).toBe(true);
    expect(result.attempts).toBe(3);
    expect(operation).toHaveBeenCalledTimes(3);
  });

  it('should fail after exhausting all retries (4 total attempts)', async () => {
    const operation = vi.fn().mockRejectedValue(new Error('HTTP 500: Server Error'));

    const result = await retryOperation(operation, DEFAULT_RETRY_CONFIG, instantSleep);

    expect(result.success).toBe(false);
    expect(result.attempts).toBe(4); // 1 initial + 3 retries
    expect(result.lastError).toContain('500');
    expect(operation).toHaveBeenCalledTimes(4);
  });

  it('should not retry non-retryable errors', async () => {
    const operation = vi.fn().mockRejectedValue(
      new DOMException('Aborted', 'AbortError')
    );

    const result = await retryOperation(operation, DEFAULT_RETRY_CONFIG, instantSleep);

    expect(result.success).toBe(false);
    expect(result.attempts).toBe(1); // Only 1 attempt, no retry
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('should call sleep between retries with configured delay', async () => {
    const sleepFn = vi.fn(async (_ms: number) => {});
    const operation = vi.fn().mockRejectedValue(new Error('timeout'));

    await retryOperation(operation, DEFAULT_RETRY_CONFIG, sleepFn);

    // 3 retries = 3 sleeps (not after last attempt)
    expect(sleepFn).toHaveBeenCalledTimes(3);
    expect(sleepFn).toHaveBeenCalledWith(DEFAULT_RETRY_CONFIG.retryDelayMs);
  });

  it('should respect custom retry config', async () => {
    const operation = vi.fn().mockRejectedValue(new Error('fail'));
    const config = { maxRetries: 5, retryDelayMs: 100, networkTimeoutMs: 5000 };

    const result = await retryOperation(operation, config, instantSleep);

    expect(result.success).toBe(false);
    expect(result.attempts).toBe(6); // 1 initial + 5 retries
    expect(operation).toHaveBeenCalledTimes(6);
  });
});

describe('simulateRetry', () => {
  it('should succeed on first attempt when first outcome is true', () => {
    const result = simulateRetry([true, false, false, false]);
    expect(result.success).toBe(true);
    expect(result.totalAttempts).toBe(1);
    expect(result.chunkFailed).toBe(false);
    expect(result.remainingContinue).toBe(true);
  });

  it('should succeed on second attempt when second outcome is true', () => {
    const result = simulateRetry([false, true, false, false]);
    expect(result.success).toBe(true);
    expect(result.totalAttempts).toBe(2);
    expect(result.chunkFailed).toBe(false);
  });

  it('should fail after exactly 4 attempts (1 initial + 3 retries) with default config', () => {
    const result = simulateRetry([false, false, false, false]);
    expect(result.success).toBe(false);
    expect(result.totalAttempts).toBe(4);
    expect(result.chunkFailed).toBe(true);
    expect(result.remainingContinue).toBe(true); // Other chunks keep going
  });

  it('should not attempt more than maxRetries + 1 even if more outcomes available', () => {
    const result = simulateRetry([false, false, false, false, true], 3);
    expect(result.success).toBe(false);
    expect(result.totalAttempts).toBe(4); // Stops at 4
    expect(result.chunkFailed).toBe(true);
  });

  it('should always indicate remaining chunks continue regardless of outcome', () => {
    expect(simulateRetry([true]).remainingContinue).toBe(true);
    expect(simulateRetry([false, false, false, false]).remainingContinue).toBe(true);
  });
});
