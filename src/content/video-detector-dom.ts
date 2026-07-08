/**
 * DOM-based video detection using MutationObserver.
 *
 * Watches for <video> and <source> elements in the DOM for a configurable
 * observation window (default 30 seconds) after initialization. Extracts
 * video source URLs and available metadata, then sends DetectedVideo messages
 * to the Service Worker.
 */

import type { DetectedVideo, VideoType } from '@shared/types';
import type { ExtensionMessage } from '@shared/messages';
import { DOM_OBSERVATION_WINDOW_MS } from '@shared/constants';

/** Set of source URLs already detected to avoid duplicates */
const detectedUrls = new Set<string>();

/** MutationObserver instance for DOM monitoring */
let observer: MutationObserver | null = null;

/** Timer ID for the observation window timeout */
let observationTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Generate a UUID v4 string for unique video identification.
 */
function generateId(): string {
  return crypto.randomUUID();
}

/**
 * Determine the VideoType based on a source URL or MIME type string.
 */
export function inferVideoType(url: string, mimeType?: string): VideoType | null {
  const lowerUrl = url.toLowerCase();
  const lowerMime = mimeType?.toLowerCase() ?? '';

  if (lowerMime.includes('mpegurl') || lowerUrl.includes('.m3u8')) {
    return 'hls';
  }
  if (lowerMime.includes('dash+xml') || lowerUrl.includes('.mpd')) {
    return 'dash';
  }
  if (lowerMime.includes('video/webm') || lowerUrl.includes('.webm')) {
    return 'webm';
  }
  if (
    lowerMime.includes('video/mp4') ||
    lowerUrl.includes('.mp4') ||
    lowerUrl.includes('.m4v')
  ) {
    return 'mp4';
  }

  // If the URL looks like a video but didn't match above patterns, return null
  return null;
}

/**
 * Extract duration from a <video> element if available.
 */
function extractDuration(videoElement: HTMLVideoElement): number | undefined {
  const duration = videoElement.duration;
  if (duration && isFinite(duration) && duration > 0) {
    return duration;
  }
  return undefined;
}

/**
 * Build a DetectedVideo object from a video source URL and associated metadata.
 */
function buildDetectedVideo(
  sourceUrl: string,
  videoType: VideoType,
  duration?: number
): DetectedVideo {
  return {
    id: generateId(),
    tabId: 0, // Will be resolved by service worker via sender.tab.id
    pageUrl: window.location.href,
    sourceUrl,
    type: videoType,
    duration,
    estimatedSize: undefined,
    qualities: [],
    detectedAt: Date.now(),
    status: 'available',
  };
}

/**
 * Send a detected video to the Service Worker via chrome.runtime.sendMessage.
 */
function sendVideoDetected(video: DetectedVideo): void {
  const message: ExtensionMessage = {
    type: 'VIDEO_DETECTED',
    payload: video,
  };

  try {
    chrome.runtime.sendMessage(message);
  } catch (error) {
    console.warn('[Video Detector DOM] Failed to send message to service worker:', error);
  }
}

/**
 * Process a single source URL: if valid and not already detected, build
 * and send a DetectedVideo message.
 */
function processSourceUrl(
  url: string,
  mimeType?: string,
  duration?: number
): void {
  if (!url || detectedUrls.has(url)) {
    return;
  }

  // Resolve relative URLs
  let resolvedUrl: string;
  try {
    resolvedUrl = new URL(url, window.location.href).href;
  } catch {
    return; // Invalid URL
  }

  if (detectedUrls.has(resolvedUrl)) {
    return;
  }

  const videoType = inferVideoType(resolvedUrl, mimeType);
  if (!videoType) {
    return;
  }

  detectedUrls.add(resolvedUrl);

  const detectedVideo = buildDetectedVideo(resolvedUrl, videoType, duration);
  sendVideoDetected(detectedVideo);
}

/**
 * Process a <video> element: extract its src and child <source> elements.
 */
