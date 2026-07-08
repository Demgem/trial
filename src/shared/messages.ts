/**
 * Message protocol for communication between extension components.
 *
 * All inter-component communication uses Chrome's messaging APIs:
 * - Content Script <-> Service Worker: chrome.runtime.sendMessage / chrome.runtime.onMessage
 * - Popup <-> Service Worker: chrome.runtime.sendMessage / chrome.runtime.onMessage
 * - Service Worker <-> Offscreen Document: chrome.runtime.sendMessage with targeted messaging
 */

import type {
  DetectedVideo,
  PlayerState,
  ProgressState,
  StitchProgress,
  StitchResult,
} from './types';

/** Union type representing all messages exchanged between extension components */
export type ExtensionMessage =
  | { type: 'VIDEO_DETECTED'; payload: DetectedVideo }
  | { type: 'START_DOWNLOAD'; payload: { videoId: string; qualityId: string } }
  | { type: 'PAUSE_DOWNLOAD'; payload: { downloadId: string } }
  | { type: 'RESUME_DOWNLOAD'; payload: { downloadId: string } }
  | { type: 'CANCEL_DOWNLOAD'; payload: { downloadId: string } }
  | { type: 'CHUNK_COMPLETED'; payload: { downloadId: string; chunkIndex: number } }
  | { type: 'DOWNLOAD_PROGRESS'; payload: ProgressState }
  | { type: 'STITCH_REQUEST'; payload: { downloadId: string; skipIndices?: number[] } }
  | { type: 'STITCH_PROGRESS'; payload: StitchProgress }
  | { type: 'STITCH_COMPLETE'; payload: StitchResult }
  | { type: 'PLAY_REQUEST'; payload: { downloadId: string; startTime?: number } }
  | { type: 'PLAYER_STATE_UPDATE'; payload: PlayerState }
  | { type: 'ERROR'; payload: { code: string; message: string; context?: unknown } };

/** All possible message type identifiers */
export type ExtensionMessageType = ExtensionMessage['type'];
