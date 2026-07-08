/**
 * Stitcher - Combines downloaded video chunks into a single video file.
 * Handles both complete stitching (all chunks) and partial stitching (skip failed chunks).
 *
 * Runs in the Offscreen Document to avoid service worker memory constraints.
 */

import type { StitchResult, StitchProgress } from '../shared/types';
import { db } from '../shared/db';
import type { ChunkRecord, ChunkDataRecord } from '../shared/db';

/**
 * Pure function: Given chunk statuses, identify missing/failed indices and
 * determine which chunks are completed (available for stitching) in order.
 *
 * A chunk is considered "missing" if:
 * - Its status is 'failed'
 * - It has no data (hasData === false)
 *
 * @param chunkStatuses Array of chunk status info with index, status, and data availability
 * @returns Object with completedIndices (sorted ascending) and missingIndices (sorted ascending)
 */
export function identifyMissingChunks(
  chunkStatuses: Array<{ index: number; status: string; hasData: boolean }>
): { completedIndices: number[]; missingIndices: number[] } {
  const completedIndices: number[] = [];
  const missingIndices: number[] = [];

  for (const chunk of chunkStatuses) {
    if (chunk.status === 'completed' && chunk.hasData) {
      completedIndices.push(chunk.index);
    } else {
      missingIndices.push(chunk.index);
    }
  }

  // Sort both arrays to ensure sequential order
  completedIndices.sort((a, b) => a - b);
  missingIndices.sort((a, b) => a - b);

  return { completedIndices, missingIndices };
}

/**
 * Stitcher class that combines downloaded chunks into a single video file.
 * Supports full stitching (all chunks present) and partial stitching (skip missing).
 */
export class Stitcher {
  private progress: Map<string, StitchProgress> = new Map();

