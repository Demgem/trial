// PVD Popup v3

function fmtSz(b){if(!b||b<=0)return null;if(b>=1073741824)return(b/1073741824).toFixed(1)+' GB';if(b>=1048576)return(b/1048576).toFixed(1)+' MB';if(b>=1024)return(b/1024).toFixed(0)+' KB';return b+' B';}

function stBadge(s){
  const map={downloading:'#1e3a5f:#60a5fa',paused:'#78350f:#fcd34d',stitching:'#2d1b69:#a78bfa',saving:'#1a3a2e:#34d399',completed:'#1a472a:#4ade80',failed:'#7f1d1d:#fca5a5',cancelled:'#333:#888'};
  const[bg,fg]=(map[s]||'#333:#aaa').split(':');
  const label={stitching:'⚙ merging…',saving:'💾 saving…',downloading:'⬇ downloading',paused:'⏸ paused',completed:'✓ complete',failed:'✗ failed',cancelled:'cancelled'}[s]||s;
  return '<span style="background:'+bg+';color:'+fg+';font-size:10px;font-weight:700;padding:2px 9px;border-radius:10px">'+label+'</span>';
}

function thumb(v, size){
  const w=size==='sm'?56:120, h=size==='sm'?36:68, fs=size==='sm'?'16px':'28px';
  const style='width:'+w+'px;min-width:'+w+'px;height:'+h+'px;border-radius:'+(size==='sm'?'5px':'8px')+';';
  if(v.thumbnail&&v.thumbnail.length>10)
    return '<img src="'+v.thumbnail+'" style="'+style+'object-fit:cover;background:#0a0a0a" onerror="this.outerHTML=\'<div style='+style+'background:#1a1a2e;display:flex;align-items:center;justify-content:center;font-size:'+fs+'">🎬</div>\'">';
  return '<div style="'+style+'background:#1a1a2e;display:flex;align-items:center;justify-content:center;font-size:'+fs+'">🎬</div>';
}

function renderVideos(videos){
  const list=document.getElementById('video-list');
  const bar=document.getElementById('status-bar');
  if(!videos||!videos.length){
    list.innerHTML='<div class="empty">No videos detected yet.<br>Open a page with a video, press play, then click ↻</div>';
    bar.textContent='No videos found on this tab.';
    return;
  }
  // Deduplicate by sourceUrl for display
  const unique=[];const seen=new Set();
  for(const v of videos){if(!seen.has(v.sourceUrl)){seen.add(v.sourceUrl);unique.push(v);}}
  bar.textContent='Found '+unique.length+' video'+(unique.length>1?'s':'')+' on this page.';
  list.innerHTML=unique.map(v=>{
    const meta=[];
    if(v.durationStr) meta.push('⏱ '+v.durationStr);
    if(v.fileSizeStr) meta.push('💾 '+v.fileSizeStr);
    if(v.resolution)  meta.push('📐 '+v.resolution);
    if(v.site)        meta.push(v.site);
    const typeColors={mp4:'#1a472a:#4ade80',hls:'#1e3a5f:#60a5fa',dash:'#3b1e5f:#c084fc',webm:'#78350f:#fb923c'};
    const[tbg,tfg]=(typeColors[v.type]||'#333:#aaa').split(':');
    const typeBadge='<span style="background:'+tbg+';color:'+tfg+';font-size:9px;font-weight:700;padding:1px 6px;border-radius:3px;text-transform:uppercase;position:absolute;bottom:5px;right:5px">'+v.type+'</span>';
    const rangeNote=v.supportsRanges?'<span style="font-size:9px;color:#4ade80">⚡ parallel</span>':'<span style="font-size:9px;color:#888">single stream</span>';
    return '<div class="card" style="display:flex;gap:10px;align-items:flex-start">'+
      '<div style="position:relative;flex-shrink:0">'+thumb(v,'lg')+typeBadge+'</div>'+
      '<div style="flex:1;min-width:0">'+
      '<div style="font-size:12px;font-weight:600;color:#e0e0e0;margin-bottom:5px;line-height:1.4;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">'+((v.title||'Unknown Video').slice(0,70))+'</div>'+
      '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px;align-items:center">'+
        meta.map(m=>'<span style="font-size:10px;color:#999">'+m+'</span>').join('<span style="color:#333;font-size:10px">·</span>')+
      '</div>'+
      '<div style="display:flex;align-items:center;gap:6px;margin-bottom:6px">'+rangeNote+'</div>'+
      '<button class="btn-download" data-id="'+v.id+'" style="width:100%;padding:7px;background:linear-gradient(135deg,#7c6af7,#6a58e0);color:#fff;border:none;border-radius:7px;font-size:12px;font-weight:700;cursor:pointer;letter-spacing:0.3px">⬇ Download Video</button>'+
      '</div></div>';
  }).join('');
  list.querySelectorAll('.btn-download').forEach(btn=>{
    btn.addEventListener('click',()=>{
      const id=btn.getAttribute('data-id');
      btn.disabled=true;btn.style.background='#333';btn.textContent='Starting…';
      chrome.runtime.sendMessage({type:'START_DOWNLOAD',payload:{videoId:id}},res=>{
        if(res&&res.success){btn.textContent='✓ Downloading in background…';btn.style.background='#1a3a2e';btn.style.color='#4ade80';setTimeout(refresh,500);}
        else{btn.disabled=false;btn.style.background='linear-gradient(135deg,#7c6af7,#6a58e0)';btn.textContent='⬇ Download Video';}
      });
    });
  });
}

