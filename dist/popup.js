// PVD Popup v2
function fmtUrl(u){try{const x=new URL(u);return x.hostname+x.pathname.slice(-28);}catch{return u.slice(-40);}}
function typeLabel(t){const m={mp4:'#1a472a:#4ade80',hls:'#1e3a5f:#60a5fa',dash:'#3b1e5f:#c084fc',webm:'#78350f:#fb923c'};const[bg,fg]=(m[t]||'#333:#aaa').split(':');return '<span style="background:'+bg+';color:'+fg+';font-size:10px;font-weight:700;padding:2px 7px;border-radius:3px;text-transform:uppercase">'+t+'</span>';}
function stLabel(s){const m={downloading:'#1e3a5f:#60a5fa',paused:'#78350f:#fcd34d',completed:'#1a472a:#4ade80',failed:'#7f1d1d:#fca5a5'};const[bg,fg]=(m[s]||'#222:#aaa').split(':');return '<span style="background:'+bg+';color:'+fg+';font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px">'+s+'</span>';}

function renderVideos(videos){
  const list=document.getElementById('video-list');
  const bar=document.getElementById('status-bar');
  if(!videos||!videos.length){
    list.innerHTML='<div class="empty">No videos detected. Browse to a page with video content and click ↻</div>';
    bar.textContent='No videos found.';return;
  }
  bar.textContent='Found '+videos.length+' video'+(videos.length>1?'s':'')+' on this page.';
  list.innerHTML=videos.map(v=>{
    const hasThumbnail=v.thumbnail&&v.thumbnail.length>10;
    const thumbHtml=hasThumbnail
      ?'<img src="'+v.thumbnail+'" style="width:120px;min-width:120px;height:68px;object-fit:cover;border-radius:6px;background:#111" onerror="this.style.display=\'none\'">'
      :'<div style="width:120px;min-width:120px;height:68px;background:#1a1a2e;border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:28px">🎬</div>';
    const dur=v.durationStr?'<span style="font-size:10px;color:#aaa">⏱ '+v.durationStr+'</span>':'';
    const sz=v.fileSizeStr?'<span style="font-size:10px;color:#aaa">💾 '+v.fileSizeStr+'</span>':'';
    const res=v.resolution?'<span style="font-size:10px;color:#aaa">📐 '+v.resolution+'</span>':'';
    const site=v.site?'<span style="font-size:10px;color:#666">'+v.site+'</span>':'';
    const title=(v.title||'Unknown Video').slice(0,60);
    return '<div class="card" style="display:flex;gap:10px;align-items:flex-start">'+
      '<div style="position:relative;cursor:pointer" class="thumb-wrap" data-url="'+v.sourceUrl+'">'+thumbHtml+
      '<div style="position:absolute;bottom:4px;right:4px;background:rgba(0,0,0,0.7);border-radius:3px;padding:1px 4px;font-size:9px;color:#fff">'+v.type.toUpperCase()+'</div></div>'+
      '<div style="flex:1;min-width:0">'+
      '<div style="font-size:12px;font-weight:600;color:#e0e0e0;margin-bottom:4px;line-height:1.3;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical">'+title+'</div>'+
      '<div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:6px">'+dur+sz+res+site+'</div>'+
      '<button class="btn btn-dl" data-id="'+v.id+'" style="width:100%;padding:6px;background:#7c6af7;color:#fff;border:none;border-radius:6px;font-size:12px;font-weight:700;cursor:pointer">⬇ Download</button>'+
      '</div></div>';
  }).join('');
  list.querySelectorAll('.btn-dl').forEach(btn=>{
    btn.addEventListener('click',()=>{
      const id=btn.getAttribute('data-id');
      btn.disabled=true;btn.textContent='Starting…';
      chrome.runtime.sendMessage({type:'START_DOWNLOAD',payload:{videoId:id}},res=>{
        if(res&&res.success){btn.textContent='✓ Downloading';btn.style.background='#1a472a';setTimeout(refresh,800);}
        else{btn.disabled=false;btn.textContent='⬇ Download';btn.style.background='#7f1d1d';setTimeout(()=>btn.style.background='#7c6af7',1500);}
      });
    });
  });
  list.querySelectorAll('.thumb-wrap').forEach(w=>{
    w.addEventListener('click',()=>{const url=w.getAttribute('data-url');if(url)chrome.tabs.create({url});});
  });
}

