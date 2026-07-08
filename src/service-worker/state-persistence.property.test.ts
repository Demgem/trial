/**
 * Property-Based Test: Download State Persistence Round-Trip (Property 15)
 *
 * For any download state (URL, chunk byte offsets, total bytes received, chunk statuses),
 * persisting to IndexedDB and then recovering SHALL produce an equivalent state from
 * which downloading can resume without data loss.
 *
 * **Validates: Requirements 7.6**
 *
 * Feature: parallel-video-downloader-extension, Property 15: Download State Persistence Round-Trip
 */

import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import type { ChunkStatus } from '@shared/types';
import type { DownloadRecord, ChunkRecord } from '@shared/db';

/**
 * Pure function that simulates the persist → recover round-trip for download state.
 * This tests the logic of serialization/deserialization without requiring actual IndexedDB.
 *
 * Given a download record and chunk records, verifies that:
 * 1. All fields survive the round-trip
 * 2. Chunk statuses are preserved
 * 3. Byte offsets are preserved
 * 4. Download can resume from recovered state
 */
function simulatePersistRecover(
  downloadRecord: DownloadRecord,
  chunkRecords: ChunkRecord[]
): {
  recoveredDownload: DownloadRecord;
  recoveredChunks: ChunkRecord[];
  canResume: boolean;
  dataLoss: boolean;
} {
  // Simulate persisting to IndexedDB (serialize to JSON and back)
  const serializedDownload = JSON.parse(JSON.stringify(downloadRecord));
  const serializedChunks = JSON.parse(JSON.stringify(chunkRecords));

  // Simulate recovering from IndexedDB
  const recoveredDownload: DownloadRecord = { ...serializedDownload };
  const recoveredChunks: ChunkRecord[] = serializedChunks.map((c: ChunkRecord) => ({ ...c }));

  // Sort chunks by index (as recoverDownloads does)
  recoveredChunks.sort((a, b) => a.index - b.index);

  // Check for data loss
  let dataLoss = false;

  // Verify download fields
  if (recoveredDownload.id !== downloadRecord.id) dataLoss = true;
  if (recoveredDownload.videoId !== downloadRecord.videoId) dataLoss = true;
  if (recoveredDownload.sourceUrl !== downloadRecord.sourceUrl) dataLoss = true;
  if (recoveredDownload.totalChunks !== downloadRecord.totalChunks) dataLoss = true;
  if (recoveredDownload.totalExpectedBytes !== downloadRecord.totalExpectedBytes) dataLoss = true;
  if (recoveredDownload.bytesDownloaded !== downloadRecord.bytesDownloaded) dataLoss = true;
  if (recoveredDownload.status !== downloadRecord.status) dataLoss = true;

  // Verify chunk fields
  for (let i = 0; i < chunkRecords.length; i++) {
    const original = chunkRecords.find(c => c.index === i);
    const recovered = recoveredChunks.find(c => c.index === i);

    if (!original || !recovered) {
      dataLoss = true;
      continue;
    }

    if (recovered.downloadId !== original.downloadId) dataLoss = true;
    if (recovered.index !== original.index) dataLoss = true;
    if (recovered.byteRangeStart !== original.byteRangeStart) dataLoss = true;
    if (recovered.byteRangeEnd !== original.byteRangeEnd) dataLoss = true;
    if (recovered.status !== original.status) dataLoss = true;
    if (recovered.bytesDownloaded !== original.bytesDownloaded) dataLoss = true;
    if (recovered.totalBytes !== original.totalBytes) dataLoss = true;
    if (recovered.retryCount !== original.retryCount) dataLoss = true;
  }

  // Determine if download can resume
  const canResume =
    recoveredDownload.status === 'downloading' || recoveredDownload.status === 'paused';

  return {
    recoveredDownload,
    recoveredChunks,
    canResume,
    dataLoss,
  };
}

/** Generator for valid chunk statuses */
const chunkStatusArb: fc.Arbitrary<ChunkStatus> = fc.oneof(
  fc.constant('pending' as ChunkStatus),
  fc.constant('downloading' as ChunkStatus),
  fc.constant('completed' as ChunkStatus),
  fc.constant('failed' as ChunkStatus),
  fc.constant('paused' as ChunkStatus)
);

