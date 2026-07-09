// PVD Content Script v2 - captures thumbnail, title, duration, dimensions
(function () {
  const seen = new Set();
  function inferType(url, mime) {
    const u=url.toLowerCase(), m=(mime||'').toLowerCase();
    if(m.includes('mpegurl')||u.includes('.m3u8')) return 'hls';
    if(m.includes('dash+xml')||u.includes('.mpd')) return 'dash';
    if(m.includes('video/webm')||u.includes('.webm')) return 'webm';
    if(m.includes('video/mp4')||u.includes('.mp4')||u.includes('.m4v')) return 'mp4';
    return null;
  }
  function ogMeta(n){const e=document.querySelector('meta[property="'+n+'"],meta[name="'+n+'"]');return e?e.content:null;}
  function thumb(el){
    try{
      if(!el||!el.videoWidth||el.readyState<2) return ogMeta('og:image')||ogMeta('twitter:image');
      const c=document.createElement('canvas');
      c.width=Math.min(el.videoWidth,320);c.height=Math.min(el.videoHeight,180);
      c.getContext('2d').drawImage(el,0,0,c.width,c.height);
      return c.toDataURL('image/jpeg',0.75);
    }catch(e){return ogMeta('og:image')||ogMeta('twitter:image');}
  }
  function report(el,url,mime){
    let r;try{r=new URL(url,location.href).href;}catch{return;}
    if(seen.has(r))return;
    const t=inferType(r,mime);if(!t)return;
    seen.add(r);
    try{chrome.runtime.sendMessage({type:'VIDEO_DETECTED',payload:{
      id:'vid_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,8),
      tabId:0,pageUrl:location.href,sourceUrl:r,type:t,
      duration:el&&isFinite(el.duration)&&el.duration>0?el.duration:null,
      width:el?el.videoWidth:null,height:el?el.videoHeight:null,
      thumbnail:thumb(el),
      title:ogMeta('og:title')||document.title||'Video',
      site:ogMeta('og:site_name')||location.hostname.replace('www.',''),
      qualities:[],detectedAt:Date.now(),status:'available'
    }});}catch(e){}
  }
  function scan(el){
    if(el.src)report(el,el.src);
    if(el.currentSrc&&el.currentSrc!==el.src)report(el,el.currentSrc);
    el.querySelectorAll('source').forEach(s=>{const src=s.getAttribute('src');if(src)report(el,src,s.type);});
  }
  function scanAll(){document.querySelectorAll('video').forEach(scan);}
  document.addEventListener('loadedmetadata',e=>{if(e.target.tagName==='VIDEO')scan(e.target);},true);
  document.addEventListener('play',e=>{if(e.target.tagName==='VIDEO')setTimeout(()=>scan(e.target),500);},true);
  const obs=new MutationObserver(scanAll);
  obs.observe(document.documentElement,{childList:true,subtree:true});
  setTimeout(()=>obs.disconnect(),30000);
  scanAll();
  console.log('[PVD] content v2 loaded');
})();
