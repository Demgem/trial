/**
 * Property-Based Test: Bandwidth Adaptation Bounds (Property 7)
 *
 * For any sequence of throughput measurements, the adapted concurrency level SHALL
 * always remain within [1, 24], and SHALL decrease when measured throughput drops
 * below 50% of the 10-second rolling average, and increase when throughput rises
 * above 150% of the rolling average.
 *
 * **Validates: Requirements 3.5**
 *
 * Feature: parallel-video-downloader-extension, Property 7: Bandwidth Adaptation Bounds
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { adaptConcurrency, BandwidthMonitor } from './bandwidth-monitor';
import { MIN_CONCURRENCY, MAX_CONCURRENCY } from '@shared/constants';

describe('Property 7: Bandwidth Adaptation Bounds', () => {
  describe('adaptConcurrency pure function', () => {
    it('should always return concurrency within [MIN_CONCURRENCY, MAX_CONCURRENCY]', () => {
      fc.assert(
        fc.property(
          // currentThroughput: any non-negative number
          fc.float({ min: 0, max: 1_000_000_000, noNaN: true }),
          // rollingAverageThroughput: any non-negative number
          fc.float({ min: 0, max: 1_000_000_000, noNaN: true }),
          // currentConcurrency: any integer (even outside bounds to test clamping)
          fc.integer({ min: -10, max: 100 }),
          (currentThroughput, rollingAverage, currentConcurrency) => {
            const result = adaptConcurrency(currentThroughput, rollingAverage, currentConcurrency);
            expect(result).toBeGreaterThanOrEqual(MIN_CONCURRENCY);
            expect(result).toBeLessThanOrEqual(MAX_CONCURRENCY);
          }
        ),
        { numRuns: 500 }
      );
    });

    it('should decrease concurrency when throughput < 50% of average', () => {
      fc.assert(
        fc.property(
          // rollingAverage > 0
          fc.float({ min: 1, max: 1_000_000, noNaN: true }),
          // currentConcurrency within valid bounds (above MIN so decrease is visible)
          fc.integer({ min: MIN_CONCURRENCY + 1, max: MAX_CONCURRENCY }),
          // ratio below 50% (between 0 and 0.49)
          fc.float({ min: 0, max: 0.49, noNaN: true }),
          (rollingAverage, currentConcurrency, ratio) => {
            const currentThroughput = rollingAverage * ratio;
            const result = adaptConcurrency(currentThroughput, rollingAverage, currentConcurrency);
            // Should decrease (or stay at MIN if already at MIN)
            expect(result).toBeLessThanOrEqual(currentConcurrency);
            expect(result).toBe(Math.max(MIN_CONCURRENCY, currentConcurrency - 1));
          }
        ),
        { numRuns: 300 }
      );
    });

    it('should increase concurrency when throughput > 150% of average', () => {
      fc.assert(
        fc.property(
          // rollingAverage > 0
          fc.float({ min: 1, max: 1_000_000, noNaN: true }),
          // currentConcurrency within valid bounds (below MAX so increase is visible)
          fc.integer({ min: MIN_CONCURRENCY, max: MAX_CONCURRENCY - 1 }),
          // ratio above 150% (between 1.51 and 10)
          fc.float({ min: 1.51, max: 10, noNaN: true }),
          (rollingAverage, currentConcurrency, ratio) => {
            const currentThroughput = rollingAverage * ratio;
            const result = adaptConcurrency(currentThroughput, rollingAverage, currentConcurrency);
            // Should increase (or stay at MAX if already at MAX)
            expect(result).toBeGreaterThanOrEqual(currentConcurrency);
            expect(result).toBe(Math.min(MAX_CONCURRENCY, currentConcurrency + 1));
          }
        ),
        { numRuns: 300 }
      );
    });

    it('should not change concurrency when throughput is between 50%-150% of average', () => {
      fc.assert(
        fc.property(
          // rollingAverage > 0
          fc.float({ min: 1, max: 1_000_000, noNaN: true }),
          // currentConcurrency within valid bounds
          fc.integer({ min: MIN_CONCURRENCY, max: MAX_CONCURRENCY }),
          // ratio between 50% and 150% (inclusive)
          fc.float({ min: 0.5, max: 1.5, noNaN: true }),
          (rollingAverage, currentConcurrency, ratio) => {
            const currentThroughput = rollingAverage * ratio;
            const result = adaptConcurrency(currentThroughput, rollingAverage, currentConcurrency);
            // Should stay the same (clamped to valid range)
            expect(result).toBe(Math.max(MIN_CONCURRENCY, Math.min(MAX_CONCURRENCY, currentConcurrency)));
          }
        ),
        { numRuns: 300 }
      );
    });

    it('should keep concurrency unchanged when rolling average is 0', () => {
      fc.assert(
        fc.property(
          fc.float({ min: 0, max: 1_000_000, noNaN: true }),
          fc.integer({ min: MIN_CONCURRENCY, max: MAX_CONCURRENCY }),
          (currentThroughput, currentConcurrency) => {
            const result = adaptConcurrency(currentThroughput, 0, currentConcurrency);
            expect(result).toBe(currentConcurrency);
          }
        ),
        { numRuns: 100 }
      );
    });
  });

  describe('BandwidthMonitor class integration', () => {
    it('should always maintain concurrency within bounds across random measurement sequences', () => {
      fc.assert(
        fc.property(
          // Generate a sequence of (bytes, timeDelta) pairs
          fc.array(
            fc.tuple(
              fc.integer({ min: 0, max: 10_000_000 }), // bytes
              fc.integer({ min: 100, max: 5000 })       // time delta in ms
            ),
            { minLength: 5, maxLength: 100 }
          ),
          // Initial concurrency
          fc.integer({ min: MIN_CONCURRENCY, max: MAX_CONCURRENCY }),
          (measurements, initialConcurrency) => {
            const monitor = new BandwidthMonitor(initialConcurrency);
            let currentTime = 1_000_000;

            for (const [bytes, timeDelta] of measurements) {
              currentTime += timeDelta;
              monitor.recordBytes(bytes, currentTime);

              const concurrency = monitor.getRecommendedConcurrency();
              expect(concurrency).toBeGreaterThanOrEqual(MIN_CONCURRENCY);
              expect(concurrency).toBeLessThanOrEqual(MAX_CONCURRENCY);
              expect(Number.isInteger(concurrency)).toBe(true);
            }
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should return non-negative throughput for any measurement sequence', () => {
      fc.assert(
        fc.property(
          fc.array(
            fc.tuple(
              fc.integer({ min: 0, max: 10_000_000 }),
              fc.integer({ min: 100, max: 3000 })
            ),
            { minLength: 1, maxLength: 50 }
          ),
          (measurements) => {
            const monitor = new BandwidthMonitor();
            let currentTime = 1_000_000;

            for (const [bytes, timeDelta] of measurements) {
              currentTime += timeDelta;
              monitor.recordBytes(bytes, currentTime);
            }

            const throughput = monitor.getCurrentThroughput();
            expect(throughput).toBeGreaterThanOrEqual(0);
            expect(Number.isFinite(throughput)).toBe(true);
          }
        ),
        { numRuns: 100 }
      );
    });

    it('should decrease concurrency when sudden throughput drop occurs', () => {
      fc.assert(
        fc.property(
          // Steady-state bytes per second (high throughput)
          fc.integer({ min: 50_000, max: 10_000_000 }),
          // Drop factor (how much throughput drops, between 0.0 and 0.4 of original)
          fc.float({ min: 0, max: 0.3, noNaN: true }),
          (steadyBytes, dropFactor) => {
            const monitor = new BandwidthMonitor(12);
            const baseTime = 1_000_000;

            // Establish steady-state over 10 seconds
            for (let i = 0; i < 10; i++) {
              monitor.recordBytes(steadyBytes, baseTime + i * 1000);
            }

            const concurrencyBefore = monitor.getRecommendedConcurrency();

            // Apply throughput drop (very low bytes)
            const droppedBytes = Math.floor(steadyBytes * dropFactor);
            for (let i = 0; i < 3; i++) {
              monitor.recordBytes(droppedBytes, baseTime + 11000 + i * 1000);
            }

            const concurrencyAfter = monitor.getRecommendedConcurrency();

            // Concurrency should have decreased (or stayed at MIN)
            expect(concurrencyAfter).toBeLessThanOrEqual(concurrencyBefore);
            expect(concurrencyAfter).toBeGreaterThanOrEqual(MIN_CONCURRENCY);
          }
        ),
        { numRuns: 50 }
      );
    });
  });
});
