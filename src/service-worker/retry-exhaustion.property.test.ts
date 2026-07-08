/**
 * Property-Based Test: Retry Exhaustion and Continuation (Property 6)
 *
 * For any chunk download that fails on every attempt, the Parallel Downloader SHALL
 * attempt exactly 3 retries (4 total attempts), then mark the chunk as failed, and
 * continue downloading all remaining non-failed chunks without interruption.
 *
 * **Validates: Requirements 3.3, 3.4**
 *
 * Feature: parallel-video-downloader-extension, Property 6: Retry Exhaustion and Continuation
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { simulateRetry, retryOperation, RetryConfig } from './retry-handler';
import { DEFAULT_SETTINGS } from '@shared/constants';

describe('Property 6: Retry Exhaustion and Continuation', () => {
  const instantSleep = async (_ms: number) => {};

  it('should attempt exactly maxRetries + 1 total attempts when all fail', () => {
    fc.assert(
      fc.property(
        // Generate maxRetries from 1 to 10
        fc.integer({ min: 1, max: 10 }),
        (maxRetries) => {
          // All attempts fail
          const outcomes = Array(maxRetries + 10).fill(false);
          const result = simulateRetry(outcomes, maxRetries);

          expect(result.success).toBe(false);
          expect(result.totalAttempts).toBe(maxRetries + 1);
          expect(result.chunkFailed).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should succeed when any attempt within maxRetries+1 succeeds', () => {
    fc.assert(
      fc.property(
        // Generate maxRetries from 1 to 10
        fc.integer({ min: 1, max: 10 }),
        // Generate which attempt succeeds (0-indexed)
        fc.integer({ min: 0, max: 10 }),
        (maxRetries, successAt) => {
          // Constrain successAt to be within possible attempts
          const effectiveSuccessAt = successAt % (maxRetries + 1);
          const outcomes = Array(maxRetries + 1).fill(false);
          outcomes[effectiveSuccessAt] = true;

          const result = simulateRetry(outcomes, maxRetries);

          expect(result.success).toBe(true);
          expect(result.totalAttempts).toBe(effectiveSuccessAt + 1);
          expect(result.chunkFailed).toBe(false);
        }
      ),
      { numRuns: 200 }
    );
  });

  it('should always indicate remaining chunks continue (regardless of success/failure)', () => {
    fc.assert(
      fc.property(
        // Random outcomes
        fc.array(fc.boolean(), { minLength: 1, maxLength: 15 }),
        fc.integer({ min: 1, max: 10 }),
        (outcomes, maxRetries) => {
          const result = simulateRetry(outcomes, maxRetries);
          // Remaining chunks should ALWAYS continue
          expect(result.remainingContinue).toBe(true);
        }
      ),
      { numRuns: 200 }
    );
  });

  it('should never attempt more than maxRetries + 1 attempts', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 1, maxLength: 20 }),
        fc.integer({ min: 1, max: 10 }),
        (outcomes, maxRetries) => {
          const result = simulateRetry(outcomes, maxRetries);
          expect(result.totalAttempts).toBeLessThanOrEqual(maxRetries + 1);
        }
      ),
      { numRuns: 200 }
    );
  });

  it('should stop retrying early when successful', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 0, max: 9 }),
        (maxRetries, successAttempt) => {
          const effectiveSuccess = Math.min(successAttempt, maxRetries);
          const outcomes = Array(maxRetries + 1).fill(false);
          outcomes[effectiveSuccess] = true;

          const result = simulateRetry(outcomes, maxRetries);

          expect(result.success).toBe(true);
          // Should stop at the success attempt, not continue further
          expect(result.totalAttempts).toBe(effectiveSuccess + 1);
          expect(result.totalAttempts).toBeLessThanOrEqual(maxRetries + 1);
        }
      ),
      { numRuns: 200 }
    );
  });

  it('should mark chunk as failed only when all attempts exhausted', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 1, maxLength: 20 }),
        fc.integer({ min: 1, max: 10 }),
        (outcomes, maxRetries) => {
          const result = simulateRetry(outcomes, maxRetries);

          if (result.success) {
            expect(result.chunkFailed).toBe(false);
          } else {
            expect(result.chunkFailed).toBe(true);
            expect(result.totalAttempts).toBe(maxRetries + 1);
          }
        }
      ),
      { numRuns: 200 }
    );
  });

  it('should match retryOperation behavior with default config (3 retries = 4 total)', async () => {
    // Test with the actual retryOperation function
    fc.assert(
      await fc.asyncProperty(
        // Generate how many failures before success (0 = immediate success, >=4 = all fail)
        fc.integer({ min: 0, max: 6 }),
        async (failCount) => {
          let callCount = 0;
          const operation = async () => {
            callCount++;
            if (callCount <= failCount) {
              throw new Error('HTTP 500: Server Error');
            }
            return 'success';
          };

          const config: RetryConfig = {
            maxRetries: DEFAULT_SETTINGS.retryAttempts, // 3
            retryDelayMs: 0,
            networkTimeoutMs: 30000,
          };

          const result = await retryOperation(operation, config, instantSleep);

          if (failCount < 4) {
            // Should succeed after failCount+1 attempts
            expect(result.success).toBe(true);
            expect(result.attempts).toBe(failCount + 1);
          } else {
            // Should fail after 4 attempts (1 initial + 3 retries)
            expect(result.success).toBe(false);
            expect(result.attempts).toBe(4);
          }
        }
      ),
      { numRuns: 50 }
    );
  });
});
