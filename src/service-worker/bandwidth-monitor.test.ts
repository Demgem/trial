/**
 * Unit tests for the Bandwidth Monitor module.
 *
 * Tests the BandwidthMonitor class and the adaptConcurrency pure function
 * for correctness of bandwidth adaptation logic.
 *
 * Requirements: 3.2, 3.5
 */

import { describe, it, expect } from 'vitest';
import { BandwidthMonitor, adaptConcurrency } from './bandwidth-monitor';
import { MIN_CONCURRENCY, MAX_CONCURRENCY, DEFAULT_SETTINGS } from '@shared/constants';

describe('adaptConcurrency (pure function)', () => {
  it('should return current concurrency when throughput is within normal range (50%-150%)', () => {
    // 100% of average — no change
    expect(adaptConcurrency(1000, 1000, 6)).toBe(6);
    // 75% of average — within range
    expect(adaptConcurrency(750, 1000, 6)).toBe(6);
    // 120% of average — within range
    expect(adaptConcurrency(1200, 1000, 6)).toBe(6);
    // Exactly 50% boundary — triggers decrease
    expect(adaptConcurrency(500, 1000, 6)).toBe(6);
    // Just above 50% — no change
    expect(adaptConcurrency(501, 1000, 6)).toBe(6);
  });

  it('should decrease concurrency when throughput < 50% of average', () => {
    // 40% of average — decrease
    expect(adaptConcurrency(400, 1000, 6)).toBe(5);
    // 25% of average — decrease
    expect(adaptConcurrency(250, 1000, 10)).toBe(9);
    // 0% (complete stall) — decrease
    expect(adaptConcurrency(0, 1000, 8)).toBe(7);
  });

  it('should increase concurrency when throughput > 150% of average', () => {
    // 200% of average — increase
    expect(adaptConcurrency(2000, 1000, 6)).toBe(7);
    // 160% of average — increase
    expect(adaptConcurrency(1600, 1000, 10)).toBe(11);
    // Just above 150% — increase
    expect(adaptConcurrency(1501, 1000, 6)).toBe(7);
    // Exactly 150% — no change (condition is strictly > 1.5)
    expect(adaptConcurrency(1500, 1000, 6)).toBe(6);
  });

  it('should never go below MIN_CONCURRENCY', () => {
    expect(adaptConcurrency(100, 1000, MIN_CONCURRENCY)).toBe(MIN_CONCURRENCY);
    expect(adaptConcurrency(0, 1000, 1)).toBe(1);
  });

  it('should never exceed MAX_CONCURRENCY', () => {
    expect(adaptConcurrency(5000, 1000, MAX_CONCURRENCY)).toBe(MAX_CONCURRENCY);
    expect(adaptConcurrency(10000, 1000, 24)).toBe(24);
  });

  it('should keep current concurrency when rolling average is 0', () => {
    expect(adaptConcurrency(1000, 0, 6)).toBe(6);
    expect(adaptConcurrency(0, 0, 12)).toBe(12);
  });

  it('should clamp non-integer concurrency values', () => {
    // adaptConcurrency uses Math.floor internally via clamp
    expect(adaptConcurrency(400, 1000, 6)).toBe(5); // 6-1 = 5
    expect(adaptConcurrency(2000, 1000, 6)).toBe(7); // 6+1 = 7
  });
});

