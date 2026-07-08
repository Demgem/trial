/**
 * Chunk Manager for the Parallel Video Downloader Extension.
 *
 * Implements chunking strategies for constant and variable bitrate videos.
 * Divides videos into 30-second segments with calculated byte ranges.
 *
 * Requirements: 2.1, 2.2, 2.3, 2.5, 2.6, 2.7, 2.8
 */

import { Chunk, ChunkPlan, ChunkStatus } from '@shared/types';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { ExtensionError } from '@shared/errors';

/** Byte range with associated time boundaries */
export interface ByteRange {
  start: number;
  end: number;
  startTime: number;
  endTime: number;
}

/**
 * Calculate byte ranges for a constant bitrate video.
 *
 * Each chunk spans 30 seconds (or less for the final chunk).
 * Byte size per chunk = (bitrate * chunkDuration) / 8
 *
 * @param duration - Video duration in seconds (must be > 0)
 * @param bitrate - Video bitrate in bits per second (must be > 0)
 * @returns Array of byte ranges with time boundaries
 * @throws ExtensionError if duration or bitrate is invalid
 *
 * Requirements: 2.1, 2.2, 2.3, 2.5, 2.6, 2.7
 */
export function calculateCBRByteRanges(
  duration: number,
  bitrate: number
): ByteRange[] {
  // Validate inputs (Requirement 2.7)
  if (!duration || duration <= 0 || !isFinite(duration)) {
    const error: ExtensionError = {
      code: 'MISSING_METADATA',
      message: 'Cannot create chunk plan: duration is missing or invalid',
      component: 'chunker',
      recoverable: false,
    };
    throw error;
  }

  if (!bitrate || bitrate <= 0 || !isFinite(bitrate)) {
    const error: ExtensionError = {
      code: 'MISSING_METADATA',
      message: 'Cannot create chunk plan: bitrate is missing or invalid',
      component: 'chunker',
      recoverable: false,
    };
    throw error;
  }

  const chunkDuration = DEFAULT_SETTINGS.chunkDurationSeconds; // 30 seconds
  const totalChunks = Math.ceil(duration / chunkDuration);
  const bytesPerSecond = bitrate / 8;
  const ranges: ByteRange[] = [];

  for (let i = 0; i < totalChunks; i++) {
    const startTime = i * chunkDuration;
    const endTime = Math.min((i + 1) * chunkDuration, duration);
    const chunkSeconds = endTime - startTime;

    const byteStart = Math.floor(i * chunkDuration * bytesPerSecond);
    const byteEnd = Math.floor(byteStart + chunkSeconds * bytesPerSecond) - 1;

    ranges.push({
      start: byteStart,
      end: byteEnd,
      startTime,
      endTime,
    });
  }

  return ranges;
}

/**
 * Create a chunk plan for a constant bitrate video.
 *
 * Divides the video into 30-second chunks with byte ranges calculated
 * from the bitrate. Assigns sequential zero-based indices.
 *
 * @param downloadId - Unique download identifier
 * @param videoId - Video identifier
 * @param duration - Video duration in seconds
 * @param bitrate - Video bitrate in bits per second
 * @returns ChunkPlan with all chunks configured
 * @throws ExtensionError if duration or bitrate is invalid
 *
 * Requirements: 2.1, 2.2, 2.3, 2.5, 2.6, 2.7
 */
export function createChunkPlanCBR(
  downloadId: string,
  videoId: string,
  duration: number,
  bitrate: number
): ChunkPlan {
  const byteRanges = calculateCBRByteRanges(duration, bitrate);
  const totalExpectedBytes = Math.floor((bitrate * duration) / 8);

  const chunks: Chunk[] = byteRanges.map((range, index) => ({
    id: `${downloadId}-chunk-${index}`,
    downloadId,
    index,
    startTime: range.startTime,
    endTime: range.endTime,
    byteRangeStart: range.start,
    byteRangeEnd: range.end,
    status: 'pending' as ChunkStatus,
    bytesDownloaded: 0,
    totalBytes: range.end - range.start + 1,
    retryCount: 0,
  }));

  return {
    downloadId,
    videoId,
    totalChunks: chunks.length,
    totalDuration: duration,
    totalExpectedBytes,
    chunks,
    chunkingMethod: 'byteRange',
  };
}



