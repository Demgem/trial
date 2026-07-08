/**
 * Unit tests for the Video Registry module.
 *
 * Tests video listing, capping at MAX_VIDEOS_PER_PAGE, availability management,
 * and event emission behavior.
 *
 * Requirements: 1.4, 1.6, 1.7
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import type { DetectedVideo } from '@shared/types';

// Mock the db module before importing the registry
vi.mock('@shared/db', () => ({
  detectedVideosTable: {
    create: vi.fn().mockResolvedValue('mock-id'),
    update: vi.fn().mockResolvedValue(1),
    getAll: vi.fn().mockResolvedValue([]),
    deleteByTabId: vi.fn().mockResolvedValue(0),
  },
}));

import {
  addDetectedVideo,
  listDetectedVideos,
  getVideoById,
  markVideoUnavailable,
  removeVideosForTab,
  clearRegistry,
  onVideoDetected,
  offVideoDetected,
  loadPersistedVideos,
} from './video-registry';

import { detectedVideosTable } from '@shared/db';
import { MAX_VIDEOS_PER_PAGE } from '@shared/constants';

/**
 * Helper to create a DetectedVideo for testing.
 */
function createTestVideo(overrides: Partial<DetectedVideo> = {}): DetectedVideo {
  return {
    id: `vid_${Math.random().toString(36).substring(2, 10)}`,
    tabId: 1,
    pageUrl: 'https://example.com/page',
    sourceUrl: 'https://example.com/video.mp4',
    type: 'mp4',
    qualities: [],
    detectedAt: Date.now(),
    status: 'available',
    ...overrides,
  };
}

