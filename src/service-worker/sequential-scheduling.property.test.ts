/**
 * Property-Based Test: Sequential Chunk Scheduling (Property 8)
 *
 * For any download with N chunks and any order of slot completions, the next chunk
 * assigned to a freed slot SHALL always be the lowest-indexed chunk with status
 * 'pending', ensuring chunks are initiated in sequential order.
 *
 * **Validates: Requirements 3.6**
 *
 * Feature: parallel-video-downloader-extension, Property 8: Sequential Chunk Scheduling
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { assignNextChunk } from './parallel-downloader';
import { Chunk, ChunkStatus } from '@shared/types';

/** Helper to create a chunk with a given status */
function createChunk(index: number, status: ChunkStatus, downloadId = 'dl-test'): Chunk {
  return {
    id: `${downloadId}-chunk-${index}`,
    downloadId,
    index,
    startTime: index * 30,
    endTime: (index + 1) * 30,
    byteRangeStart: index * 1000,
    byteRangeEnd: (index + 1) * 1000 - 1,
    status,
    bytesDownloaded: status === 'completed' ? 1000 : 0,
    totalBytes: 1000,
    retryCount: 0,
  };
}

/** Arbitrary for generating a valid chunk status */
const chunkStatusArb: fc.Arbitrary<ChunkStatus> = fc.oneof(
  fc.constant('pending' as ChunkStatus),
  fc.constant('downloading' as ChunkStatus),
  fc.constant('completed' as ChunkStatus),
  fc.constant('failed' as ChunkStatus),
  fc.constant('paused' as ChunkStatus)
);

/** Arbitrary for generating a chunk array with random statuses */
const chunkArrayArb = (minSize: number, maxSize: number) =>
  fc
    .array(chunkStatusArb, { minLength: minSize, maxLength: maxSize })
    .map(statuses => statuses.map((status, index) => createChunk(index, status)));

describe('Property 8: Sequential Chunk Scheduling', () => {
  it('should always return the lowest-indexed pending chunk', () => {
    fc.assert(
      fc.property(chunkArrayArb(1, 100), (chunks) => {
        const result = assignNextChunk(chunks);

        // Find all pending chunks
        const pendingChunks = chunks.filter(c => c.status === 'pending');

        if (pendingChunks.length === 0) {
          // No pending chunks → result should be null
          expect(result).toBeNull();
        } else {
          // There are pending chunks → result should be the one with lowest index
          expect(result).not.toBeNull();
          const lowestPendingIndex = Math.min(...pendingChunks.map(c => c.index));
          expect(result!.index).toBe(lowestPendingIndex);
        }
      }),
      { numRuns: 200 }
    );
  });

  it('should never return a non-pending chunk', () => {
    fc.assert(
      fc.property(chunkArrayArb(1, 100), (chunks) => {
        const result = assignNextChunk(chunks);

        if (result !== null) {
          expect(result.status).toBe('pending');
        }
      }),
      { numRuns: 200 }
    );
  });

  it('should return null if and only if no pending chunks exist', () => {
    fc.assert(
      fc.property(chunkArrayArb(1, 50), (chunks) => {
        const result = assignNextChunk(chunks);
        const hasPending = chunks.some(c => c.status === 'pending');

        if (hasPending) {
          expect(result).not.toBeNull();
        } else {
          expect(result).toBeNull();
        }
      }),
      { numRuns: 200 }
    );
  });

  it('should be consistent regardless of chunk array order', () => {
    fc.assert(
      fc.property(
        chunkArrayArb(2, 50),
        fc.nat(),
        (chunks, seed) => {
          // Shuffle the chunks array
          const shuffled = [...chunks].sort(() => (seed % 2 === 0 ? -1 : 1));

          const resultOriginal = assignNextChunk(chunks);
          const resultShuffled = assignNextChunk(shuffled);

          // Both should identify the same chunk (by index)
          if (resultOriginal === null) {
            expect(resultShuffled).toBeNull();
          } else {
            expect(resultShuffled).not.toBeNull();
            expect(resultShuffled!.index).toBe(resultOriginal!.index);
          }
        }
      ),
      { numRuns: 200 }
    );
  });

  it('should simulate slot-freeing and always pick next sequential pending chunk', () => {
    fc.assert(
      fc.property(
        // Generate total chunk count and initial concurrency
        fc.integer({ min: 5, max: 50 }),
        fc.integer({ min: 1, max: 10 }),
        (totalChunks, concurrency) => {
          // Start with all chunks pending
          const chunks: Chunk[] = Array.from({ length: totalChunks }, (_, i) =>
            createChunk(i, 'pending')
          );

          let nextExpectedIndex = 0;

          // Simulate filling initial slots
          for (let i = 0; i < Math.min(concurrency, totalChunks); i++) {
            const next = assignNextChunk(chunks);
            expect(next).not.toBeNull();
            expect(next!.index).toBe(nextExpectedIndex);
            chunks[next!.index].status = 'downloading';
            nextExpectedIndex++;
          }

          // Simulate slot completions in random order and refilling
          const downloadingIndices = chunks
            .filter(c => c.status === 'downloading')
            .map(c => c.index);

          for (const completedIndex of downloadingIndices) {
            // Complete a chunk
            chunks[completedIndex].status = 'completed';

            // Assign next chunk to freed slot
            const next = assignNextChunk(chunks);
            if (next !== null) {
              expect(next.index).toBe(nextExpectedIndex);
              chunks[next.index].status = 'downloading';
              nextExpectedIndex++;
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
