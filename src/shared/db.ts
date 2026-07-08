/**
 * IndexedDB persistence layer using Dexie.js for the Parallel Video Downloader Extension.
 * Provides typed database schema and CRUD helper functions for all tables.
 *
 * Tables:
 * - downloads: Tracks download lifecycle and metadata
 * - chunks: Tracks individual chunk status and byte ranges
 * - chunkData: Stores raw binary chunk data (separate for performance)
 * - detectedVideos: Stores detected video metadata per tab/page
 * - settings: Key-value settings store
 */

import Dexie, { type Table } from 'dexie';
import type { VideoType, ChunkStatus, QualityOption } from './types';

// ─── Record Interfaces ────────────────────────────────────────────────────────

export interface DownloadRecord {
  id: string;
  videoId: string;
  pageUrl: string;
  sourceUrl: string;
  videoType: VideoType;
  quality: QualityOption;
  totalChunks: number;
  totalExpectedBytes: number;
  totalDuration: number;
  status: 'downloading' | 'paused' | 'completed' | 'cancelled' | 'stitching';
  bytesDownloaded: number;
  completedChunks: number;
  failedChunks: number;
  createdAt: number;
  updatedAt: number;
}

export interface ChunkRecord {
  id: string;
  downloadId: string;
  index: number;
  startTime: number;
  endTime: number;
  byteRangeStart: number;
  byteRangeEnd: number;
  status: ChunkStatus;
  bytesDownloaded: number;
  totalBytes: number;
  retryCount: number;
  lastAttemptAt?: number;
}

export interface ChunkDataRecord {
  id: string;
  downloadId: string;
  index: number;
  data: ArrayBuffer;
}

export interface DetectedVideoRecord {
  id: string;
  tabId: number;
  pageUrl: string;
  sourceUrl: string;
  type: VideoType;
  duration?: number;
  estimatedSize?: number;
  qualities: QualityOption[];
  detectedAt: number;
  status: 'available' | 'unavailable';
}

export interface SettingsRecord {
  key: string;
  value: any;
}

// ─── Database Class ───────────────────────────────────────────────────────────

export class ParallelVideoDownloaderDB extends Dexie {
  downloads!: Table<DownloadRecord, string>;
  chunks!: Table<ChunkRecord, string>;
  chunkData!: Table<ChunkDataRecord, string>;
  detectedVideos!: Table<DetectedVideoRecord, string>;
  settings!: Table<SettingsRecord, string>;

  constructor() {
    super('ParallelVideoDownloaderDB');

    this.version(1).stores({
      downloads: 'id, videoId, status, createdAt',
      chunks: 'id, downloadId, [downloadId+index], status',
      chunkData: 'id, downloadId, [downloadId+index]',
      detectedVideos: 'id, tabId, pageUrl, detectedAt',
      settings: 'key',
    });
  }
}

// Singleton database instance
export const db = new ParallelVideoDownloaderDB();

// ─── Downloads CRUD ───────────────────────────────────────────────────────────

export const downloadsTable = {
  /** Create a new download record */
  async create(record: DownloadRecord): Promise<string> {
    return db.downloads.add(record);
  },

  /** Get a download by primary key */
  async getById(id: string): Promise<DownloadRecord | undefined> {
    return db.downloads.get(id);
  },

  /** Update a download record (partial update) */
  async update(id: string, changes: Partial<DownloadRecord>): Promise<number> {
    return db.downloads.update(id, changes);
  },

  /** Delete a download by primary key */
  async delete(id: string): Promise<void> {
    return db.downloads.delete(id);
  },

  /** Query downloads by videoId index */
  async getByVideoId(videoId: string): Promise<DownloadRecord[]> {
    return db.downloads.where('videoId').equals(videoId).toArray();
  },

  /** Query downloads by status index */
  async getByStatus(
    status: DownloadRecord['status']
  ): Promise<DownloadRecord[]> {
    return db.downloads.where('status').equals(status).toArray();
  },

  /** Get all downloads ordered by createdAt */
  async getAll(): Promise<DownloadRecord[]> {
    return db.downloads.orderBy('createdAt').toArray();
  },
};

// ─── Chunks CRUD ──────────────────────────────────────────────────────────────

