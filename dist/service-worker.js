// Parallel Video Downloader - Service Worker
// Handles video detection coordination, download management, and messaging

const detectedVideos = new Map(); // videoId -> video object
const activeDownloads = new Map(); // downloadId -> download state

// ── Video Registry ──────────────────────────────────────────────────────────

function addDetectedVideo(video, tabId) {
  video.tabId = tabId || video.tabId;
  detectedVideos.set(video.id, video);
  console.log('[SW] Video registered:', video.type, video.sourceUrl);
  // Notify popup if open
  chrome.runtime.sendMessage({ type: 'VIDEO_DETECTED', payload: video }).catch(() => {});
}

function getVideosForTab(tabId) {
  return [...detectedVideos.values()].filter(v => v.tabId === tabId);
}

// ── Message Router ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id;

  switch (message.type) {
    case 'VIDEO_DETECTED':
      addDetectedVideo(message.payload, tabId);
      sendResponse({ success: true });
      break;

    case 'GET_VIDEOS':
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const videos = tabs[0] ? getVideosForTab(tabs[0].id) : [];
        sendResponse({ videos });
      });
      return true; // async

    case 'START_DOWNLOAD':
      handleStartDownload(message.payload, sendResponse);
      return true;

    case 'PAUSE_DOWNLOAD':
      handlePauseDownload(message.payload.downloadId, sendResponse);
      break;

    case 'RESUME_DOWNLOAD':
      handleResumeDownload(message.payload.downloadId, sendResponse);
      break;

    case 'CANCEL_DOWNLOAD':
      handleCancelDownload(message.payload.downloadId, sendResponse);
      break;

    case 'GET_DOWNLOADS':
      sendResponse({ downloads: [...activeDownloads.values()] });
      break;

    default:
      sendResponse({ error: 'Unknown message type: ' + message.type });
  }
});

// ── Tab Lifecycle ────────────────────────────────────────────────────────────

chrome.tabs.onRemoved.addListener((tabId) => {
  for (const [id, video] of detectedVideos) {
    if (video.tabId === tabId) detectedVideos.delete(id);
  }
});

// ── Download Handlers ────────────────────────────────────────────────────────

async function handleStartDownload({ videoId, qualityId }, sendResponse) {
  const video = detectedVideos.get(videoId);
  if (!video) { sendResponse({ error: 'Video not found' }); return; }

  const downloadId = `dl_${Date.now().toString(36)}_${Math.random().toString(36).substring(2,8)}`;
  const quality = video.qualities.find(q => q.id === qualityId) || { streamUrl: video.sourceUrl, bitrate: 0, resolution: 'unknown' };
  const url = quality.streamUrl || video.sourceUrl;

  const download = {
    id: downloadId,
    videoId,
    url,
    quality,
    status: 'downloading',
    progress: 0,
    createdAt: Date.now()
  };
  activeDownloads.set(downloadId, download);

  // Use chrome.downloads API to download the full file
  try {
    chrome.downloads.download({
      url: url,
      filename: `video_${Date.now()}.mp4`,
      saveAs: true
    }, (dlId) => {
      if (chrome.runtime.lastError) {
        download.status = 'failed';
        download.error = chrome.runtime.lastError.message;
      } else {
        download.chromeDownloadId = dlId;
        download.status = 'completed';
      }
      sendResponse({ downloadId, success: !chrome.runtime.lastError });
    });
  } catch (e) {
    download.status = 'failed';
    sendResponse({ error: e.message });
  }
}

function handlePauseDownload(downloadId, sendResponse) {
  const dl = activeDownloads.get(downloadId);
  if (!dl) { sendResponse({ error: 'Download not found' }); return; }
  if (dl.chromeDownloadId) chrome.downloads.pause(dl.chromeDownloadId);
  dl.status = 'paused';
  sendResponse({ success: true });
}

function handleResumeDownload(downloadId, sendResponse) {
  const dl = activeDownloads.get(downloadId);
  if (!dl) { sendResponse({ error: 'Download not found' }); return; }
  if (dl.chromeDownloadId) chrome.downloads.resume(dl.chromeDownloadId);
  dl.status = 'downloading';
  sendResponse({ success: true });
}

function handleCancelDownload(downloadId, sendResponse) {
  const dl = activeDownloads.get(downloadId);
  if (!dl) { sendResponse({ error: 'Download not found' }); return; }
  if (dl.chromeDownloadId) chrome.downloads.cancel(dl.chromeDownloadId);
  activeDownloads.delete(downloadId);
  sendResponse({ success: true });
}

// ── Network Interception ─────────────────────────────────────────────────────

const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.m3u8', '.mpd', '.m4v', '.mkv'];

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const url = details.url.toLowerCase().split('?')[0];
    const isVideo = VIDEO_EXTENSIONS.some(ext => url.endsWith(ext)) ||
      url.includes('/video/') || url.includes('/stream/');
    if (!isVideo) return;

    let type = 'mp4';
    if (url.endsWith('.m3u8')) type = 'hls';
    else if (url.endsWith('.mpd')) type = 'dash';
    else if (url.endsWith('.webm')) type = 'webm';

    const video = {
      id: `net_${Date.now().toString(36)}_${Math.random().toString(36).substring(2,8)}`,
      tabId: details.tabId,
      pageUrl: details.initiator || '',
      sourceUrl: details.url,
      type,
      qualities: [],
      detectedAt: Date.now(),
      status: 'available'
    };
    addDetectedVideo(video, details.tabId);
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other'] }
);

console.log('[Parallel Video Downloader] Service worker started');
