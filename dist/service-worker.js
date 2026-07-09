// PVD Service Worker v3 - parallel chunks, one final video
const vids = new Map();
const dls = new Map();

// ── Helpers ──────────────────────────────────────────────────────────────────

function fmtSz(b) {
  if (!b || b <= 0) return null;
  if (b >= 1073741824) return (b / 1073741824).toFixed(1) + ' GB';
  if (b >= 1048576)    return (b / 1048576).toFixed(1) + ' MB';
  if (b >= 1024)       return (b / 1024).toFixed(0) + ' KB';
  return b + ' B';
}

function fmtDur(s) {
  if (!s || s <= 0) return null;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = Math.floor(s % 60);
  return h > 0 ? h + ':' + String(m).padStart(2,'0') + ':' + String(ss).padStart(2,'0')
               : m + ':' + String(ss).padStart(2,'0');
}

function guessRes(url, w, h) {
  if (w && h) return w + 'x' + h;
  const u = url.toLowerCase();
  if (u.includes('2160') || u.includes('4k')) return '4K';
  if (u.includes('1080')) return '1080p';
  if (u.includes('720'))  return '720p';
  if (u.includes('480'))  return '480p';
  if (u.includes('360'))  return '360p';
  return null;
}

async function getFileSize(url) {
  try {
    const r = await fetch(url, { method: 'HEAD' });
    const n = r.headers.get('content-length');
    const acceptRanges = r.headers.get('accept-ranges');
    return { size: n ? parseInt(n) : null, supportsRanges: acceptRanges === 'bytes' };
  } catch { return { size: null, supportsRanges: false }; }
}

// ── Video Registry ────────────────────────────────────────────────────────────

async function storeVideo(v, tabId) {
  // Deduplicate by URL
  for (const [, existing] of vids) {
    if (existing.sourceUrl === v.sourceUrl && existing.tabId === (tabId || v.tabId)) return;
  }
  v.tabId = tabId || v.tabId;
  const { size, supportsRanges } = await getFileSize(v.sourceUrl);
  v.fileSize = size;
  v.fileSizeStr = fmtSz(size);
  v.supportsRanges = supportsRanges;
  v.durationStr = fmtDur(v.duration);
  v.resolution = v.resolution || guessRes(v.sourceUrl, v.width, v.height);
  vids.set(v.id, v);
  chrome.runtime.sendMessage({ type: 'VIDEO_DETECTED', payload: v }).catch(() => {});
}

function getTabVideos(tabId) {
  return [...vids.values()].filter(v => v.tabId === tabId);
}

// ── Message Router ────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const tid = sender.tab?.id;
  switch (msg.type) {
    case 'VIDEO_DETECTED':
      storeVideo(msg.payload, tid).then(() => reply({ ok: true }));
      return true;
    case 'GET_VIDEOS':
      chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
        reply({ videos: tabs[0] ? getTabVideos(tabs[0].id) : [] });
      });
      return true;
    case 'START_DOWNLOAD':
      startParallelDownload(msg.payload.videoId, reply);
      return true;
    case 'CANCEL_DOWNLOAD':
      cancelDownload(msg.payload.downloadId);
      reply({ ok: true });
      return;
    case 'GET_DOWNLOADS':
      reply({ downloads: [...dls.values()] });
      return;
    default:
      reply({ error: 'unknown' });
  }
});

chrome.tabs.onRemoved.addListener(tid => {
  for (const [id, v] of vids) if (v.tabId === tid) vids.delete(id);
});

// ── Parallel Download Engine ──────────────────────────────────────────────────

const CHUNK_SIZE = 4 * 1024 * 1024; // 4MB per chunk
const MAX_PARALLEL = 8;