function processVideoElement(videoElement: HTMLVideoElement): void {
  const duration = extractDuration(videoElement);

  // Check the video element's own src attribute
  if (videoElement.src) {
    processSourceUrl(videoElement.src, undefined, duration);
  }

  // Check currentSrc (resolved source after browser selection)
  if (videoElement.currentSrc && videoElement.currentSrc !== videoElement.src) {
    processSourceUrl(videoElement.currentSrc, undefined, duration);
  }

  // Check child <source> elements
  const sourceElements = videoElement.querySelectorAll('source');
  sourceElements.forEach((source) => {
    const src = source.getAttribute('src');
    const type = source.getAttribute('type') ?? undefined;
    if (src) {
      processSourceUrl(src, type, duration);
    }
  });
}

/**
 * Process a <source> element that may not be inside a <video> yet.
 */
function processSourceElement(sourceElement: HTMLSourceElement): void {
  const src = sourceElement.getAttribute('src');
  const type = sourceElement.getAttribute('type') ?? undefined;

  if (src) {
    // Try to get duration from parent video element if available
    const parentVideo = sourceElement.closest('video') as HTMLVideoElement | null;
    const duration = parentVideo ? extractDuration(parentVideo) : undefined;
    processSourceUrl(src, type, duration);
  }
}

/**
 * Scan the document for existing video and source elements.
 */
function scanExistingElements(): void {
  // Scan all <video> elements
  const videoElements = document.querySelectorAll('video');
  videoElements.forEach((video) => processVideoElement(video as HTMLVideoElement));

  // Scan standalone <source> elements (those outside of <video> or in shadow DOM)
  const sourceElements = document.querySelectorAll('source');
  sourceElements.forEach((source) => {
    const parentVideo = source.closest('video');
    if (!parentVideo) {
      processSourceElement(source as HTMLSourceElement);
    }
  });
}

/**
 * Handle mutations observed by MutationObserver.
 */
function handleMutations(mutations: MutationRecord[]): void {
  for (const mutation of mutations) {
    // Check added nodes
    for (const node of mutation.addedNodes) {
      if (!(node instanceof HTMLElement)) {
        continue;
      }

      // Direct video element added
      if (node.tagName === 'VIDEO') {
        processVideoElement(node as HTMLVideoElement);
      }

      // Direct source element added
      if (node.tagName === 'SOURCE') {
        processSourceElement(node as HTMLSourceElement);
      }

      // Check descendants for video/source elements
      const nestedVideos = node.querySelectorAll('video');
      nestedVideos.forEach((video) => processVideoElement(video as HTMLVideoElement));

      const nestedSources = node.querySelectorAll('source');
      nestedSources.forEach((source) => {
        const parentVideo = source.closest('video');
        if (!parentVideo) {
          processSourceElement(source as HTMLSourceElement);
        }
      });
    }

    // Check attribute changes on video/source elements
    if (mutation.type === 'attributes') {
      const target = mutation.target as HTMLElement;
      if (target.tagName === 'VIDEO' && mutation.attributeName === 'src') {
        processVideoElement(target as HTMLVideoElement);
      }
      if (
        target.tagName === 'SOURCE' &&
        (mutation.attributeName === 'src' || mutation.attributeName === 'type')
      ) {
        processSourceElement(target as HTMLSourceElement);
      }
    }
  }
}

/**
 * Stop the MutationObserver and clean up resources.
 */
export function stopDOMObservation(): void {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (observationTimer) {
    clearTimeout(observationTimer);
    observationTimer = null;
  }
}

/**
 * Start DOM-based video detection.
 *
 * Scans the current DOM for existing video/source elements, then sets up
 * a MutationObserver to watch for dynamically added elements. Observation
 * automatically stops after DOM_OBSERVATION_WINDOW_MS (30 seconds).
 */
export function startDOMObservation(): void {
  // Stop any previous observation
  stopDOMObservation();

  // Scan existing elements immediately
  scanExistingElements();

  // Set up MutationObserver for dynamic content
  observer = new MutationObserver(handleMutations);

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src', 'type'],
  });

  // Automatically stop observation after the configured window
  observationTimer = setTimeout(() => {
    stopDOMObservation();
  }, DOM_OBSERVATION_WINDOW_MS);
}
