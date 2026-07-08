/**
 * Video Registry - maintains detected videos per tab with capping,
 * availability management, and IndexedDB persistence.
 *
 * Implements the VideoDetectorInterface's video listing and management aspects:
 * - Stores detected videos in a Map indexed by tab ID
 * - Caps at MAX_VIDEOS_PER_PAGE (50) per page
 * - Persists to IndexedDB via `detectedVideosTable`
 * - Marks videos as 'unavailable' when source URLs expire
 * - Emits detection events within 2 seconds of detecting a video
 *
 * Requirements: 1.4, 1.6, 1.7
 */

import type { DetectedVideo } from '@shared/types';
import type { DetectedVideoRecord } from '@shared/db';
import { detectedVideosTable } from '@shared/db';
import { MAX_VIDEOS_PER_PAGE } from '@shared/constants';

/**
 * Listener callback type for video detection events.
 */
export type VideoDetectionListener = (video: DetectedVideo) => void;

/**
 * In-memory registry of detected videos, indexed by tab ID.
 * Each tab maps to an array of DetectedVideo objects.
 */
const videosByTab = new Map<number, DetectedVideo[]>();

/**
 * Registered listeners for video detection events.
 */
const detectionListeners: VideoDetectionListener[] = [];

/**
 * Converts a DetectedVideo to a DetectedVideoRecord for persistence.
 */
function toRecord(video: DetectedVideo): DetectedVideoRecord {
  return {
    id: video.id,
    tabId: video.tabId,
    pageUrl: video.pageUrl,
    sourceUrl: video.sourceUrl,
    type: video.type,
    duration: video.duration,
    estimatedSize: video.estimatedSize,
    qualities: video.qualities,
    detectedAt: video.detectedAt,
    status: video.status,
  };
}

/**
 * Converts a DetectedVideoRecord back to a DetectedVideo.
 */
function fromRecord(record: DetectedVideoRecord): DetectedVideo {
  return {
    id: record.id,
    tabId: record.tabId,
    pageUrl: record.pageUrl,
    sourceUrl: record.sourceUrl,
    type: record.type,
    duration: record.duration,
    estimatedSize: record.estimatedSize,
    qualities: record.qualities,
    detectedAt: record.detectedAt,
    status: record.status,
  };
}

/**
 * Registers a listener for video detection events.
 * The listener will be called whenever a new video is added to the registry.
 *
 * @param listener - Callback function invoked with the newly detected video
 */
export function onVideoDetected(listener: VideoDetectionListener): void {
  detectionListeners.push(listener);
}

/**
 * Removes a previously registered detection listener.
 *
 * @param listener - The listener to remove
 */
export function offVideoDetected(listener: VideoDetectionListener): void {
  const index = detectionListeners.indexOf(listener);
  if (index !== -1) {
    detectionListeners.splice(index, 1);
  }
}

/**
 * Emits a detection event to all registered listeners.
 * Event emission is asynchronous (via setTimeout) to ensure it completes
 * within the 2-second requirement window without blocking the caller.
 *
 * @param video - The detected video to emit
 */
function emitDetectionEvent(video: DetectedVideo): void {
  // Use setTimeout(0) to emit asynchronously while still within 2-second window
  setTimeout(() => {
    for (const listener of detectionListeners) {
      try {
        listener(video);
      } catch (error) {
        console.error('[VideoRegistry] Detection listener error:', error);
      }
    }
  }, 0);
}

/**
 * Adds a detected video to the registry for its associated tab.
 * Respects the MAX_VIDEOS_PER_PAGE cap (50 per page).
 * Persists the video to IndexedDB.
 * Emits a detection event within 2 seconds of detection.
 *
 * If the cap has been reached for the tab, the video is silently discarded.
 * If a video with the same ID already exists, it is not added again.
 *
 * @param video - The detected video to add
 */
export async function addDetectedVideo(video: DetectedVideo): Promise<void> {
  const tabId = video.tabId;
  let tabVideos = videosByTab.get(tabId);

  if (!tabVideos) {
    tabVideos = [];
    videosByTab.set(tabId, tabVideos);
  }

  // Enforce cap: do not add if already at MAX_VIDEOS_PER_PAGE
  if (tabVideos.length >= MAX_VIDEOS_PER_PAGE) {
    return;
  }

  // Prevent duplicate entries
  if (tabVideos.some((v) => v.id === video.id)) {
    return;
  }

  // Add to in-memory registry
  tabVideos.push(video);

  // Persist to IndexedDB
  try {
    await detectedVideosTable.create(toRecord(video));
  } catch (error) {
    console.error('[VideoRegistry] Failed to persist detected video:', error);
  }

  // Emit detection event (within 2 seconds)
  emitDetectionEvent(video);
}