describe('VideoRegistry', () => {
  beforeEach(() => {
    clearRegistry();
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('addDetectedVideo', () => {
    it('should add a video to the registry for a tab', async () => {
      const video = createTestVideo({ tabId: 1 });
      await addDetectedVideo(video);

      const videos = listDetectedVideos(1);
      expect(videos).toHaveLength(1);
      expect(videos[0]).toEqual(video);
    });

    it('should persist the video to IndexedDB', async () => {
      const video = createTestVideo({ tabId: 1 });
      await addDetectedVideo(video);

      expect(detectedVideosTable.create).toHaveBeenCalledWith(
        expect.objectContaining({
          id: video.id,
          tabId: video.tabId,
          sourceUrl: video.sourceUrl,
        })
      );
    });

    it('should not add videos beyond MAX_VIDEOS_PER_PAGE cap', async () => {
      // Add exactly MAX_VIDEOS_PER_PAGE videos
      for (let i = 0; i < MAX_VIDEOS_PER_PAGE; i++) {
        await addDetectedVideo(createTestVideo({ tabId: 1, id: `vid_${i}` }));
      }

      // Try to add one more
      const extraVideo = createTestVideo({ tabId: 1, id: 'vid_extra' });
      await addDetectedVideo(extraVideo);

      const videos = listDetectedVideos(1);
      expect(videos).toHaveLength(MAX_VIDEOS_PER_PAGE);
      expect(videos.find((v) => v.id === 'vid_extra')).toBeUndefined();
    });

    it('should not add duplicate videos with the same ID', async () => {
      const video = createTestVideo({ tabId: 1, id: 'vid_dup' });
      await addDetectedVideo(video);
      await addDetectedVideo(video);

      const videos = listDetectedVideos(1);
      expect(videos).toHaveLength(1);
    });

    it('should emit detection event when a video is added', async () => {
      const listener = vi.fn();
      onVideoDetected(listener);

      const video = createTestVideo({ tabId: 1 });
      await addDetectedVideo(video);

      // Event is emitted via setTimeout(0)
      vi.runAllTimers();

      expect(listener).toHaveBeenCalledWith(video);

      offVideoDetected(listener);
    });

    it('should not emit detection event when video exceeds cap', async () => {
      const listener = vi.fn();
      onVideoDetected(listener);

      for (let i = 0; i < MAX_VIDEOS_PER_PAGE; i++) {
        await addDetectedVideo(createTestVideo({ tabId: 1, id: `vid_${i}` }));
      }
      vi.runAllTimers();
      listener.mockClear();

      // This should be silently discarded
      await addDetectedVideo(createTestVideo({ tabId: 1, id: 'vid_extra' }));
      vi.runAllTimers();

      expect(listener).not.toHaveBeenCalled();

      offVideoDetected(listener);
    });

    it('should track videos independently per tab', async () => {
      await addDetectedVideo(createTestVideo({ tabId: 1, id: 'vid_tab1' }));
      await addDetectedVideo(createTestVideo({ tabId: 2, id: 'vid_tab2' }));

      expect(listDetectedVideos(1)).toHaveLength(1);
      expect(listDetectedVideos(2)).toHaveLength(1);
      expect(listDetectedVideos(1)[0].id).toBe('vid_tab1');
      expect(listDetectedVideos(2)[0].id).toBe('vid_tab2');
    });
  });

  describe('listDetectedVideos', () => {
    it('should return empty array for unknown tab', () => {
      expect(listDetectedVideos(999)).toEqual([]);
    });

    it('should return all videos when count is below cap', async () => {
      const videos = [
        createTestVideo({ tabId: 1, id: 'vid_1' }),
        createTestVideo({ tabId: 1, id: 'vid_2' }),
        createTestVideo({ tabId: 1, id: 'vid_3' }),
      ];

      for (const video of videos) {
        await addDetectedVideo(video);
      }

      const result = listDetectedVideos(1);
      expect(result).toHaveLength(3);
    });

    it('should return at most MAX_VIDEOS_PER_PAGE videos', async () => {
      for (let i = 0; i < MAX_VIDEOS_PER_PAGE; i++) {
        await addDetectedVideo(createTestVideo({ tabId: 1, id: `vid_${i}` }));
      }

      const result = listDetectedVideos(1);
      expect(result).toHaveLength(MAX_VIDEOS_PER_PAGE);
    });
  });

  describe('getVideoById', () => {
    it('should find a video by ID across tabs', async () => {
      const video = createTestVideo({ tabId: 2, id: 'vid_find_me' });
      await addDetectedVideo(video);

      const found = getVideoById('vid_find_me');
      expect(found).toEqual(video);
    });

    it('should return null for non-existent video', () => {
      expect(getVideoById('vid_nonexistent')).toBeNull();
    });
  });

  describe('markVideoUnavailable', () => {
    it('should set the video status to unavailable', async () => {
      const video = createTestVideo({ tabId: 1, id: 'vid_expire' });
      await addDetectedVideo(video);

      await markVideoUnavailable('vid_expire');

      const found = getVideoById('vid_expire');
      expect(found?.status).toBe('unavailable');
    });

    it('should persist the status change to IndexedDB', async () => {
      const video = createTestVideo({ tabId: 1, id: 'vid_persist' });
      await addDetectedVideo(video);
      vi.clearAllMocks();

      await markVideoUnavailable('vid_persist');

      expect(detectedVideosTable.update).toHaveBeenCalledWith('vid_persist', {
        status: 'unavailable',
      });
    });

    it('should do nothing for non-existent video ID', async () => {
      await markVideoUnavailable('vid_nonexistent');
      expect(detectedVideosTable.update).not.toHaveBeenCalled();
    });
  });

  describe('removeVideosForTab', () => {
    it('should remove all videos for a tab from in-memory registry', async () => {
      await addDetectedVideo(createTestVideo({ tabId: 1, id: 'vid_1' }));
      await addDetectedVideo(createTestVideo({ tabId: 1, id: 'vid_2' }));

      await removeVideosForTab(1);

      expect(listDetectedVideos(1)).toEqual([]);
    });

    it('should delete videos from IndexedDB', async () => {
      await addDetectedVideo(createTestVideo({ tabId: 1, id: 'vid_1' }));

      await removeVideosForTab(1);

      expect(detectedVideosTable.deleteByTabId).toHaveBeenCalledWith(1);
    });

    it('should not affect videos in other tabs', async () => {
      await addDetectedVideo(createTestVideo({ tabId: 1, id: 'vid_1' }));
      await addDetectedVideo(createTestVideo({ tabId: 2, id: 'vid_2' }));

      await removeVideosForTab(1);

      expect(listDetectedVideos(1)).toEqual([]);
      expect(listDetectedVideos(2)).toHaveLength(1);
    });
  });

  describe('loadPersistedVideos', () => {
    it('should load videos from IndexedDB into in-memory registry', async () => {
      const mockRecords = [
        {
          id: 'vid_persisted_1',
          tabId: 1,
          pageUrl: 'https://example.com',
          sourceUrl: 'https://example.com/v1.mp4',
          type: 'mp4' as const,
          qualities: [],
          detectedAt: Date.now(),
          status: 'available' as const,
        },
        {
          id: 'vid_persisted_2',
          tabId: 2,
          pageUrl: 'https://example.com',
          sourceUrl: 'https://example.com/v2.mp4',
          type: 'mp4' as const,
          qualities: [],
          detectedAt: Date.now(),
          status: 'available' as const,
        },
      ];

      vi.mocked(detectedVideosTable.getAll).mockResolvedValue(mockRecords);

      await loadPersistedVideos();

      expect(listDetectedVideos(1)).toHaveLength(1);
      expect(listDetectedVideos(2)).toHaveLength(1);
      expect(listDetectedVideos(1)[0].id).toBe('vid_persisted_1');
    });

    it('should respect cap when loading persisted videos', async () => {
      const mockRecords = Array.from({ length: 60 }, (_, i) => ({
        id: `vid_${i}`,
        tabId: 1,
        pageUrl: 'https://example.com',
        sourceUrl: `https://example.com/v${i}.mp4`,
        type: 'mp4' as const,
        qualities: [],
        detectedAt: Date.now(),
        status: 'available' as const,
      }));

      vi.mocked(detectedVideosTable.getAll).mockResolvedValue(mockRecords);

      await loadPersistedVideos();

      expect(listDetectedVideos(1)).toHaveLength(MAX_VIDEOS_PER_PAGE);
    });
  });

  describe('event listeners', () => {
    it('should support multiple listeners', async () => {
      const listener1 = vi.fn();
      const listener2 = vi.fn();
      onVideoDetected(listener1);
      onVideoDetected(listener2);

      const video = createTestVideo({ tabId: 1 });
      await addDetectedVideo(video);
      vi.runAllTimers();

      expect(listener1).toHaveBeenCalledWith(video);
      expect(listener2).toHaveBeenCalledWith(video);

      offVideoDetected(listener1);
      offVideoDetected(listener2);
    });

    it('should remove a specific listener without affecting others', async () => {
      const listener1 = vi.fn();
      const listener2 = vi.fn();
      onVideoDetected(listener1);
      onVideoDetected(listener2);

      offVideoDetected(listener1);

      const video = createTestVideo({ tabId: 1 });
      await addDetectedVideo(video);
      vi.runAllTimers();

      expect(listener1).not.toHaveBeenCalled();
      expect(listener2).toHaveBeenCalledWith(video);

      offVideoDetected(listener2);
    });

    it('should handle listener errors gracefully', async () => {
      const errorListener = vi.fn(() => { throw new Error('Listener error'); });
      const normalListener = vi.fn();
      onVideoDetected(errorListener);
      onVideoDetected(normalListener);

      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const video = createTestVideo({ tabId: 1 });
      await addDetectedVideo(video);
      vi.runAllTimers();

      // The normal listener should still be called despite the error
      expect(normalListener).toHaveBeenCalledWith(video);

      consoleSpy.mockRestore();
      offVideoDetected(errorListener);
      offVideoDetected(normalListener);
    });
  });
});
