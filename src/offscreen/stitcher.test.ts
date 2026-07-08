/**
 * Unit tests for the Stitcher - focusing on identifyMissingChunks and partial stitching.
 */

import { describe, it, expect } from 'vitest';
import { identifyMissingChunks } from './stitcher';

describe('identifyMissingChunks', () => {
  it('should return all indices as completed when all chunks are completed with data', () => {
    const chunkStatuses = [
      { index: 0, status: 'completed', hasData: true },
      { index: 1, status: 'completed', hasData: true },
      { index: 2, status: 'completed', hasData: true },
    ];

    const result = identifyMissingChunks(chunkStatuses);

    expect(result.completedIndices).toEqual([0, 1, 2]);
    expect(result.missingIndices).toEqual([]);
  });

  it('should identify failed chunks as missing', () => {
    const chunkStatuses = [
      { index: 0, status: 'completed', hasData: true },
      { index: 1, status: 'failed', hasData: false },
      { index: 2, status: 'completed', hasData: true },
      { index: 3, status: 'failed', hasData: false },
    ];

    const result = identifyMissingChunks(chunkStatuses);

    expect(result.completedIndices).toEqual([0, 2]);
    expect(result.missingIndices).toEqual([1, 3]);
  });

  it('should identify chunks with completed status but no data as missing', () => {
    const chunkStatuses = [
      { index: 0, status: 'completed', hasData: true },
      { index: 1, status: 'completed', hasData: false }, // No data despite completed status
      { index: 2, status: 'completed', hasData: true },
    ];

    const result = identifyMissingChunks(chunkStatuses);

    expect(result.completedIndices).toEqual([0, 2]);
    expect(result.missingIndices).toEqual([1]);
  });

  it('should handle all chunks being missing/failed', () => {
    const chunkStatuses = [
      { index: 0, status: 'failed', hasData: false },
      { index: 1, status: 'failed', hasData: false },
      { index: 2, status: 'pending', hasData: false },
    ];

    const result = identifyMissingChunks(chunkStatuses);

    expect(result.completedIndices).toEqual([]);
    expect(result.missingIndices).toEqual([0, 1, 2]);
  });

  it('should handle empty input', () => {
    const result = identifyMissingChunks([]);

    expect(result.completedIndices).toEqual([]);
    expect(result.missingIndices).toEqual([]);
  });

  it('should return indices sorted in ascending order regardless of input order', () => {
    const chunkStatuses = [
      { index: 5, status: 'completed', hasData: true },
      { index: 2, status: 'failed', hasData: false },
      { index: 0, status: 'completed', hasData: true },
      { index: 4, status: 'failed', hasData: false },
      { index: 3, status: 'completed', hasData: true },
      { index: 1, status: 'completed', hasData: true },
    ];

    const result = identifyMissingChunks(chunkStatuses);

    expect(result.completedIndices).toEqual([0, 1, 3, 5]);
    expect(result.missingIndices).toEqual([2, 4]);
  });

  it('should treat pending/downloading/paused chunks as missing', () => {
    const chunkStatuses = [
      { index: 0, status: 'completed', hasData: true },
      { index: 1, status: 'downloading', hasData: false },
      { index: 2, status: 'pending', hasData: false },
      { index: 3, status: 'paused', hasData: false },
      { index: 4, status: 'completed', hasData: true },
    ];

    const result = identifyMissingChunks(chunkStatuses);

    expect(result.completedIndices).toEqual([0, 4]);
    expect(result.missingIndices).toEqual([1, 2, 3]);
  });

  it('should handle a single completed chunk', () => {
    const chunkStatuses = [{ index: 0, status: 'completed', hasData: true }];

    const result = identifyMissingChunks(chunkStatuses);

    expect(result.completedIndices).toEqual([0]);
    expect(result.missingIndices).toEqual([]);
  });

  it('should handle a single failed chunk', () => {
    const chunkStatuses = [{ index: 0, status: 'failed', hasData: false }];

    const result = identifyMissingChunks(chunkStatuses);

    expect(result.completedIndices).toEqual([]);
    expect(result.missingIndices).toEqual([0]);
  });
});