export const chunksTable = {
  /** Create a new chunk record */
  async create(record: ChunkRecord): Promise<string> {
    return db.chunks.add(record);
  },

  /** Bulk create chunk records */
  async bulkCreate(records: ChunkRecord[]): Promise<string[]> {
    return db.chunks.bulkAdd(records, { allKeys: true }) as Promise<string[]>;
  },

  /** Get a chunk by primary key */
  async getById(id: string): Promise<ChunkRecord | undefined> {
    return db.chunks.get(id);
  },

  /** Update a chunk record (partial update) */
  async update(id: string, changes: Partial<ChunkRecord>): Promise<number> {
    return db.chunks.update(id, changes);
  },

  /** Delete a chunk by primary key */
  async delete(id: string): Promise<void> {
    return db.chunks.delete(id);
  },

  /** Query chunks by downloadId index */
  async getByDownloadId(downloadId: string): Promise<ChunkRecord[]> {
    return db.chunks.where('downloadId').equals(downloadId).toArray();
  },

  /** Query a specific chunk by downloadId and index (compound index) */
  async getByDownloadIdAndIndex(
    downloadId: string,
    index: number
  ): Promise<ChunkRecord | undefined> {
    return db.chunks.where('[downloadId+index]').equals([downloadId, index]).first();
  },

  /** Query chunks by status index */
  async getByStatus(status: ChunkStatus): Promise<ChunkRecord[]> {
    return db.chunks.where('status').equals(status).toArray();
  },

  /** Delete all chunks for a given downloadId */
  async deleteByDownloadId(downloadId: string): Promise<number> {
    return db.chunks.where('downloadId').equals(downloadId).delete();
  },
};

// ─── ChunkData CRUD ───────────────────────────────────────────────────────────

export const chunkDataTable = {
  /** Create a new chunk data record */
  async create(record: ChunkDataRecord): Promise<string> {
    return db.chunkData.add(record);
  },

  /** Bulk create chunk data records */
  async bulkCreate(records: ChunkDataRecord[]): Promise<string[]> {
    return db.chunkData.bulkAdd(records, { allKeys: true }) as Promise<string[]>;
  },

  /** Get chunk data by primary key */
  async getById(id: string): Promise<ChunkDataRecord | undefined> {
    return db.chunkData.get(id);
  },

  /** Update a chunk data record (partial update) */
  async update(
    id: string,
    changes: Partial<ChunkDataRecord>
  ): Promise<number> {
    return db.chunkData.update(id, changes);
  },

  /** Delete chunk data by primary key */
  async delete(id: string): Promise<void> {
    return db.chunkData.delete(id);
  },

  /** Query chunk data by downloadId index */
  async getByDownloadId(downloadId: string): Promise<ChunkDataRecord[]> {
    return db.chunkData.where('downloadId').equals(downloadId).toArray();
  },

  /** Query specific chunk data by downloadId and index (compound index) */
  async getByDownloadIdAndIndex(
    downloadId: string,
    index: number
  ): Promise<ChunkDataRecord | undefined> {
    return db.chunkData
      .where('[downloadId+index]')
      .equals([downloadId, index])
      .first();
  },

  /** Delete all chunk data for a given downloadId */
  async deleteByDownloadId(downloadId: string): Promise<number> {
    return db.chunkData.where('downloadId').equals(downloadId).delete();
  },
};

// ─── DetectedVideos CRUD ──────────────────────────────────────────────────────

export const detectedVideosTable = {
  /** Create a new detected video record */
  async create(record: DetectedVideoRecord): Promise<string> {
    return db.detectedVideos.add(record);
  },

  /** Bulk create detected video records */
  async bulkCreate(records: DetectedVideoRecord[]): Promise<string[]> {
    return db.detectedVideos.bulkAdd(records, { allKeys: true }) as Promise<string[]>;
  },

  /** Get a detected video by primary key */
  async getById(id: string): Promise<DetectedVideoRecord | undefined> {
    return db.detectedVideos.get(id);
  },

  /** Update a detected video record (partial update) */
  async update(
    id: string,
    changes: Partial<DetectedVideoRecord>
  ): Promise<number> {
    return db.detectedVideos.update(id, changes);
  },

  /** Delete a detected video by primary key */
  async delete(id: string): Promise<void> {
    return db.detectedVideos.delete(id);
  },

  /** Query detected videos by tabId index */
  async getByTabId(tabId: number): Promise<DetectedVideoRecord[]> {
    return db.detectedVideos.where('tabId').equals(tabId).toArray();
  },

  /** Query detected videos by pageUrl index */
  async getByPageUrl(pageUrl: string): Promise<DetectedVideoRecord[]> {
    return db.detectedVideos.where('pageUrl').equals(pageUrl).toArray();
  },

  /** Get all detected videos ordered by detectedAt */
  async getAll(): Promise<DetectedVideoRecord[]> {
    return db.detectedVideos.orderBy('detectedAt').toArray();
  },

  /** Delete all detected videos for a given tabId */
  async deleteByTabId(tabId: number): Promise<number> {
    return db.detectedVideos.where('tabId').equals(tabId).delete();
  },
};

// ─── Settings CRUD ────────────────────────────────────────────────────────────

export const settingsTable = {
  /** Create or replace a settings entry */
  async set(key: string, value: any): Promise<string> {
    return db.settings.put({ key, value });
  },

  /** Get a setting by key */
  async get(key: string): Promise<any | undefined> {
    const record = await db.settings.get(key);
    return record?.value;
  },

  /** Delete a setting by key */
  async delete(key: string): Promise<void> {
    return db.settings.delete(key);
  },

  /** Get all settings */
  async getAll(): Promise<SettingsRecord[]> {
    return db.settings.toArray();
  },
};
