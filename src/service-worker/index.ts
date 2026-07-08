/**
 * Service Worker entry point for Parallel Video Downloader Extension.
 * Handles background tasks: network interception, chunk management,
 * parallel downloading, and download orchestration.
 *
 * Lifecycle handlers:
 * - chrome.runtime.onInstalled: Initial setup on extension install/update
 * - chrome.runtime.onStartup: Recover downloads on browser start
 * - Service worker activation: Recover incomplete downloads from IndexedDB
 *
 * Requirements: 7.6
 */

import { registerNetworkInterceptor } from './network-interceptor';
import { DownloadManager } from './download-manager';
import { recoverAllDownloads } from './state-recovery';

console.log('[Parallel Video Downloader] Service worker initialized');

// Create the download manager singleton
const downloadManager = new DownloadManager();

/**
 * Recover incomplete downloads from IndexedDB.
 * Called on service worker activation, browser startup, and extension install/update.
 */
async function handleRecovery(): Promise<void> {
  try {
    console.log('[Parallel Video Downloader] Recovering incomplete downloads...');
    await downloadManager.recoverDownloads();
    const recoveredStates = await recoverAllDownloads();
    console.log(`[Parallel Video Downloader] Found ${recoveredStates.length} recoverable downloads`);
  } catch (error) {
    console.error('[Parallel Video Downloader] Recovery failed:', error);
  }
}

// Register chrome.runtime.onInstalled handler
if (typeof chrome !== 'undefined' && chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener((details) => {
    console.log(`[Parallel Video Downloader] Extension ${details.reason}: recovering state`);
    handleRecovery();
  });
}

// Register chrome.runtime.onStartup handler
if (typeof chrome !== 'undefined' && chrome.runtime?.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    console.log('[Parallel Video Downloader] Browser started: recovering downloads');
    handleRecovery();
  });
}

// On service worker activation, recover downloads
// This handles the case where the service worker was terminated and restarted
handleRecovery();

// Initialize network-based video interception
registerNetworkInterceptor((video) => {
  console.log(`[Parallel Video Downloader] Video detected via network: ${video.type} - ${video.sourceUrl}`);

  // Send detection event to other components
  if (typeof chrome !== 'undefined' && chrome.runtime) {
    chrome.runtime.sendMessage({
      type: 'VIDEO_DETECTED',
      payload: video,
    }).catch(() => {
      // No listeners available - this is normal when popup is closed
    });
  }
});

// Export the download manager for use by other components
export { downloadManager };