/**
 * Returns the list of detected videos for a given tab, capped at MAX_VIDEOS_PER_PAGE.
 * For any number N of detected videos, returns min(N, 50) videos (Property 2).
 *
 * @param tabId - The Chrome tab ID to query
 * @returns Array of detected videos for the tab (max 50)
 */
export function listDetectedVideos(tabId: number): DetectedVideo[] {
  const tabVideos = videosByTab.get(tabId) ?? [];
  return tabVideos.slice(0, MAX_VIDEOS_PER_PAGE);
}

/**
 * Retrieves a single detected video by its unique ID.
 * Searches across all tabs in the registry.
 *
 * @param videoId - The unique video identifier
 * @returns The detected video, or null if not found
 */
export function getVideoById(videoId: string): DetectedVideo | null {
  for (const tabVideos of videosByTab.values()) {
    const video = tabVideos.find((v) => v.id === videoId);
    if (video) {
      return video;
    }
  }
  return null;
}

/**
 * Marks a video as unavailable (e.g., when its source URL expires).
 * Updates both the in-memory registry and IndexedDB.
 *
 * Requirement 1.7: When a previously detected video source becomes unavailable,
 * mark that download option as unavailable.
 *
 * @param videoId - The unique video identifier to mark as unavailable
 */
export async function markVideoUnavailable(videoId: string): Promise<void> {
  for (const tabVideos of videosByTab.values()) {
    const video = tabVideos.find((v) => v.id === videoId);
    if (video) {
      video.status = 'unavailable';

      // Persist status change to IndexedDB
      try {
        await detectedVideosTable.update(videoId, { status: 'unavailable' });
      } catch (error) {
        console.error('[VideoRegistry] Failed to persist unavailable status:', error);
      }

      // Notify user that source is no longer accessible
      notifyVideoUnavailable(video);
      return;
    }
  }
}

/**
 * Removes all detected videos for a given tab from both in-memory registry and IndexedDB.
 * Typically called when a tab is closed or navigated away.
 *
 * @param tabId - The Chrome tab ID to remove videos for
 */
export async function removeVideosForTab(tabId: number): Promise<void> {
  videosByTab.delete(tabId);

  // Remove from IndexedDB
  try {
    await detectedVideosTable.deleteByTabId(tabId);
  } catch (error) {
    console.error('[VideoRegistry] Failed to delete videos for tab:', error);
  }
}

/**
 * Loads persisted videos from IndexedDB into the in-memory registry.
 * Called on service worker startup to recover state.
 */
export async function loadPersistedVideos(): Promise<void> {
  try {
    const records = await detectedVideosTable.getAll();
    for (const record of records) {
      const video = fromRecord(record);
      const tabId = video.tabId;

      let tabVideos = videosByTab.get(tabId);
      if (!tabVideos) {
        tabVideos = [];
        videosByTab.set(tabId, tabVideos);
      }

      // Respect cap even when loading from persistence
      if (tabVideos.length < MAX_VIDEOS_PER_PAGE) {
        tabVideos.push(video);
      }
    }
  } catch (error) {
    console.error('[VideoRegistry] Failed to load persisted videos:', error);
  }
}

/**
 * Clears the entire in-memory registry. Primarily used for testing.
 */
export function clearRegistry(): void {
  videosByTab.clear();
}

/**
 * Returns the internal registry map. Primarily used for testing.
 */
export function getRegistryMap(): Map<number, DetectedVideo[]> {
  return videosByTab;
}

/**
 * Notifies the user that a previously detected video source is no longer accessible.
 * Uses chrome.notifications API when available.
 *
 * @param video - The video that became unavailable
 */
function notifyVideoUnavailable(video: DetectedVideo): void {
  if (typeof chrome !== 'undefined' && chrome.notifications) {
    chrome.notifications.create(`unavailable_${video.id}_${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: 'Video Source Unavailable',
      message: `A previously detected video on ${extractDomain(video.pageUrl)} is no longer accessible. The source URL may have expired.`,
    });
  }
}

/**
 * Extracts the domain from a URL for display in notifications.
 *
 * @param url - The full URL to extract domain from
 * @returns The domain portion of the URL, or the original string if parsing fails
 */
function extractDomain(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
