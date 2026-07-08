/**
 * Network-based video interception for the Service Worker.
 *
 * Registers chrome.webRequest.onBeforeRequest listener to intercept network
 * requests matching video MIME types and catalogs detected video sources.
 *
 * Requirements: 1.2, 1.5
 */

import type { DetectedVideo, VideoType } from '@shared/types';
import { DETECTION_TIMEOUT_MS } from '@shared/constants';

/**
 * Supported video MIME types and their corresponding VideoType mappings.
 */
const MIME_TYPE_MAP: Record<string, VideoType> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'application/x-mpegurl': 'hls',
  'application/dash+xml': 'dash',
};

/**
 * URL patterns that indicate video MIME types (used for webRequest filter).
 */
const VIDEO_URL_PATTERNS = [
  '*://*/*.mp4*',
  '*://*/*.webm*',
  '*://*/*.m3u8*',
  '*://*/*.mpd*',
];

/**
 * Represents a raw network request intercepted by the webRequest listener.
 */
export interface InterceptedRequest {
  url: string;
  type: string; // MIME type or content type string
  tabId: number;
  pageUrl?: string;
}

/**
 * Active detection sessions per tab, used for timeout tracking.
 */
const activeDetections = new Map<number, {
  timeoutId: ReturnType<typeof setTimeout>;
  startedAt: number;
}>();

/**
 * Determines the VideoType from a MIME type or content-type string.
 * Performs case-insensitive matching and handles content-type parameters
 * (e.g., "video/mp4; codecs=avc1").
 *
 * @param mimeType - The MIME type or content-type string to classify
 * @returns The corresponding VideoType, or null if not a supported video MIME type
 */
export function getVideoTypeFromMime(mimeType: string): VideoType | null {
  const normalized = mimeType.toLowerCase().split(';')[0].trim();
  return MIME_TYPE_MAP[normalized] ?? null;
}

/**
 * Extracts resolution metadata from a URL string when available.
 * Looks for common resolution patterns in video URLs (e.g., "1080p", "1920x1080", "720").
 *
 * @param url - The video source URL to extract resolution from
 * @returns Resolution string if found (e.g., "1920x1080"), undefined otherwise
 */
export function extractResolutionFromUrl(url: string): string | undefined {
  // Match patterns like "1920x1080", "1280x720"
  const dimensionMatch = url.match(/(\d{3,4})x(\d{3,4})/);
  if (dimensionMatch) {
    return `${dimensionMatch[1]}x${dimensionMatch[2]}`;
  }

  // Match patterns like "1080p", "720p", "480p"
  const qualityMatch = url.match(/(\d{3,4})p/);
  if (qualityMatch) {
    const height = parseInt(qualityMatch[1], 10);
    // Map common heights to standard resolutions
    const resolutionMap: Record<number, string> = {
      2160: '3840x2160',
      1440: '2560x1440',
      1080: '1920x1080',
      720: '1280x720',
      480: '854x480',
      360: '640x360',
      240: '426x240',
    };
    return resolutionMap[height] ?? `${Math.round(height * 16 / 9)}x${height}`;
  }

  return undefined;
}

/**
 * Generates a unique identifier for a detected video.
 * Uses a combination of timestamp and random string.
 */
function generateVideoId(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 10);
  return `vid_${timestamp}_${random}`;
}

/**
 * Catalogs a network request by extracting video metadata and creating
 * a DetectedVideo record.
 *
 * This is the core function used for property testing (Property 1).
 * For any network request containing a video MIME type, it extracts and stores
 * the source URL, content type, and any available resolution metadata without loss.
 *
 * @param request - The intercepted network request with URL, MIME type, and tabId
 * @returns The created DetectedVideo record, or null if MIME type is not a supported video type
 */
export function catalogNetworkRequest(request: InterceptedRequest): DetectedVideo | null {
  const videoType = getVideoTypeFromMime(request.type);

  if (!videoType) {
    return null;
  }

  const resolution = extractResolutionFromUrl(request.url);

  const detectedVideo: DetectedVideo = {
    id: generateVideoId(),
    tabId: request.tabId,
    pageUrl: request.pageUrl ?? '',
    sourceUrl: request.url,
    type: videoType,
    qualities: resolution
      ? [{
          id: `quality_${generateVideoId()}`,
          resolution,
          bitrate: 0, // Unknown until headers are inspected
          streamUrl: request.url,
        }]
      : [],
    detectedAt: Date.now(),
    status: 'available',
  };

  return detectedVideo;
}