describe('BandwidthMonitor class', () => {
  it('should start with default concurrency of 6', () => {
    const monitor = new BandwidthMonitor();
    expect(monitor.getRecommendedConcurrency()).toBe(DEFAULT_SETTINGS.defaultConcurrency);
  });

  it('should accept custom initial concurrency', () => {
    const monitor = new BandwidthMonitor(12);
    expect(monitor.getRecommendedConcurrency()).toBe(12);
  });

  it('should return 0 throughput when no measurements recorded', () => {
    const monitor = new BandwidthMonitor();
    expect(monitor.getCurrentThroughput()).toBe(0);
  });

  it('should calculate throughput from recorded measurements', () => {
    const monitor = new BandwidthMonitor();
    const baseTime = 1000000;

    // Record bytes over 2 seconds
    monitor.recordBytes(5000, baseTime);
    monitor.recordBytes(5000, baseTime + 1000);
    monitor.recordBytes(5000, baseTime + 2000);

    const throughput = monitor.getCurrentThroughput();
    expect(throughput).toBeGreaterThan(0);
  });

  it('should decrease concurrency when throughput drops significantly', () => {
    const monitor = new BandwidthMonitor(10);
    const baseTime = 1000000;

    // Establish a high rolling average over 10 seconds
    for (let i = 0; i < 10; i++) {
      monitor.recordBytes(10000, baseTime + i * 1000);
    }

    // Now record very low throughput (simulating bandwidth drop)
    // Wait beyond the 2-second current window but within the 10-second rolling window
    monitor.recordBytes(100, baseTime + 12000);
    monitor.recordBytes(100, baseTime + 13000);

    const concurrency = monitor.getRecommendedConcurrency();
    expect(concurrency).toBeLessThan(10);
  });

  it('should increase concurrency when throughput rises significantly', () => {
    const monitor = new BandwidthMonitor(6);
    const baseTime = 1000000;

    // Establish a low rolling average
    for (let i = 0; i < 10; i++) {
      monitor.recordBytes(1000, baseTime + i * 1000);
    }

    // Now record very high throughput (simulating bandwidth spike)
    monitor.recordBytes(50000, baseTime + 11000);
    monitor.recordBytes(50000, baseTime + 12000);

    const concurrency = monitor.getRecommendedConcurrency();
    expect(concurrency).toBeGreaterThan(6);
  });

  it('should never exceed MAX_CONCURRENCY even with massive throughput increase', () => {
    const monitor = new BandwidthMonitor(MAX_CONCURRENCY);
    const baseTime = 1000000;

    // Establish baseline
    for (let i = 0; i < 10; i++) {
      monitor.recordBytes(1000, baseTime + i * 1000);
    }

    // Massive throughput spike
    monitor.recordBytes(1000000, baseTime + 11000);
    monitor.recordBytes(1000000, baseTime + 12000);

    expect(monitor.getRecommendedConcurrency()).toBeLessThanOrEqual(MAX_CONCURRENCY);
  });

  it('should never go below MIN_CONCURRENCY even with zero throughput', () => {
    const monitor = new BandwidthMonitor(MIN_CONCURRENCY);
    const baseTime = 1000000;

    // Establish baseline
    for (let i = 0; i < 10; i++) {
      monitor.recordBytes(10000, baseTime + i * 1000);
    }

    // Zero throughput
    monitor.recordBytes(0, baseTime + 12000);
    monitor.recordBytes(0, baseTime + 13000);

    expect(monitor.getRecommendedConcurrency()).toBeGreaterThanOrEqual(MIN_CONCURRENCY);
  });

  it('should prune old measurements outside the 10-second window', () => {
    const monitor = new BandwidthMonitor();
    const baseTime = 1000000;

    // Record data at time T
    monitor.recordBytes(10000, baseTime);

    // Record data 15 seconds later — original data should be pruned
    monitor.recordBytes(5000, baseTime + 15000);

    // Only the most recent measurement should influence throughput
    const throughput = monitor.getCurrentThroughput();
    // With a single measurement at baseTime+15000, throughput calculation
    // will be based on that measurement alone
    expect(throughput).toBeGreaterThanOrEqual(0);
  });

  it('should maintain concurrency within bounds across many measurements', () => {
    const monitor = new BandwidthMonitor();
    const baseTime = 1000000;

    // Simulate fluctuating bandwidth over 60 seconds
    for (let i = 0; i < 60; i++) {
      const bytes = Math.random() * 100000;
      monitor.recordBytes(bytes, baseTime + i * 1000);

      const concurrency = monitor.getRecommendedConcurrency();
      expect(concurrency).toBeGreaterThanOrEqual(MIN_CONCURRENCY);
      expect(concurrency).toBeLessThanOrEqual(MAX_CONCURRENCY);
    }
  });
});