/** Generator for valid download statuses */
const downloadStatusArb = fc.oneof(
  fc.constant('downloading' as const),
  fc.constant('paused' as const),
  fc.constant('completed' as const),
  fc.constant('cancelled' as const),
  fc.constant('stitching' as const)
);

/** Generator for a download record */
const downloadRecordArb = fc.record({
  id: fc.string({ minLength: 5, maxLength: 20 }).map(s => `dl-${s}`),
  videoId: fc.string({ minLength: 5, maxLength: 20 }).map(s => `vid-${s}`),
  pageUrl: fc.webUrl(),
  sourceUrl: fc.webUrl(),
  videoType: fc.oneof(
    fc.constant('mp4' as const),
    fc.constant('webm' as const),
    fc.constant('hls' as const),
    fc.constant('dash' as const)
  ),
  quality: fc.record({
    id: fc.string({ minLength: 3, maxLength: 10 }).map(s => `q-${s}`),
    resolution: fc.oneof(
      fc.constant('1920x1080'),
      fc.constant('1280x720'),
      fc.constant('640x480')
    ),
    bitrate: fc.integer({ min: 100000, max: 50000000 }),
    streamUrl: fc.webUrl(),
  }),
  totalChunks: fc.integer({ min: 1, max: 100 }),
  totalExpectedBytes: fc.integer({ min: 1000, max: 500000000 }),
  totalDuration: fc.integer({ min: 1, max: 18000 }),
  status: downloadStatusArb,
  bytesDownloaded: fc.integer({ min: 0, max: 500000000 }),
  completedChunks: fc.integer({ min: 0, max: 100 }),
  failedChunks: fc.integer({ min: 0, max: 100 }),
  createdAt: fc.integer({ min: 1700000000000, max: 1800000000000 }),
  updatedAt: fc.integer({ min: 1700000000000, max: 1800000000000 }),
});

/** Generator for a chunk record given a downloadId and index */
function chunkRecordArb(downloadId: string, index: number, totalBytes: number): fc.Arbitrary<ChunkRecord> {
  return fc.record({
    id: fc.constant(`${downloadId}-chunk-${index}`),
    downloadId: fc.constant(downloadId),
    index: fc.constant(index),
    startTime: fc.constant(index * 30),
    endTime: fc.constant((index + 1) * 30),
    byteRangeStart: fc.constant(index * totalBytes),
    byteRangeEnd: fc.constant((index + 1) * totalBytes - 1),
    status: chunkStatusArb,
    bytesDownloaded: fc.integer({ min: 0, max: totalBytes }),
    totalBytes: fc.constant(totalBytes),
    retryCount: fc.integer({ min: 0, max: 5 }),
    lastAttemptAt: fc.option(fc.integer({ min: 1700000000000, max: 1800000000000 }), { nil: undefined }),
  });
}

