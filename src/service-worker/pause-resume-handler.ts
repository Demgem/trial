/**
 * Pause/Resume Handler for the Parallel Video Downloader Extension.
 *
 * Provides:
 * 1. HTTP 416 Range Not Satisfiable handling: discard partial data, restart from byte 0
 * 2. Timing guarantees: pause within 2 seconds, cancel cleanup within 5 seconds
 * 3. Byte offset persistence helpers for Property 14 testing
 *
 * Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.7
 */

import type { Chunk } from '@shared/types';
import { chunksTable, chunkDataTable } from '@shared/db';

/** Maximum time allowed for a pause operation to complete (ms) */
export const PAUSE_TIMEOUT_MS = 2000;

/** Maximum time allowed for a cancel cleanup operation to complete (ms) */
export const CANCEL_TIMEOUT_MS = 5000;

/**
 * State persisted when a download is paused.
 * Contains byte offsets for each chunk so download can resume from where it left off.
 */
export interface PauseState {
  downloadId: string;
  pausedAt: number;
  chunkOffsets: Array<{ chunkId: string; index: number; bytesDownloaded: number }>;
}

/**
 * Wraps a promise with a timeout. If the operation does not complete within
 * the specified timeout, the returned promise rejects with a TimeoutError.
 *
 * Used to enforce timing guarantees:
 * - Pause must complete within 2 seconds (PAUSE_TIMEOUT_MS)
 * - Cancel cleanup must complete within 5 seconds (CANCEL_TIMEOUT_MS)
 *
 * @param operation - The async operation to wrap
 * @param timeoutMs - Maximum time in milliseconds to wait
 * @param label - Descriptive label for error messages
 * @returns The result of the operation if it completes in time
 * @throws Error with message indicating timeout and the label
 */
export function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Operation timed out after ${timeoutMs}ms: ${label}`));
      }
    }, timeoutMs);

    operation
      .then((result) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(result);
        }
      })
      .catch((error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
      });
  });
}

/**
 * Handles HTTP 416 Range Not Satisfiable response by discarding partial chunk
 * data and resetting the chunk to download from byte 0.
 *
 * When a server rejects a Range request during resume (HTTP 416), this means
 * the previously downloaded partial data is invalid. We must:
 * 1. Delete any stored partial chunk data from IndexedDB
 * 2. Reset the chunk's bytesDownloaded to 0
 * 3. Update the chunk record in IndexedDB to reflect the reset
 *
 * @param downloadId - The download containing the rejected chunk
 * @param chunkId - The specific chunk whose range request was rejected
 */
export async function handleRangeRejection(
  downloadId: string,
  chunkId: string
): Promise<void> {
  // Delete any partial chunk data stored in IndexedDB
  await chunkDataTable.delete(chunkId);

  // Reset the chunk's byte offset to 0 in the chunks table
  await chunksTable.update(chunkId, {
    bytesDownloaded: 0,
    status: 'pending',
    retryCount: 0,
  });
}

/**
 * Persists the byte offsets of all chunks when a download is paused.
 *
 * This is the core of Property 14: when pausing, we persist each chunk's
 * current byte offset so that on resume, we can issue Range requests
 * starting from the persisted offset (avoiding re-downloading data).
 *
 * @param downloadId - The download being paused
 * @param chunks - Current state of all chunks in the download
 * @returns PauseState containing all chunk byte offsets at time of pause
 */
export async function persistPauseState(
  downloadId: string,
  chunks: Chunk[]
): Promise<PauseState> {
  const pausedAt = Date.now();

  const chunkOffsets = chunks.map((chunk) => ({
    chunkId: chunk.id,
    index: chunk.index,
    bytesDownloaded: chunk.bytesDownloaded,
  }));

  // Persist each chunk's byte offset to IndexedDB
  for (const chunk of chunks) {
    await chunksTable.update(chunk.id, {
      status: chunk.status === 'downloading' ? 'paused' : chunk.status,
      bytesDownloaded: chunk.bytesDownloaded,
    });
  }

  const pauseState: PauseState = {
    downloadId,
    pausedAt,
    chunkOffsets,
  };

  return pauseState;
}

/**
 * Restores the pause state for a download from IndexedDB.
 *
 * Reads chunk records from IndexedDB and reconstructs the PauseState,
 * allowing resume to issue Range requests from persisted byte offsets.
 *
 * @param downloadId - The download to restore pause state for
 * @returns PauseState if the download has paused chunks, null otherwise
 */
export async function restorePauseState(
  downloadId: string
): Promise<PauseState | null> {
  const chunkRecords = await chunksTable.getByDownloadId(downloadId);

  if (chunkRecords.length === 0) {
    return null;
  }

  // Check if any chunks are in paused state (indicating this was a paused download)
  const hasPausedChunks = chunkRecords.some(
    (cr) => cr.status === 'paused' || cr.bytesDownloaded > 0
  );

  if (!hasPausedChunks) {
    return null;
  }

  const chunkOffsets = chunkRecords.map((cr) => ({
    chunkId: cr.id,
    index: cr.index,
    bytesDownloaded: cr.bytesDownloaded,
  }));

  // Use the most recent lastAttemptAt or updatedAt as pausedAt
  const latestTimestamp = chunkRecords.reduce((latest, cr) => {
    const ts = cr.lastAttemptAt ?? 0;
    return ts > latest ? ts : latest;
  }, 0);

  return {
    downloadId,
    pausedAt: latestTimestamp || Date.now(),
    chunkOffsets,
  };
}

/**
 * Builds a Range header value for resuming a chunk download from a persisted byte offset.
 *
 * If the chunk has previously downloaded bytes, constructs a Range header starting
 * from the last received byte. If no bytes were downloaded, returns null (no Range header needed,
 * download from beginning).
 *
 * @param chunk - The chunk to build the Range header for
 * @returns The Range header value (e.g., "bytes=5000-9999"), or null if starting from 0
 */
export function buildResumeRangeHeader(chunk: Chunk): string | null {
  const resumeFrom = chunk.byteRangeStart + chunk.bytesDownloaded;
  const rangeTo = chunk.byteRangeEnd;

  // If resumeFrom is the same as the start, no partial data exists
  if (chunk.bytesDownloaded === 0) {
    return `bytes=${chunk.byteRangeStart}-${rangeTo}`;
  }

  // Resume from persisted byte offset
  return `bytes=${resumeFrom}-${rangeTo}`;
}

/**
 * Determines if an HTTP response status indicates a range rejection (416).
 *
 * @param status - HTTP response status code
 * @returns true if the status is 416 Range Not Satisfiable
 */
export function isRangeRejection(status: number): boolean {
  return status === 416;
}

/**
 * Performs cancel cleanup: deletes all temporary data and chunk records
 * for a download within the CANCEL_TIMEOUT_MS time limit.
 *
 * @param downloadId - The download to clean up
 * @returns Promise that resolves when cleanup is complete
 * @throws Error if cleanup exceeds CANCEL_TIMEOUT_MS
 */
export async function performCancelCleanup(downloadId: string): Promise<void> {
  const cleanupOperation = async () => {
    // Delete all chunk data (binary blobs)
    await chunkDataTable.deleteByDownloadId(downloadId);
    // Delete all chunk records
    await chunksTable.deleteByDownloadId(downloadId);
  };

  await withTimeout(cleanupOperation(), CANCEL_TIMEOUT_MS, `cancel cleanup for ${downloadId}`);
}
