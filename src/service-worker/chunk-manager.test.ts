/**
 * Unit tests for the Chunk Manager (CBR and VBR chunk plan creation).
 *
 * Tests cover:
 * - Correct chunk count calculation (ceil(duration / 30))
 * - Sequential zero-based index assignment
 * - Videos shorter than 30 seconds (single chunk)
 * - Final chunk with remaining duration (1-29 seconds)
 * - Byte range calculation from bitrate
 * - Error handling for missing/invalid metadata
 * - VBR keyframe-aligned chunk boundary selection
 *
 * Requirements: 2.1, 2.2, 2.3, 2.5, 2.6, 2.7, 2.8
 */

import { describe, it, expect } from 'vitest';
import {
  createChunkPlanCBR,
  calculateCBRByteRanges,
  selectVBRBoundaries,
  createChunkPlanVBR,
  KeyframeInfo,
  groupSegmentsIntoChunks,
  createChunkPlanHLS,
  createChunkPlanDASH,
  StreamSegment,
} from './chunk-manager';
import { ExtensionError } from '@shared/errors';

describe('calculateCBRByteRanges', () => {
  it('should create a single range for duration < 30 seconds', () => {
    // 20 seconds at 1 Mbps (1,000,000 bps)
    const ranges = calculateCBRByteRanges(20, 1_000_000);

    expect(ranges).toHaveLength(1);
    expect(ranges[0].startTime).toBe(0);
    expect(ranges[0].endTime).toBe(20);
    expect(ranges[0].start).toBe(0);
    // 20 * (1,000,000 / 8) - 1 = 2,499,999
    expect(ranges[0].end).toBe(2_499_999);
  });

  it('should create exactly 2 chunks for 60 seconds', () => {
    const ranges = calculateCBRByteRanges(60, 8_000_000); // 8 Mbps

    expect(ranges).toHaveLength(2);

    // First chunk: 0-30s
    expect(ranges[0].startTime).toBe(0);
    expect(ranges[0].endTime).toBe(30);
    expect(ranges[0].start).toBe(0);
    // 30 * (8,000,000 / 8) - 1 = 29,999,999
    expect(ranges[0].end).toBe(29_999_999);

    // Second chunk: 30-60s
    expect(ranges[1].startTime).toBe(30);
    expect(ranges[1].endTime).toBe(60);
    expect(ranges[1].start).toBe(30_000_000);
    expect(ranges[1].end).toBe(59_999_999);
  });

  it('should handle final chunk with remaining duration', () => {
    // 45 seconds → 2 chunks: 30s + 15s
    const ranges = calculateCBRByteRanges(45, 800_000); // 800 kbps

    expect(ranges).toHaveLength(2);

    // First chunk: full 30s
    expect(ranges[0].startTime).toBe(0);
    expect(ranges[0].endTime).toBe(30);

    // Second chunk: remaining 15s
    expect(ranges[1].startTime).toBe(30);
    expect(ranges[1].endTime).toBe(45);
  });

  it('should create exactly 1 chunk for duration exactly 30 seconds', () => {
    const ranges = calculateCBRByteRanges(30, 5_000_000);

    expect(ranges).toHaveLength(1);
    expect(ranges[0].startTime).toBe(0);
    expect(ranges[0].endTime).toBe(30);
  });

  it('should throw error for missing duration', () => {
    expect(() => calculateCBRByteRanges(0, 1_000_000)).toThrow();
    
    try {
      calculateCBRByteRanges(0, 1_000_000);
    } catch (e) {
      const error = e as ExtensionError;
      expect(error.code).toBe('MISSING_METADATA');
      expect(error.message).toContain('duration');
      expect(error.component).toBe('chunker');
      expect(error.recoverable).toBe(false);
    }
  });

  it('should throw error for missing bitrate', () => {
    expect(() => calculateCBRByteRanges(60, 0)).toThrow();
    
    try {
      calculateCBRByteRanges(60, 0);
    } catch (e) {
      const error = e as ExtensionError;
      expect(error.code).toBe('MISSING_METADATA');
      expect(error.message).toContain('bitrate');
      expect(error.component).toBe('chunker');
      expect(error.recoverable).toBe(false);
    }
  });

  it('should throw error for negative duration', () => {
    expect(() => calculateCBRByteRanges(-10, 1_000_000)).toThrow();
  });

  it('should throw error for negative bitrate', () => {
    expect(() => calculateCBRByteRanges(60, -5_000_000)).toThrow();
  });

  it('should throw error for NaN duration', () => {
    expect(() => calculateCBRByteRanges(NaN, 1_000_000)).toThrow();
  });

  it('should throw error for Infinity bitrate', () => {
    expect(() => calculateCBRByteRanges(60, Infinity)).toThrow();
  });

  it('should produce contiguous byte ranges with no gaps', () => {
    const ranges = calculateCBRByteRanges(90, 2_000_000); // 3 chunks

    expect(ranges).toHaveLength(3);
    // Second chunk starts at first chunk end + 1
    expect(ranges[1].start).toBe(ranges[0].end + 1);
    // Third chunk starts at second chunk end + 1
    expect(ranges[2].start).toBe(ranges[1].end + 1);
  });
});

