/**
 * Retry Handler for the Parallel Video Downloader Extension.
 *
 * Implements retry logic for failed chunk downloads with configurable retry
 * attempts and delay between retries. After all retries are exhausted, the
 * chunk is marked as failed and remaining chunks continue downloading.
 *
 * Requirements: 3.3, 3.4
 */

import { DEFAULT_SETTINGS } from '@shared/constants';

/** Result of a retry attempt */
export interface RetryResult {
  success: boolean;
  attempts: number; // Total attempts (1 initial + retries)
  lastError?: string;
}

/**
 * Configuration for retry behavior.
 */
export interface RetryConfig {
  /** Maximum number of retries (not counting the initial attempt) */
  maxRetries: number;
  /** Delay between retry attempts in milliseconds */
  retryDelayMs: number;
  /** Network timeout in milliseconds (no data received triggers timeout) */
  networkTimeoutMs: number;
}

/** Default retry configuration from extension settings */
export const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxRetries: DEFAULT_SETTINGS.retryAttempts,
  retryDelayMs: DEFAULT_SETTINGS.retryDelayMs,
  networkTimeoutMs: DEFAULT_SETTINGS.networkTimeoutMs,
};

/**
 * Determines whether an error is retryable.
 *
 * Retryable errors include:
 * - Network timeouts (30s no data)
 * - Connection resets
 * - HTTP 5xx server errors
 * - HTTP 408 Request Timeout
 * - HTTP 429 Too Many Requests
 *
 * Non-retryable errors include:
 * - HTTP 4xx client errors (except 408, 429)
 * - AbortError (user-initiated cancel/pause)
 *
 * @param error - The error or HTTP status code to evaluate
 * @returns Whether the error should trigger a retry
 */
export function isRetryableError(error: unknown): boolean {
  if (error instanceof Error) {
    // Abort errors are not retryable (user-initiated)
    if (error.name === 'AbortError') {
      return false;
    }
    // Network errors (connection reset, timeout, etc.) are retryable
    if (
      error.message.includes('network') ||
      error.message.includes('timeout') ||
      error.message.includes('ECONNRESET') ||
      error.message.includes('ECONNREFUSED') ||
      error.message.includes('ETIMEDOUT') ||
      error.message.includes('fetch failed')
    ) {
      return true;
    }
    // HTTP errors encoded in error message
    const httpMatch = error.message.match(/HTTP (\d+)/);
    if (httpMatch) {
      const status = parseInt(httpMatch[1], 10);
      return isRetryableStatus(status);
    }
    // Default: treat unknown errors as retryable
    return true;
  }
  return true;
}

/**
 * Determines whether an HTTP status code is retryable.
 *
 * @param status - HTTP status code
 * @returns Whether the status code should trigger a retry
 */
export function isRetryableStatus(status: number): boolean {
  // 5xx server errors are retryable
  if (status >= 500) return true;
  // 408 Request Timeout is retryable
  if (status === 408) return true;
  // 429 Too Many Requests is retryable
  if (status === 429) return true;
  // All other 4xx are not retryable
  return false;
}

/**
 * Executes an async operation with retry logic.
 *
 * Attempts the operation once, then retries up to maxRetries times with
 * a fixed delay between attempts. Only retries on retryable errors.
 *
 * Property 6: Retry Exhaustion and Continuation
 * - Attempts exactly maxRetries + 1 total attempts (1 initial + maxRetries retries)
 * - Marks as failed after all retries exhausted
 * - Does not interrupt other operations
 *
 * @param operation - The async operation to retry
 * @param config - Retry configuration (defaults to extension settings)
 * @param sleepFn - Optional sleep function for testing
 * @returns RetryResult indicating success/failure and total attempts
 *
 * Validates: Requirements 3.3, 3.4
 */
export async function retryOperation<T>(
  operation: () => Promise<T>,
  config: RetryConfig = DEFAULT_RETRY_CONFIG,
  sleepFn: (ms: number) => Promise<void> = defaultSleep
): Promise<{ result?: T } & RetryResult> {
  let lastError: string | undefined;
  const totalAttempts = config.maxRetries + 1; // 1 initial + maxRetries

  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    try {
      const result = await operation();
      return { success: true, attempts: attempt, result };
    } catch (error: unknown) {
      lastError = error instanceof Error ? error.message : String(error);

      // Don't retry non-retryable errors
      if (!isRetryableError(error)) {
        return { success: false, attempts: attempt, lastError };
      }

      // Don't delay after the last attempt
      if (attempt < totalAttempts) {
        await sleepFn(config.retryDelayMs);
      }
    }
  }

  return { success: false, attempts: totalAttempts, lastError };
}

/**
 * Pure function that simulates retry exhaustion logic for property testing.
 *
 * Given a sequence of attempt outcomes, determines the final result:
 * - If any attempt succeeds, returns success with the attempt number
 * - If all attempts fail, returns failure with total attempts = maxRetries + 1
 *
 * Property 6: Retry Exhaustion and Continuation
 * Validates: Requirements 3.3, 3.4
 *
 * @param attemptOutcomes - Array of booleans where true = success, false = failure
 * @param maxRetries - Maximum number of retries (default 3)
 * @returns Object with success status, total attempts made, and whether chunk should continue
 */
export function simulateRetry(
  attemptOutcomes: boolean[],
  maxRetries: number = DEFAULT_SETTINGS.retryAttempts
): { success: boolean; totalAttempts: number; chunkFailed: boolean; remainingContinue: boolean } {
  const maxAttempts = maxRetries + 1; // 1 initial + retries
  let totalAttempts = 0;

  for (let i = 0; i < maxAttempts && i < attemptOutcomes.length; i++) {
    totalAttempts++;
    if (attemptOutcomes[i]) {
      return {
        success: true,
        totalAttempts,
        chunkFailed: false,
        remainingContinue: true,
      };
    }
  }

  // If attemptOutcomes is shorter than maxAttempts, fill remaining with failures
  if (totalAttempts < maxAttempts) {
    totalAttempts = maxAttempts;
  }

  return {
    success: false,
    totalAttempts: Math.min(totalAttempts, maxAttempts),
    chunkFailed: true,
    remainingContinue: true, // Remaining chunks always continue
  };
}

/**
 * Default sleep implementation using setTimeout.
 */
function defaultSleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