/**
 * Starts a detection timeout for a specific tab. If no video source can be
 * determined within DETECTION_TIMEOUT_MS (10 seconds), notifies the user
 * that the video format is unsupported.
 *
 * @param tabId - The Chrome tab ID to monitor
 * @param pageUrl - The URL of the page being monitored
 */
export function startDetectionTimeout(tabId: number, pageUrl: string): void {
  // Clear any existing timeout for this tab
  clearDetectionTimeout(tabId);

  const timeoutId = setTimeout(() => {
    // Detection timed out - notify user format is unsupported
    notifyUnsupportedFormat(tabId, pageUrl);
    activeDetections.delete(tabId);
  }, DETECTION_TIMEOUT_MS);

  activeDetections.set(tabId, {
    timeoutId,
    startedAt: Date.now(),
  });
}

/**
 * Clears the detection timeout for a tab (called when a video is successfully detected).
 *
 * @param tabId - The Chrome tab ID to clear the timeout for
 */
export function clearDetectionTimeout(tabId: number): void {
  const detection = activeDetections.get(tabId);
  if (detection) {
    clearTimeout(detection.timeoutId);
    activeDetections.delete(tabId);
  }
}

/**
 * Notifies the user that the video format on the page is unsupported.
 * Uses chrome.notifications API to display the notification.
 *
 * @param tabId - The Chrome tab ID where detection failed
 * @param pageUrl - The page URL / domain where detection failed
 */
function notifyUnsupportedFormat(tabId: number, pageUrl: string): void {
  const domain = extractDomain(pageUrl);

  if (typeof chrome !== 'undefined' && chrome.notifications) {
    chrome.notifications.create(`unsupported_${tabId}_${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: 'Video Format Unsupported',
      message: `Could not detect a downloadable video format on ${domain}. The video may use a proprietary format or DRM protection.`,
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

/**
 * Registers the chrome.webRequest.onBeforeRequest listener to intercept
 * network requests matching video MIME types.
 *
 * This function sets up the network interception pipeline:
 * 1. Filters requests matching video URL patterns
 * 2. Catalogs intercepted requests
 * 3. Clears detection timeouts on successful detection
 *
 * @param onVideoDetected - Callback invoked when a video is successfully cataloged
 */
export function registerNetworkInterceptor(
  onVideoDetected: (video: DetectedVideo) => void
): void {
  if (typeof chrome === 'undefined' || !chrome.webRequest) {
    console.warn('[Network Interceptor] chrome.webRequest API not available');
    return;
  }

  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      // Determine MIME type from URL extension if not provided in request type
      const mimeType = inferMimeTypeFromUrl(details.url) ?? '';

      const request: InterceptedRequest = {
        url: details.url,
        type: mimeType,
        tabId: details.tabId,
        pageUrl: details.initiator ?? '',
      };

      const video = catalogNetworkRequest(request);

      if (video) {
        // Successfully detected a video - clear the timeout for this tab
        clearDetectionTimeout(details.tabId);
        onVideoDetected(video);
      }
    },
    {
      urls: VIDEO_URL_PATTERNS,
      types: ['media', 'xmlhttprequest', 'other'],
    }
  );
}

/**
 * Infers the MIME type from a URL based on its file extension.
 *
 * @param url - The URL to inspect
 * @returns The inferred MIME type, or null if no match
 */
function inferMimeTypeFromUrl(url: string): string | null {
  const urlLower = url.toLowerCase();
  // Remove query string for extension matching
  const pathPart = urlLower.split('?')[0];

  if (pathPart.endsWith('.mp4')) return 'video/mp4';
  if (pathPart.endsWith('.webm')) return 'video/webm';
  if (pathPart.endsWith('.m3u8')) return 'application/x-mpegurl';
  if (pathPart.endsWith('.mpd')) return 'application/dash+xml';

  return null;
}
