/**
 * Error types for the Parallel Video Downloader Extension.
 *
 * Errors are categorized by component and include recovery information
 * to help the extension decide whether to retry, notify the user, or abort.
 */

/** All possible error codes in the extension */
export type ErrorCode =
  | 'NETWORK_TIMEOUT'
  | 'HTTP_ERROR'
  | 'CONNECTION_RESET'
  | 'URL_EXPIRED'
  | 'STORAGE_QUOTA_EXCEEDED'
  | 'MANIFEST_PARSE_ERROR'
  | 'MISSING_METADATA'
  | 'RANGE_NOT_SATISFIABLE'
  | 'UNSUPPORTED_FORMAT'
  | 'STITCH_FAILED'
  | 'PLAYBACK_ERROR';

/** Structured error with component origin and recovery metadata */
export interface ExtensionError {
  code: ErrorCode;
  message: string;
  component: 'detector' | 'chunker' | 'downloader' | 'stitcher' | 'player';
  recoverable: boolean;
  context?: {
    downloadId?: string;
    chunkIndex?: number;
    url?: string;
    httpStatus?: number;
  };
}
