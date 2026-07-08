/**
 * Default settings and constants for the Parallel Video Downloader Extension.
 */

/** Configuration interface for extension settings stored in Chrome storage */
export interface ExtensionSettings {
  defaultConcurrency: number; // Default: 6, Range: 1-24
  maxConcurrency: number; // Default: 24
  retryAttempts: number; // Default: 3
  retryDelayMs: number; // Default: 2000
  chunkDurationSeconds: number; // Default: 30
  networkTimeoutMs: number; // Default: 30000
  autoDetect: boolean; // Default: true
  notifications: boolean; // Default: true
}

/** Default extension settings */
export const DEFAULT_SETTINGS: ExtensionSettings = {
  defaultConcurrency: 6,
  maxConcurrency: 24,
  retryAttempts: 3,
  retryDelayMs: 2000,
  chunkDurationSeconds: 30,
  networkTimeoutMs: 30000,
  autoDetect: true,
  notifications: true,
};

/** Minimum concurrency level (bandwidth adaptation lower bound) */
export const MIN_CONCURRENCY = 1;

/** Maximum concurrency level (bandwidth adaptation upper bound) */
export const MAX_CONCURRENCY = 24;

/** Maximum number of detected videos listed per page */
export const MAX_VIDEOS_PER_PAGE = 50;

/** DOM observation window duration in milliseconds after page load */
export const DOM_OBSERVATION_WINDOW_MS = 30_000;

/** Detection timeout duration in milliseconds for unsupported format notification */
export const DETECTION_TIMEOUT_MS = 10_000;

/** Bandwidth rolling average window in seconds */
export const BANDWIDTH_WINDOW_SECONDS = 10;

/** Speed display rolling average window in seconds */
export const SPEED_DISPLAY_WINDOW_SECONDS = 5;

/** Stall detection threshold in seconds (zero throughput triggers stall indicator) */
export const STALL_THRESHOLD_SECONDS = 5;

/** Maximum time in milliseconds for gap between consecutive chunk playback */
export const MAX_PLAYBACK_GAP_MS = 100;

/** Maximum audio-video sync drift allowed in milliseconds */
export const MAX_AV_SYNC_DRIFT_MS = 50;

/** Progress update interval in milliseconds for the UI */
export const PROGRESS_UPDATE_INTERVAL_MS = 1_000;

/** Chunk status update latency limit in milliseconds */
export const CHUNK_STATUS_UPDATE_LATENCY_MS = 500;
