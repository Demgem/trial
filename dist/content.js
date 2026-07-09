// Parallel Video Downloader - Content Script
// Detects video elements on the current page and reports them to the service worker

(function() {
  'use strict';

  const detectedUrls = new Set();
  let observer = null;
  let observationTimer = null;

  function inferVideoType(url, mimeType) {
    const lowerUrl = url.toLowerCase();
    const lowerMime = (mimeType || '').toLowerCase();
    if (lowerMime.includes('mpegurl') || lowerUrl.includes('.m3u8')) return 'hls';
    if (lowerMime.includes('dash+xml') || lowerUrl.includes('.mpd')) return 'dash';
    if (lowerMime.includes('video/webm') || lowerUrl.includes('.webm')) return 'webm';
    if (lowerMime.includes('video/mp4') || lowerUrl.includes('.mp4') || lowerUrl.includes('.m4v')) return 'mp4';
    return null;
  }

  function processSourceUrl(url, mimeType, duration) {
    if (!url || detectedUrls.has(url)) return;
    let resolvedUrl;
    try { resolvedUrl = new URL(url, window.location.href).href; } catch { return; }
    if (detectedUrls.has(resolvedUrl)) return;
    const videoType = inferVideoType(resolvedUrl, mimeType);
    if (!videoType) return;
    detectedUrls.add(resolvedUrl);
    const video = {
      id: `vid_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 8)}`,
      tabId: 0,
      pageUrl: window.location.href,
      sourceUrl: resolvedUrl,
      type: videoType,
      duration: duration,
      qualities: [],
      detectedAt: Date.now(),
      status: 'available'
    };
    try {
      chrome.runtime.sendMessage({ type: 'VIDEO_DETECTED', payload: video });
      console.log('[Parallel Video Downloader] Detected video:', videoType, resolvedUrl);
    } catch (e) {}
  }

  function processVideoElement(el) {
    const duration = isFinite(el.duration) && el.duration > 0 ? el.duration : undefined;
    if (el.src) processSourceUrl(el.src, undefined, duration);
    if (el.currentSrc && el.currentSrc !== el.src) processSourceUrl(el.currentSrc, undefined, duration);
    el.querySelectorAll('source').forEach(s => {
      const src = s.getAttribute('src');
      if (src) processSourceUrl(src, s.getAttribute('type') || undefined, duration);
    });
  }

  function scanDOM() {
    document.querySelectorAll('video').forEach(v => processVideoElement(v));
  }

  function startObservation() {
    scanDOM();
    observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          if (node.tagName === 'VIDEO') processVideoElement(node);
          node.querySelectorAll('video').forEach(v => processVideoElement(v));
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    observationTimer = setTimeout(() => {
      if (observer) { observer.disconnect(); observer = null; }
    }, 30000);
  }

  startObservation();
  console.log('[Parallel Video Downloader] Content script loaded on', window.location.hostname);
})();
