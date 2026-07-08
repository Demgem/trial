/**
 * Bandwidth Monitor for the Parallel Video Downloader Extension.
 *
 * Implements adaptive concurrency control based on rolling throughput measurements.
 * Maintains a sliding 10-second window of byte measurements, calculates rolling
 * average throughput, and recommends concurrency adjustments when throughput
 * deviates significantly from the average.
 *
 * Requirements: 3.2, 3.5
 */

import {
  BANDWIDTH_WINDOW_SECONDS,
  MIN_CONCURRENCY,
  MAX_CONCURRENCY,
  DEFAULT_SETTINGS,
} from '@shared/constants';

/** A single byte measurement data point */
interface ByteMeasurement {
  bytes: number;
  timestamp: number; // milliseconds since epoch
}

/**
 * Pure function that adapts concurrency based on current vs rolling average throughput.
 *
 * - Decreases concurrency when currentThroughput < 50% of rollingAverageThroughput (min MIN_CONCURRENCY)
 * - Increases concurrency when currentThroughput > 150% of rollingAverageThroughput (max MAX_CONCURRENCY)
 * - Returns current concurrency unchanged when throughput is within normal range
 *
 * Property 7: Bandwidth Adaptation Bounds
 * Validates: Requirements 3.5
 *
 * @param currentThroughput - Current measured throughput in bytes/second
 * @param rollingAverageThroughput - Rolling 10-second average throughput in bytes/second
 * @param currentConcurrency - Current number of concurrent download slots
 * @returns Recommended concurrency level, always within [MIN_CONCURRENCY, MAX_CONCURRENCY]
 */
export function adaptConcurrency(
  currentThroughput: number,
  rollingAverageThroughput: number,
  currentConcurrency: number
): number {
  // If we have no rolling average data, keep current concurrency
  if (rollingAverageThroughput <= 0) {
    return clampConcurrency(currentConcurrency);
  }

  const ratio = currentThroughput / rollingAverageThroughput;

  let newConcurrency = currentConcurrency;

  if (ratio < 0.5) {
    // Throughput dropped below 50% of average — decrease concurrency
    newConcurrency = currentConcurrency - 1;
  } else if (ratio > 1.5) {
    // Throughput rose above 150% of average — increase concurrency
    newConcurrency = currentConcurrency + 1;
  }

  return clampConcurrency(newConcurrency);
}

/**
 * Clamp concurrency to the valid range [MIN_CONCURRENCY, MAX_CONCURRENCY].
 */
function clampConcurrency(value: number): number {
  return Math.max(MIN_CONCURRENCY, Math.min(MAX_CONCURRENCY, Math.floor(value)));
}

/**
 * Bandwidth Adaptor Interface as specified in the design document.
 */
export interface BandwidthAdaptorInterface {
  /** Record bytes received for throughput calculation */
  recordBytes(bytes: number, timestamp: number): void;

  /** Get recommended concurrency level */
  getRecommendedConcurrency(): number;

  /** Get current throughput (bytes/second based on recent measurements) */
  getCurrentThroughput(): number;
}

/**
 * BandwidthMonitor tracks byte transfer measurements over a rolling window
 * and recommends concurrency adjustments based on throughput changes.
 *
 * Algorithm:
 * 1. Maintains a rolling BANDWIDTH_WINDOW_SECONDS (10s) window of byte measurements
 * 2. Calculates rolling average throughput = total bytes in window / window duration
 * 3. When current throughput < 50% of rolling average → decrease concurrency
 * 4. When current throughput > 150% of rolling average → increase concurrency
 * 5. Concurrency always stays within [MIN_CONCURRENCY, MAX_CONCURRENCY]
 * 6. Default starting concurrency: DEFAULT_SETTINGS.defaultConcurrency (6)
 */
export class BandwidthMonitor implements BandwidthAdaptorInterface {
  private measurements: ByteMeasurement[] = [];
  private currentConcurrency: number;
  private windowMs: number;