describe('createChunkPlanCBR', () => {
  it('should create a valid chunk plan with correct metadata', () => {
    const plan = createChunkPlanCBR('dl-1', 'vid-1', 90, 4_000_000);

    expect(plan.downloadId).toBe('dl-1');
    expect(plan.videoId).toBe('vid-1');
    expect(plan.totalChunks).toBe(3);
    expect(plan.totalDuration).toBe(90);
    expect(plan.totalExpectedBytes).toBe(Math.floor((4_000_000 * 90) / 8));
    expect(plan.chunkingMethod).toBe('byteRange');
    expect(plan.chunks).toHaveLength(3);
  });

  it('should assign sequential zero-based indices', () => {
    const plan = createChunkPlanCBR('dl-2', 'vid-2', 120, 1_000_000);

    expect(plan.chunks).toHaveLength(4);
    plan.chunks.forEach((chunk, i) => {
      expect(chunk.index).toBe(i);
    });
  });

  it('should initialize all chunks as pending with zero progress', () => {
    const plan = createChunkPlanCBR('dl-3', 'vid-3', 60, 2_000_000);

    plan.chunks.forEach((chunk) => {
      expect(chunk.status).toBe('pending');
      expect(chunk.bytesDownloaded).toBe(0);
      expect(chunk.retryCount).toBe(0);
    });
  });

  it('should create unique chunk IDs', () => {
    const plan = createChunkPlanCBR('dl-4', 'vid-4', 90, 1_000_000);
    const ids = plan.chunks.map((c) => c.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  it('should set correct downloadId on all chunks', () => {
    const plan = createChunkPlanCBR('dl-5', 'vid-5', 60, 1_000_000);
    plan.chunks.forEach((chunk) => {
      expect(chunk.downloadId).toBe('dl-5');
    });
  });

  it('should handle video shorter than 30 seconds (single chunk)', () => {
    const plan = createChunkPlanCBR('dl-6', 'vid-6', 15, 2_000_000);

    expect(plan.totalChunks).toBe(1);
    expect(plan.chunks).toHaveLength(1);
    expect(plan.chunks[0].index).toBe(0);
    expect(plan.chunks[0].startTime).toBe(0);
    expect(plan.chunks[0].endTime).toBe(15);
  });

  it('should handle final chunk with remaining duration', () => {
    // 75 seconds → 3 chunks: 30s + 30s + 15s
    const plan = createChunkPlanCBR('dl-7', 'vid-7', 75, 1_000_000);

    expect(plan.totalChunks).toBe(3);
    const lastChunk = plan.chunks[2];
    expect(lastChunk.startTime).toBe(60);
    expect(lastChunk.endTime).toBe(75);
  });

  it('should calculate totalBytes for each chunk correctly', () => {
    const bitrate = 4_000_000; // 4 Mbps
    const plan = createChunkPlanCBR('dl-8', 'vid-8', 60, bitrate);

    // Each 30-second chunk: (4,000,000 * 30) / 8 = 15,000,000 bytes
    plan.chunks.forEach((chunk) => {
      expect(chunk.totalBytes).toBe(chunk.byteRangeEnd - chunk.byteRangeStart + 1);
    });
  });

  it('should propagate errors for invalid inputs', () => {
    expect(() => createChunkPlanCBR('dl-9', 'vid-9', 0, 1_000_000)).toThrow();
    expect(() => createChunkPlanCBR('dl-10', 'vid-10', 60, 0)).toThrow();
  });
});



describe('groupSegmentsIntoChunks', () => {
  it('should throw ExtensionError with MISSING_METADATA when segments array is empty', () => {
    try {
      groupSegmentsIntoChunks([]);
      expect.fail('Should have thrown');
    } catch (e) {
      const error = e as ExtensionError;
      expect(error.code).toBe('MISSING_METADATA');
      expect(error.message).toContain('segments');
      expect(error.component).toBe('chunker');
      expect(error.recoverable).toBe(false);
    }
  });

  it('should group segments into ~30-second bundles', () => {
    // 10 segments of 10 seconds each = 100s total
    // Should produce groups: [30s, 30s, 30s, 10s]
    const segments: StreamSegment[] = Array.from({ length: 10 }, (_, i) => ({
      url: `https://example.com/seg${i}.ts`,
      duration: 10,
    }));

    const groups = groupSegmentsIntoChunks(segments);

    expect(groups).toHaveLength(4);
    // First 3 groups should be exactly 30 seconds (3 segments each)
    expect(groups[0].totalDuration).toBe(30);
    expect(groups[0].segments).toHaveLength(3);
    expect(groups[1].totalDuration).toBe(30);
    expect(groups[1].segments).toHaveLength(3);
    expect(groups[2].totalDuration).toBe(30);
    expect(groups[2].segments).toHaveLength(3);
    // Last group has remaining 1 segment (10s)
    expect(groups[3].totalDuration).toBe(10);
    expect(groups[3].segments).toHaveLength(1);
  });

  it('should produce a single group for segments totaling less than 30 seconds', () => {
    const segments: StreamSegment[] = [
      { url: 'https://example.com/seg0.ts', duration: 5 },
      { url: 'https://example.com/seg1.ts', duration: 8 },
      { url: 'https://example.com/seg2.ts', duration: 4 },
    ];

    const groups = groupSegmentsIntoChunks(segments);

    expect(groups).toHaveLength(1);
    expect(groups[0].totalDuration).toBe(17);
    expect(groups[0].segments).toHaveLength(3);
    expect(groups[0].startTime).toBe(0);
    expect(groups[0].endTime).toBe(17);
  });

  it('should correctly calculate startTime and endTime for each group', () => {
    // 6 segments of 10s = 60s → 2 groups of 30s each
    const segments: StreamSegment[] = Array.from({ length: 6 }, (_, i) => ({
      url: `https://example.com/seg${i}.ts`,
      duration: 10,
    }));

    const groups = groupSegmentsIntoChunks(segments);

    expect(groups).toHaveLength(2);
    expect(groups[0].startTime).toBe(0);
    expect(groups[0].endTime).toBe(30);
    expect(groups[1].startTime).toBe(30);
    expect(groups[1].endTime).toBe(60);
  });

  it('should handle a single segment longer than 30 seconds', () => {
    const segments: StreamSegment[] = [
      { url: 'https://example.com/seg0.ts', duration: 45 },
    ];

    const groups = groupSegmentsIntoChunks(segments);

    // A single segment of 45s exceeds 30s so it forms its own group
    expect(groups).toHaveLength(1);
    expect(groups[0].totalDuration).toBe(45);
    expect(groups[0].segments).toHaveLength(1);
  });

  it('should handle typical HLS segments (~6s each)', () => {
    // 30 segments of 6s = 180s → groups of 5 segments (~30s) each
    const segments: StreamSegment[] = Array.from({ length: 30 }, (_, i) => ({
      url: `https://cdn.example.com/video/segment_${i}.ts`,
      duration: 6,
    }));

    const groups = groupSegmentsIntoChunks(segments);

    // Each group is 5 segments * 6s = 30s exactly
    expect(groups).toHaveLength(6);
    for (const group of groups) {
      expect(group.totalDuration).toBe(30);
      expect(group.segments).toHaveLength(5);
    }
  });
});

describe('createChunkPlanHLS', () => {
  it('should create a chunk plan with hlsSegments chunkingMethod', () => {
    const segments: StreamSegment[] = Array.from({ length: 6 }, (_, i) => ({
      url: `https://example.com/seg${i}.ts`,
      duration: 10,
    }));

    const plan = createChunkPlanHLS('dl-hls-1', 'vid-hls-1', segments);

    expect(plan.chunkingMethod).toBe('hlsSegments');
    expect(plan.downloadId).toBe('dl-hls-1');
    expect(plan.videoId).toBe('vid-hls-1');
  });

  it('should assign sequential zero-based chunk indices', () => {
    const segments: StreamSegment[] = Array.from({ length: 10 }, (_, i) => ({
      url: `https://example.com/seg${i}.ts`,
      duration: 10,
    }));

    const plan = createChunkPlanHLS('dl-hls-2', 'vid-hls-2', segments);

    plan.chunks.forEach((chunk, i) => {
      expect(chunk.index).toBe(i);
    });
  });

  it('should calculate totalDuration from all segments', () => {
    const segments: StreamSegment[] = [
      { url: 'https://example.com/seg0.ts', duration: 10 },
      { url: 'https://example.com/seg1.ts', duration: 15 },
      { url: 'https://example.com/seg2.ts', duration: 20 },
      { url: 'https://example.com/seg3.ts', duration: 25 },
    ];

    const plan = createChunkPlanHLS('dl-hls-3', 'vid-hls-3', segments);

    expect(plan.totalDuration).toBe(70);
  });

  it('should estimate totalBytes from byte ranges when available', () => {
    const segments: StreamSegment[] = [
      { url: 'https://example.com/seg0.ts', duration: 15, byteRange: { start: 0, end: 999 } },
      { url: 'https://example.com/seg1.ts', duration: 15, byteRange: { start: 1000, end: 1999 } },
      { url: 'https://example.com/seg2.ts', duration: 15, byteRange: { start: 2000, end: 2999 } },
      { url: 'https://example.com/seg3.ts', duration: 15, byteRange: { start: 3000, end: 3999 } },
    ];

    const plan = createChunkPlanHLS('dl-hls-4', 'vid-hls-4', segments);

    // 4 segments × 1000 bytes each = 4000 total
    expect(plan.totalExpectedBytes).toBe(4000);
  });

  it('should set totalBytes to 0 when byte ranges are not available', () => {
    const segments: StreamSegment[] = Array.from({ length: 6 }, (_, i) => ({
      url: `https://example.com/seg${i}.ts`,
      duration: 10,
    }));

    const plan = createChunkPlanHLS('dl-hls-5', 'vid-hls-5', segments);

    expect(plan.totalExpectedBytes).toBe(0);
    plan.chunks.forEach((chunk) => {
      expect(chunk.totalBytes).toBe(0);
    });
  });

  it('should throw ExtensionError when segments is empty', () => {
    try {
      createChunkPlanHLS('dl-hls-6', 'vid-hls-6', []);
      expect.fail('Should have thrown');
    } catch (e) {
      const error = e as ExtensionError;
      expect(error.code).toBe('MISSING_METADATA');
    }
  });

  it('should set byteRangeStart/End to 0 for segment-based chunks', () => {
    const segments: StreamSegment[] = Array.from({ length: 3 }, (_, i) => ({
      url: `https://example.com/seg${i}.ts`,
      duration: 10,
    }));

    const plan = createChunkPlanHLS('dl-hls-7', 'vid-hls-7', segments);

    plan.chunks.forEach((chunk) => {
      expect(chunk.byteRangeStart).toBe(0);
      expect(chunk.byteRangeEnd).toBe(0);
    });
  });
});

describe('createChunkPlanDASH', () => {
  it('should create a chunk plan with dashSegments chunkingMethod', () => {
    const segments: StreamSegment[] = Array.from({ length: 6 }, (_, i) => ({
      url: `https://example.com/seg${i}.m4s`,
      duration: 10,
    }));

    const plan = createChunkPlanDASH('dl-dash-1', 'vid-dash-1', segments);

    expect(plan.chunkingMethod).toBe('dashSegments');
    expect(plan.downloadId).toBe('dl-dash-1');
    expect(plan.videoId).toBe('vid-dash-1');
  });

  it('should assign sequential zero-based chunk indices', () => {
    const segments: StreamSegment[] = Array.from({ length: 10 }, (_, i) => ({
      url: `https://example.com/seg${i}.m4s`,
      duration: 10,
    }));

    const plan = createChunkPlanDASH('dl-dash-2', 'vid-dash-2', segments);

    plan.chunks.forEach((chunk, i) => {
      expect(chunk.index).toBe(i);
    });
  });

  it('should calculate totalDuration from all segments', () => {
    const segments: StreamSegment[] = [
      { url: 'https://example.com/seg0.m4s', duration: 4 },
      { url: 'https://example.com/seg1.m4s', duration: 4 },
      { url: 'https://example.com/seg2.m4s', duration: 4 },
      { url: 'https://example.com/seg3.m4s', duration: 4 },
      { url: 'https://example.com/seg4.m4s', duration: 4 },
    ];

    const plan = createChunkPlanDASH('dl-dash-3', 'vid-dash-3', segments);

    expect(plan.totalDuration).toBe(20);
  });

  it('should throw ExtensionError when segments is empty', () => {
    try {
      createChunkPlanDASH('dl-dash-4', 'vid-dash-4', []);
      expect.fail('Should have thrown');
    } catch (e) {
      const error = e as ExtensionError;
      expect(error.code).toBe('MISSING_METADATA');
    }
  });

  it('should group DASH segments into ~30-second bundles', () => {
    // 15 segments of 4s each = 60s total
    // Groups: [32s (8 segments), 28s (7 segments)] - first group hits 32s >= 30 after 8 segments
    const segments: StreamSegment[] = Array.from({ length: 15 }, (_, i) => ({
      url: `https://example.com/seg${i}.m4s`,
      duration: 4,
    }));

    const plan = createChunkPlanDASH('dl-dash-5', 'vid-dash-5', segments);

    // Verify chunk time ranges cover the full duration
    const lastChunk = plan.chunks[plan.chunks.length - 1];
    expect(lastChunk.endTime).toBe(60);
    expect(plan.totalDuration).toBe(60);
  });

  it('should estimate bytes from byte ranges if available', () => {
    const segments: StreamSegment[] = [
      { url: 'https://example.com/seg0.m4s', duration: 15, byteRange: { start: 0, end: 4999 } },
      { url: 'https://example.com/seg1.m4s', duration: 15, byteRange: { start: 5000, end: 9999 } },
      { url: 'https://example.com/seg2.m4s', duration: 15, byteRange: { start: 10000, end: 14999 } },
    ];

    const plan = createChunkPlanDASH('dl-dash-6', 'vid-dash-6', segments);

    // 3 segments × 5000 bytes each = 15000 total
    expect(plan.totalExpectedBytes).toBe(15000);
  });
});



describe('selectVBRBoundaries', () => {
  it('should create a single range for duration <= 30 seconds', () => {
    const keyframes: KeyframeInfo[] = [
      { time: 0, byteOffset: 0 },
      { time: 10, byteOffset: 50000 },
      { time: 20, byteOffset: 100000 },
    ];

    const ranges = selectVBRBoundaries(keyframes, 25, 150000);

    expect(ranges).toHaveLength(1);
    expect(ranges[0].start).toBe(0);
    expect(ranges[0].end).toBe(149999);
    expect(ranges[0].startTime).toBe(0);
    expect(ranges[0].endTime).toBe(25);
  });

  it('should select keyframe closest to each 30s boundary', () => {
    // 90 second video, boundaries at 30s and 60s
    const keyframes: KeyframeInfo[] = [
      { time: 0, byteOffset: 0 },
      { time: 10, byteOffset: 100000 },
      { time: 20, byteOffset: 200000 },
      { time: 28, byteOffset: 280000 }, // closest to 30s
      { time: 35, byteOffset: 350000 },
      { time: 50, byteOffset: 500000 },
      { time: 58, byteOffset: 580000 }, // closest to 60s
      { time: 70, byteOffset: 700000 },
      { time: 85, byteOffset: 850000 },
    ];

    const ranges = selectVBRBoundaries(keyframes, 90, 900000);

    // Should have 3 chunks: [0, 28s), [28s, 58s), [58s, 90s)
    expect(ranges).toHaveLength(3);

    // First chunk: byte 0 to keyframe at 28s
    expect(ranges[0].start).toBe(0);
    expect(ranges[0].end).toBe(279999);
    expect(ranges[0].startTime).toBe(0);
    expect(ranges[0].endTime).toBe(28);

    // Second chunk: keyframe at 28s to keyframe at 58s
    expect(ranges[1].start).toBe(280000);
    expect(ranges[1].end).toBe(579999);
    expect(ranges[1].startTime).toBe(28);
    expect(ranges[1].endTime).toBe(58);

    // Third chunk: keyframe at 58s to end of file
    expect(ranges[2].start).toBe(580000);
    expect(ranges[2].end).toBe(899999);
    expect(ranges[2].startTime).toBe(58);
    expect(ranges[2].endTime).toBe(90);
  });

  it('should select keyframe after boundary when it is closer', () => {
    // Boundary at 30s, keyframes at 25s and 31s - 31s is closer
    const keyframes: KeyframeInfo[] = [
      { time: 0, byteOffset: 0 },
      { time: 25, byteOffset: 250000 },
      { time: 31, byteOffset: 310000 }, // closer to 30s than 25s
      { time: 50, byteOffset: 500000 },
    ];

    const ranges = selectVBRBoundaries(keyframes, 60, 600000);

    expect(ranges).toHaveLength(2);
    // First chunk ends at keyframe 31s (which is closest to 30s boundary)
    expect(ranges[0].endTime).toBe(31);
    expect(ranges[0].end).toBe(309999);
    expect(ranges[1].startTime).toBe(31);
    expect(ranges[1].start).toBe(310000);
  });

  it('should always start first chunk at byte 0 and time 0', () => {
    const keyframes: KeyframeInfo[] = [
      { time: 5, byteOffset: 50000 },
      { time: 29, byteOffset: 290000 },
      { time: 55, byteOffset: 550000 },
    ];

    const ranges = selectVBRBoundaries(keyframes, 70, 700000);

    expect(ranges[0].start).toBe(0);
    expect(ranges[0].startTime).toBe(0);
  });

  it('should always end last chunk at totalFileSize - 1 and duration', () => {
    const keyframes: KeyframeInfo[] = [
      { time: 0, byteOffset: 0 },
      { time: 32, byteOffset: 320000 },
      { time: 55, byteOffset: 550000 },
    ];
    const totalFileSize = 800000;
    const duration = 75;

    const ranges = selectVBRBoundaries(keyframes, duration, totalFileSize);

    const lastRange = ranges[ranges.length - 1];
    expect(lastRange.end).toBe(totalFileSize - 1);
    expect(lastRange.endTime).toBe(duration);
  });

  it('should deduplicate when same keyframe is closest to multiple boundaries', () => {
    // 120s video, boundaries at 30s, 60s, 90s
    // But only one keyframe at 50s — it's closest to both 30s and 60s
    const keyframes: KeyframeInfo[] = [
      { time: 0, byteOffset: 0 },
      { time: 50, byteOffset: 500000 }, // closest to 30s AND 60s
      { time: 95, byteOffset: 950000 }, // closest to 90s
    ];

    const ranges = selectVBRBoundaries(keyframes, 120, 1200000);

    // Should deduplicate, resulting in 3 chunks not 4
    expect(ranges).toHaveLength(3);
    expect(ranges[0].startTime).toBe(0);
    expect(ranges[0].endTime).toBe(50);
    expect(ranges[1].startTime).toBe(50);
    expect(ranges[1].endTime).toBe(95);
    expect(ranges[2].startTime).toBe(95);
    expect(ranges[2].endTime).toBe(120);
  });

  it('should throw error for missing duration', () => {
    const keyframes: KeyframeInfo[] = [{ time: 0, byteOffset: 0 }];

    expect(() => selectVBRBoundaries(keyframes, 0, 100000)).toThrow();

    try {
      selectVBRBoundaries(keyframes, 0, 100000);
    } catch (e) {
      const error = e as ExtensionError;
      expect(error.code).toBe('MISSING_METADATA');
      expect(error.message).toContain('duration');
    }
  });

  it('should throw error for missing totalFileSize', () => {
    const keyframes: KeyframeInfo[] = [{ time: 0, byteOffset: 0 }];

    expect(() => selectVBRBoundaries(keyframes, 60, 0)).toThrow();

    try {
      selectVBRBoundaries(keyframes, 60, 0);
    } catch (e) {
      const error = e as ExtensionError;
      expect(error.code).toBe('MISSING_METADATA');
      expect(error.message).toContain('totalFileSize');
    }
  });

  it('should throw error for empty keyframes array', () => {
    expect(() => selectVBRBoundaries([], 60, 500000)).toThrow();

    try {
      selectVBRBoundaries([], 60, 500000);
    } catch (e) {
      const error = e as ExtensionError;
      expect(error.code).toBe('MISSING_METADATA');
      expect(error.message).toContain('keyframes');
    }
  });

  it('should produce contiguous byte ranges covering the whole file', () => {
    const keyframes: KeyframeInfo[] = [
      { time: 0, byteOffset: 0 },
      { time: 15, byteOffset: 150000 },
      { time: 32, byteOffset: 320000 },
      { time: 48, byteOffset: 480000 },
      { time: 62, byteOffset: 620000 },
      { time: 80, byteOffset: 800000 },
    ];
    const totalFileSize = 1000000;

    const ranges = selectVBRBoundaries(keyframes, 90, totalFileSize);

    // Verify contiguous - each range starts where previous ended + 1
    for (let i = 1; i < ranges.length; i++) {
      expect(ranges[i].start).toBe(ranges[i - 1].end + 1);
    }

    // Verify full coverage
    expect(ranges[0].start).toBe(0);
    expect(ranges[ranges.length - 1].end).toBe(totalFileSize - 1);
  });
});

describe('createChunkPlanVBR', () => {
  it('should create a valid chunk plan with correct metadata', () => {
    const keyframes: KeyframeInfo[] = [
      { time: 0, byteOffset: 0 },
      { time: 28, byteOffset: 280000 },
      { time: 55, byteOffset: 550000 },
    ];

    const plan = createChunkPlanVBR('dl-vbr-1', 'vid-vbr-1', 90, keyframes, 900000);

    expect(plan.downloadId).toBe('dl-vbr-1');
    expect(plan.videoId).toBe('vid-vbr-1');
    expect(plan.totalDuration).toBe(90);
    expect(plan.totalExpectedBytes).toBe(900000);
    expect(plan.chunkingMethod).toBe('byteRange');
    expect(plan.totalChunks).toBe(plan.chunks.length);
  });

  it('should assign sequential zero-based indices', () => {
    const keyframes: KeyframeInfo[] = [
      { time: 0, byteOffset: 0 },
      { time: 29, byteOffset: 290000 },
      { time: 58, byteOffset: 580000 },
      { time: 88, byteOffset: 880000 },
    ];

    const plan = createChunkPlanVBR('dl-vbr-2', 'vid-vbr-2', 120, keyframes, 1200000);

    plan.chunks.forEach((chunk, i) => {
      expect(chunk.index).toBe(i);
    });
  });

  it('should initialize all chunks as pending with zero progress', () => {
    const keyframes: KeyframeInfo[] = [
      { time: 0, byteOffset: 0 },
      { time: 30, byteOffset: 300000 },
    ];

    const plan = createChunkPlanVBR('dl-vbr-3', 'vid-vbr-3', 60, keyframes, 600000);

    plan.chunks.forEach((chunk) => {
      expect(chunk.status).toBe('pending');
      expect(chunk.bytesDownloaded).toBe(0);
      expect(chunk.retryCount).toBe(0);
    });
  });

  it('should create a single chunk for short videos', () => {
    const keyframes: KeyframeInfo[] = [
      { time: 0, byteOffset: 0 },
      { time: 10, byteOffset: 100000 },
    ];

    const plan = createChunkPlanVBR('dl-vbr-4', 'vid-vbr-4', 20, keyframes, 200000);

    expect(plan.totalChunks).toBe(1);
    expect(plan.chunks[0].startTime).toBe(0);
    expect(plan.chunks[0].endTime).toBe(20);
    expect(plan.chunks[0].byteRangeStart).toBe(0);
    expect(plan.chunks[0].byteRangeEnd).toBe(199999);
  });

  it('should set correct totalBytes for each chunk', () => {
    const keyframes: KeyframeInfo[] = [
      { time: 0, byteOffset: 0 },
      { time: 30, byteOffset: 400000 },
    ];

    const plan = createChunkPlanVBR('dl-vbr-5', 'vid-vbr-5', 60, keyframes, 800000);

    plan.chunks.forEach((chunk) => {
      expect(chunk.totalBytes).toBe(chunk.byteRangeEnd - chunk.byteRangeStart + 1);
    });
  });

  it('should set correct downloadId on all chunks', () => {
    const keyframes: KeyframeInfo[] = [
      { time: 0, byteOffset: 0 },
      { time: 32, byteOffset: 320000 },
    ];

    const plan = createChunkPlanVBR('dl-vbr-6', 'vid-vbr-6', 60, keyframes, 600000);

    plan.chunks.forEach((chunk) => {
      expect(chunk.downloadId).toBe('dl-vbr-6');
    });
  });

  it('should propagate errors for invalid inputs', () => {
    const keyframes: KeyframeInfo[] = [{ time: 0, byteOffset: 0 }];

    expect(() => createChunkPlanVBR('dl-err', 'vid-err', 0, keyframes, 100000)).toThrow();
    expect(() => createChunkPlanVBR('dl-err', 'vid-err', 60, keyframes, 0)).toThrow();
    expect(() => createChunkPlanVBR('dl-err', 'vid-err', 60, [], 100000)).toThrow();
  });
});
