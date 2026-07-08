/**
 * Content Script entry point for Parallel Video Downloader Extension.
 * Initializes DOM-based video detection using MutationObserver.
 */

import { startDOMObservation } from './video-detector-dom';

console.log('[Parallel Video Downloader] Content script loaded');

// Start DOM observation for video elements.
// The observer monitors for 30 seconds after page load for dynamically added videos.
startDOMObservation();
