// Parallel Video Downloader - Popup Script

function formatUrl(url) {
  try { return new URL(url).hostname + new URL(url).pathname.slice(-30); }
  catch { return url.slice(-40); }
}

function typeClass(type) {
  return 'type-' + (type || 'mp4');
}

function statusClass(status) {
  return 'status-' + (status || 'downloading');
}

function renderVideos(videos) {
  const list = document.getElementById('video-list');
  const statusBar = document.getElementById('status-bar');
  if (!videos || videos.length === 0) {
    list.innerHTML = '<div class="empty">No videos detected yet. Browse a page with video content.</div>';
    statusBar.textContent = 'No videos found on current page.';
    return;
  }
  statusBar.textContent = `Found ${videos.length} video${videos.length > 1 ? 's' : ''} on this page.`;
  list.innerHTML = videos.map(v => `
    <div class="video-card" data-id="${v.id}">
      <div class="video-url" title="${v.sourceUrl}">${formatUrl(v.sourceUrl)}</div>
      <span class="video-type ${typeClass(v.type)}">${v.type}</span>
      ${v.duration ? `<span style="font-size:10px;color:#888;margin-left:8px;">${Math.round(v.duration)}s</span>` : ''}
      <br>
      <button class="btn btn-primary download-btn" data-video-id="${v.id}" style="margin-top:6px;">
        ⬇ Download
      </button>
    </div>
  `).join('');

  list.querySelectorAll('.download-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const videoId = btn.getAttribute('data-video-id');
      btn.disabled = true;
      btn.textContent = 'Starting...';
      chrome.runtime.sendMessage({ type: 'START_DOWNLOAD', payload: { videoId, qualityId: null } }, (res) => {
        if (res && res.success) {
          btn.textContent = '✓ Download started';
          btn.style.background = '#1a472a';
          refresh();
        } else {
          btn.disabled = false;
          btn.textContent = '⬇ Download';
          alert('Download failed: ' + (res && res.error ? res.error : 'Unknown error'));
        }
      });
    });
  });
}

function renderDownloads(downloads) {
  const list = document.getElementById('download-list');
  if (!downloads || downloads.length === 0) {
    list.innerHTML = '<div class="empty">No active downloads.</div>';
    return;
  }
  list.innerHTML = downloads.map(dl => `
    <div class="download-card">
      <div class="download-url" title="${dl.url}">${formatUrl(dl.url)}</div>
      <span class="status-badge ${statusClass(dl.status)}">${dl.status}</span>
      <div class="btn-row">
        ${dl.status === 'downloading' ? `<button class="btn btn-pause" data-action="pause" data-id="${dl.id}">⏸ Pause</button>` : ''}
        ${dl.status === 'paused' ? `<button class="btn btn-primary" data-action="resume" data-id="${dl.id}">▶ Resume</button>` : ''}
        ${dl.status !== 'completed' ? `<button class="btn btn-danger" data-action="cancel" data-id="${dl.id}">✕ Cancel</button>` : ''}
      </div>
    </div>
  `).join('');

  list.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', () => {
      const action = btn.getAttribute('data-action');
      const id = btn.getAttribute('data-id');
      const typeMap = { pause: 'PAUSE_DOWNLOAD', resume: 'RESUME_DOWNLOAD', cancel: 'CANCEL_DOWNLOAD' };
      chrome.runtime.sendMessage({ type: typeMap[action], payload: { downloadId: id } }, () => refresh());
    });
  });
}

function refresh() {
  // Get videos for current tab
  chrome.runtime.sendMessage({ type: 'GET_VIDEOS' }, (res) => {
    renderVideos(res && res.videos ? res.videos : []);
  });
  // Get active downloads
  chrome.runtime.sendMessage({ type: 'GET_DOWNLOADS' }, (res) => {
    renderDownloads(res && res.downloads ? res.downloads : []);
  });
}

document.getElementById('refresh-btn').addEventListener('click', refresh);
document.addEventListener('DOMContentLoaded', refresh);
refresh();