function renderDownloads(downloads){
  const list=document.getElementById('download-list');
  const active=downloads.filter(d=>d.status!=='completed'&&d.status!=='failed');
  const done=downloads.filter(d=>d.status==='completed'||d.status==='failed');
  if(!downloads||!downloads.length){list.innerHTML='<div class="empty">No active downloads.</div>';return;}
  const allItems=[...active,...done];
  list.innerHTML=allItems.map(dl=>{
    const hasThumbnail=dl.thumbnail&&dl.thumbnail.length>10;
    const thumbHtml=hasThumbnail
      ?'<img src="'+dl.thumbnail+'" style="width:56px;min-width:56px;height:36px;object-fit:cover;border-radius:4px">'
      :'<div style="width:56px;min-width:56px;height:36px;background:#1a1a2e;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:16px">🎬</div>';
    const prog=dl.status==='downloading'&&dl.fileSize>0
      ?'<div style="background:#111;border-radius:4px;height:4px;margin:5px 0;overflow:hidden"><div style="height:4px;background:#7c6af7;width:'+dl.progress+'%;transition:width 0.3s"></div></div>'+
        '<div style="font-size:10px;color:#888">'+dl.progress+'%'+(dl.fileSizeStr?' of '+dl.fileSizeStr:'')+'</div>':
       (dl.fileSizeStr?'<div style="font-size:10px;color:#888">'+dl.fileSizeStr+'</div>':'');
    const sz=dl.fileSizeStr?'<span style="font-size:10px;color:#888">'+dl.fileSizeStr+'</span>':'';
    const btns=
      (dl.status==='downloading'?'<button class="btn" data-action="pause" data-id="'+dl.id+'" style="background:#78350f;color:#fcd34d">⏸</button>':'')+
      (dl.status==='paused'?'<button class="btn" data-action="resume" data-id="'+dl.id+'" style="background:#1e3a5f;color:#60a5fa">▶</button>':'')+
      (dl.status!=='completed'?'<button class="btn" data-action="cancel" data-id="'+dl.id+'" style="background:#7f1d1d;color:#fca5a5">✕</button>':'');
    return '<div class="card" style="display:flex;gap:8px;align-items:center">'+
      thumbHtml+
      '<div style="flex:1;min-width:0">'+
      '<div style="font-size:11px;font-weight:600;color:#ddd;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:200px">'+((dl.title||'Video').slice(0,40))+'</div>'+
      '<div style="margin:3px 0">'+stLabel(dl.status)+(dl.resolution?' <span style="font-size:10px;color:#666">'+dl.resolution+'</span>':'')+'</div>'+
      prog+
      '</div>'+
      '<div style="display:flex;flex-direction:column;gap:4px">'+btns+'</div></div>';
  }).join('');
  list.querySelectorAll('[data-action]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      const a=btn.getAttribute('data-action'),id=btn.getAttribute('data-id');
      const t={pause:'PAUSE_DOWNLOAD',resume:'RESUME_DOWNLOAD',cancel:'CANCEL_DOWNLOAD'};
      chrome.runtime.sendMessage({type:t[a],payload:{downloadId:id}},()=>setTimeout(refresh,300));
    });
  });
}

function refresh(){
  chrome.runtime.sendMessage({type:'GET_VIDEOS'},res=>renderVideos(res&&res.videos?res.videos:[]));
  chrome.runtime.sendMessage({type:'GET_DOWNLOADS'},res=>renderDownloads(res&&res.downloads?res.downloads:[]));
}

document.getElementById('refresh-btn').addEventListener('click',refresh);
document.addEventListener('DOMContentLoaded',refresh);
refresh();
setInterval(()=>{
  chrome.runtime.sendMessage({type:'GET_DOWNLOADS'},res=>{
    if(res&&res.downloads&&res.downloads.some(d=>d.status==='downloading'))renderDownloads(res.downloads);
  });
},1500);