  /**
   * Stitch all completed chunks for a download into a single video file.
   * Requires all chunks to be in 'completed' status with data available.
   *
   * @param downloadId The download to stitch
   * @returns StitchResult with the final blob or error information
   */
  async stitchChunks(downloadId: string): Promise<StitchResult> {
    try {
      // Get all chunk records for this download
      const chunks = await db.chunks
        .where('downloadId')
        .equals(downloadId)
        .toArray();

      if (chunks.length === 0) {
        return {
          success: false,
          mimeType: '',
          fileSize: 0,
          missingChunks: [],
          error: 'No chunks found for this download',
        };
      }

      // Sort by index for correct order
      chunks.sort((a, b) => a.index - b.index);

      // Determine MIME type from the download record
      const download = await db.downloads.get(downloadId);
      const mimeType = this.getMimeType(download?.videoType || 'mp4');

      // Check that all chunks are completed
      const failedChunks = chunks.filter((c) => c.status !== 'completed');
      if (failedChunks.length > 0) {
        return {
          success: false,
          mimeType,
          fileSize: 0,
          missingChunks: failedChunks.map((c) => c.index),
          error: `Cannot stitch: ${failedChunks.length} chunk(s) are not completed. Missing indices: ${failedChunks.map((c) => c.index).join(', ')}`,
        };
      }

      // Initialize progress
      this.progress.set(downloadId, {
        chunksProcessed: 0,
        totalChunks: chunks.length,
        percentage: 0,
      });

      // Read and concatenate chunk data sequentially
      const buffers: ArrayBuffer[] = [];
      let totalSize = 0;

      for (let i = 0; i < chunks.length; i++) {
        const chunkData = await db.chunkData
          .where('[downloadId+index]')
          .equals([downloadId, chunks[i].index])
          .first();

        if (!chunkData || !chunkData.data) {
          return {
            success: false,
            mimeType,
            fileSize: totalSize,
            missingChunks: [chunks[i].index],
            error: `Missing data for chunk index ${chunks[i].index}`,
          };
        }

        buffers.push(chunkData.data);
        totalSize += chunkData.data.byteLength;

        // Update progress
        this.progress.set(downloadId, {
          chunksProcessed: i + 1,
          totalChunks: chunks.length,
          percentage: Math.floor(((i + 1) / chunks.length) * 100),
        });
      }

      // Create final blob from all buffers
      const blob = new Blob(buffers, { type: mimeType });

      return {
        success: true,
        blob,
        mimeType,
        fileSize: totalSize,
        missingChunks: [],
      };
    } catch (error) {
      return {
        success: false,
        mimeType: '',
        fileSize: 0,
        missingChunks: [],
        error: `Stitching failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  /**
   * Stitch only completed chunks, skipping failed/missing segments.
   * Reports which chunk indices are missing.
   *
   * @param downloadId The download to partially stitch
   * @param skipIndices Optional explicit list of indices to skip (if not provided, auto-detects)
   * @returns StitchResult with partial blob, missing chunks reported
   */
  async stitchPartial(
    downloadId: string,
    skipIndices?: number[]
  ): Promise<StitchResult> {
    try {
      // Get all chunk records for this download
      const chunks = await db.chunks
        .where('downloadId')
        .equals(downloadId)
        .toArray();

      if (chunks.length === 0) {
        return {
          success: false,
          mimeType: '',
          fileSize: 0,
          missingChunks: [],
          error: 'No chunks found for this download',
        };
      }

      // Sort by index for correct order
      chunks.sort((a, b) => a.index - b.index);

      // Determine MIME type
      const download = await db.downloads.get(downloadId);
      const mimeType = this.getMimeType(download?.videoType || 'mp4');

      // Identify missing chunks by checking status and data availability
      const chunkDataRecords = await db.chunkData
        .where('downloadId')
        .equals(downloadId)
        .toArray();

      const dataIndexSet = new Set(chunkDataRecords.map((cd) => cd.index));

      // Build chunk statuses for the pure function
      const chunkStatuses = chunks.map((chunk) => ({
        index: chunk.index,
        status: chunk.status,
        hasData: dataIndexSet.has(chunk.index),
      }));

      // Use the pure function to identify completed vs missing
      const { completedIndices, missingIndices } =
        identifyMissingChunks(chunkStatuses);

      // If explicit skipIndices provided, merge with auto-detected missing
      const effectiveSkipSet = new Set([
        ...missingIndices,
        ...(skipIndices || []),
      ]);

      // Final list of indices to stitch (completed only, in order)
      const indicesToStitch = completedIndices.filter(
        (idx) => !effectiveSkipSet.has(idx)
      );

      if (indicesToStitch.length === 0) {
        return {
          success: false,
          mimeType,
          fileSize: 0,
          missingChunks: missingIndices,
          error: 'No completed chunks available for partial stitching',
        };
      }

      // Initialize progress
      this.progress.set(downloadId, {
        chunksProcessed: 0,
        totalChunks: indicesToStitch.length,
        percentage: 0,
      });

      // Read and concatenate only completed chunk data in sequential order
      const buffers: ArrayBuffer[] = [];
      let totalSize = 0;

      for (let i = 0; i < indicesToStitch.length; i++) {
        const chunkIndex = indicesToStitch[i];
        const chunkData = await db.chunkData
          .where('[downloadId+index]')
          .equals([downloadId, chunkIndex])
          .first();

        if (!chunkData || !chunkData.data) {
          // This shouldn't happen since we verified hasData, but handle gracefully
          continue;
        }

        buffers.push(chunkData.data);
        totalSize += chunkData.data.byteLength;

        // Update progress
        this.progress.set(downloadId, {
          chunksProcessed: i + 1,
          totalChunks: indicesToStitch.length,
          percentage: Math.floor(((i + 1) / indicesToStitch.length) * 100),
        });
      }

      // Create partial blob
      const blob = new Blob(buffers, { type: mimeType });

      // Collect all truly missing/skipped indices for reporting
      const allMissing = [...effectiveSkipSet].sort((a, b) => a - b);

      return {
        success: true,
        blob,
        mimeType,
        fileSize: totalSize,
        missingChunks: allMissing,
      };
    } catch (error) {
      return {
        success: false,
        mimeType: '',
        fileSize: 0,
        missingChunks: [],
        error: `Partial stitching failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  /**
   * Get the current stitching progress for a download.
   */
  getProgress(downloadId: string): StitchProgress {
    return (
      this.progress.get(downloadId) || {
        chunksProcessed: 0,
        totalChunks: 0,
        percentage: 0,
      }
    );
  }

  /**
   * Determine the MIME type based on video type.
   */
  private getMimeType(videoType: string): string {
    switch (videoType) {
      case 'mp4':
      case 'hls':
      case 'dash':
        return 'video/mp4';
      case 'webm':
        return 'video/webm';
      default:
        return 'video/mp4';
    }
  }
}