/** Information about a keyframe/seek point in a variable bitrate video */
export interface KeyframeInfo {
  time: number; // time in seconds
  byteOffset: number; // byte position in file
}

/**
 * Select VBR chunk boundaries by finding the keyframe closest to each 30-second boundary.
 *
 * For each ideal 30-second boundary, finds the keyframe whose time is closest
 * to the target time. Returns byte ranges based on the selected keyframe offsets.
 *
 * Rules:
 * - First chunk always starts at byte 0 and time 0
 * - Last chunk always ends at totalFileSize - 1 and duration
 * - If duration < 30s, returns a single range covering the whole file
 * - Selects the keyframe closest to each 30s boundary (could be before or after)
 *
 * @param keyframes - Array of keyframe positions sorted by time
 * @param duration - Video duration in seconds (must be > 0)
 * @param totalFileSize - Total file size in bytes (must be > 0)
 * @returns Array of byte ranges with time boundaries
 * @throws ExtensionError if duration, totalFileSize, or keyframes are invalid
 *
 * Requirements: 2.8
 */
export function selectVBRBoundaries(
  keyframes: KeyframeInfo[],
  duration: number,
  totalFileSize: number
): ByteRange[] {
  // Validate inputs
  if (!duration || duration <= 0 || !isFinite(duration)) {
    const error: ExtensionError = {
      code: 'MISSING_METADATA',
      message: 'Cannot create chunk plan: duration is missing or invalid',
      component: 'chunker',
      recoverable: false,
    };
    throw error;
  }

  if (!totalFileSize || totalFileSize <= 0 || !isFinite(totalFileSize)) {
    const error: ExtensionError = {
      code: 'MISSING_METADATA',
      message: 'Cannot create chunk plan: totalFileSize is missing or invalid',
      component: 'chunker',
      recoverable: false,
    };
    throw error;
  }

  if (!keyframes || keyframes.length === 0) {
    const error: ExtensionError = {
      code: 'MISSING_METADATA',
      message: 'Cannot create chunk plan: keyframes are missing or empty',
      component: 'chunker',
      recoverable: false,
    };
    throw error;
  }

  const chunkDuration = DEFAULT_SETTINGS.chunkDurationSeconds; // 30 seconds

  // If duration < 30s, single chunk covering the entire file
  if (duration <= chunkDuration) {
    return [
      {
        start: 0,
        end: totalFileSize - 1,
        startTime: 0,
        endTime: duration,
      },
    ];
  }

  // Calculate 30-second boundary targets (excluding 0 and duration)
  const boundaries: number[] = [];
  for (let t = chunkDuration; t < duration; t += chunkDuration) {
    boundaries.push(t);
  }

  // For each boundary, find the closest keyframe by time
  const selectedKeyframes: KeyframeInfo[] = [];
  for (const targetTime of boundaries) {
    let closestKeyframe = keyframes[0];
    let closestDistance = Math.abs(keyframes[0].time - targetTime);

    for (let i = 1; i < keyframes.length; i++) {
      const distance = Math.abs(keyframes[i].time - targetTime);
      if (distance < closestDistance) {
        closestDistance = distance;
        closestKeyframe = keyframes[i];
      }
    }

    selectedKeyframes.push(closestKeyframe);
  }

  // Deduplicate selected keyframes (same keyframe might be closest to multiple boundaries)
  // while preserving order
  const deduplicatedKeyframes: KeyframeInfo[] = [];
  for (const kf of selectedKeyframes) {
    const lastAdded = deduplicatedKeyframes[deduplicatedKeyframes.length - 1];
    if (!lastAdded || lastAdded.byteOffset !== kf.byteOffset || lastAdded.time !== kf.time) {
      deduplicatedKeyframes.push(kf);
    }
  }

  // Build byte ranges from the selected keyframe boundaries
  const ranges: ByteRange[] = [];

  // First chunk: from byte 0/time 0 to the first selected keyframe
  ranges.push({
    start: 0,
    end: deduplicatedKeyframes[0].byteOffset - 1,
    startTime: 0,
    endTime: deduplicatedKeyframes[0].time,
  });

  // Middle chunks: between consecutive selected keyframes
  for (let i = 0; i < deduplicatedKeyframes.length - 1; i++) {
    ranges.push({
      start: deduplicatedKeyframes[i].byteOffset,
      end: deduplicatedKeyframes[i + 1].byteOffset - 1,
      startTime: deduplicatedKeyframes[i].time,
      endTime: deduplicatedKeyframes[i + 1].time,
    });
  }

  // Last chunk: from the last selected keyframe to end of file
  const lastKf = deduplicatedKeyframes[deduplicatedKeyframes.length - 1];
  ranges.push({
    start: lastKf.byteOffset,
    end: totalFileSize - 1,
    startTime: lastKf.time,
    endTime: duration,
  });

  return ranges;
}