function renderDownloads(downloads){
  const list=document.getElementById('download-list');
  const countBadge=document.getElementById('dl-count');
  const active=downloads.filter(d=>!['completed','failed','cancelled'].includes(d.status));
  if(countBadge){countBadge.textContent=active.length||'';countBadge.style.display=active.length?'inline':'none';}
  if(!downloads||!downloads.length){list.innerHTML='<div class="empty">No active downloads.</div>';return;}
  list.innerHTML=downloads.map(dl=>{
    const inProgress=dl.status==='downloading'||dl.status==='stitching'||dl.status==='saving';
    const pct=dl.progress||0;
    const progressBar=inProgress?
      '<div style="background:#0d0d0d;border-radius:4px;height:5px;margin:6px 0;overflow:hidden">'+
        '<div style="height:5px;border-radius:4px;background:linear-gradient(90deg,#7c6af7,#60a5fa);width:'+pct+'%;transition:width 0.4s"></div>'+
      '</div>'+
      '<div style="display:flex;justify-content:space-between;font-size:10px;color:#666">'+
        '<span>'+pct+'%'+(dl.fileSizeStr?' of '+dl.fileSizeStr:'')+'</span>'+
        '<span>'+(dl.speedStr||'')+(dl.etaStr?' · '+dl.etaStr+' left':'')+'</span>'+
      '</div>':'';
    const chunkInfo=(dl.chunksTotal>1&&inProgress)?
      '<div style="font-size:10px;color:#555;margin-top:3px">'+dl.chunksDone+'/'+dl.chunksTotal+' chunks downloaded in parallel</div>':'';
    const cancelBtn=(inProgress||dl.status==='paused')?
      '<button data-action="cancel" data-id="'+dl.id+'" class="btn" style="background:#3a1010;color:#f87171;padding:3px 9px;font-size:10px">✕ Cancel</button>':'';
    return '<div class="card" style="display:flex;gap:8px;align-items:flex-start">'+
      '<div style="flex-shrink:0">'+thumb(dl,'sm')+'</div>'+
      '<div style="flex:1;min-width:0">'+
        '<div style="font-size:11px;font-weight:600;color:#ddd;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;max-width:210px">'+((dl.title||'Video').slice(0,45))+'</div>'+
        '<div style="display:flex;align-items:center;gap:6px;margin:3px 0">'+stBadge(dl.status)+(dl.resolution?'<span style="font-size:10px;color:#555">'+dl.resolution+'</span>':'')+'</div>'+
        progressBar+chunkInfo+
      '</div>'+
      '<div>'+cancelBtn+'</div>'+
    '</div>';
  }).join('');
  list.querySelectorAll('[data-action="cancel"]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      chrome.runtime.sendMessage({type:'CANCEL_DOWNLOAD',payload:{downloadId:btn.getAttribute('data-id')}},()=>setTimeout(refresh,200));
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
// Live progress updates while downloading
setInterval(()=>{
  chrome.runtime.sendMessage({type:'GET_DOWNLOADS'},res=>{
    if(res&&res.downloads){
      const active=res.downloads.some(d=>['downloading','stitching','saving'].includes(d.status));
      if(active) renderDownloads(res.downloads);
    }
  });
},800);
