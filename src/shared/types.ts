/**
 * Shared TypeScript interfaces and types for the Parallel Video Downloader Extension.
 */

/** Supported video container types */
export type VideoType = 'mp4' | 'webm' | 'hls' | 'dash';

/** Status of an individual download chunk */
export type ChunkStatus = 'pending' | 'downloading' | 'completed' | 'failed' | 'paused';

/** A quality variant available for a detected video */
export interface QualityOption {
  id: string;
  resolution: string; // e.g., "1920x1080"
  bitrate: number; // bits per second
  streamUrl: string; // URL for this quality variant
  estimatedSize?: number; // Bytes
  codec?: string; // e.g., "avc1.640028"
}

/** A video detected on a web page */
export interface DetectedVideo {
  id: string; // Unique identifier (UUID)
  tabId: number; // Chrome tab ID
  pageUrl: string; // Page where video was found
  sourceUrl: string; // Direct video source URL
  type: VideoType;
  duration?: number; // Seconds (if determinable)
  estimatedSize?: number; // Bytes (if determinable from headers)
  qualities: QualityOption[];
  detectedAt: number; // Timestamp of detection
  status: 'available' | 'unavailable';
}

/** A single chunk (segment) of a video download */
export interface Chunk {
  id: string; // Unique chunk identifier
  downloadId: string; // Parent download ID
  index: number; // Sequential zero-based index
  startTime: number; // Start time in seconds
  endTime: number; // End time in seconds
  byteRangeStart: number; // Start byte offset
  byteRangeEnd: number; // End byte offset
  status: ChunkStatus;
  bytesDownloaded: number; // Progress tracking
  totalBytes: number; // Expected total bytes for this chunk
  retryCount: number; // Number of retries attempted
  data?: ArrayBuffer; // Downloaded binary data (stored in IDB)
}

/** The plan for how a video will be chunked and downloaded */
export interface ChunkPlan {
  downloadId: string;
  videoId: string;
  totalChunks: number;
  totalDuration: number; // seconds
  totalExpectedBytes: number;
  chunks: Chunk[];
  chunkingMethod: 'byteRange' | 'hlsSegments' | 'dashSegments';
}

/** Aggregate statistics for a download in progress */
export interface DownloadStats {
  downloadId: string;
  totalChunks: number;
  completedChunks: number;
  failedChunks: number;
  activeSlots: number;
  bytesDownloaded: number;
  totalExpectedBytes: number;
  currentSpeedBps: number; // bytes per second (5-second rolling average)
  estimatedTimeRemaining: number; // seconds
  status: 'downloading' | 'paused' | 'completed' | 'stalled' | 'failed';
}

/** A complete download entry combining video, quality, chunk plan, and stats */
export interface DownloadEntry {
  id: string;
  videoId: string;
  videoTitle?: string;
  quality: QualityOption;
  chunkPlan: ChunkPlan;
  stats: DownloadStats;
  createdAt: number;
  updatedAt: number;
}

/** UI-facing progress state for a download */
export interface ProgressState {
  downloadId: string;
  overallPercentage: number; // 0-100 integer
  chunks: ChunkProgressEntry[];
  currentSpeed: string; // e.g., "12.5 MB/s"
  estimatedTimeRemaining: string; // e.g., "2m 34s" or "Stalled"
  status: 'downloading' | 'paused' | 'completed' | 'stitching' | 'stalled';
}

/** Progress entry for an individual chunk in the UI */
export interface ChunkProgressEntry {
  index: number;
  status: ChunkStatus;
  percentage: number; // 0-100 for individual chunk
}

/** Result of a stitching operation */
export interface StitchResult {
  success: boolean;
  blob?: Blob; // Final video file
  mimeType: string;
  fileSize: number; // bytes
  missingChunks: number[]; // Indices that were skipped
  error?: string;
}

/** Progress of an ongoing stitching operation */
export interface StitchProgress {
  chunksProcessed: number;
  totalChunks: number;
  percentage: number;
}

/** Current state of the progressive player */
export interface PlayerState {
  isPlaying: boolean;
  currentTime: number;
  bufferedRanges: TimeRange[];
  isBuffering: boolean;
  volume: number;
}

/** A time range representing a buffered segment */
export interface TimeRange {
  start: number;
  end: number;
}