/**
 * Create a chunk plan for a variable bitrate video using keyframe data.
 *
 * Uses container index data (keyframe/seek points) to find byte offsets
 * closest to each 30-second boundary. Assigns sequential zero-based indices.
 *
 * @param downloadId - Unique download identifier
 * @param videoId - Video identifier
 * @param duration - Video duration in seconds
 * @param keyframes - Array of keyframe positions sorted by time
 * @param totalFileSize - Total file size in bytes
 * @returns ChunkPlan with all chunks configured
 * @throws ExtensionError if inputs are invalid
 *
 * Requirements: 2.8
 */
export function createChunkPlanVBR(
  downloadId: string,
  videoId: string,
  duration: number,
  keyframes: KeyframeInfo[],
  totalFileSize: number
): ChunkPlan {
  const byteRanges = selectVBRBoundaries(keyframes, duration, totalFileSize);

  const chunks: Chunk[] = byteRanges.map((range, index) => ({
    id: `${downloadId}-chunk-${index}`,
    downloadId,
    index,
    startTime: range.startTime,
    endTime: range.endTime,
    byteRangeStart: range.start,
    byteRangeEnd: range.end,
    status: 'pending' as ChunkStatus,
    bytesDownloaded: 0,
    totalBytes: range.end - range.start + 1,
    retryCount: 0,
  }));

  return {
    downloadId,
    videoId,
    totalChunks: chunks.length,
    totalDuration: duration,
    totalExpectedBytes: totalFileSize,
    chunks,
    chunkingMethod: 'byteRange',
  };
}



/** Represents a segment from an HLS or DASH playlist */
export interface StreamSegment {
  url: string;
  duration: number; // seconds
  byteRange?: { start: number; end: number };
}

/** A chunk composed of grouped stream segments */
export interface SegmentGroup {
  segments: StreamSegment[];
  startTime: number;
  endTime: number;
  totalDuration: number;
}

/**
 * Groups stream segments into ~30-second bundles.
 * Accumulates segments until the group duration reaches or exceeds 30 seconds,
 * then starts a new group.
 *
 * @param segments - Array of stream segments to group
 * @returns Array of segment groups, each approximately 30 seconds
 * @throws ExtensionError if segments array is empty (MISSING_METADATA code)
 *
 * Requirements: 2.7
 */
export function groupSegmentsIntoChunks(segments: StreamSegment[]): SegmentGroup[] {
  if (!segments || segments.length === 0) {
    const error: ExtensionError = {
      code: 'MISSING_METADATA',
      message: 'Cannot group segments: segments array is empty or missing',
      component: 'chunker',
      recoverable: false,
    };
    throw error;
  }

  const targetDuration = DEFAULT_SETTINGS.chunkDurationSeconds; // 30 seconds
  const groups: SegmentGroup[] = [];

  let currentSegments: StreamSegment[] = [];
  let currentDuration = 0;
  let groupStartTime = 0;

  for (const segment of segments) {
    currentSegments.push(segment);
    currentDuration += segment.duration;

    if (currentDuration >= targetDuration) {
      groups.push({
        segments: [...currentSegments],
        startTime: groupStartTime,
        endTime: groupStartTime + currentDuration,
        totalDuration: currentDuration,
      });
      groupStartTime += currentDuration;
      currentSegments = [];
      currentDuration = 0;
    }
  }

  // Add remaining segments as the final group
  if (currentSegments.length > 0) {
    groups.push({
      segments: [...currentSegments],
      startTime: groupStartTime,
      endTime: groupStartTime + currentDuration,
      totalDuration: currentDuration,
    });
  }

  return groups;
}

