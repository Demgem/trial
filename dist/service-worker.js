// PVD Service Worker v2
const vids=new Map(), dls=new Map(), sizeCache=new Map();

async function getSize(url){
  if(sizeCache.has(url))return sizeCache.get(url);
  try{const r=await fetch(url,{method:'HEAD'});const n=r.headers.get('content-length');const v=n?parseInt(n):null;sizeCache.set(url,v);return v;}
  catch{sizeCache.set(url,null);return null;}
}
function fmtSz(b){if(!b||b<=0)return null;if(b>=1073741824)return(b/1073741824).toFixed(1)+' GB';if(b>=1048576)return(b/1048576).toFixed(1)+' MB';if(b>=1024)return(b/1024).toFixed(0)+' KB';return b+' B';}
function fmtDur(s){if(!s||s<=0)return null;const h=Math.floor(s/3600),m=Math.floor((s%3600)/60),ss=Math.floor(s%60);return h>0?h+':'+String(m).padStart(2,'0')+':'+String(ss).padStart(2,'0'):m+':'+String(ss).padStart(2,'0');}
function guessRes(url,w,h){if(w&&h)return w+'x'+h;const u=url.toLowerCase();if(u.includes('2160')||u.includes('4k'))return '4K';if(u.includes('1080'))return'1080p';if(u.includes('720'))return'720p';if(u.includes('480'))return'480p';if(u.includes('360'))return'360p';return null;}

async function store(v,tid){
  v.tabId=tid||v.tabId;
  if(!v.fileSizeStr){const b=await getSize(v.sourceUrl);v.fileSize=b;v.fileSizeStr=fmtSz(b);}
  v.durationStr=fmtDur(v.duration);
  v.resolution=v.resolution||guessRes(v.sourceUrl,v.width,v.height);
  vids.set(v.id,v);
  chrome.runtime.sendMessage({type:'VIDEO_DETECTED',payload:v}).catch(()=>{});
}

chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  const tid=sender.tab?.id;
  if(msg.type==='VIDEO_DETECTED'){store(msg.payload,tid).then(()=>reply({ok:true}));return true;}
  if(msg.type==='GET_VIDEOS'){chrome.tabs.query({active:true,currentWindow:true},tabs=>{reply({videos:tabs[0]?[...vids.values()].filter(v=>v.tabId===tabs[0].id):[]});});return true;}
  if(msg.type==='START_DOWNLOAD'){doDownload(msg.payload,reply);return true;}
  if(msg.type==='PAUSE_DOWNLOAD'){const d=dls.get(msg.payload.downloadId);if(d&&d.cid)chrome.downloads.pause(d.cid);if(d)d.status='paused';reply({ok:true});return;}
  if(msg.type==='RESUME_DOWNLOAD'){const d=dls.get(msg.payload.downloadId);if(d&&d.cid)chrome.downloads.resume(d.cid);if(d)d.status='downloading';reply({ok:true});return;}
  if(msg.type==='CANCEL_DOWNLOAD'){const d=dls.get(msg.payload.downloadId);if(d&&d.cid)chrome.downloads.cancel(d.cid);dls.delete(msg.payload.downloadId);reply({ok:true});return;}
  if(msg.type==='GET_DOWNLOADS'){reply({downloads:[...dls.values()]});return;}
  reply({error:'unknown'});
});

chrome.tabs.onRemoved.addListener(tid=>{for(const[id,v]of vids)if(v.tabId===tid)vids.delete(id);});

async function doDownload({videoId},reply){
  const v=vids.get(videoId);
  if(!v){reply({error:'Video not found'});return;}
  const id='dl_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,8);
  const ext=v.type==='webm'?'webm':'mp4';
  const name=((v.title||'video').replace(/[^a-zA-Z0-9_ -]/g,'').trim().slice(0,60)||'video');
  const dl={id,videoId,url:v.sourceUrl,title:v.title||'Video',thumbnail:v.thumbnail||null,
    fileSize:v.fileSize||null,fileSizeStr:v.fileSizeStr||null,resolution:v.resolution||null,
    durationStr:v.durationStr||null,type:v.type,status:'downloading',progress:0,bytesReceived:0,createdAt:Date.now()};
  dls.set(id,dl);
  chrome.downloads.download({url:v.sourceUrl,filename:name+'.'+ext,saveAs:false},cid=>{
    if(chrome.runtime.lastError){dl.status='failed';reply({success:false,error:chrome.runtime.lastError.message});}
    else{dl.cid=cid;reply({downloadId:id,success:true});}
  });
}

chrome.downloads.onChanged.addListener(delta=>{
  for(const[,dl]of dls){
    if(dl.cid!==delta.id)continue;
    if(delta.state?.current==='complete')dl.status='completed';
    else if(delta.state?.current==='interrupted')dl.status='failed';
    chrome.downloads.search({id:delta.id},items=>{
      if(!items[0])return;
      dl.bytesReceived=items[0].bytesReceived||0;
      const tot=items[0].totalBytes||dl.fileSize||0;
      dl.fileSize=tot;dl.fileSizeStr=fmtSz(tot);
      dl.progress=tot>0?Math.round(dl.bytesReceived/tot*100):0;
    });
    break;
  }
});

const VEXT=['.mp4','.webm','.m3u8','.mpd','.m4v','.mkv','.ts'];
chrome.webRequest.onBeforeRequest.addListener(det=>{
  if(det.tabId<0)return;
  const u=det.url.toLowerCase().split('?')[0];
  if(!VEXT.some(e=>u.endsWith(e)))return;
  let type='mp4';
  if(u.endsWith('.m3u8'))type='hls';
  else if(u.endsWith('.mpd'))type='dash';
  else if(u.endsWith('.webm'))type='webm';
  chrome.tabs.get(det.tabId,tab=>{
    if(chrome.runtime.lastError)return;
    store({id:'net_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,8),
      tabId:det.tabId,pageUrl:det.initiator||'',sourceUrl:det.url,type,
      title:tab?.title||'Video',thumbnail:null,qualities:[],detectedAt:Date.now(),status:'available'},det.tabId);
  });
},{urls:['<all_urls>'],types:['media','xmlhttprequest','other']});

console.log('[PVD] service worker v2 ready');