async function startParallelDownload(videoId, reply) {
  const v = vids.get(videoId);
  if (!v) { reply({ error: 'Video not found' }); return; }

  const dlId = 'dl_' + Date.now().toString(36);
  const ext = v.type === 'webm' ? 'webm' : 'mp4';
  const safeName = (v.title || 'video').replace(/[^a-zA-Z0-9_ -]/g, '').trim().slice(0, 60) || 'video';

  const dl = {
    id: dlId, videoId,
    title: v.title || 'Video',
    thumbnail: v.thumbnail || null,
    resolution: v.resolution || null,
    durationStr: v.durationStr || null,
    type: v.type,
    status: 'downloading',
    progress: 0,
    speedStr: null,
    fileSizeStr: v.fileSizeStr || null,
    fileSize: v.fileSize || null,
    bytesReceived: 0,
    chunksTotal: 0,
    chunksDone: 0,
    abortControllers: [],
    createdAt: Date.now()
  };
  dls.set(dlId, dl);
  reply({ downloadId: dlId, success: true });

  try {
    let finalBlob;

    if (v.supportsRanges && v.fileSize && v.fileSize > CHUNK_SIZE) {
      // ── Parallel chunked download ─────────────────────────────────────────
      const numChunks = Math.ceil(v.fileSize / CHUNK_SIZE);
      dl.chunksTotal = numChunks;
      const chunks = new Array(numChunks);
      const bytesPerChunk = new Array(numChunks).fill(0);
      let startTime = Date.now();

      // Build list of chunk ranges
      const ranges = [];
      for (let i = 0; i < numChunks; i++) {
        const start = i * CHUNK_SIZE;
        const end = Math.min(start + CHUNK_SIZE - 1, v.fileSize - 1);
        ranges.push({ index: i, start, end });
      }

      // Download in batches of MAX_PARALLEL
      for (let i = 0; i < ranges.length; i += MAX_PARALLEL) {
        if (dl.status === 'cancelled') throw new Error('cancelled');
        const batch = ranges.slice(i, i + MAX_PARALLEL);
        await Promise.all(batch.map(async ({ index, start, end }) => {
          const ac = new AbortController();
          dl.abortControllers.push(ac);
          const res = await fetch(v.sourceUrl, {
            headers: { 'Range': 'bytes=' + start + '-' + end },
            signal: ac.signal
          });
          const reader = res.body.getReader();
          const parts = [];
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            parts.push(value);
            bytesPerChunk[index] += value.byteLength;
            dl.bytesReceived = bytesPerChunk.reduce((a, b) => a + b, 0);
            dl.progress = Math.round(dl.bytesReceived / v.fileSize * 100);
            const elapsed = (Date.now() - startTime) / 1000;
            const bps = elapsed > 0 ? dl.bytesReceived / elapsed : 0;
            dl.speedStr = fmtSz(Math.round(bps)) + '/s';
            const remaining = v.fileSize - dl.bytesReceived;
            dl.etaStr = bps > 0 ? fmtDur(remaining / bps) : null;
          }
          chunks[index] = new Blob(parts);
          dl.chunksDone++;
        }));
      }

      // Stitch all chunks into one blob in correct order
      dl.status = 'stitching';
      dl.progress = 99;
      finalBlob = new Blob(chunks, { type: v.type === 'webm' ? 'video/webm' : 'video/mp4' });

    } else {
      // ── Simple single-connection download (no range support) ───────────────
      dl.chunksTotal = 1;
      const ac = new AbortController();
      dl.abortControllers.push(ac);
      const res = await fetch(v.sourceUrl, { signal: ac.signal });
      const total = parseInt(res.headers.get('content-length') || '0');
      if (total) { dl.fileSize = total; dl.fileSizeStr = fmtSz(total); }
      const reader = res.body.getReader();
      const parts = [];
      let received = 0;
      const startTime = Date.now();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        received += value.byteLength;
        dl.bytesReceived = received;
        if (total) dl.progress = Math.round(received / total * 100);
        const elapsed = (Date.now() - startTime) / 1000;
        const bps = elapsed > 0 ? received / elapsed : 0;
        dl.speedStr = fmtSz(Math.round(bps)) + '/s';
        if (total && bps > 0) dl.etaStr = fmtDur((total - received) / bps);
      }
      finalBlob = new Blob(parts, { type: v.type === 'webm' ? 'video/webm' : 'video/mp4' });
      dl.chunksDone = 1;
    }

    if (dl.status === 'cancelled') return;

    // ── Trigger browser save dialog for the single final file ─────────────────
    dl.status = 'saving';
    const url = URL.createObjectURL(finalBlob);
    await chrome.downloads.download({ url, filename: safeName + '.' + ext, saveAs: false });
    URL.revokeObjectURL(url);
    dl.status = 'completed';
    dl.progress = 100;
    dl.speedStr = null;

  } catch (err) {
    if (dl.status !== 'cancelled') {
      dl.status = 'failed';
      dl.error = err.message;
    }
  }
}

function cancelDownload(dlId) {
  const dl = dls.get(dlId);
  if (!dl) return;
  dl.status = 'cancelled';
  (dl.abortControllers || []).forEach(ac => { try { ac.abort(); } catch {} });
  dls.delete(dlId);
}

// ── Network Interception ──────────────────────────────────────────────────────

const VIDEO_EXT = ['.mp4', '.webm', '.m3u8', '.mpd', '.m4v', '.mkv', '.ts'];

chrome.webRequest.onBeforeRequest.addListener(details => {
  if (details.tabId < 0) return;
  const u = details.url.toLowerCase().split('?')[0];
  if (!VIDEO_EXT.some(e => u.endsWith(e))) return;
  let type = 'mp4';
  if (u.endsWith('.m3u8')) type = 'hls';
  else if (u.endsWith('.mpd')) type = 'dash';
  else if (u.endsWith('.webm')) type = 'webm';
  chrome.tabs.get(details.tabId, tab => {
    if (chrome.runtime.lastError) return;
    storeVideo({
      id: 'net_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
      tabId: details.tabId,
      pageUrl: details.initiator || '',
      sourceUrl: details.url,
      type, title: tab?.title || 'Video',
      thumbnail: null, qualities: [],
      detectedAt: Date.now(), status: 'available'
    }, details.tabId);
  });
}, { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other'] });

console.log('[PVD] v3 ready - parallel chunks → one final file');