/**
 * Creates a chunk plan from grouped HLS segments.
 *
 * Groups HLS m3u8 segments into ~30-second bundles based on #EXTINF durations,
 * then produces a ChunkPlan with chunkingMethod 'hlsSegments'.
 *
 * @param downloadId - Unique download identifier
 * @param videoId - Video identifier
 * @param segments - Array of HLS stream segments with duration and URL
 * @returns ChunkPlan with chunks corresponding to segment groups
 * @throws ExtensionError if segments array is empty
 *
 * Requirements: 2.7
 */
export function createChunkPlanHLS(
  downloadId: string,
  videoId: string,
  segments: StreamSegment[]
): ChunkPlan {
  const groups = groupSegmentsIntoChunks(segments);

  const totalDuration = groups.reduce((sum, g) => sum + g.totalDuration, 0);
  let totalExpectedBytes = 0;

  const chunks: Chunk[] = groups.map((group, index) => {
    // Estimate bytes from segment byte ranges if available
    let chunkBytes = 0;
    for (const seg of group.segments) {
      if (seg.byteRange) {
        chunkBytes += seg.byteRange.end - seg.byteRange.start + 1;
      }
    }
    totalExpectedBytes += chunkBytes;

    return {
      id: `${downloadId}-chunk-${index}`,
      downloadId,
      index,
      startTime: group.startTime,
      endTime: group.endTime,
      byteRangeStart: 0,
      byteRangeEnd: 0,
      status: 'pending' as ChunkStatus,
      bytesDownloaded: 0,
      totalBytes: chunkBytes,
      retryCount: 0,
    };
  });

  return {
    downloadId,
    videoId,
    totalChunks: chunks.length,
    totalDuration,
    totalExpectedBytes,
    chunks,
    chunkingMethod: 'hlsSegments',
  };
}

/**
 * Creates a chunk plan from grouped DASH segments.
 *
 * Groups DASH MPD segment timeline entries into ~30-second bundles,
 * then produces a ChunkPlan with chunkingMethod 'dashSegments'.
 *
 * @param downloadId - Unique download identifier
 * @param videoId - Video identifier
 * @param segments - Array of DASH stream segments with duration and URL
 * @returns ChunkPlan with chunks corresponding to segment groups
 * @throws ExtensionError if segments array is empty
 *
 * Requirements: 2.7
 */
export function createChunkPlanDASH(
  downloadId: string,
  videoId: string,
  segments: StreamSegment[]
): ChunkPlan {
  const groups = groupSegmentsIntoChunks(segments);

  const totalDuration = groups.reduce((sum, g) => sum + g.totalDuration, 0);
  let totalExpectedBytes = 0;

  const chunks: Chunk[] = groups.map((group, index) => {
    // Estimate bytes from segment byte ranges if available
    let chunkBytes = 0;
    for (const seg of group.segments) {
      if (seg.byteRange) {
        chunkBytes += seg.byteRange.end - seg.byteRange.start + 1;
      }
    }
    totalExpectedBytes += chunkBytes;

    return {
      id: `${downloadId}-chunk-${index}`,
      downloadId,
      index,
      startTime: group.startTime,
      endTime: group.endTime,
      byteRangeStart: 0,
      byteRangeEnd: 0,
      status: 'pending' as ChunkStatus,
      bytesDownloaded: 0,
      totalBytes: chunkBytes,
      retryCount: 0,
    };
  });

  return {
    downloadId,
    videoId,
    totalChunks: chunks.length,
    totalDuration,
    totalExpectedBytes,
    chunks,
    chunkingMethod: 'dashSegments',
  };
}