  constructor(initialConcurrency?: number) {
    this.currentConcurrency = initialConcurrency ?? DEFAULT_SETTINGS.defaultConcurrency;
    this.windowMs = BANDWIDTH_WINDOW_SECONDS * 1000;
  }

  /**
   * Record bytes received at a given timestamp.
   * Prunes old measurements outside the rolling window.
   *
   * @param bytes - Number of bytes received
   * @param timestamp - Timestamp in milliseconds when bytes were received
   */
  recordBytes(bytes: number, timestamp: number): void {
    this.measurements.push({ bytes, timestamp });
    this.pruneOldMeasurements(timestamp);

    // Adapt concurrency based on current state
    const rollingAverage = this.getRollingAverageThroughput(timestamp);
    const currentThroughput = this.calculateCurrentThroughput(timestamp);

    this.currentConcurrency = adaptConcurrency(
      currentThroughput,
      rollingAverage,
      this.currentConcurrency
    );
  }

  /**
   * Get the recommended concurrency level based on the most recent bandwidth analysis.
   *
   * @returns Concurrency level within [MIN_CONCURRENCY, MAX_CONCURRENCY]
   */
  getRecommendedConcurrency(): number {
    return this.currentConcurrency;
  }

  /**
   * Get current throughput calculated from the most recent portion of the rolling window.
   * Uses the last 2 seconds of measurements as "current" throughput estimate.
   *
   * @returns Current throughput in bytes per second
   */
  getCurrentThroughput(): number {
    if (this.measurements.length === 0) {
      return 0;
    }
    const latestTimestamp = this.measurements[this.measurements.length - 1].timestamp;
    return this.calculateCurrentThroughput(latestTimestamp);
  }

  /**
   * Calculate the rolling average throughput over the full window.
   * Rolling average = total bytes in window / window duration in seconds.
   *
   * @param now - Current timestamp in milliseconds
   * @returns Rolling average throughput in bytes per second
   */
  private getRollingAverageThroughput(now: number): number {
    const windowStart = now - this.windowMs;
    const windowMeasurements = this.measurements.filter(m => m.timestamp > windowStart);

    if (windowMeasurements.length === 0) {
      return 0;
    }

    const totalBytes = windowMeasurements.reduce((sum, m) => sum + m.bytes, 0);

    // Calculate actual duration covered by measurements in the window
    const earliestInWindow = windowMeasurements[0].timestamp;
    const durationMs = now - earliestInWindow;

    if (durationMs <= 0) {
      return 0;
    }

    return totalBytes / (durationMs / 1000);
  }

  /**
   * Calculate current throughput from the most recent 2-second sub-window.
   * This provides a more responsive signal of current bandwidth conditions.
   *
   * @param now - Current timestamp in milliseconds
   * @returns Current throughput in bytes per second
   */
  private calculateCurrentThroughput(now: number): number {
    // Use a shorter sub-window (2 seconds) to detect rapid changes
    const subWindowMs = 2000;
    const subWindowStart = now - subWindowMs;
    const recentMeasurements = this.measurements.filter(m => m.timestamp > subWindowStart);

    if (recentMeasurements.length === 0) {
      return 0;
    }

    const totalBytes = recentMeasurements.reduce((sum, m) => sum + m.bytes, 0);

    const earliestRecent = recentMeasurements[0].timestamp;
    const durationMs = now - earliestRecent;

    if (durationMs <= 0) {
      // All measurements at same timestamp — return bytes/1s as fallback
      return totalBytes;
    }

    return totalBytes / (durationMs / 1000);
  }

  /**
   * Remove measurements that are older than the rolling window.
   *
   * @param now - Current timestamp in milliseconds
   */
  private pruneOldMeasurements(now: number): void {
    const cutoff = now - this.windowMs;
    this.measurements = this.measurements.filter(m => m.timestamp > cutoff);
  }
}