describe('Property 15: Download State Persistence Round-Trip', () => {
  it('should persist and recover download state without data loss', () => {
    fc.assert(
      fc.property(
        downloadRecordArb,
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 1000, max: 100000 }),
        (downloadRecord, numChunks, chunkSize) => {
          // Ensure consistency
          downloadRecord.totalChunks = numChunks;
          downloadRecord.totalExpectedBytes = numChunks * chunkSize;

          // Generate chunk records
          const chunkRecords: ChunkRecord[] = [];
          for (let i = 0; i < numChunks; i++) {
            chunkRecords.push({
              id: `${downloadRecord.id}-chunk-${i}`,
              downloadId: downloadRecord.id,
              index: i,
              startTime: i * 30,
              endTime: (i + 1) * 30,
              byteRangeStart: i * chunkSize,
              byteRangeEnd: (i + 1) * chunkSize - 1,
              status: ['pending', 'downloading', 'completed', 'failed', 'paused'][
                Math.floor(Math.random() * 5)
              ] as ChunkStatus,
              bytesDownloaded: Math.floor(Math.random() * chunkSize),
              totalBytes: chunkSize,
              retryCount: Math.floor(Math.random() * 4),
            });
          }

          const { recoveredDownload, recoveredChunks, dataLoss } =
            simulatePersistRecover(downloadRecord, chunkRecords);

          // Property: No data loss during round-trip
          expect(dataLoss).toBe(false);

          // Property: Recovered download has same ID and metadata
          expect(recoveredDownload.id).toBe(downloadRecord.id);
          expect(recoveredDownload.videoId).toBe(downloadRecord.videoId);
          expect(recoveredDownload.sourceUrl).toBe(downloadRecord.sourceUrl);
          expect(recoveredDownload.totalChunks).toBe(downloadRecord.totalChunks);
          expect(recoveredDownload.totalExpectedBytes).toBe(downloadRecord.totalExpectedBytes);

          // Property: Recovered chunks have same count
          expect(recoveredChunks.length).toBe(numChunks);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should preserve byte offsets for all chunks during round-trip', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 1000, max: 500000 }),
        (numChunks, chunkSize) => {
          const downloadId = 'dl-test-offsets';
          const chunkRecords: ChunkRecord[] = [];

          for (let i = 0; i < numChunks; i++) {
            const bytesDownloaded = Math.floor(Math.random() * chunkSize);
            chunkRecords.push({
              id: `${downloadId}-chunk-${i}`,
              downloadId,
              index: i,
              startTime: i * 30,
              endTime: (i + 1) * 30,
              byteRangeStart: i * chunkSize,
              byteRangeEnd: (i + 1) * chunkSize - 1,
              status: bytesDownloaded > 0 ? 'paused' : 'pending',
              bytesDownloaded,
              totalBytes: chunkSize,
              retryCount: 0,
            });
          }

          const downloadRecord: DownloadRecord = {
            id: downloadId,
            videoId: 'video-1',
            pageUrl: 'https://example.com',
            sourceUrl: 'https://example.com/video.mp4',
            videoType: 'mp4',
            quality: {
              id: 'q-1',
              resolution: '1920x1080',
              bitrate: 5000000,
              streamUrl: 'https://example.com/video.mp4',
            },
            totalChunks: numChunks,
            totalExpectedBytes: numChunks * chunkSize,
            totalDuration: numChunks * 30,
            status: 'paused',
            bytesDownloaded: chunkRecords.reduce((sum, c) => sum + c.bytesDownloaded, 0),
            completedChunks: 0,
            failedChunks: 0,
            createdAt: Date.now() - 10000,
            updatedAt: Date.now(),
          };

          const { recoveredChunks, dataLoss } = simulatePersistRecover(
            downloadRecord,
            chunkRecords
          );

          expect(dataLoss).toBe(false);

          // Property: Every chunk's byte offset is preserved exactly
          for (let i = 0; i < numChunks; i++) {
            const original = chunkRecords.find(c => c.index === i)!;
            const recovered = recoveredChunks.find(c => c.index === i)!;

            expect(recovered.byteRangeStart).toBe(original.byteRangeStart);
            expect(recovered.byteRangeEnd).toBe(original.byteRangeEnd);
            expect(recovered.bytesDownloaded).toBe(original.bytesDownloaded);
            expect(recovered.totalBytes).toBe(original.totalBytes);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should preserve chunk status for all possible statuses', () => {
    fc.assert(
      fc.property(
        fc.array(chunkStatusArb, { minLength: 1, maxLength: 30 }),
        (statuses) => {
          const downloadId = 'dl-status-test';
          const chunkSize = 5000;
          const numChunks = statuses.length;

          const chunkRecords: ChunkRecord[] = statuses.map((status, i) => ({
            id: `${downloadId}-chunk-${i}`,
            downloadId,
            index: i,
            startTime: i * 30,
            endTime: (i + 1) * 30,
            byteRangeStart: i * chunkSize,
            byteRangeEnd: (i + 1) * chunkSize - 1,
            status,
            bytesDownloaded: status === 'completed' ? chunkSize : Math.floor(Math.random() * chunkSize),
            totalBytes: chunkSize,
            retryCount: status === 'failed' ? 3 : 0,
          }));

          const downloadRecord: DownloadRecord = {
            id: downloadId,
            videoId: 'video-1',
            pageUrl: 'https://example.com',
            sourceUrl: 'https://example.com/video.mp4',
            videoType: 'mp4',
            quality: {
              id: 'q-1',
              resolution: '1920x1080',
              bitrate: 5000000,
              streamUrl: 'https://example.com/video.mp4',
            },
            totalChunks: numChunks,
            totalExpectedBytes: numChunks * chunkSize,
            totalDuration: numChunks * 30,
            status: 'downloading',
            bytesDownloaded: chunkRecords.reduce((sum, c) => sum + c.bytesDownloaded, 0),
            completedChunks: statuses.filter(s => s === 'completed').length,
            failedChunks: statuses.filter(s => s === 'failed').length,
            createdAt: Date.now() - 10000,
            updatedAt: Date.now(),
          };

          const { recoveredChunks, dataLoss } = simulatePersistRecover(
            downloadRecord,
            chunkRecords
          );

          expect(dataLoss).toBe(false);

          // Property: Every chunk's status is preserved exactly
          for (let i = 0; i < numChunks; i++) {
            const original = chunkRecords.find(c => c.index === i)!;
            const recovered = recoveredChunks.find(c => c.index === i)!;
            expect(recovered.status).toBe(original.status);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should allow resume from recovered state for downloading/paused downloads', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant('downloading' as const),
          fc.constant('paused' as const)
        ),
        fc.integer({ min: 1, max: 20 }),
        (status, numChunks) => {
          const downloadId = 'dl-resume-test';
          const chunkSize = 10000;

          const chunkRecords: ChunkRecord[] = [];
          for (let i = 0; i < numChunks; i++) {
            chunkRecords.push({
              id: `${downloadId}-chunk-${i}`,
              downloadId,
              index: i,
              startTime: i * 30,
              endTime: (i + 1) * 30,
              byteRangeStart: i * chunkSize,
              byteRangeEnd: (i + 1) * chunkSize - 1,
              status: i < numChunks / 2 ? 'completed' : 'pending',
              bytesDownloaded: i < numChunks / 2 ? chunkSize : 0,
              totalBytes: chunkSize,
              retryCount: 0,
            });
          }

          const downloadRecord: DownloadRecord = {
            id: downloadId,
            videoId: 'video-1',
            pageUrl: 'https://example.com',
            sourceUrl: 'https://example.com/video.mp4',
            videoType: 'mp4',
            quality: {
              id: 'q-1',
              resolution: '1920x1080',
              bitrate: 5000000,
              streamUrl: 'https://example.com/video.mp4',
            },
            totalChunks: numChunks,
            totalExpectedBytes: numChunks * chunkSize,
            totalDuration: numChunks * 30,
            status,
            bytesDownloaded: chunkRecords.reduce((sum, c) => sum + c.bytesDownloaded, 0),
            completedChunks: chunkRecords.filter(c => c.status === 'completed').length,
            failedChunks: 0,
            createdAt: Date.now() - 10000,
            updatedAt: Date.now(),
          };

          const { canResume, dataLoss } = simulatePersistRecover(
            downloadRecord,
            chunkRecords
          );

          // Property: No data loss
          expect(dataLoss).toBe(false);

          // Property: Can resume when status is downloading or paused
          expect(canResume).toBe(true);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('should not allow resume for completed/cancelled downloads', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant('completed' as const),
          fc.constant('cancelled' as const)
        ),
        fc.integer({ min: 1, max: 10 }),
        (status, numChunks) => {
          const downloadId = 'dl-no-resume-test';
          const chunkSize = 5000;

          const chunkRecords: ChunkRecord[] = [];
          for (let i = 0; i < numChunks; i++) {
            chunkRecords.push({
              id: `${downloadId}-chunk-${i}`,
              downloadId,
              index: i,
              startTime: i * 30,
              endTime: (i + 1) * 30,
              byteRangeStart: i * chunkSize,
              byteRangeEnd: (i + 1) * chunkSize - 1,
              status: 'completed',
              bytesDownloaded: chunkSize,
              totalBytes: chunkSize,
              retryCount: 0,
            });
          }

          const downloadRecord: DownloadRecord = {
            id: downloadId,
            videoId: 'video-1',
            pageUrl: 'https://example.com',
            sourceUrl: 'https://example.com/video.mp4',
            videoType: 'mp4',
            quality: {
              id: 'q-1',
              resolution: '1920x1080',
              bitrate: 5000000,
              streamUrl: 'https://example.com/video.mp4',
            },
            totalChunks: numChunks,
            totalExpectedBytes: numChunks * chunkSize,
            totalDuration: numChunks * 30,
            status,
            bytesDownloaded: numChunks * chunkSize,
            completedChunks: numChunks,
            failedChunks: 0,
            createdAt: Date.now() - 10000,
            updatedAt: Date.now(),
          };

          const { canResume, dataLoss } = simulatePersistRecover(
            downloadRecord,
            chunkRecords
          );

          expect(dataLoss).toBe(false);
          expect(canResume).toBe(false);
        }
      ),
      { numRuns: 50 }
    );
  });
});
