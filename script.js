'use strict';

// ════════════════════════════════════════════════════
//  CAMERA HUB — one shared webcam stream for every tab
//  attach(videoEl) → opens the camera if needed (or reuses the live stream)
//  detach(videoEl) → camera is released only when the last consumer leaves
// ════════════════════════════════════════════════════
const CameraHub=(()=>{
  // device + quality are chosen in the Artboard "Camera" card and remembered; the default is the first camera at 1280×720
  const lsGet=(k,d)=>{try{return localStorage.getItem(k)||d;}catch(e){return d;}};
  const prefs={deviceId:lsGet('abCamDevice',''),res:lsGet('abCamRes','720')};
  const SIZES={'480':[640,480],'720':[1280,720],'1080':[1920,1080]};
  function constraints(){
    const [w,h]=SIZES[prefs.res]||SIZES['720'];
    const v={width:{ideal:w},height:{ideal:h},frameRate:{ideal:30}};
    if(prefs.deviceId) v.deviceId={exact:prefs.deviceId}; else v.facingMode='user';
    return {video:v,audio:false};
  }
  let stream=null,pending=null;
  const consumers=new Set();
  const alive=s=>!!s&&s.getVideoTracks().some(t=>t.readyState==='live');
  function acquire(){
    if(alive(stream)) return Promise.resolve(stream);
    if(pending) return pending;           // two tabs asking at once share one request
    pending=navigator.mediaDevices.getUserMedia(constraints()).catch(err=>{
      // a remembered device may be unplugged: fall back to the default camera instead of failing
      if(prefs.deviceId&&(err.name==='OverconstrainedError'||err.name==='NotFoundError')){prefs.deviceId='';try{localStorage.removeItem('abCamDevice');}catch(e){}return navigator.mediaDevices.getUserMedia(constraints());}
      throw err;
    }).then(s=>{
      stream=s; pending=null;
      s.getVideoTracks().forEach(t=>t.addEventListener('ended',()=>{ if(stream===s) stream=null; }));
      return s;
    }).catch(err=>{ pending=null; throw err; });
    return pending;
  }
  async function attach(el){
    const s=await acquire();
    consumers.add(el);
    if(el.srcObject!==s) el.srcObject=s;
    return s;
  }
  function detach(el){
    if(!el) return;
    consumers.delete(el);
    if(el.srcObject instanceof MediaStream) el.srcObject=null;
    if(!consumers.size && stream){
      stream.getTracks().forEach(t=>t.stop());
      stream=null;
    }
  }
  const setPrefs=p=>{Object.assign(prefs,p);try{localStorage.setItem('abCamDevice',prefs.deviceId||'');localStorage.setItem('abCamRes',prefs.res);}catch(e){}};
  async function devices(){try{return (await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='videoinput');}catch(e){return[];}}
  function info(){const t=stream&&stream.getVideoTracks()[0];if(!t)return null;const st=t.getSettings?t.getSettings():{};return {label:t.label||'',width:st.width||0,height:st.height||0,fps:st.frameRate?Math.round(st.frameRate):0,deviceId:st.deviceId||''};}
  return {attach,detach,setPrefs,devices,info,prefs,get active(){return alive(stream);}};
})();

// Which tabs share a page/camera. Moving inside a group keeps the camera running.
// ════════════════════════════════════════════════════
//  ARTFIT — one place that decides how big the artboards are
//  • the drawing resolution is fixed per ratio (independent of the window), so resizing/rotating never wipes or blurs the art
//  • the on-screen size is pure CSS: the largest box of the chosen ratio that fits the window (see .ab-canvas-wrap)
// ════════════════════════════════════════════════════
const ArtFit=(()=>{
  const REF_LONG=960;                                              // "logical" long side: every brush/px constant is tuned for this
  const RES={draft:{k:1,name:'Draft'},standard:{k:1.5,name:'Standard'},high:{k:2,name:'High'}};
  const even=n=>Math.max(2,Math.round(n/2)*2);
  let key='standard';
  try{const v=localStorage.getItem('artRes');if(RES[v])key=v;}catch(_){}
  const listeners=[];
  const dims=ratio=>{const [w,h]=String(ratio).split(':').map(Number);return (w>=h)?{w:REF_LONG,h:Math.round(REF_LONG*h/w)}:{w:Math.round(REF_LONG*w/h),h:REF_LONG};};
  const pixels=(ratio,k=key)=>{const l=dims(ratio),s=RES[k].k;return {lw:l.w,lh:l.h,s,w:even(l.w*s),h:even(l.h*s)};};
  function applyToWrap(wrap,ratio){const [w,h]=String(ratio).split(':').map(Number);if(wrap&&w&&h){wrap.style.setProperty('--rw',w);wrap.style.setProperty('--rh',h);}}
  function labelSelect(sel,ratio){
    if(!sel)return;
    if(!sel.options.length)Object.keys(RES).forEach(k=>sel.add(new Option('',k)));
    Array.from(sel.options).forEach(o=>{const p=pixels(ratio,o.value);o.textContent=RES[o.value].name+' · '+p.w+'×'+p.h;});
    sel.value=key;
  }
  function set(k){if(!RES[k]||k===key)return;key=k;try{localStorage.setItem('artRes',k);}catch(_){}listeners.forEach(f=>f());}
  return {pixels,applyToWrap,labelSelect,set,get:()=>key,onChange:f=>listeners.push(f)};
})();

const TAB_GROUP={artboard:'artboard',partner:'line'};

// ════════════════════════════════════════════════════
//  TAB SWITCHING
// ════════════════════════════════════════════════════
document.querySelectorAll('.nav-tab').forEach(t=>{
  t.addEventListener('click',()=>{
    const prevTab=document.querySelector('.nav-tab.active')?.dataset.tab;
    if(prevTab&&prevTab!==t.dataset.tab){
      window.dispatchEvent(new CustomEvent('tab-leave',{detail:{from:prevTab,to:t.dataset.tab,groupChanged:TAB_GROUP[prevTab]!==TAB_GROUP[t.dataset.tab]}}));
    }
    document.querySelectorAll('.nav-tab,.page').forEach(x=>x.classList.remove('active'));
    t.classList.add('active');
    const page=document.getElementById('tab-'+t.dataset.tab)||document.getElementById('tab-artboard');
    page.classList.add('active');
  });
});

(function(){
  const presencePage=document.getElementById('tab-partner');
  if(!presencePage) return;

  const modelButtons=[...document.querySelectorAll('.presence-mode-btn')];
  const sourceButtons={cam:document.getElementById('presence-source-cam'),vid:document.getElementById('presence-source-vid')};
  const camBtn=document.getElementById('presence-cam-btn');
  const stopBtn=document.getElementById('presence-stop-btn');
  const importBtn=document.getElementById('presence-import-btn');
  const videoInput=document.getElementById('presence-video-input');
  const video=document.getElementById('presence-video');
  const feedIdle=document.getElementById('presence-feed-idle');
  const feedIdleMsg=document.getElementById('presence-feed-idle-msg');
  const canvas=document.getElementById('presence-main-canvas');
  const cameraOverlay=document.getElementById('presence-camera-overlay');
  const drawingOverlay=document.getElementById('presence-drawing-overlay');
  const cameraOverlayCtx=cameraOverlay?.getContext('2d');
  const drawingOverlayCtx=drawingOverlay?.getContext('2d');
  const statusDot=document.getElementById('presence-status-dot');
  const statusText=document.getElementById('presence-status-text');
  const presenceCanvasWrap=document.getElementById('presence-canvas-wrap');
  const presenceFullscreenBtn=document.getElementById('presence-fullscreen-btn');
  const presenceOrientationButtons=Array.from(document.querySelectorAll('.presence-ratio-orientation-btn'));
  const presenceRatioButtons=Array.from(document.querySelectorAll('.presence-ratio-btn'));
  const sourceMode={cam:'cam',vid:'vid'};
  let activeSource='cam';
  let mode='lines';
  let stream=null;
  let segmenter=null;
  let lastVideoTime=-1;
  let presenceRaf=0;
  let presenceMask=null;
  // Shadow trail: the mask is accumulated (max with a decayed copy of the previous result) so past positions linger and fade
  const trailOnEl=document.getElementById('presence-trail-on');
  const trailFadeEl=document.getElementById('presence-trail-fade');
  const trailDisplayEl=document.getElementById('presence-trail-display');
  const trailClearBtn=document.getElementById('presence-trail-clear');
  let trailBuf=null, lastRawMask=null;
  const trailOn=()=>!trailOnEl || trailOnEl.checked;
  let presenceAspectRatio='16:9';
  let mirror=true;            // live camera is shown as a mirror; imported videos are shown as recorded
  let sourceLive=false;       // a camera or imported video is currently feeding the loop
  let loopDirty=true;         // something changed (resize, colour, seek, new pose) → redraw even if the video is paused
  let lastLoopTime=-1;
  let importedUrl=null;
  const importInfo=document.getElementById('presence-import-info');
  const recBtn=document.getElementById('presence-rec-btn');
  const playerBar=document.getElementById('presence-player');
  const playBtn=document.getElementById('presence-play-btn');
  const seekBar=document.getElementById('presence-seek');
  const timeLabel=document.getElementById('presence-time');
  let seeking=false;
  function syncPlayer(){
    if(!playerBar || playerBar.style.display==='none') return;
    const d=video.duration, t=video.currentTime;
    if(!seeking && Number.isFinite(d) && d>0) seekBar.value=String(Math.round(t/d*1000));
    timeLabel.textContent=fmtTime(t)+' / '+fmtTime(d);
    playBtn.textContent=video.paused?'▶':'❚❚';
  }
  if(playBtn){
    playBtn.addEventListener('click',()=>{
      if(video.paused){ if(video.ended) video.currentTime=0; video.play().catch(()=>{}); } else video.pause();
    });
    seekBar.addEventListener('input',()=>{ seeking=true; if(Number.isFinite(video.duration)) video.currentTime=video.duration*seekBar.value/1000; syncPlayer(); loopDirty=true; });
    seekBar.addEventListener('change',()=>{ seeking=false; });
    ['timeupdate','play','pause','ended','seeked','durationchange'].forEach(ev=>video.addEventListener(ev,syncPlayer));
  }
  const recOverlay=document.getElementById('presence-rec-overlay');
  let presenceOverlayEnabled=false;
  let presenceOverlayOpacity=0.4;
  let presenceDrawTool='draw';
  let presenceDrawing=false;
  let presenceDrawPart='head';
  let presenceCurrentStroke=null;
  const presenceDrawingStrokes=[];
  const presenceBodyParts={
    head:{input:document.getElementById('presence-color-head'),hex:document.getElementById('presence-hex-head'),enable:document.getElementById('presence-enable-head')},
    rightArm:{input:document.getElementById('presence-color-right-arm'),hex:document.getElementById('presence-hex-right-arm'),enable:document.getElementById('presence-enable-right-arm')},
    leftArm:{input:document.getElementById('presence-color-left-arm'),hex:document.getElementById('presence-hex-left-arm'),enable:document.getElementById('presence-enable-left-arm')},
    rightLeg:{input:document.getElementById('presence-color-right-leg'),hex:document.getElementById('presence-hex-right-leg'),enable:document.getElementById('presence-enable-right-leg')},
    leftLeg:{input:document.getElementById('presence-color-left-leg'),hex:document.getElementById('presence-hex-left-leg'),enable:document.getElementById('presence-enable-left-leg')},
    hip:{input:document.getElementById('presence-color-hip'),hex:document.getElementById('presence-hex-hip'),enable:document.getElementById('presence-enable-hip')},
    torso:{input:document.getElementById('presence-color-torso'),hex:document.getElementById('presence-hex-torso'),enable:document.getElementById('presence-enable-torso')},
  };

  function setPresenceStatus(message, active=false){
    if(statusText) statusText.textContent=message;
    if(statusDot) statusDot.classList.toggle('active', active);
  }

  async function initPresenceSegmenter(){
    if(segmenter) return;
    try{
      const { ImageSegmenter, FilesetResolver } = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
      const fileset = await FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
      segmenter = await ImageSegmenter.createFromOptions(fileset,{
        baseOptions:{
          modelAssetPath:'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite',
          delegate:'GPU',
        },
        runningMode:'VIDEO',
        outputConfidenceMasks:true,
        outputCategoryMask:false,
      });
      setPresenceStatus('Line mode ready', true);
    }catch(err){
      console.error(err);
      setPresenceStatus('Presence model failed to load', false);
    }
  }

  const presenceResSel=document.getElementById('presence-res-select');
  function resizePresenceCanvas(){
    if(!canvas) return;
    // fixed drawing resolution for the chosen ratio; the on-screen size is handled by CSS
    const p=ArtFit.pixels(presenceAspectRatio);
    ArtFit.applyToWrap(presenceCanvasWrap,presenceAspectRatio);
    ArtFit.labelSelect(presenceResSel,presenceAspectRatio);
    let changed=false;
    [canvas,cameraOverlay,drawingOverlay].forEach(el=>{
      if(el && (el.width!==p.w || el.height!==p.h)){
        el.width=p.w;
        el.height=p.h;
        changed=true;
      }
    });
    renderPresenceDrawings();
    // resizing a canvas wipes it → repaint right away so the artboard never goes blank or stalls
    if(changed){ loopDirty=true; if(!presenceInTick) presenceRenderLoop(); }
  }
  if(presenceResSel) presenceResSel.addEventListener('change',()=>ArtFit.set(presenceResSel.value));
  ArtFit.onChange(()=>resizePresenceCanvas());

  function getPresenceCoverRect(srcW,srcH,dstW,dstH){
    const scale=Math.max(dstW/srcW,dstH/srcH);
    const drawW=srcW*scale;
    const drawH=srcH*scale;
    return {x:(dstW-drawW)/2,y:(dstH-drawH)/2,width:drawW,height:drawH};
  }

  function renderPresenceCameraOverlay(){
    if(!cameraOverlay||!cameraOverlayCtx)return;
    cameraOverlayCtx.clearRect(0,0,cameraOverlay.width,cameraOverlay.height);
    if(!presenceOverlayEnabled||video.readyState<2)return;
    const w=cameraOverlay.width,h=cameraOverlay.height;
    const frame=getPresenceCoverRect(video.videoWidth,video.videoHeight,w,h);
    cameraOverlayCtx.save();
    cameraOverlayCtx.globalAlpha=presenceOverlayOpacity;
    if(mirror){ cameraOverlayCtx.translate(w,0); cameraOverlayCtx.scale(-1,1); }
    cameraOverlayCtx.drawImage(video,frame.x,frame.y,frame.width,frame.height);
    cameraOverlayCtx.restore();
  }

  function renderPresenceDrawings(){
    if(!drawingOverlay||!drawingOverlayCtx)return;
    const w=drawingOverlay.width,h=drawingOverlay.height;
    drawingOverlayCtx.clearRect(0,0,w,h);
    presenceDrawingStrokes.forEach(stroke=>{
      if(stroke.points.length<2)return;
      const enabled=presenceBodyParts[stroke.part]?.enable;
      if(enabled&&!enabled.checked)return;
      const color=getPresencePartColor(stroke.part);
      drawingOverlayCtx.save();
      drawingOverlayCtx.globalCompositeOperation=stroke.tool==='eraser'?'destination-out':'source-over';
      drawingOverlayCtx.strokeStyle=color;
      drawingOverlayCtx.lineCap='round';
      drawingOverlayCtx.lineJoin='round';
      drawingOverlayCtx.lineWidth=stroke.tool==='eraser'?28:18;
      drawingOverlayCtx.beginPath();
      stroke.points.forEach((point,index)=>{
        const x=point.x*w,y=point.y*h;
        if(index===0)drawingOverlayCtx.moveTo(x,y);else drawingOverlayCtx.lineTo(x,y);
      });
      drawingOverlayCtx.stroke();
      drawingOverlayCtx.restore();
    });
  }

  function getPresenceDrawingPoint(event){
    const rect=drawingOverlay.getBoundingClientRect();
    return {x:(event.clientX-rect.left)/rect.width,y:(event.clientY-rect.top)/rect.height};
  }

  function getMaskFrame(){
    if(!segmenter || !video || !video.videoWidth || !video.videoHeight || video.readyState < 2) return;
    if(video.currentTime===lastVideoTime) return;
    lastVideoTime=video.currentTime;

    segmenter.segmentForVideo(video, performance.now(), (result)=>{
      const mask=result.confidenceMasks[0];
      if(!mask) return;
      const w=mask.width;
      const h=mask.height;
      const raw=Float32Array.from(mask.getAsFloat32Array());   // copy: the mask's buffer is released by close()
      lastRawMask=raw;
      let data=raw;
      if(trailOn()){
        const f=(parseInt(trailFadeEl?trailFadeEl.value:'4',10)||0)/500;   // same scale as the Artboard's Fade slider (0 = never fades)
        if(!trailBuf || trailBuf.length!==raw.length) trailBuf=Float32Array.from(raw);
        else{
          const keep=1-f;
          for(let i=0;i<raw.length;i++){
            const faded=trailBuf[i]*keep, c=raw[i];
            trailBuf[i]=c>faded?c:(faded<0.01?0:faded);
          }
        }
        data=trailBuf;
      }
      presenceMask={data,w,h};
      loopDirty=true;

      mask.close();
    });
  }


  function hexToRgb(hex){
    const raw=hex.replace('#','');
    const value=raw.length===3?raw.split('').map(ch=>ch+ch).join(''):raw;
    const num=parseInt(value,16);
    return { r:(num>>16)&255, g:(num>>8)&255, b:num&255 };
  }

  function mixHex(a,b,t){
    const A=hexToRgb(a),B=hexToRgb(b);
    const mix=(v1,v2)=>Math.round(v1+(v2-v1)*t);
    return `rgb(${mix(A.r,B.r)}, ${mix(A.g,B.g)}, ${mix(A.b,B.b)})`;
  }

  function hexToRgba(hex,alpha){
    const rgb=hexToRgb(hex);
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
  }

  function setPresenceColorLabels(){
    Object.values(presenceBodyParts).forEach(({input,hex})=>{if(input&&hex) hex.textContent=input.value.toUpperCase();});
  }

  function isPresencePartEnabled(key){
    const entry=presenceBodyParts[key];
    if(!entry||!entry.enable) return true;
    return entry.enable.checked;
  }

  function getPresencePartColor(key){
    const entry=presenceBodyParts[key];
    if(!entry||!entry.input) return '#ffffff';
    return entry.input.value;
  }

  function renderLineMode(){
    const ctx=canvas.getContext('2d');
    const w=canvas.width;
    const h=canvas.height;
    ctx.clearRect(0,0,w,h);
    ctx.fillStyle='#05070b';
    ctx.fillRect(0,0,w,h);
    if(!video || !video.videoWidth || !video.videoHeight) return;
    ctx.save();
    ctx.translate(w/2,h/2);
    ctx.scale(mirror?-1:1,1);
    ctx.filter='grayscale(1) brightness(0.55) contrast(1.25)';
    const frame=getPresenceCoverRect(video.videoWidth,video.videoHeight,w,h);
    ctx.drawImage(video,frame.x-w/2,frame.y-h/2,frame.width,frame.height);
    ctx.restore();

    if(!presenceMask) return;   // segmenter not ready (or unavailable) → just the video
    const maskCanvas=document.createElement('canvas');
    maskCanvas.width=presenceMask.w;
    maskCanvas.height=presenceMask.h;
    const mctx=maskCanvas.getContext('2d');
    const data=mctx.createImageData(presenceMask.w,presenceMask.h);
    const px=data.data;
    for(let i=0;i<presenceMask.data.length;i++){
      const v=presenceMask.data[i];
      const alpha=Math.min(255, Math.max(0, Math.round(v*255 * 1.6)));
      const o=i*4;
      px[o]=255; px[o+1]=255; px[o+2]=255; px[o+3]=alpha;
    }
    mctx.putImageData(data,0,0);

    // the white shadow is always the mirror image of what the video shows (camera: video flipped / mask raw; import: video raw / mask flipped)
    ctx.save();
    ctx.globalAlpha=0.85;
    ctx.filter='contrast(1.4)';
    if(!mirror){ ctx.translate(w,0); ctx.scale(-1,1); }
    const maskFrame=getPresenceCoverRect(maskCanvas.width,maskCanvas.height,w,h);
    ctx.drawImage(maskCanvas,maskFrame.x,maskFrame.y,maskFrame.width,maskFrame.height);
    ctx.restore();

  }

  let presenceInTick=false;
  // public entry: draw now and keep going (safe to call from anywhere, never stacks loops)
  function presenceRenderLoop(){ loopDirty=true; presenceTick(); }
  function presenceTick(){
    cancelAnimationFrame(presenceRaf); presenceRaf=0;
    presenceInTick=true;
    try{
      const ready=!!video && video.readyState>=2;
      const t=ready?video.currentTime:-1;
      // a paused video that hasn't changed needs no work, but the loop stays alive so play/seek/resize pick up instantly
      const idle=ready && video.paused && t===lastLoopTime && !loopDirty;
      if(!idle){
        loopDirty=false; lastLoopTime=t;
        try{ getMaskFrame(); }catch(err){ console.warn('mask frame:',err); }
        renderLineMode();
        renderPresenceCameraOverlay();
        renderPresenceDrawings();
      }
    }finally{ presenceInTick=false; }
    if(sourceLive && presencePage.offsetParent!==null) presenceRaf=requestAnimationFrame(presenceTick);
  }

  function setPresenceMode(nextMode){
    mode=nextMode||'lines';
    modelButtons.forEach(btn=>btn.classList.toggle('active', btn.dataset.presenceMode===mode));
    setPresenceStatus('Line mode', true);
    presenceRenderLoop();
  }

  function setPresenceOrientation(orientation){
    const next=orientation||'horizontal';
    presenceOrientationButtons.forEach(btn=>btn.classList.toggle('active', btn.dataset.orientation===next));
    presenceRatioButtons.forEach(btn=>{
      const matches=btn.dataset.orientation===next;
      btn.classList.toggle('is-hidden', !matches);
      btn.classList.toggle('active', matches && btn.dataset.ratio===presenceAspectRatio);
    });
  }

  function setPresenceCanvasRatio(ratio){
    const [w,h]=ratio.split(':').map(Number);
    if(!w||!h) return;
    presenceAspectRatio=ratio;
    const isVertical=['9:16','4:5','5:7','3:4','3:5','2:3'].includes(ratio);
    setPresenceOrientation(isVertical?'vertical':'horizontal');
    resizePresenceCanvas();
  }

  function switchSource(nextSource){
    if(nextSource!==activeSource && sourceLive) stopPresenceCamera(true);   // only one source at a time
    activeSource=nextSource;
    sourceButtons.cam.classList.toggle('active', nextSource===sourceMode.cam);
    sourceButtons.vid.classList.toggle('active', nextSource===sourceMode.vid);
    importBtn.style.display=nextSource===sourceMode.vid ? 'inline-flex' : 'none';
    camBtn.style.display=nextSource===sourceMode.cam && !sourceLive ? 'inline-flex' : 'none';
    stopBtn.style.display=sourceLive ? 'inline-flex' : 'none';
    stopBtn.textContent=nextSource===sourceMode.vid ? 'Close Video' : 'Stop Camera';
    if(!sourceLive){
      feedIdleMsg.textContent=nextSource===sourceMode.cam ? 'Start camera or import video' : 'Import a video to analyse';
    }
  }

  function resetPresenceFrameState(){
    presenceMask=null; trailBuf=null; lastRawMask=null;
    lastVideoTime=-1; lastLoopTime=-1; loopDirty=true;
  }

  function clearPresenceTrail(){
    trailBuf=lastRawMask?Float32Array.from(lastRawMask):null;
    if(presenceMask && lastRawMask) presenceMask={data:trailOn()?trailBuf:lastRawMask,w:presenceMask.w,h:presenceMask.h};
    loopDirty=true;
  }
  if(trailFadeEl) trailFadeEl.addEventListener('input',()=>{ if(trailDisplayEl) trailDisplayEl.textContent=trailFadeEl.value; });
  if(trailClearBtn) trailClearBtn.addEventListener('click',clearPresenceTrail);
  if(trailOnEl) trailOnEl.addEventListener('change',clearPresenceTrail);
  video.addEventListener('seeked',()=>{ if(trailBuf) clearPresenceTrail(); loopDirty=true; presenceRenderLoop(); });   // repaint the frame the seek landed on
  video.addEventListener('loadeddata',()=>{ loopDirty=true; });   // jumping in time must not drag old shadows along

  function fmtTime(sec){
    if(!Number.isFinite(sec)) return '0:00';
    const m=Math.floor(sec/60), r=Math.floor(sec%60);
    return m+':'+String(r).padStart(2,'0');
  }

  async function startPresenceCamera(){
    try{
      if(sourceLive) stopPresenceCamera(true);
      activeSource=sourceMode.cam;
      mirror=true;
      stream = await CameraHub.attach(video);
      video.controls=false;
      if(playerBar) playerBar.style.display='none';
      video.style.transform='scaleX(-1)';
      video.style.objectFit='cover';
      video.style.display='block';
      feedIdle.style.display='none';
      if(importInfo) importInfo.style.display='none';
      camBtn.style.display='none';
      stopBtn.style.display='inline-flex';
      stopBtn.textContent='Stop Camera';
      await video.play();
      resetPresenceFrameState();
      sourceLive=true;
      initPresenceSegmenter();          // the silhouette model loads in the background — the live view starts immediately
      setPresenceStatus('Presence camera live', true);
      presenceRenderLoop();
    }catch(err){
      console.error(err);
      setPresenceStatus('Camera unavailable', false);
    }
  }

  // Stops whichever source is running (camera or imported video) and returns the left panel to its idle state.
  function stopPresenceCamera(silent){
    if(isPresenceRecording()) stopPresenceRec();
    if(stream){
      CameraHub.detach(video);
      stream=null;
    }
    sourceLive=false;
    cancelAnimationFrame(presenceRaf); presenceRaf=0;
    if(video){
      video.pause();
      video.srcObject=null;
      video.removeAttribute('src');
      video.onloadedmetadata=null; video.onerror=null;
      try{ video.load(); }catch(_){}
      video.controls=false;
      video.style.transform='scaleX(-1)';
      video.style.objectFit='cover';
    }
    if(importedUrl){ URL.revokeObjectURL(importedUrl); importedUrl=null; }
    video.style.display='none';
    if(importInfo) importInfo.style.display='none';
    if(playerBar) playerBar.style.display='none';
    resetPresenceFrameState();
    mirror=true;
    feedIdle.style.display='flex';
    const isVid=activeSource===sourceMode.vid;
    camBtn.style.display=isVid?'none':'inline-flex';
    stopBtn.style.display='none';
    feedIdleMsg.textContent=isVid?'Import a video to analyse':'Start camera or import video';
    if(!silent) setPresenceStatus(isVid?'Video closed':'Camera stopped', false);
    presenceRenderLoop();     // repaint the empty artboard
  }

  function onVideoFileSelected(event){
    const file=event.target.files[0];
    if(!file) return;
    if(sourceLive) stopPresenceCamera(true);       // a live camera (or earlier video) must not stay behind the new file
    activeSource=sourceMode.vid;
    sourceButtons.cam.classList.remove('active'); sourceButtons.vid.classList.add('active');
    camBtn.style.display='none'; importBtn.style.display='inline-flex';
    const url=URL.createObjectURL(file);
    importedUrl=url;
    setPresenceStatus('Loading video…', false);
    // handlers first, then src (so a fast load can't slip past them)
    video.onloadedmetadata=()=>{
      mirror=false;                                 // imported video keeps its original orientation; the white shadow is its mirror image
      video.controls=false;
      if(playerBar){ playerBar.style.display='flex'; }
      video.style.transform='none';
      video.style.objectFit='contain';
      video.style.display='block';
      feedIdle.style.display='none';
      stopBtn.style.display='inline-flex'; stopBtn.textContent='Close Video';
      if(importInfo){
        importInfo.textContent='✓ Uploaded — '+file.name+' · '+fmtTime(video.duration)+' · '+video.videoWidth+'×'+video.videoHeight+' · '+(file.size/1048576).toFixed(1)+' MB';
        importInfo.style.display='block';
      }
      resetPresenceFrameState();
      sourceLive=true;
      initPresenceSegmenter();
      setPresenceStatus('Imported video ready', true);
      syncPlayer();
      video.play().catch(()=>{});                   // if autoplay is refused the viewer simply waits on the first frame
      presenceRenderLoop();
    };
    video.onerror=()=>{
      console.error('video load error',video.error);
      stopPresenceCamera(true);
      setPresenceStatus('Could not read this video — try an mp4 (H.264) or webm file', false);
    };
    video.srcObject=null;
    video.muted=true;
    video.src=url;
    video.load();
    event.target.value='';                          // lets the same file be imported again
  }

  // ── Save the Artboard video (records the Line Mode canvas, like the Artboard tab does)
  let presenceMR=null, presenceRecChunks=[];
  const isPresenceRecording=()=>!!presenceMR && presenceMR.state!=='inactive';
  function startPresenceRec(){
    if(typeof MediaRecorder==='undefined' || !canvas.captureStream){ setPresenceStatus('Video recording is not supported in this browser', false); return; }
    presenceRecChunks=[];
    const captured=canvas.captureStream(30);
    const mime=['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'].find(m=>MediaRecorder.isTypeSupported(m));
    presenceMR=new MediaRecorder(captured, mime?{mimeType:mime,videoBitsPerSecond:5000000}:undefined);
    presenceMR.ondataavailable=e=>{ if(e.data && e.data.size>0) presenceRecChunks.push(e.data); };
    presenceMR.onstop=()=>{
      captured.getTracks().forEach(t=>t.stop());
      if(!presenceRecChunks.length){ setPresenceStatus('Nothing was recorded', false); return; }
      const name='line-mode-'+Date.now()+'.webm';
      const href=URL.createObjectURL(new Blob(presenceRecChunks,{type:'video/webm'}));
      const a=Object.assign(document.createElement('a'),{download:name,href});
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(()=>URL.revokeObjectURL(href),60000);
      setPresenceStatus('Saved '+name, true);
    };
    presenceMR.start(250);
    if(recBtn){ recBtn.classList.add('recording'); recBtn.innerHTML='<span class="record-dot"></span>Stop &amp; Save'; }
    if(recOverlay) recOverlay.style.display='block';
    setPresenceStatus('Recording the artboard…', true);
    presenceRenderLoop();
  }
  function stopPresenceRec(){
    if(isPresenceRecording()) presenceMR.stop();
    if(recBtn){ recBtn.classList.remove('recording'); recBtn.innerHTML='<span class="record-dot"></span>Save the Artboard video'; }
    if(recOverlay) recOverlay.style.display='none';
  }
  if(recBtn) recBtn.addEventListener('click',()=>{ isPresenceRecording()?stopPresenceRec():startPresenceRec(); });

  Object.entries(presenceBodyParts).forEach(([key,part])=>{
    if(part.input){ part.input.addEventListener('input',()=>{ setPresenceColorLabels(); if(presenceRenderLoop) presenceRenderLoop(); }); }
    if(part.enable){ part.enable.addEventListener('change',()=>{ if(presenceRenderLoop) presenceRenderLoop(); }); }
  });

  presenceOrientationButtons.forEach(button=>button.addEventListener('click',()=>setPresenceOrientation(button.dataset.orientation)));
  presenceRatioButtons.forEach(button=>button.addEventListener('click',()=>setPresenceCanvasRatio(button.dataset.ratio)));

  if(drawingOverlay){
    drawingOverlay.addEventListener('pointerdown',event=>{
      presenceDrawing=true;
      drawingOverlay.setPointerCapture(event.pointerId);
      presenceCurrentStroke={tool:presenceDrawTool,part:presenceDrawPart,points:[getPresenceDrawingPoint(event)]};
      presenceDrawingStrokes.push(presenceCurrentStroke);
      renderPresenceDrawings();
    });
    drawingOverlay.addEventListener('pointermove',event=>{
      if(!presenceDrawing||!presenceCurrentStroke)return;
      presenceCurrentStroke.points.push(getPresenceDrawingPoint(event));
      renderPresenceDrawings();
    });
    const endPresenceDrawing=()=>{presenceDrawing=false;presenceCurrentStroke=null;};
    drawingOverlay.addEventListener('pointerup',endPresenceDrawing);
    drawingOverlay.addEventListener('pointercancel',endPresenceDrawing);
  }

  const presenceOverlayToggle=document.getElementById('presence-overlay-toggle-btn');
  const presenceOverlayStatus=document.getElementById('presence-overlay-status');
  const presenceOverlayOpacityInput=document.getElementById('presence-overlay-opacity');
  const presenceOverlayOpacityDisp=document.getElementById('presence-overlay-opacity-disp');
  const presenceDrawBtn=document.getElementById('presence-draw-btn');
  const presenceEraserBtn=document.getElementById('presence-eraser-btn');
  const presenceClearBtn=document.getElementById('presence-clear-drawings-btn');
  const presenceDrawPartSelect=document.getElementById('presence-draw-part');

  if(presenceOverlayToggle){presenceOverlayToggle.addEventListener('click',()=>{
    presenceOverlayEnabled=!presenceOverlayEnabled;
    if(cameraOverlay)cameraOverlay.style.display=presenceOverlayEnabled?'block':'none';
    presenceOverlayToggle.textContent=presenceOverlayEnabled?'Hide overlay':'Show overlay';
    if(presenceOverlayStatus)presenceOverlayStatus.textContent=presenceOverlayEnabled?'On':'Off';
    renderPresenceCameraOverlay();
  });}
  if(presenceOverlayOpacityInput){presenceOverlayOpacityInput.addEventListener('input',()=>{
    presenceOverlayOpacity=Math.max(0,Math.min(100,parseInt(presenceOverlayOpacityInput.value,10)))/100;
    if(presenceOverlayOpacityDisp)presenceOverlayOpacityDisp.textContent=Math.round(presenceOverlayOpacity*100)+'%';
    renderPresenceCameraOverlay();
  });}
  if(presenceDrawPartSelect){presenceDrawPartSelect.addEventListener('change',()=>{presenceDrawPart=presenceDrawPartSelect.value;});}
  if(presenceDrawBtn){presenceDrawBtn.addEventListener('click',()=>{presenceDrawTool='draw';presenceDrawBtn.classList.add('active');presenceEraserBtn?.classList.remove('active');});}
  if(presenceEraserBtn){presenceEraserBtn.addEventListener('click',()=>{presenceDrawTool='eraser';presenceEraserBtn.classList.add('active');presenceDrawBtn?.classList.remove('active');});}
  if(presenceClearBtn){presenceClearBtn.addEventListener('click',()=>{presenceDrawingStrokes.length=0;renderPresenceDrawings();});}

  modelButtons.forEach(button=>button.addEventListener('click',()=>setPresenceMode(button.dataset.presenceMode)));
  sourceButtons.cam.addEventListener('click',()=>switchSource(sourceMode.cam));
  sourceButtons.vid.addEventListener('click',()=>switchSource(sourceMode.vid));
  camBtn.addEventListener('click',startPresenceCamera);
  stopBtn.addEventListener('click',()=>stopPresenceCamera());
  videoInput.addEventListener('change',onVideoFileSelected);
  if(presenceFullscreenBtn){
    presenceFullscreenBtn.addEventListener('click',async()=>{
      if(!document.fullscreenElement){
        await presenceCanvasWrap?.requestFullscreen().catch(()=>{});
      }else{
        await document.exitFullscreen().catch(()=>{});
      }
    });
  }
  document.addEventListener('fullscreenchange',()=>{
    requestAnimationFrame(resizePresenceCanvas);
  });

  setPresenceColorLabels();
  setPresenceCanvasRatio('16:9');
  resizePresenceCanvas();
  renderPresenceCameraOverlay();
  renderPresenceDrawings();
  switchSource(sourceMode.cam);
  // Line mode has no camera/drawing overlay of its own
  if(cameraOverlay)cameraOverlay.style.display='none';
  if(drawingOverlay)drawingOverlay.style.pointerEvents='none';
  setPresenceMode('lines');
  // the page is display:none until its tab is opened → size the canvas and restart the loop on arrival
  document.querySelector('.nav-tab[data-tab="partner"]')?.addEventListener('click',()=>requestAnimationFrame(()=>{resizePresenceCanvas();presenceRenderLoop();}));

  // Leaving Line Mode for the Artboard tabs → release the camera so they can use it
  window.addEventListener('tab-leave',e=>{
    if(!(e.detail.groupChanged && TAB_GROUP[e.detail.from]==='line')) return;
    if(isPresenceRecording()) stopPresenceRec();      // saves what was recorded so far
    if(stream) stopPresenceCamera();                  // release the camera for the Artboard tabs
    else if(sourceLive) video.pause();                // imported video: keep it loaded, just pause
  });
})();

// ════════════════════════════════════════════════════
//  MOVEMENT TRANSLATOR
// ════════════════════════════════════════════════════
(function(){
  const fi=document.getElementById('file-input'),fn=document.getElementById('file-name'),
    ve=document.getElementById('video-el'),yt=document.getElementById('yt-embed'),zv=document.getElementById('zoom-viewport'),
    zb=document.getElementById('zoom-box'),ss=document.getElementById('speed-slider'),
    sd=document.getElementById('speed-display'),pb=document.getElementById('play-btn'),
    pi=document.getElementById('play-icon'),pu=document.getElementById('pause-icon'),
    fo=document.getElementById('flip-off'),fl=document.getElementById('flip-on'),
    dot=document.getElementById('v-status-dot'),txt=document.getElementById('v-status-text'),
    tw=document.getElementById('timeline-wrap'),tt=document.getElementById('timeline-track'),
    tp=document.getElementById('timeline-progress'),lr=document.getElementById('loop-region'),
    ph=document.getElementById('playhead'),tc=document.getElementById('tl-current'),
    td=document.getElementById('tl-duration'),li=document.getElementById('loop-in'),
    lo=document.getElementById('loop-out'),si=document.getElementById('set-in-btn'),
    so=document.getElementById('set-out-btn'),lb=document.getElementById('loop-btn'),
    lc=document.getElementById('loop-clear-btn'),lg=document.getElementById('loop-badge'),
    zs=document.getElementById('zoom-select-btn'),zr=document.getElementById('zoom-reset-btn'),
    zsl=document.getElementById('zoom-slider'),zd=document.getElementById('zoom-display'),
    zi=document.getElementById('zoom-info'),es=document.getElementById('empty-state'),
    yi=document.getElementById('yt-url-input'),yl=document.getElementById('yt-load-btn'),yc=document.getElementById('yt-clear-btn');
  if(!fi)return;
  let lA=false,lI=0,lO=0,zL=1,zX=0.5,zY=0.5,iF=false,sel=false,ds=null,srcMode='none',ytLoaded=false,blobUrl='';
  let ytApiPromise=null,ytPlayer=null;
  const fmt=s=>isNaN(s)||s<0?'0:00':Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
  const st=(m,a=false)=>{txt.textContent=m;dot.classList.toggle('active',a);};
  const up=p=>{pi.style.display=p?'none':'block';pu.style.display=p?'block':'none';};
  const activeEditor=document.getElementById('tab-editor');
  function isTypingTarget(el){
    if(!el)return false;
    const tag=(el.tagName||'').toUpperCase();
    return el.isContentEditable||tag==='INPUT'||tag==='TEXTAREA'||tag==='SELECT';
  }
  function getMediaDuration(){
    if(srcMode==='file') return ve.duration||0;
    if(srcMode==='youtube'&&ytPlayer&&typeof ytPlayer.getDuration==='function') return ytPlayer.getDuration()||0;
    return 0;
  }
  function getMediaCurrentTime(){
    if(srcMode==='file') return ve.currentTime||0;
    if(srcMode==='youtube'&&ytPlayer&&typeof ytPlayer.getCurrentTime==='function') return ytPlayer.getCurrentTime()||0;
    return 0;
  }
  function seekMediaTo(sec){
    const dur=getMediaDuration();
    if(!dur||dur<=0) return;
    const t=Math.max(0,Math.min(dur,sec));
    if(srcMode==='file'){
      ve.currentTime=t;
      return;
    }
    if(srcMode==='youtube'&&ytPlayer&&typeof ytPlayer.seekTo==='function'){
      ytPlayer.seekTo(t,true);
    }
  }
  function togglePlayback(){
    if(srcMode==='file'){if(!ve.src)return;ve.paused?ve.play():ve.pause();return;}
    if(srcMode==='youtube'&&ytPlayer){
      const YTNS=window.YT;
      const ps=ytPlayer.getPlayerState();
      if(YTNS&&YTNS.PlayerState&&ps===YTNS.PlayerState.PLAYING) ytPlayer.pauseVideo();
      else ytPlayer.playVideo();
      return;
    }
    st('Load a video first',false);
  }
  function setTranslatorMode(mode){
    srcMode=mode;
    const fileOnly=mode==='file',ytOnly=mode==='youtube';
    if(ss)ss.disabled=!(fileOnly||ytOnly);
    [zsl,si,so,lb,zs,zr].forEach(el=>{if(el)el.disabled=!fileOnly;});
    if(!fileOnly){
      tw.style.display='none';
      lr.style.display='none';
      lg.style.display='none';
      lc.style.display='none';
      lb.classList.remove('active');
      lb.textContent='Enable Loop';
      zi.textContent='';
      zd.textContent='1.0×';
      sel=false;
      zs.classList.remove('active');
      zv.classList.remove('selecting');
      zb.style.display='none';
      lA=false;
    }
  }
  function ensureYouTubeApi(){
    if(window.YT&&window.YT.Player)return Promise.resolve(window.YT);
    if(ytApiPromise)return ytApiPromise;
    ytApiPromise=new Promise((resolve,reject)=>{
      const prevReady=window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady=()=>{
        if(typeof prevReady==='function') prevReady();
        resolve(window.YT);
      };
      const sc=document.createElement('script');
      sc.src='https://www.youtube.com/iframe_api';
      sc.async=true;
      sc.onerror=()=>reject(new Error('Unable to load YouTube API'));
      document.head.appendChild(sc);
    });
    return ytApiPromise;
  }
  function onYouTubeStateChange(ev){
    const state=ev.data;
    const YTNS=window.YT;
    if(!YTNS||!YTNS.PlayerState)return;
    if(state===YTNS.PlayerState.PLAYING){up(true);st('Playing',true);return;}
    if(state===YTNS.PlayerState.PAUSED){up(false);st('Paused',true);return;}
    if(state===YTNS.PlayerState.ENDED){up(false);st('Ended',false);return;}
    if(state===YTNS.PlayerState.BUFFERING){st('Buffering YouTube…',true);}
  }
  function clearYouTube(){
    if(ytPlayer){
      try{ytPlayer.destroy();}catch(_){/* no-op */}
      ytPlayer=null;
    }
    yt.innerHTML='';
    yt.style.display='none';
    ytLoaded=false;
  }
  function clearFileVideo(){
    if(blobUrl){URL.revokeObjectURL(blobUrl);blobUrl='';}
    ve.pause();
    ve.removeAttribute('src');
    ve.load();
  }
  function parseYouTubeId(urlStr){
    try{
      const url=new URL(urlStr.trim());
      const host=url.hostname.replace(/^www\./,'');
      if(host==='youtu.be') return url.pathname.split('/')[1]||'';
      if(host==='youtube.com'||host==='m.youtube.com'||host==='music.youtube.com'){
        if(url.pathname==='/watch') return url.searchParams.get('v')||'';
        const parts=url.pathname.split('/').filter(Boolean);
        if(parts[0]==='shorts'||parts[0]==='embed'||parts[0]==='live') return parts[1]||'';
      }
      return '';
    }catch(_){
      return '';
    }
  }
  async function loadYouTube(urlStr){
    const id=parseYouTubeId(urlStr);
    if(!id){st('Invalid YouTube URL',false);return;}
    st('Loading YouTube…',false);
    clearFileVideo();
    clearYouTube();
    try{
      const YTNS=await ensureYouTubeApi();
      yt.style.display='block';
      ve.style.display='none';
      zv.style.display='block';
      es.style.display='none';
      ytPlayer=await new Promise((resolve,reject)=>{
        const player=new YTNS.Player('yt-embed',{
          width:'100%',
          height:'100%',
          videoId:id,
          playerVars:{autoplay:1,controls:1,rel:0,modestbranding:1,playsinline:1,origin:window.location.origin},
          events:{
            onReady:e=>resolve(e.target),
            onStateChange:onYouTubeStateChange,
            onError:()=>reject(new Error('YouTube player error'))
          }
        });
        if(!player)reject(new Error('YouTube player unavailable'));
      });
      try{ytPlayer.playVideo();}catch(_){/* no-op */}
      setTranslatorMode('youtube');
      ytLoaded=true;
      up(true);
      st('YouTube loaded - Play button now controls playback',true);
    }catch(err){
      clearYouTube();
      st('Failed to load YouTube video',false);
    }
  }
  function az(){
    if(srcMode!=='file')return;
    const vw=zv.clientWidth||1,vh=zv.clientHeight||1,dW=ve.videoWidth||16,dH=ve.videoHeight||9;
    const vr=dW/dH,pr=vw/vh;
    let nW,nH;
    if(vr>pr){nW=vw;nH=vw/vr;}else{nH=vh;nW=vh*vr;}
    const sW=nW*zL,sH=nH*zL;
    let ox=Math.min(0,Math.max(vw-sW,vw/2-zX*sW)),oy=Math.min(0,Math.max(vh-sH,vh/2-zY*sH));
    ve.style.cssText=`width:${sW}px;height:${sH}px;left:${ox}px;top:${oy}px;transform:none;display:block;`;
    zd.textContent=zL.toFixed(1)+'×';
    zi.textContent=zL>1?'focus '+Math.round(zX*100)+'% / '+Math.round(zY*100)+'%':'';
  }
  fi.addEventListener('change',e=>{
    const f=e.target.files[0];
    if(!f)return;
    clearYouTube();
    if(yi)yi.value='';
    setTranslatorMode('file');
    srcMode='file';
    fn.textContent=f.name.length>28?'…'+f.name.slice(-25):f.name;
    if(blobUrl)URL.revokeObjectURL(blobUrl);
    blobUrl=URL.createObjectURL(f);
    ve.src=blobUrl;
    ve.style.display='block';
    zv.style.display='block';
    es.style.display='none';
    ve.playbackRate=parseFloat(ss.value);
    st('Loading…');
  });
  ve.addEventListener('loadedmetadata',()=>{tw.style.display='block';td.textContent=fmt(ve.duration);li.max=lo.max=ve.duration;st(ve.videoWidth+'×'+ve.videoHeight+' · ready',true);az();});
  ve.addEventListener('play',()=>{up(true);st('Playing',true);});
  ve.addEventListener('pause',()=>{up(false);st('Paused',true);});
  ve.addEventListener('ended',()=>{up(false);st('Ended',false);});
  pb.addEventListener('click',()=>{togglePlayback();});
  ss.addEventListener('input',function(){
    const s=parseFloat(this.value);
    sd.textContent=s.toFixed(2)+'×';
    if(srcMode==='file'){ve.playbackRate=s;return;}
    if(srcMode==='youtube'&&ytPlayer&&typeof ytPlayer.setPlaybackRate==='function'){
      try{ytPlayer.setPlaybackRate(s);}catch(_){/* no-op */}
    }
  });
  fo.addEventListener('click',()=>{iF=false;zv.classList.remove('flipped');fo.classList.add('active');fl.classList.remove('active');});
  fl.addEventListener('click',()=>{iF=true;zv.classList.add('flipped');fl.classList.add('active');fo.classList.remove('active');});
  function ut(){if(srcMode!=='file'||!ve.duration)return;const p=ve.currentTime/ve.duration;tp.style.width=(p*100)+'%';ph.style.left=(p*100)+'%';tc.textContent=fmt(ve.currentTime);if(lA&&!ve.paused&&(ve.currentTime<lI||ve.currentTime>=lO))ve.currentTime=lI;}
  setInterval(ut,50);
  tt.addEventListener('click',e=>{if(srcMode!=='file'||!ve.duration)return;const r=tt.getBoundingClientRect();ve.currentTime=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width))*ve.duration;});
  const rl=()=>{if(!ve.duration||!lA){lr.style.display='none';return;}lr.style.left=(lI/ve.duration*100)+'%';lr.style.width=((lO-lI)/ve.duration*100)+'%';lr.style.display='block';};
  si.addEventListener('click',()=>{if(srcMode!=='file')return;li.value=ve.currentTime.toFixed(1);});
  so.addEventListener('click',()=>{if(srcMode!=='file')return;lo.value=ve.currentTime.toFixed(1);});
  lb.addEventListener('click',()=>{if(srcMode!=='file'){st('Loop works with uploaded files only',false);return;}const i=parseFloat(li.value),o=parseFloat(lo.value);if(isNaN(i)||isNaN(o)||i>=o){st('Set valid In < Out times',false);return;}lI=i;lO=o;lA=true;lb.textContent='Looping';lb.classList.add('active');lc.style.display='inline-flex';lg.style.display='inline-block';rl();ve.currentTime=lI;if(ve.paused)ve.play();st('Looping '+fmt(lI)+' → '+fmt(lO),true);});
  lc.addEventListener('click',()=>{lA=false;lb.textContent='Enable Loop';lb.classList.remove('active');lc.style.display='none';lg.style.display='none';lr.style.display='none';st('Loop cleared',false);});
  zsl.addEventListener('input',function(){if(srcMode!=='file')return;zL=parseFloat(this.value);az();});
  zr.addEventListener('click',()=>{zL=1;zX=0.5;zY=0.5;zsl.value=1;sel=false;zs.classList.remove('active');zv.classList.remove('selecting');zb.style.display='none';az();});
  zs.addEventListener('click',()=>{if(srcMode!=='file')return;sel=!sel;zs.classList.toggle('active',sel);zv.classList.toggle('selecting',sel);if(!sel)zb.style.display='none';});
  zv.addEventListener('mousedown',e=>{if(srcMode!=='file'||!sel||!ve.videoWidth)return;e.preventDefault();const r=zv.getBoundingClientRect();ds={x:e.clientX-r.left,y:e.clientY-r.top};zb.style.cssText='display:block;left:'+ds.x+'px;top:'+ds.y+'px;width:0;height:0;';});
  zv.addEventListener('mousemove',e=>{if(!sel||!ds)return;const r=zv.getBoundingClientRect();const cx=e.clientX-r.left,cy=e.clientY-r.top;zb.style.left=Math.min(cx,ds.x)+'px';zb.style.top=Math.min(cy,ds.y)+'px';zb.style.width=Math.abs(cx-ds.x)+'px';zb.style.height=Math.abs(cy-ds.y)+'px';});
  zv.addEventListener('mouseup',e=>{if(srcMode!=='file'||!sel||!ds)return;const r=zv.getBoundingClientRect();const cx=e.clientX-r.left,cy=e.clientY-r.top;const x1=Math.min(cx,ds.x),y1=Math.min(cy,ds.y),bw=Math.abs(cx-ds.x),bh=Math.abs(cy-ds.y);if(bw>10&&bh>10){const vw=zv.clientWidth,vh=zv.clientHeight;const rx=(x1+bw/2)/vw;zX=iF?1-rx:rx;zY=(y1+bh/2)/vh;zL=Math.min(Math.round(Math.min(vw/bw,vh/bh,5)*10)/10,5);zsl.value=zL;az();}ds=null;zb.style.display='none';sel=false;zs.classList.remove('active');zv.classList.remove('selecting');});
  zv.addEventListener('mouseleave',()=>{if(ds){ds=null;zb.style.display='none';}});
  if(yl)yl.addEventListener('click',()=>loadYouTube(yi.value));
  if(yi)yi.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();loadYouTube(yi.value);}});
  if(yc)yc.addEventListener('click',()=>{clearYouTube();setTranslatorMode('none');srcMode='none';if(yi)yi.value='';zv.style.display='none';es.style.display='flex';up(false);st('No video loaded',false);});
  window.addEventListener('keydown',e=>{
    if(!activeEditor||!activeEditor.classList.contains('active')) return;
    if(isTypingTarget(e.target)) return;
    if(e.code==='Space'){
      e.preventDefault();
      togglePlayback();
      return;
    }
    if(e.code==='ArrowRight'){
      e.preventDefault();
      seekMediaTo(getMediaCurrentTime()+5);
      return;
    }
    if(e.code==='ArrowLeft'){
      e.preventDefault();
      seekMediaTo(getMediaCurrentTime()-5);
      return;
    }
    if(e.code==='ArrowUp'){
      e.preventDefault();
      seekMediaTo(0);
      return;
    }
    if(e.code==='ArrowDown'){
      e.preventDefault();
      const dur=getMediaDuration();
      if(dur>0) seekMediaTo(Math.max(0,dur-0.15));
    }
  });
  window.addEventListener('resize',()=>{if(srcMode==='file'&&ve.videoWidth)az();});
  setTranslatorMode('none');
})();

// ════════════════════════════════════════════════════
//  MOTION ARTBOARD — ml5 BodyPose
// ════════════════════════════════════════════════════
(function(){
  const AB_TARGET_W=640,AB_CONF_MIN=0.25,AB_IGNORE=2.0;
  const AB_PART_CONFIG={
    head:{primaryMin:0.24,fallbackMin:0.2,smooth:0.55,maxStep:120,grace:4,predict:0.45},
    leftHand:{primaryMin:0.22,fallbackMin:0.18,smooth:0.68,maxStep:220,grace:6,predict:0.72},
    rightHand:{primaryMin:0.22,fallbackMin:0.18,smooth:0.68,maxStep:220,grace:6,predict:0.72},
    leftFoot:{primaryMin:0.16,fallbackMin:0.12,smooth:0.75,maxStep:300,grace:10,predict:0.86},
    rightFoot:{primaryMin:0.16,fallbackMin:0.12,smooth:0.75,maxStep:300,grace:10,predict:0.86}
  };
  const AB_TRACK_MODES={
    stable:{confMul:0.88,smoothMul:1.18,maxStepMul:0.86,predictMul:0.9,graceAdd:2,footGraceAdd:2,curveStep:0.2},
    responsive:{confMul:1.0,smoothMul:0.9,maxStepMul:1.25,predictMul:1.08,graceAdd:0,footGraceAdd:1,curveStep:0.34},
    footPriority:{confMul:0.92,smoothMul:1.05,maxStepMul:1.0,predictMul:1.0,graceAdd:1,footGraceAdd:4,footPredictMul:1.22,footConfMul:0.88,curveStep:0.24}
  };
  const abCanvas=document.getElementById('ab-canvas'),abGhost=document.getElementById('ab-ghost-canvas'),abM2Ov=document.getElementById('ab-m2-cam-overlay'),abPoseOv=document.getElementById('ab-pose-overlay'),abCamOv=document.getElementById('ab-camera-overlay');
  const mCtx=abCanvas.getContext('2d'),gCtx=abGhost.getContext('2d'),m2Ctx=abM2Ov.getContext('2d'),oCtx=abPoseOv.getContext('2d'),camOvCtx=abCamOv.getContext('2d');
  const abScaleC=Object.assign(document.createElement('canvas'),{style:'display:none'});
  const abS2C=Object.assign(document.createElement('canvas'),{style:'display:none'});
  document.body.append(abScaleC,abS2C);
  const abSCtx=abScaleC.getContext('2d'),abS2Ctx=abS2C.getContext('2d');
  const AB_PARTS=[
    {key:'head',kpNames:['nose'],fallbackNames:['left_eye','right_eye'],colorId:'ab-color-head',enableId:'ab-enable-head',hexId:'ab-hex-head'},
    {key:'leftHand',kpNames:['left_wrist'],fallbackNames:['left_elbow'],colorId:'ab-color-lhand',enableId:'ab-enable-lhand',hexId:'ab-hex-lhand'},
    {key:'rightHand',kpNames:['right_wrist'],fallbackNames:['right_elbow'],colorId:'ab-color-rhand',enableId:'ab-enable-rhand',hexId:'ab-hex-rhand'},
    {key:'leftFoot',kpNames:['left_ankle'],fallbackNames:['left_knee'],colorId:'ab-color-lfoot',enableId:'ab-enable-lfoot',hexId:'ab-hex-lfoot'},
    {key:'rightFoot',kpNames:['right_ankle'],fallbackNames:['right_knee'],colorId:'ab-color-rfoot',enableId:'ab-enable-rfoot',hexId:'ab-hex-rfoot'}
  ];
  const abCanvasWrap=document.querySelector('#tab-artboard .ab-canvas-wrap');
  const ratioButtons=Array.from(document.querySelectorAll('#tab-artboard .ratio-btn'));
  const orientationButtons=Array.from(document.querySelectorAll('#tab-artboard .ratio-orientation-btn'));
  const brushStyleButtons=Array.from(document.querySelectorAll('.brush-style-btn'));
  const colorSwatches=Array.from(document.querySelectorAll('.ab-color-swatch'));
  const abBrush=new P5Brush(mCtx);
  const abTrackModeSel=document.getElementById('ab-track-mode');
  const abTrackModeHint=document.getElementById('ab-track-mode-hint');
  let abAspectRatio='4:3';
  let abLW=960,abLH=720,abS=1.5;   // logical drawing size (what all coordinates/brush sizes use) and the bitmap scale on top of it
  let abBgColor='#ffffff';
  let abBrushStyle='soft';
  let abDisplayMode='artboard';
  let abTrackMode='stable';
  AB_PARTS.forEach(p=>{const ci=document.getElementById(p.colorId),hi=document.getElementById(p.hexId),ei=document.getElementById(p.enableId);ci.addEventListener('input',()=>{hi.textContent=ci.value.toUpperCase();});ei.addEventListener('change',()=>{if(!ei.checked){abTrails[p.key]=[];abPenDown[p.key]=false;abRest[p.key]=0;abTrackState[p.key]={last:null,vel:{x:0,y:0},lost:99,anchor:null};}});});
  ['torso','hips'].forEach(key=>{const color=document.getElementById('ab-color-'+key),hex=document.getElementById('ab-hex-'+key);if(color&&hex)color.addEventListener('input',()=>{hex.textContent=color.value.toUpperCase();});});
  const getColor=k=>document.getElementById(AB_PARTS.find(p=>p.key===k).colorId).value;
  const isEnabled=k=>document.getElementById(AB_PARTS.find(p=>p.key===k).enableId).checked;
  const getHideColor=key=>document.getElementById('ab-color-'+key).value;
  const isHideEnabled=key=>document.getElementById('ab-enable-'+key).checked;
  const abBrushSl=document.getElementById('ab-brush-slider'),abFadeSl=document.getElementById('ab-fade-slider');
  const abBrushLabel=document.getElementById('ab-brush-label');
  document.getElementById('ab-brush-slider').addEventListener('input',function(){document.getElementById('ab-brush-display').textContent=this.value+'px';});
  document.getElementById('ab-fade-slider').addEventListener('input',function(){document.getElementById('ab-fade-display').textContent=this.value;});
  const abDot=document.getElementById('ab-status-dot'),abTxt=document.getElementById('ab-status-text');
  const abSetSt=(m,a=false)=>{abTxt.textContent=m;abDot.classList.toggle('active',a);};
  // Lines state is kept per person (Solo = person 0). abBind(id) points the four tables below at that person's state.
  const abPersonState=new Map();let abFrameNo=0;
  let abTrails={},abPenDown={},abRest={},abTrackState={};
  function abNewState(){const o={trails:{},pen:{},rest:{},track:{},seen:abFrameNo};AB_PARTS.forEach(p=>{o.trails[p.key]=[];o.pen[p.key]=false;o.rest[p.key]=0;o.track[p.key]={last:null,vel:{x:0,y:0},lost:99,anchor:null};});return o;}
  function abBind(id){let o=abPersonState.get(id);if(!o){o=abNewState();abPersonState.set(id,o);}o.seen=abFrameNo;abTrails=o.trails;abPenDown=o.pen;abRest=o.rest;abTrackState=o.track;return o;}
  const abResetTrails=()=>{abPersonState.clear();abBind(0);};
  abBind(0);
  function abModeHint(mode){
    if(mode==='responsive')return 'Responsive: quicker reaction with lighter smoothing';
    if(mode==='footPriority')return 'Foot-priority: stronger leg recovery for kicks and jumps';
    return 'Stable: smoothest lines and strongest dropout recovery';
  }
  function abSetTrackMode(mode){
    if(!AB_TRACK_MODES[mode])mode='stable';
    abTrackMode=mode;
    if(abTrackModeSel)abTrackModeSel.value=mode;
    if(abTrackModeHint)abTrackModeHint.textContent=abModeHint(mode);
    abResetTrails();
  }
  function abCfgForPart(partKey){
    const base=AB_PART_CONFIG[partKey]||AB_PART_CONFIG.head;
    const mode=AB_TRACK_MODES[abTrackMode]||AB_TRACK_MODES.stable;
    const isFoot=partKey==='leftFoot'||partKey==='rightFoot';
    return {
      primaryMin:Math.max(0.08,base.primaryMin*mode.confMul*(isFoot?(mode.footConfMul||1):1)),
      fallbackMin:Math.max(0.08,base.fallbackMin*mode.confMul*(isFoot?(mode.footConfMul||1):1)),
      smooth:Math.max(0.4,Math.min(0.92,base.smooth*mode.smoothMul)),
      maxStep:Math.max(90,base.maxStep*mode.maxStepMul),
      grace:Math.max(1,Math.round(base.grace+mode.graceAdd+(isFoot?(mode.footGraceAdd||0):0))),
      predict:Math.max(0.2,base.predict*mode.predictMul*(isFoot?(mode.footPredictMul||1):1)),
      curveStep:Math.max(0.16,Math.min(0.4,mode.curveStep||0.25))
    };
  }
  function abGetKp(pose,name){
    const direct=pose[name];
    if(direct)return direct;
    const pool=pose.keypoints||[];
    for(let i=0;i<pool.length;i++) if(pool[i].name===name) return pool[i];
    return null;
  }
  function abAvgKp(pose,names,minConf){
    let sx=0,sy=0,n=0;
    names.forEach(name=>{
      const kp=abGetKp(pose,name);
      if(kp&&kp.confidence>=minConf){sx+=kp.x;sy+=kp.y;n++;}
    });
    return n?{x:sx/n,y:sy/n,n}:null;
  }
  function abClampStep(last,next,maxStep){
    if(!last)return next;
    const dx=next.x-last.x,dy=next.y-last.y;
    const d=Math.hypot(dx,dy);
    if(d<=maxStep||d===0)return next;
    const s=maxStep/d;
    return {x:last.x+dx*s,y:last.y+dy*s};
  }
  function abHexRgba(hex,a){const r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16);return `rgba(${r},${g},${b},${a.toFixed(3)})`;}
  function abCmPt(p0,p1,p2,p3,t){const t2=t*t,t3=t2*t;return{x:0.5*((2*p1.x)+(-p0.x+p2.x)*t+(2*p0.x-5*p1.x+4*p2.x-p3.x)*t2+(-p0.x+3*p1.x-3*p2.x+p3.x)*t3),y:0.5*((2*p1.y)+(-p0.y+p2.y)*t+(2*p0.y-5*p1.y+4*p2.y-p3.y)*t2+(-p0.y+3*p1.y-3*p2.y+p3.y)*t3)};}
  function abStroke(x0,y0,x1,y1,color,br,spd){
    abBrush.drawSegment({x:x0,y:y0},{x:x1,y:y1},color,br,{bgColor:abBgColor,alpha:0.95});
  }
  function abBloom(x,y,color,br,lv){
    abBrush.drawPoint(x,y,color,br*(0.48+lv*0.05),{bgColor:abBgColor,alpha:Math.min(0.9,0.2+lv*0.02)});
  }
  function abPath(trail,color,br,curveStep){
    const n=trail.length;
    if(n<2)return;
    if(n<4){
      abBrush.drawSegment(trail[n-2],trail[n-1],color,br,{bgColor:abBgColor,alpha:0.9});
      return;
    }
    const p0=trail[n-4],p1=trail[n-3],p2=trail[n-2],p3=trail[n-1];
    let prev={x:p1.x,y:p1.y};
    for(let t=curveStep;t<=1.0001;t+=curveStep){
      const pt=abCmPt(p0,p1,p2,p3,Math.min(1,t));
      abBrush.drawSegment(prev,pt,color,br,{bgColor:abBgColor,alpha:0.9});
      prev=pt;
    }
  }
  function abFade(){const fv=parseInt(abFadeSl.value);if(fv<=0)return;mCtx.globalAlpha=fv/500;mCtx.globalCompositeOperation='source-over';mCtx.fillStyle=abBgColor;mCtx.fillRect(0,0,abLW,abLH);mCtx.globalAlpha=1;mCtx.globalCompositeOperation='source-over';}
  function abHideStyle(){
    const styles={
      soft:{blur:4,baseAlpha:0.78,overlayAlpha:1,scale:1},
      ink:{blur:0,baseAlpha:0.9,overlayAlpha:1,scale:0.92},
      marker:{blur:1.5,baseAlpha:0.82,overlayAlpha:1,scale:1.2},
      spray:{blur:7,baseAlpha:0.48,overlayAlpha:0.72,scale:1.08},
      watercolor:{blur:9,baseAlpha:0.54,overlayAlpha:0.62,scale:1.18}
    };
    return styles[abBrushStyle]||styles.soft;
  }
  function abPosePoint(pose,name,scW,scH,mirror){const kp=abGetKp(pose,name);if(!kp||kp.confidence<AB_CONF_MIN)return null;return{x:(mirror?1-kp.x/scW:kp.x/scW)*abLW,y:kp.y/scH*abLH};}
  function abBlendColor(a,b,alpha){const ar=parseInt(a.slice(1,3),16),ag=parseInt(a.slice(3,5),16),ab=parseInt(a.slice(5,7),16),br=parseInt(b.slice(1,3),16),bg=parseInt(b.slice(3,5),16),bb=parseInt(b.slice(5,7),16);return `rgba(${Math.round((ar+br)/2)},${Math.round((ag+bg)/2)},${Math.round((ab+bb)/2)},${alpha})`;}
  function abHideCapsule(ctx,a,b,width,color){if(!a||!b)return;const angle=Math.atan2(b.y-a.y,b.x-a.x),dx=Math.cos(angle+Math.PI/2)*width/2,dy=Math.sin(angle+Math.PI/2)*width/2;ctx.beginPath();ctx.moveTo(a.x+dx,a.y+dy);ctx.lineTo(b.x+dx,b.y+dy);ctx.arc(b.x,b.y,width/2,angle+Math.PI/2,angle-Math.PI/2);ctx.lineTo(a.x-dx,a.y-dy);ctx.arc(a.x,a.y,width/2,angle-Math.PI/2,angle+Math.PI/2);ctx.closePath();ctx.fillStyle=color;ctx.fill();}
  function abHideCircle(ctx,point,radius,color){if(!point)return;ctx.beginPath();ctx.arc(point.x,point.y,radius,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();}
  function abPaintHideAndSeek(pose,scW,scH,mirror){
    const ctx=mCtx;
    const head=abPosePoint(pose,'nose',scW,scH,mirror),ls=abPosePoint(pose,'left_shoulder',scW,scH,mirror),rs=abPosePoint(pose,'right_shoulder',scW,scH,mirror),lh=abPosePoint(pose,'left_hip',scW,scH,mirror),rh=abPosePoint(pose,'right_hip',scW,scH,mirror);
    const le=abPosePoint(pose,'left_elbow',scW,scH,mirror),re=abPosePoint(pose,'right_elbow',scW,scH,mirror),lw=abPosePoint(pose,'left_wrist',scW,scH,mirror),rw=abPosePoint(pose,'right_wrist',scW,scH,mirror),lk=abPosePoint(pose,'left_knee',scW,scH,mirror),rk=abPosePoint(pose,'right_knee',scW,scH,mirror),la=abPosePoint(pose,'left_ankle',scW,scH,mirror),ra=abPosePoint(pose,'right_ankle',scW,scH,mirror);
    if(!ls&&!rs&&!lh&&!rh)return;
    const colors={head:getColor('head'),torso:getHideColor('torso'),hips:getHideColor('hips'),left:getColor('leftHand'),right:getColor('rightHand'),leftFoot:getColor('leftFoot'),rightFoot:getColor('rightFoot')};
    const enabled={head:isEnabled('head'),torso:isHideEnabled('torso'),hips:isHideEnabled('hips'),left:isEnabled('leftHand'),right:isEnabled('rightHand'),leftFoot:isEnabled('leftFoot'),rightFoot:isEnabled('rightFoot')};
    const hideStyle=abHideStyle();
    const shadowScale=(0.45+parseInt(abBrushSl.value,10)/20)*hideStyle.scale;
    const shoulderWidth=Math.max(18,Math.hypot((rs||ls||{x:0}).x-(ls||rs||{x:0}).x,(rs||ls||{y:0}).y-(ls||rs||{y:0}).y)*0.24*shadowScale);
    const legWidth=Math.max(20,shoulderWidth*0.72);
    const baseColor=abBlendColor(colors.torso,colors.hips,0.72);
    ctx.save();ctx.globalAlpha=hideStyle.baseAlpha;ctx.globalCompositeOperation='source-over';ctx.filter=`blur(${hideStyle.blur*abS}px)`;ctx.strokeStyle=baseColor;ctx.lineCap='round';ctx.lineJoin='round';
    // Build the whole figure as one connected mass before adding the color washes.
    ctx.lineWidth=shoulderWidth*1.65;ctx.beginPath();
    if(head&&ls)ctx.moveTo(head.x,head.y),ctx.lineTo(ls.x,ls.y);else if(ls)ctx.moveTo(ls.x,ls.y);
    if(ls&&rs)ctx.lineTo(rs.x,rs.y);if(rs&&rh)ctx.lineTo(rh.x,rh.y);if(rh&&lh)ctx.lineTo(lh.x,lh.y);if(lh&&ls)ctx.lineTo(ls.x,ls.y);ctx.stroke();
    ctx.lineWidth=shoulderWidth;[[ls,le,lw],[rs,re,rw],[lh,lk,la],[rh,rk,ra]].forEach(chain=>{ctx.beginPath();chain.filter(Boolean).forEach((point,index)=>index?ctx.lineTo(point.x,point.y):ctx.moveTo(point.x,point.y));ctx.stroke();});
    abHideCircle(ctx,head,Math.max(18,shoulderWidth*0.7),baseColor);
    ctx.restore();
    ctx.save();ctx.globalAlpha=hideStyle.overlayAlpha;ctx.globalCompositeOperation='source-over';ctx.filter=`blur(${hideStyle.blur*abS}px)`;
    if(enabled.head)abHideCircle(ctx,head,Math.max(18,shoulderWidth*0.7),abHexRgba(colors.head,0.48));
    if(enabled.torso){
      abHideCapsule(ctx,ls,lh,shoulderWidth*1.45,abHexRgba(colors.torso,0.5));abHideCapsule(ctx,rs,rh,shoulderWidth*1.45,abHexRgba(colors.torso,0.5));
      if(ls&&rs&&lh&&rh){ctx.beginPath();ctx.moveTo(ls.x,ls.y);ctx.quadraticCurveTo((ls.x+lh.x)/2,(ls.y+lh.y)/2,lh.x,lh.y);ctx.lineTo(rh.x,rh.y);ctx.quadraticCurveTo((rs.x+rh.x)/2,(rs.y+rh.y)/2,rs.x,rs.y);ctx.closePath();ctx.fillStyle=abHexRgba(colors.torso,0.58);ctx.fill();}
    }
    if(enabled.hips){abHideCapsule(ctx,lh,rh,legWidth*1.2,abHexRgba(colors.hips,0.55));abHideCircle(ctx,lh,legWidth*0.72,abHexRgba(colors.hips,0.45));abHideCircle(ctx,rh,legWidth*0.72,abHexRgba(colors.hips,0.45));}
    if(enabled.left){abHideCapsule(ctx,ls,le,shoulderWidth,abHexRgba(colors.left,0.42));abHideCapsule(ctx,le,lw,shoulderWidth*0.72,abHexRgba(colors.left,0.52));abHideCircle(ctx,lw,Math.max(10,shoulderWidth*0.48),abHexRgba(colors.left,0.52));}
    if(enabled.right){abHideCapsule(ctx,rs,re,shoulderWidth,abHexRgba(colors.right,0.42));abHideCapsule(ctx,re,rw,shoulderWidth*0.72,abHexRgba(colors.right,0.52));abHideCircle(ctx,rw,Math.max(10,shoulderWidth*0.48),abHexRgba(colors.right,0.52));}
    if(enabled.leftFoot){abHideCapsule(ctx,lh,lk,legWidth,abHexRgba(colors.leftFoot,0.42));abHideCapsule(ctx,lk,la,legWidth*0.82,abHexRgba(colors.leftFoot,0.52));abHideCircle(ctx,la,Math.max(12,shoulderWidth*0.5),abHexRgba(colors.leftFoot,0.52));}
    if(enabled.rightFoot){abHideCapsule(ctx,rh,rk,legWidth,abHexRgba(colors.rightFoot,0.42));abHideCapsule(ctx,rk,ra,legWidth*0.82,abHexRgba(colors.rightFoot,0.52));abHideCircle(ctx,ra,Math.max(12,shoulderWidth*0.5),abHexRgba(colors.rightFoot,0.52));}
    ctx.restore();
  }
  // ══════════════ Tracking pipeline: pose + segmentation + optical flow ══════════════
  // Pose = identity, segmentation = silhouette / validity, optical flow = per-frame motion.
  // BodyFusion (tracker.js) merges them; every renderer below only sees the fused skeleton.
  const AB_POSE_OPTS={modelType:'SINGLEPOSE_THUNDER',enableSmoothing:false,flipped:false}; // our own filtering replaces ml5's
  // Multi: up to 6 people. Our own association (tracker.js) replaces ml5's, so ml5's tracker is off.
  const AB_POSE_OPTS_MULTI={modelType:'MULTIPOSE_LIGHTNING',enableSmoothing:false,enableTracking:false,minPoseScore:0.25,multiPoseMaxDimension:256,flipped:false};
  let abPeopleMode=(()=>{try{return localStorage.getItem('abPeople')==='multi'?'multi':'solo';}catch(e){return'solo';}})();
  const AB_SEG_OPTS={architecture:'MobileNetV1',multiplier:0.75,outputStride:16,quantBytes:2,maskType:'parts',segmentBodyParts:true,flipped:false};
  const AB_SEG_W=320,AB_TRACK_MS=1000/30;
  const abSrcSegChk=document.getElementById('ab-src-seg'),abSrcFlowChk=document.getElementById('ab-src-flow'),abFusionStats=document.getElementById('ab-fusion-stats');
  const abHexRgb=hex=>({r:parseInt(hex.slice(1,3),16),g:parseInt(hex.slice(3,5),16),b:parseInt(hex.slice(5,7),16)});
  let abPoseModel=null,abPosePromise=null,abPoseModelM=null,abPosePromiseM=null,abSeg=null,abSegPromise=null,abSegFailed=null;
  // ml5 reports load failures through `.ready` (and callback(undefined,err)) — never treat "callback fired" as success
  async function abLoadMl5(make){const m=await make();if(m&&m.ready)await m.ready;if(!m||typeof m.detect!=='function')throw new Error('ml5 model has no detect()');return m;}
  function abEnsurePose(multi){
    if(multi){
      if(abPoseModelM)return Promise.resolve(abPoseModelM);
      if(!abPosePromiseM)abPosePromiseM=abLoadMl5(()=>ml5.bodyPose('MoveNet',AB_POSE_OPTS_MULTI)).then(m=>(abPoseModelM=m)).catch(e=>{abPosePromiseM=null;throw e;});
      return abPosePromiseM;
    }
    if(abPoseModel)return Promise.resolve(abPoseModel);
    if(!abPosePromise)abPosePromise=abLoadMl5(()=>ml5.bodyPose('MoveNet',AB_POSE_OPTS)).then(m=>(abPoseModel=m)).catch(e=>{abPosePromise=null;throw e;});
    return abPosePromise;
  }
  function abEnsureSeg(){
    if(abSeg)return Promise.resolve(abSeg);
    if(!abSegPromise)abSegPromise=abLoadMl5(()=>ml5.bodySegmentation('BodyPix',AB_SEG_OPTS)).then(m=>{abSeg=m;abSegFailed=null;return m;}).catch(e=>{abSegPromise=null;abSegFailed=e;console.warn('[tracking] segmentation model failed to load:',e);throw e;});
    return abSegPromise;
  }
  if(abSrcSegChk)abSrcSegChk.addEventListener('change',()=>{abSegFailed=null;if(abSrcSegChk.checked)abEnsureSeg().catch(()=>{});});
  function abMaskFromResult(r){
    const img=r&&r.imageData;if(!img||!img.data)return null;
    const n=img.width*img.height,src=img.data,labels=new Uint8Array(n);
    for(let i=0;i<n;i++)labels[i]=src[i*4+3]?Math.min(src[i*4],23):255;   // BodyPix: red = part id (0-23), alpha 0 = background
    return {labels,w:img.width,h:img.height};
  }
  const AB_SRC_COLOR={pose:'rgba(255,255,255,.9)',flow:'rgba(80,220,255,.95)',seg:'rgba(255,170,60,.95)',dead:'rgba(255,90,90,.9)'};
  function abFusionDots(ctx,pose,w,h,sw,sh,mirror){
    ctx.save();ctx.lineWidth=1.6;
    pose.keypoints.forEach(k=>{if(!k.visible)return;ctx.beginPath();ctx.arc((mirror?1-k.x/sw:k.x/sw)*w,k.y/sh*h,3.4,0,Math.PI*2);ctx.strokeStyle=AB_SRC_COLOR[k.src]||'#fff';ctx.stroke();});
    ctx.restore();
  }


  // ───────── Stage zone, low-light boost, diagnostics ─────────
  // Zone = 4 corners (normalised 0..1 in the UNMIRRORED camera image) of the taped stage area.
  //  • the model only sees the zone enlarged by ZONE_BLACKOUT (so arms swung outside the tape are kept), everything else is black and cropped away
  //  • a detected person is accepted only if their FEET are inside the zone enlarged by ZONE_GATE — an audience member who reaches in is ignored
  const ZONE_BLACKOUT=1.3,ZONE_GATE=1.08;
  let abZone=(()=>{try{const z=JSON.parse(localStorage.getItem('abZone')||'null');if(z&&Array.isArray(z.pts)&&z.pts.length===4)return{pts:z.pts,on:z.on!==false};}catch(e){}return{pts:[],on:true};})();
  let abZoneDraft=null;
  const abZoneSave=()=>{try{localStorage.setItem('abZone',JSON.stringify(abZone));}catch(e){}};
  let abLowLight=(()=>{try{return Math.max(0,Math.min(100,parseInt(localStorage.getItem('abLowLight')||'0',10)||0));}catch(e){return 0;}})();
  const abZoneReady=()=>abZone.on&&abZone.pts.length===4;
  function abZoneScaled(k){const p=abZone.pts,cx=(p[0].x+p[1].x+p[2].x+p[3].x)/4,cy=(p[0].y+p[1].y+p[2].y+p[3].y)/4;return p.map(q=>({x:cx+(q.x-cx)*k,y:cy+(q.y-cy)*k}));}
  function abInPoly(x,y,poly){let c=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){const a=poly[i],b=poly[j];if((a.y>y)!==(b.y>y)&&x<(b.x-a.x)*(y-a.y)/(b.y-a.y)+a.x)c=!c;}return c;}
  // low light: lifts the shadows (1-(1-x)^k) without clipping highlights. Only the model input is changed, never what is shown.
  const abLUT=new Uint8Array(256);let abLUTk=-1;
  function abApplyBoost(ctx,w,h){
    if(abLowLight<=0)return;
    const k=1+abLowLight/18;
    if(k!==abLUTk){for(let i=0;i<256;i++)abLUT[i]=Math.round(255*(1-Math.pow(1-i/255,k)));abLUTk=k;}
    const im=ctx.getImageData(0,0,w,h),d=im.data;
    for(let i=0;i<d.length;i+=4){d[i]=abLUT[d[i]];d[i+1]=abLUT[d[i+1]];d[i+2]=abLUT[d[i+2]];}
    ctx.putImageData(im,0,0);
  }
  // draws the zone (or the corners being placed) on a preview overlay; `mirror` = overlay is shown mirrored
  function abDrawZone(ctx,w,h,mirror){
    const pts=abZoneDraft||(abZone.pts.length===4&&abZone.on?abZone.pts:null);
    if(!pts||!pts.length)return;
    const X=p=>(mirror?1-p.x:p.x)*w,Y=p=>p.y*h;
    ctx.save();ctx.lineWidth=2;ctx.strokeStyle='#ffffff';ctx.fillStyle='rgba(255,255,255,0.10)';ctx.setLineDash(abZoneDraft?[5,4]:[]);
    ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(X(p),Y(p)):ctx.moveTo(X(p),Y(p)));if(pts.length===4)ctx.closePath();ctx.stroke();if(pts.length===4)ctx.fill();
    ctx.setLineDash([]);ctx.fillStyle='#ffffff';ctx.font='11px sans-serif';pts.forEach((p,i)=>{ctx.beginPath();ctx.arc(X(p),Y(p),4,0,6.283);ctx.fill();if(abZoneDraft)ctx.fillText(String(i+1),X(p)+7,Y(p)-6);});
    ctx.restore();
  }


  // ───────── live diagnostics + optional CSV log ─────────
  const abDiagEl=document.getElementById('ab-diag'),abCamInfoEl=document.getElementById('ab-cam-info');
  let abLogOn=false,abLogRows=[],abLogLast=0,abLogT0=0,abDevsFilled=false;
  const f1=(v,d=0)=>v==null||!isFinite(v)?'–':v.toFixed(d);
  function abDiagUpdate(d){
    const ci=CameraHub.info();
    const cam=ci&&ci.width?((ci.label||'camera')+' · '+ci.width+'×'+ci.height+(ci.fps?' · '+ci.fps+' fps':'')):'';
    if(abCamInfoEl)abCamInfoEl.textContent=cam;
    if(ci&&!abDevsFilled){abDevsFilled=true;abFillDevices();}
    if(abDiagEl)abDiagEl.textContent=
      'Pose '+f1(d.poseFps)+' fps · Seg '+(d.segFps==null?'–':f1(d.segFps)+' fps')+' · Flow '+(d.flow==null?'–':f1(d.flow)+'%')+'\n'+
      'Joints '+f1(d.joints,1)+' / 17 · confidence '+f1(d.conf,2)+'\n'+
      'Tracked '+f1(d.tracked)+'% (last 10 s)'+(d.multi?' · people '+d.people:'')+'\n'+
      'Rejected '+d.rejected+(d.zone?' · outside zone '+d.zoneRej:'');
    const ls=document.getElementById('ab-lock-status');
    if(ls)ls.textContent=!d.multi?'Multi only':({off:'Off',locked:'Locked',searching:'Searching…'})[d.lock]||'Off';
    if(abLogOn&&d.now-abLogLast>=1000){
      abLogLast=d.now;
      abLogRows.push([((d.now-abLogT0)/1000).toFixed(1),'"'+(ci&&ci.label||'').replace(/"/g,'')+'"',ci?ci.width:'',ci?ci.height:'',ci?ci.fps:'',f1(d.poseFps,1),d.segFps==null?'':f1(d.segFps,1),d.flow==null?'':f1(d.flow,0),f1(d.joints,1),f1(d.conf,2),f1(d.tracked,0),d.people,d.rejected,d.zoneRej,abLowLight,d.zone?1:0].join(','));
      const li=document.getElementById('ab-log-info');if(li)li.textContent=abLogRows.length+' rows';
    }
  }
  async function abFillDevices(){
    const sel=document.getElementById('ab-cam-device');if(!sel)return;
    const devs=await CameraHub.devices();
    sel.innerHTML='<option value="">Default camera</option>'+devs.map((d,i)=>'<option value="'+d.deviceId+'">'+(d.label||('Camera '+(i+1)))+'</option>').join('');
    sel.value=CameraHub.prefs.deviceId&&devs.some(d=>d.deviceId===CameraHub.prefs.deviceId)?CameraHub.prefs.deviceId:'';
  }

  // a pose belongs to the stage if its feet (ankles, else knees) are inside `poly` (pixel coords of the frame)
  function abFeetInside(p,poly){
    const kp=p.keypoints||[],pick=names=>kp.filter(k=>names.includes(k.name)&&(k.confidence!==undefined?k.confidence:(k.score||0))>=0.3);
    let f=pick(['left_ankle','right_ankle']);if(!f.length)f=pick(['left_knee','right_knee']);
    if(!f.length)return true;                                         // no legs visible: nothing to judge by, keep the pose
    const x=f.reduce((a,k)=>a+k.x,0)/f.length,y=f.reduce((a,k)=>a+k.y,0)/f.length;
    return abInPoly(x,y,poly);
  }
  function abCreatePipeline(cfg){
    let tr=new BodyFusionLib.BodyFusion(),multi=false;
    const poseIn=document.createElement('canvas'),poseInCtx=poseIn.getContext('2d');
    const segIn=document.createElement('canvas'),segInCtx=segIn.getContext('2d');
    const flowC=document.createElement('canvas'),flowCtx=flowC.getContext('2d',{willReadFrequently:true});
    let vid=null,raf=null,active=false,session=0,lastT=0,W=0,H=0,gray=null,poseBusy=false,segBusy=false,lastSegFrame=-9;
    let nPose=0,nSeg=0,lastStat=0,sPose=0,sSeg=0,sOk=0,sTried=0,errMsg='',nZoneRej=0;const warned={},trkLog=[];
    const zoneActive=()=>!!(cfg.useZone&&cfg.useZone()&&abZoneReady());
    const fail=(kind,e)=>{if(!warned[kind]){console.warn('[tracking] '+kind+' error:',e);warned[kind]=1;}errMsg=kind+': '+((e&&e.message)||e);};
    function tick(now){
      raf=requestAnimationFrame(tick);
      if(!active||!vid||vid.readyState<2)return;
      if(cfg.skipPaused&&cfg.skipPaused(vid))return;
      if(now-lastT<AB_TRACK_MS-2)return;lastT=now;
      if(!abPrepFrame(vid,cfg.frameC,cfg.frameCtx))return;
      const fc=cfg.frameC;
      if(fc.width!==W||fc.height!==H){W=fc.width;H=fc.height;tr.setSize(W,H);const fz=tr.flowSize();flowC.width=fz.w;flowC.height=fz.h;gray=new Uint8Array(fz.w*fz.h);}
      tr.configure({useFlow:abSrcFlowChk?abSrcFlowChk.checked:true,useSeg:abSrcSegChk?abSrcSegChk.checked:true});
      // 1) optical flow: every frame, cheap, moves all joints
      let g=null;
      if(tr.cfg.useFlow){flowCtx.drawImage(fc,0,0,flowC.width,flowC.height);const d=flowCtx.getImageData(0,0,flowC.width,flowC.height).data;for(let i=0,j=0;j<gray.length;i+=4,j++)gray[j]=(d[i]*77+d[i+1]*150+d[i+2]*29)>>8;g=gray;}
      const fid=tr.stepFlow(g,now),my=session;
      // 2) pose: as fast as the model runs; its result is matched to frame `fid`, not to "now"
      const model=multi?abPoseModelM:abPoseModel,zon=zoneActive();
      if(model&&!poseBusy){
        poseBusy=true;
        // model input: the (enlarged) stage zone cropped out of the full-resolution video, black outside it; otherwise the whole frame
        let geo=null,pw=W,ph=H;
        const vw=vid.videoWidth,vh=vid.videoHeight;
        if(zon&&vw&&vh){
          const poly=abZoneScaled(ZONE_BLACKOUT).map(p=>({x:p.x*W,y:p.y*H}));
          let x0=Math.max(0,Math.min(...poly.map(p=>p.x))),x1=Math.min(W,Math.max(...poly.map(p=>p.x))),y0=Math.max(0,Math.min(...poly.map(p=>p.y))),y1=Math.min(H,Math.max(...poly.map(p=>p.y)));
          const minW=0.3*W,minH=0.3*H;
          if(x1-x0<minW){const c=(x0+x1)/2;x0=Math.max(0,Math.min(W-minW,c-minW/2));x1=x0+minW;}
          if(y1-y0<minH){const c=(y0+y1)/2;y0=Math.max(0,Math.min(H-minH,c-minH/2));y1=y0+minH;}
          geo={poly,x:x0,y:y0,w:x1-x0,h:y1-y0};
          const ow=geo.w*vw/W,oh=geo.h*vh/H,k=Math.min(1,640/Math.max(ow,oh));
          pw=Math.max(32,Math.round(ow*k));ph=Math.max(32,Math.round(oh*k));
          if(poseIn.width!==pw||poseIn.height!==ph){poseIn.width=pw;poseIn.height=ph;}
          poseInCtx.fillStyle='#000';poseInCtx.fillRect(0,0,pw,ph);
          poseInCtx.save();poseInCtx.beginPath();geo.poly.forEach((p,i)=>{const X=(p.x-geo.x)*pw/geo.w,Y=(p.y-geo.y)*ph/geo.h;i?poseInCtx.lineTo(X,Y):poseInCtx.moveTo(X,Y);});poseInCtx.closePath();poseInCtx.clip();
          poseInCtx.drawImage(vid,geo.x*vw/W,geo.y*vh/H,ow,oh,0,0,pw,ph);poseInCtx.restore();
        }else{
          if(poseIn.width!==W||poseIn.height!==H){poseIn.width=W;poseIn.height=H;}poseInCtx.drawImage(fc,0,0);
        }
        abApplyBoost(poseInCtx,poseIn.width,poseIn.height);
        const gate=zon?abZoneScaled(ZONE_GATE).map(p=>({x:p.x*W,y:p.y*H})):null;
        model.detect(poseIn).then(poses=>{
          poseBusy=false;if(!active||my!==session)return;nPose++;
          poses=poses||[];
          if(geo){const sx=geo.w/pw,sy=geo.h/ph;poses.forEach(p=>{const seen=new Set(),fix=o=>{if(o&&typeof o.x==='number'&&typeof o.y==='number'&&!seen.has(o)){seen.add(o);o.x=geo.x+o.x*sx;o.y=geo.y+o.y*sy;}};(p.keypoints||[]).forEach(fix);Object.keys(p).forEach(kk=>{const v=p[kk];if(v&&typeof v==='object'&&!Array.isArray(v))fix(v);});});}
          if(gate){poses=poses.filter(p=>{const ok=abFeetInside(p,gate);if(!ok)nZoneRej++;return ok;});}
          if(multi)tr.ingestPoses(poses,fid,performance.now());else if(poses[0])tr.ingestPose(poses[0],fid,performance.now());
        }).catch(e=>{poseBusy=false;fail('pose',e);});
      }
      // 3) segmentation: every 2nd+ frame, loaded lazily so tracking starts immediately
      if(tr.cfg.useSeg){
        if(!abSeg&&!abSegPromise&&!abSegFailed)abEnsureSeg().catch(()=>{});
        if(abSeg&&!segBusy&&fid-lastSegFrame>=2){
          segBusy=true;lastSegFrame=fid;const sw=AB_SEG_W,sh=Math.round(H*sw/W);if(segIn.width!==sw||segIn.height!==sh){segIn.width=sw;segIn.height=sh;}if(zon){segInCtx.fillStyle='#000';segInCtx.fillRect(0,0,sw,sh);segInCtx.save();segInCtx.beginPath();abZoneScaled(ZONE_BLACKOUT).forEach((p,i)=>i?segInCtx.lineTo(p.x*sw,p.y*sh):segInCtx.moveTo(p.x*sw,p.y*sh));segInCtx.closePath();segInCtx.clip();segInCtx.drawImage(fc,0,0,sw,sh);segInCtx.restore();}else segInCtx.drawImage(fc,0,0,sw,sh);
          abApplyBoost(segInCtx,sw,sh);
          abSeg.detect(segIn).then(r=>{segBusy=false;if(!active||my!==session)return;nSeg++;const mk=abMaskFromResult(r);if(mk)tr.ingestMask(mk,fid,performance.now());}).catch(e=>{segBusy=false;fail('segmentation',e);});
        }
      }
      // 4) render the fused skeleton (+ silhouette in Chunks)
      const people=multi?tr.getPeople(now):[{id:0,pose:tr.getPose(now),tr}];
      cfg.render(people,{tr,W,H,now,multi});
      const visP=people.filter(p=>p.pose.visibleCount>0);
      trkLog.push({t:now,has:visP.some(p=>p.pose.visibleCount>=6)});while(trkLog.length&&now-trkLog[0].t>10000)trkLog.shift();
      if(now-lastStat>500){
        const dt=(now-lastStat)/1000;lastStat=now;
        if(abFusionStats){
          const st=tr.stats,tried=st.flowTried-sTried,ok=st.flowOk-sOk;
          const segTxt=abSegFailed?'✗ load failed':(!tr.cfg.useSeg?'seg off':(abSeg?((nSeg-sSeg)/dt).toFixed(0)+' fps':'seg loading…'));
          abFusionStats.textContent='pose '+((nPose-sPose)/dt).toFixed(0)+' fps · seg '+segTxt+' · flow '+(tr.cfg.useFlow?(tried?Math.round(100*ok/tried)+'% locked':'–'):'off')+(multi?' · people '+tr.peopleCount:'')+' · rejected '+st.poseRejected+(errMsg?' · ⚠ '+errMsg:'');
        }
        {
          let jn=0,cf=0,cn=0;visP.forEach(p=>p.pose.keypoints.forEach(k=>{if(k.visible){jn++;cf+=k.confidence;cn++;}}));
          const st=tr.stats,tried=st.flowTried-sTried,ok=st.flowOk-sOk;
          abDiagUpdate({now,poseFps:(nPose-sPose)/dt,segFps:tr.cfg.useSeg&&abSeg?(nSeg-sSeg)/dt:null,flow:tr.cfg.useFlow&&tried?100*ok/tried:null,joints:visP.length?jn/visP.length:0,conf:cn?cf/cn:0,tracked:trkLog.length?100*trkLog.filter(x=>x.has).length/trkLog.length:0,people:multi?tr.peopleCount:(visP.length?1:0),multi,rejected:st.poseRejected,zoneRej:nZoneRej,lock:multi?tr.lockState:null,zone:zon});
        }
        sPose=nPose;sSeg=nSeg;sOk=tr.stats.flowOk;sTried=tr.stats.flowTried;
      }
    }
    async function start(video){
      stop();vid=video;active=true;const my=++session;
      multi=abPeopleMode==='multi';tr=multi?new BodyFusionLib.MultiBodyFusion():new BodyFusionLib.BodyFusion();
      W=H=0;errMsg='';nPose=nSeg=sPose=sSeg=sOk=sTried=0;nZoneRej=0;trkLog.length=0;lastSegFrame=-9;
      abSetSt(multi?'Loading multi-person model…':'Loading pose model…');
      try{await abEnsurePose(multi);}catch(e){active=false;console.warn(e);abSetSt((multi?'Multi-person model':'Pose model')+' failed to load: '+((e&&e.message)||e));return;}
      if(!active||my!==session)return;
      abSetSt(multi?'Tracking active — Multi (up to 6 people)':'Tracking active — pose + flow + segmentation fused',true);
      raf=requestAnimationFrame(tick);
    }
    function stop(){active=false;session++;if(raf){cancelAnimationFrame(raf);raf=null;}poseBusy=false;segBusy=false;}
    return {get tr(){return tr;},start,stop,get active(){return active;}};
  }

  // Chunks painter: colours the real silhouette; pose decides which part each pixel belongs to
  function abCreateChunkPainter(){
    const L={src:null,frameId:0,w:0,h:0,cv:[],cx:[],img:[],used:[],owners:[],comp:document.createElement('canvas')};
    const compCtx=L.comp.getContext('2d');
    const KEYS=['head','torso','hips','leftHand','rightHand','leftFoot','rightFoot'];
    const ANCH=[['nose'],['left_shoulder','right_shoulder','left_hip','right_hip'],['left_hip','right_hip'],['left_wrist','left_elbow'],['right_wrist','right_elbow'],['left_ankle','left_knee'],['right_ankle','right_knee']];
    // layer index = person slot*7 + part; layers are created the first time a person shows up
    function alloc(w,h){L.w=w;L.h=h;L.comp.width=w;L.comp.height=h;L.cv=[];L.cx=[];L.img=[];}
    function layer(i){if(!L.cv[i]){const c=document.createElement('canvas');c.width=L.w;c.height=L.h;L.cv[i]=c;L.cx[i]=c.getContext('2d');L.img[i]=L.cx[i].createImageData(L.w,L.h);}return i;}
    const info_multi=tr=>!!tr.getPeople;
    function build(tr){
      const m=tr.mask;if(L.w!==m.w||L.h!==m.h)alloc(m.w,m.h);
      const gmap=tr.buildGroupMap(m);
      const col=KEYS.map(k=>abHexRgb((k==='torso'||k==='hips')?getHideColor(k):getColor(k)));
      const on=KEYS.map(k=>(k==='torso'||k==='hips')?isHideEnabled(k):isEnabled(k));
      const b={r:col[1].r*0.28+col[2].r*0.72,g:col[1].g*0.28+col[2].g*0.72,b:col[1].b*0.28+col[2].b*0.72},A=0.6;
      L.img.forEach(im=>im&&im.data.fill(0));L.used=[];
      L.owners=info_multi(tr)?tr.lastOwners.slice():[tr];
      for(let i=0;i<gmap.length;i++){
        const v=gmap[i];if(v===255)continue;const g=v&7,li=layer((v>>3)*7+g),d=L.img[li].data,o=i*4,c=col[g];L.used[li]=(L.used[li]||0)+1;
        if(on[g]){d[o]=b.r+(c.r-b.r)*A;d[o+1]=b.g+(c.g-b.g)*A;d[o+2]=b.b+(c.b-b.b)*A;}else{d[o]=b.r;d[o+1]=b.g;d[o+2]=b.b;}
        d[o+3]=255;
      }
      L.used.forEach((n,li)=>{if(n)L.cx[li].putImageData(L.img[li],0,0);});
      L.src=m;L.frameId=m.frameId;
    }
    // ── Brush style → how the silhouette's border is drawn (each style has a clearly different edge)
    const tintC=document.createElement('canvas'),tintX=tintC.getContext('2d');
    const sprayC=document.createElement('canvas'),sprayX=sprayC.getContext('2d',{willReadFrequently:true});
    // a copy of the silhouette in a deeper shade of each part's OWN colour (never black)
    function deepTint(){
      if(tintC.width!==L.w||tintC.height!==L.h){tintC.width=L.w;tintC.height=L.h;}
      tintX.globalCompositeOperation='source-over';tintX.clearRect(0,0,L.w,L.h);
      tintX.filter='brightness(0.7) saturate(1.35)';tintX.drawImage(L.comp,0,0);tintX.filter='none';
      return tintC;
    }
    // a ring around the silhouette: the tinted copy stamped in 8 directions at radius r (behind the fill)
    function halo(ctx,src,cw,ch,r,alpha){ctx.globalAlpha=alpha;for(let a=0;a<8;a++){const t=a*Math.PI/4;ctx.drawImage(src,Math.cos(t)*r,Math.sin(t)*r,cw,ch);}}
    function paintChunkStyle(ctx,cw,ch){
      const st=abBrushStyle,size=parseInt(abBrushSl.value,10),hs=abHideStyle();
      const bg=abHexRgb(abBgColor.length===7?abBgColor:'#ffffff'),darkBg=(0.299*bg.r+0.587*bg.g+0.114*bg.b)<115;
      ctx.imageSmoothingEnabled=true;ctx.globalCompositeOperation='source-over';
      if(st==='ink'){
        // crisp, hard-edged flat colour with a thin rim in a deeper shade of the part's own colour
        ctx.filter='none';halo(ctx,deepTint(),cw,ch,1.2+size*0.04,0.9);
        ctx.globalAlpha=0.97;ctx.drawImage(L.comp,0,0,cw,ch);
      }else if(st==='marker'){
        // felt-tip look: opaque flat colour, hard edge, with a lighter misregistered copy peeking out beside it
        ctx.filter=`blur(${0.8*abS}px)`;ctx.globalAlpha=0.42;ctx.drawImage(L.comp,5+size*0.12,4+size*0.1,cw,ch);
        ctx.globalAlpha=0.86;ctx.drawImage(L.comp,0,0,cw,ch);
      }else if(st==='spray'){
        // soft overspray haze + a stippled, grainy border that shimmers every frame
        ctx.filter=`blur(${(8+size*0.25)*abS}px)`;ctx.globalAlpha=0.22;ctx.drawImage(L.comp,0,0,cw,ch);
        if(sprayC.width!==L.w||sprayC.height!==L.h){sprayC.width=L.w;sprayC.height=L.h;}
        sprayX.clearRect(0,0,L.w,L.h);sprayX.filter='blur(5px)';sprayX.drawImage(L.comp,0,0);sprayX.filter='none';
        const im=sprayX.getImageData(0,0,L.w,L.h),d=im.data;
        for(let i=3;i<d.length;i+=4){const a=d[i];if(a>=250)continue;if(a<36){d[i]=0;continue;}d[i]=Math.random()*255<a?255:0;}   // very faint pixels have noisy un-premultiplied colour → dropped
        sprayX.putImageData(im,0,0);
        ctx.filter='none';ctx.imageSmoothingEnabled=false;ctx.globalAlpha=0.92;ctx.drawImage(sprayC,0,0,cw,ch);
      }else if(st==='watercolor'){
        // a wide wash plus a shifted second wash that "bleeds"
        ctx.filter=`blur(${(10+size*0.2)*abS}px)`;ctx.globalAlpha=0.38;ctx.drawImage(L.comp,0,0,cw,ch);
        ctx.filter=`blur(${6*abS}px)`;ctx.globalAlpha=0.26;ctx.drawImage(L.comp,3+size*0.05,2+size*0.04,cw,ch);
        ctx.filter=`blur(${3*abS}px)`;ctx.globalAlpha=0.5;ctx.drawImage(L.comp,0,0,cw,ch);
      }else{
        // soft: feathered edge (the "Shadow size" slider = softness)
        ctx.filter=`blur(${(hs.blur+size*0.2)*abS}px)`;ctx.globalAlpha=hs.baseAlpha;ctx.drawImage(L.comp,0,0,cw,ch);
      }
    }
    // returns 'mask' when the silhouette was painted, 'skeleton' when it fell back to capsules
    function paint(info,mirror){
      const tr=info.tr;abFade();
      if(tr.cfg.useSeg&&tr.mask&&tr._maskFresh(info.now)){
        if(L.src!==tr.mask)build(tr);
        const cw=abLW,ch=abLH,k=L.w/tr.W;
        compCtx.clearRect(0,0,L.w,L.h);
        // the mask is a few frames old: slide each body part along with its own tracked joints (optical-flow carried)
        const allowed=info.multi?new Set(info.people.map(p=>p.tr)):null;
        L.used.forEach((n,li)=>{if(!n)return;const ow=L.owners[(li/7)|0];if(allowed&&!allowed.has(ow))return;const d=ow?ow.displacementSince(L.frameId,ANCH[li%7]):{dx:0,dy:0};compCtx.drawImage(L.cv[li],d.dx*k,d.dy*k);});
        mCtx.save();if(mirror){mCtx.translate(cw,0);mCtx.scale(-1,1);}
        paintChunkStyle(mCtx,cw,ch);mCtx.restore();
        return 'mask';
      }
      info.people.forEach(p=>{if(p.pose.visibleCount>0)abPaintHideAndSeek(p.pose,info.W,info.H,mirror);});
      return 'skeleton';
    }
    return {paint,reset(){L.src=null;}};
  }
  function abPrepFrame(vid,sc,sctx,tw=AB_TARGET_W){const vw=vid.videoWidth,vh=vid.videoHeight;if(!vw||!vh)return false;const h=Math.round(vh*(tw/vw));if(sc.width!==tw||sc.height!==h){sc.width=tw;sc.height=h;}sctx.drawImage(vid,0,0,tw,h);return true;}
  // people = [{id,pose}] — everybody currently visible. Fade once per frame, then every person paints with their own pen state.
  function abPaint(people,scW,scH,mirror){
    abFade();abFrameNo++;
    const present=new Set();
    (people||[]).forEach(p=>{present.add(p.id);abBind(p.id);abPaintOne(p.pose,scW,scH,mirror);});
    abPersonState.forEach((o,id)=>{
      if(present.has(id))return;
      if(abFrameNo-o.seen>120){abPersonState.delete(id);return;}
      const seen=o.seen;abBind(id);o.seen=seen;abPaintLost();    // person left the picture: let their pens lift (seen stays old so the state is pruned later)
    });
    if(!abPersonState.size)abBind(0);
  }
  function abPaintLost(){
    AB_PARTS.forEach(p=>{
      const st=abTrackState[p.key];
      st.lost=Math.min(st.lost+1,99);
      if(st.lost>8){st.last=null;if(abPenDown[p.key]){abPenDown[p.key]=false;abTrails[p.key]=[];}}
      abRest[p.key]=Math.min(abRest[p.key]+0.5,14);
    });
  }
  function abPaintOne(pose,scW,scH,mirror){
    const cw=abLW,ch=abLH,br=parseInt(abBrushSl.value);
    const ls=abGetKp(pose,'left_shoulder'),rs=abGetKp(pose,'right_shoulder');
    const shoulderY=(ls&&rs)?(ls.y+rs.y)/2:(ls?ls.y:(rs?rs.y:null));
    const shoulderCanvasY=shoulderY===null?null:(shoulderY/scH)*ch;
    AB_PARTS.forEach(p=>{
      if(!isEnabled(p.key))return;
      const cfg=abCfgForPart(p.key);
      const st=abTrackState[p.key];
      const color=getColor(p.key);
      let src=abAvgKp(pose,p.kpNames,cfg.primaryMin);
      let usedFallback=false;
      if(!src&&p.fallbackNames&&p.fallbackNames.length){
        src=abAvgKp(pose,p.fallbackNames,cfg.fallbackMin);
        usedFallback=!!src;
      }
      let pos=null;
      if(src){
        const nx=src.x/scW,ny=src.y/scH;
        let rawPos={x:(mirror?1-nx:nx)*cw,y:ny*ch};
        if(usedFallback&&st.anchor){
          rawPos={x:rawPos.x+st.anchor.x*0.62,y:rawPos.y+st.anchor.y*0.62};
        }
        rawPos=abClampStep(st.last,rawPos,cfg.maxStep);
        if(st.last){
          rawPos={x:st.last.x*(1-cfg.smooth)+rawPos.x*cfg.smooth,y:st.last.y*(1-cfg.smooth)+rawPos.y*cfg.smooth};
          st.vel={x:st.vel.x*0.45+(rawPos.x-st.last.x)*0.55,y:st.vel.y*0.45+(rawPos.y-st.last.y)*0.55};
        }
        if(!usedFallback&&p.fallbackNames&&p.fallbackNames.length){
          const fb=abAvgKp(pose,p.fallbackNames,cfg.fallbackMin);
          if(fb){
            const fbx=(mirror?1-fb.x/scW:fb.x/scW)*cw,fby=(fb.y/scH)*ch;
            st.anchor={x:rawPos.x-fbx,y:rawPos.y-fby};
          }
        }
        st.last=rawPos;
        st.lost=0;
        pos=rawPos;
      }else if(st.last&&st.lost<cfg.grace+((shoulderCanvasY!==null&&st.last.y<shoulderCanvasY)?3:0)){
        st.lost+=1;
        const extraGrace=(shoulderCanvasY!==null&&st.last.y<shoulderCanvasY)?3:0;
        const decay=Math.max(0.2,1-st.lost/(cfg.grace+extraGrace+1));
        const predicted={x:st.last.x+st.vel.x*cfg.predict*decay,y:st.last.y+st.vel.y*cfg.predict*decay};
        pos={x:Math.max(0,Math.min(cw,predicted.x)),y:Math.max(0,Math.min(ch,predicted.y))};
        st.last=pos;
        st.vel={x:st.vel.x*0.82,y:st.vel.y*0.82};
      }else{
        st.lost=Math.min(st.lost+1,99);
        st.last=null;
        st.vel={x:0,y:0};
        st.anchor=null;
        if(abPenDown[p.key]){abPenDown[p.key]=false;abTrails[p.key]=[];}
        abRest[p.key]=Math.min(abRest[p.key]+0.5,14);
        return;
      }
      const trail=abTrails[p.key],last=trail.length?trail[trail.length-1]:null;
      const mag=last?Math.hypot(pos.x-last.x,pos.y-last.y):999;
      if(mag<AB_IGNORE){
        abRest[p.key]=Math.min(abRest[p.key]+1,14);
        if(abRest[p.key]>3)abBloom(pos.x,pos.y,color,br,abRest[p.key]);
        if(!abPenDown[p.key]){abPenDown[p.key]=true;trail.push(pos);}
        return;
      }
      abRest[p.key]=0;
      if(!abPenDown[p.key]){abPenDown[p.key]=true;abTrails[p.key]=[pos];return;}
      trail.push(pos);
      if(trail.length>80)trail.shift();
      abPath(trail,color,br,cfg.curveStep);
    });
  }
  const AB_SKEL=[['left_shoulder','right_shoulder'],['left_shoulder','left_elbow'],['left_elbow','left_wrist'],['right_shoulder','right_elbow'],['right_elbow','right_wrist'],['left_shoulder','left_hip'],['right_shoulder','right_hip'],['left_hip','right_hip'],['left_hip','left_knee'],['left_knee','left_ankle'],['right_hip','right_knee'],['right_knee','right_ankle'],['nose','left_shoulder'],['nose','right_shoulder']];
  const AB_KPS=['nose','left_wrist','right_wrist','left_ankle','right_ankle'];
  function abSkeleton(ctx,poses,w,h,scW,scH,mirror){ctx.clearRect(0,0,w,h);if(!poses||!poses.length)return;const tx=x=>(mirror?1-x/scW:x/scW)*w,ty=y=>y/scH*h;poses.forEach(pose=>{ctx.strokeStyle='rgba(255,255,255,0.28)';ctx.lineWidth=1.3;AB_SKEL.forEach(([a,b])=>{const ka=pose[a],kb=pose[b];if(!ka||!kb||ka.confidence<0.3||kb.confidence<0.3)return;ctx.beginPath();ctx.moveTo(tx(ka.x),ty(ka.y));ctx.lineTo(tx(kb.x),ty(kb.y));ctx.stroke();});(pose.keypoints||[]).forEach(kp=>{if(kp.confidence<0.3)return;ctx.beginPath();ctx.arc(tx(kp.x),ty(kp.y),2.5,0,Math.PI*2);ctx.fillStyle='rgba(255,255,255,0.35)';ctx.fill();});AB_KPS.forEach(name=>{const kp=pose[name];if(!kp||kp.confidence<AB_CONF_MIN)return;const pd=AB_PARTS.find(p=>p.kpNames.includes(name));if(pd&&!isEnabled(pd.key))return;ctx.beginPath();ctx.arc(tx(kp.x),ty(kp.y),5,0,Math.PI*2);ctx.fillStyle=pd?getColor(pd.key):'#fff';ctx.fill();});});}
  function abResetSurface(){const w=abLW,h=abLH;mCtx.clearRect(0,0,w,h);mCtx.fillStyle=abBgColor;mCtx.fillRect(0,0,w,h);gCtx.clearRect(0,0,abGhost.width,abGhost.height);m2Ctx.clearRect(0,0,abM2Ov.width,abM2Ov.height);oCtx.clearRect(0,0,abPoseOv.width,abPoseOv.height);camOvCtx.clearRect(0,0,abCamOv.width,abCamOv.height);}
  function abSetOrientation(orientation){
    const next = orientation || 'horizontal';
    orientationButtons.forEach(btn=>btn.classList.toggle('active', btn.dataset.orientation===next));
    ratioButtons.forEach(btn=>{
      const matches = btn.dataset.orientation === next;
      btn.classList.toggle('is-hidden', !matches);
      btn.classList.toggle('active', matches && btn.dataset.ratio === abAspectRatio);
    });
  }
  function abSetAspectRatio(ratio){const [w,h]=ratio.split(':').map(Number);if(!w||!h)return;abAspectRatio=ratio;const isVertical=['9:16','4:5','5:7','3:4','3:5','2:3'].includes(ratio);abSetOrientation(isVertical?'vertical':'horizontal');ratioButtons.forEach(btn=>btn.classList.toggle('active',btn.dataset.ratio===ratio && btn.dataset.orientation=== (isVertical?'vertical':'horizontal')));abResetTrails();abApplySize(false);}
  function abSetBrushStyle(style){abBrushStyle=style||'soft';abBrush.setStyle(abBrushStyle);brushStyleButtons.forEach(btn=>btn.classList.toggle('active',btn.dataset.style===abBrushStyle));}
  function abSetBackground(color){abBgColor=color.toLowerCase();const bgHex=document.getElementById('ab-bg-hex');if(bgHex)bgHex.textContent=abBgColor.toUpperCase();const bgInput=document.getElementById('ab-bg-color-input');if(bgInput)bgInput.value=abBgColor;if(abCanvasWrap)abCanvasWrap.style.setProperty('--artboard-bg',abBgColor);colorSwatches.forEach(sw=>sw.classList.toggle('active',sw.dataset.color===abBgColor));abResetTrails();abResetSurface();}
  // Drawing size is fixed per ratio/resolution — NOT tied to the window, so rotating or resizing never wipes the artboard.
  function abApplySize(keep){
    const p=ArtFit.pixels(abAspectRatio);
    let snap=null;
    if(keep&&abCanvas.width>0){snap=document.createElement('canvas');snap.width=abCanvas.width;snap.height=abCanvas.height;snap.getContext('2d').drawImage(abCanvas,0,0);}
    abLW=p.lw;abLH=p.lh;abS=p.s;
    abCanvas.width=p.w;abCanvas.height=p.h;
    mCtx.setTransform(p.s,0,0,p.s,0,0);                      // everything below draws in logical units, the bitmap is just sharper
    [abGhost,abM2Ov,abCamOv].forEach(c=>{c.width=p.lw;c.height=p.lh;});   // display-only overlays stay light
    ArtFit.applyToWrap(abCanvasWrap,abAspectRatio);
    ArtFit.labelSelect(abResSel,abAspectRatio);
    abResetSurface();
    if(snap)mCtx.drawImage(snap,0,0,abLW,abLH);              // a resolution change keeps what was already painted
  }
  const abResSel=document.getElementById('ab-res-select');
  if(abResSel)abResSel.addEventListener('change',()=>ArtFit.set(abResSel.value));
  ArtFit.onChange(()=>abApplySize(true));
  function abResize(){const fp=abPoseOv.parentElement;abPoseOv.width=fp.clientWidth;abPoseOv.height=fp.clientHeight;}
  let abActiveVid=null,abActiveMirror=false;
  const abChunkMain=abCreateChunkPainter();
  const abSetVisual=m=>window.dispatchEvent(new CustomEvent('artboard-display-mode',{detail:m}));
  // Solo = 1 dancer, Thunder model (most accurate) · Multi = up to 6 dancers, MultiPose model, each tracked and painted separately
  const abPeopleBtns={solo:document.getElementById('ab-people-solo'),multi:document.getElementById('ab-people-multi')};
  function abSetPeople(mode,restart=true){
    mode=mode==='multi'?'multi':'solo';
    const changed=mode!==abPeopleMode;abPeopleMode=mode;
    try{localStorage.setItem('abPeople',mode);}catch(e){}
    Object.keys(abPeopleBtns).forEach(k=>abPeopleBtns[k]&&abPeopleBtns[k].classList.toggle('active',k===mode));
    if(!changed||!restart)return;
    // a running tracker is rebuilt for the new mode; the canvas is not cleared
    if(abMainPipe.active&&abActiveVid)abInitBP(abActiveVid,abActiveMirror);
    if(abM2Pipe.active){abChunkM2.reset();abResetTrails();abM2Pipe.start(abM2VidEl);}
  }
  Object.keys(abPeopleBtns).forEach(k=>abPeopleBtns[k]&&abPeopleBtns[k].addEventListener('click',()=>abSetPeople(k)));
  document.getElementById('ab-visual-lines').addEventListener('click',()=>abSetVisual('artboard'));
  document.getElementById('ab-visual-chunks').addEventListener('click',()=>abSetVisual('hide'));
  const abMainPipe=abCreatePipeline({frameC:abScaleC,frameCtx:abSCtx,skipPaused:v=>v.paused&&v!==abWebcamEl,useZone:()=>abActiveMirror,   // the zone belongs to the live camera, not to imported videos

    render(people,info){
      const mirror=abActiveMirror,vis=people.filter(p=>p.pose.visibleCount>0);
      info.people=vis;
      abSkeleton(oCtx,vis.map(p=>p.pose),abPoseOv.width,abPoseOv.height,info.W,info.H,mirror);vis.forEach(p=>abFusionDots(oCtx,p.pose,abPoseOv.width,abPoseOv.height,info.W,info.H,mirror));abDrawZone(oCtx,abPoseOv.width,abPoseOv.height,mirror);
      if(abDisplayMode==='hide')abChunkMain.paint(info,mirror);else abPaint(vis,info.W,info.H,mirror);
      abDrawOverlayFrame();
    }});
  async function abInitBP(vid,mirror){abResetTrails();abActiveVid=vid;abActiveMirror=mirror;abChunkMain.reset();await abMainPipe.start(vid);}
  const abWebcamEl=document.getElementById('ab-webcam'),abSrcVidEl=document.getElementById('ab-src-video'),abFeedIdle=document.getElementById('ab-feed-idle'),abFeedIdleMsg=document.getElementById('ab-feed-idle-msg'),abVidCtrl=document.getElementById('ab-vid-controls'),abRecOv=document.getElementById('ab-rec-overlay'),abGhostVid=document.getElementById('ab-ghost-video'),abM2VidEl=document.getElementById('ab-m2-vid');
  const abOverlayToggleBtn=document.getElementById('ab-overlay-toggle-btn');
  const abOverlayStatus=document.getElementById('ab-overlay-status');
  const abOverlayOpacity=document.getElementById('ab-overlay-opacity');
  const abOverlayOpacityDisp=document.getElementById('ab-overlay-opacity-disp');
  const abFullscreenBtn=document.getElementById('ab-fullscreen-btn');
  let abOverlayEnabled=false;
  let abOverlayOpacityValue=0.4;
  function abDrawOverlayFrame(){
    if(!abOverlayEnabled||!abCamOv||!abCanvasWrap)return;
    const source=abSrcMode==='vid'&&abSrcVidEl&&abSrcVidEl.readyState>=2?abSrcVidEl:abWebcamEl;
    if(!source||source.readyState<2){return;}
    const w=abCamOv.width,h=abCamOv.height;
    camOvCtx.clearRect(0,0,w,h);
    camOvCtx.save();
    if(source===abWebcamEl){camOvCtx.scale(-1,1);camOvCtx.translate(-w,0);} 
    camOvCtx.globalAlpha=abOverlayOpacityValue;
    camOvCtx.drawImage(source,0,0,w,h);
    camOvCtx.restore();
    abCamOv.style.display='block';
  }
  function abSetOverlayVisibility(enabled){
    abOverlayEnabled=enabled;
    if(abOverlayStatus)abOverlayStatus.textContent=enabled?'On':'Off';
    if(abOverlayToggleBtn)abOverlayToggleBtn.textContent=enabled?'Hide overlay':'Show overlay';
    if(!enabled){camOvCtx.clearRect(0,0,abCamOv.width,abCamOv.height);abCamOv.style.display='none';}
    else{abDrawOverlayFrame();}
  }
  function abSetOverlayOpacity(value){
    abOverlayOpacityValue=Math.max(0,Math.min(1,value/100));
    if(abOverlayOpacityDisp)abOverlayOpacityDisp.textContent=Math.round(value)+'%';
    if(abCamOv)abCamOv.style.opacity=abOverlayOpacityValue.toString();
    if(abOverlayEnabled)abDrawOverlayFrame();
  }
  if(abOverlayToggleBtn){abOverlayToggleBtn.addEventListener('click',()=>abSetOverlayVisibility(!abOverlayEnabled));}
  if(abOverlayOpacity){abOverlayOpacity.addEventListener('input',e=>abSetOverlayOpacity(parseInt(e.target.value,10)));}
  if(abFullscreenBtn){abFullscreenBtn.addEventListener('click',async()=>{if(!document.fullscreenElement){await abCanvasWrap.requestFullscreen().catch(()=>{});}else{await document.exitFullscreen().catch(()=>{});}});}
  const abMusicEl=document.getElementById('ab-bg-music');
  const abMusicFileInput=document.getElementById('ab-music-file-input');
  const abMusicFilename=document.getElementById('ab-music-filename');
  const abMusicStatus=document.getElementById('ab-music-status');
  const abMusicPlayBtn=document.getElementById('ab-music-play-btn');
  const abMusicStopBtn=document.getElementById('ab-music-stop-btn');
  let abAudioCtx=null,abAudioDest=null,abAudioSource=null;
  // Leaving Artboard/Chunks for Line Mode → release the camera (camera sources only; imported video is untouched)
  window.addEventListener('tab-leave',e=>{
    if(!e.detail.groupChanged||TAB_GROUP[e.detail.from]!=='artboard')return;
    if(abCamStream)abStopCamera();
    if(abM2Active)abStopM2Cam();
  });
  window.addEventListener('artboard-display-mode',e=>{abDisplayMode=e.detail==='hide'?'hide':'artboard';const title=document.getElementById('ab-page-title');if(title)title.textContent=abDisplayMode==='hide'?'Artboard · Chunks':'Artboard · Lines';if(abBrushLabel)abBrushLabel.textContent=abDisplayMode==='hide'?'Shadow size':'Size';document.getElementById('ab-brush-display').textContent=abBrushSl.value+'px';abResetTrails();   /* the canvas is deliberately NOT cleared: switching Lines/Chunks layers the two drawings */
    document.getElementById('ab-visual-lines')?.classList.toggle('active',abDisplayMode!=='hide');document.getElementById('ab-visual-chunks')?.classList.toggle('active',abDisplayMode==='hide');abSetSt(abDisplayMode==='hide'?'Chunks view':'Lines view',abCamStream!==null||abActiveVid!==null);
    abChunkMain.reset();abChunkM2.reset();
  });
  function abSetMusicStatus(msg){if(abMusicStatus)abMusicStatus.textContent=msg;}
  function abEnsureMusicRouting(){
    if(abAudioCtx) return;
    abAudioCtx=new (window.AudioContext||window.webkitAudioContext)();
    abAudioDest=abAudioCtx.createMediaStreamDestination();
    const gain=abAudioCtx.createGain();
    gain.gain.value=1;
    gain.connect(abAudioDest);
    gain.connect(abAudioCtx.destination);
    abAudioSource=abAudioCtx.createMediaElementSource(abMusicEl);
    abAudioSource.connect(gain);
  }
  async function abPlayMusic(){
    if(!abMusicEl||!abMusicEl.src)return;
    abEnsureMusicRouting();
    try{
      await abAudioCtx.resume();
      abMusicEl.loop=true;
      await abMusicEl.play();
      abSetMusicStatus('Music playing');
    }catch(err){
      abSetMusicStatus('Playback blocked by browser');
    }
  }
  if(abMusicFileInput){abMusicFileInput.addEventListener('change',async e=>{const f=e.target.files[0];if(!f)return;if(abMusicFilename)abMusicFilename.textContent=f.name.length>28?'…'+f.name.slice(-25):f.name;const prev=abMusicEl.src;if(prev&&prev.startsWith('blob:'))URL.revokeObjectURL(prev);abMusicEl.src=URL.createObjectURL(f);abMusicEl.load();await abPlayMusic();});}
  if(abMusicPlayBtn){abMusicPlayBtn.addEventListener('click',()=>abPlayMusic());}
  if(abMusicStopBtn){abMusicStopBtn.addEventListener('click',()=>{if(abMusicEl){abMusicEl.pause();abMusicEl.currentTime=0;abSetMusicStatus('Music stopped');}});}
  if(abTrackModeSel){abTrackModeSel.addEventListener('change',e=>abSetTrackMode(e.target.value));}
  abSetTrackMode(abTrackModeSel&&abTrackModeSel.value?abTrackModeSel.value:'stable');
  orientationButtons.forEach(btn=>btn.addEventListener('click',()=>abSetOrientation(btn.dataset.orientation)));
  ratioButtons.forEach(btn=>btn.addEventListener('click',()=>abSetAspectRatio(btn.dataset.ratio)));
  brushStyleButtons.forEach(btn=>btn.addEventListener('click',()=>abSetBrushStyle(btn.dataset.style)));
  colorSwatches.forEach(sw=>sw.addEventListener('click',()=>abSetBackground(sw.dataset.color)));
  const abBgInput=document.getElementById('ab-bg-color-input');
  if(abBgInput){abBgInput.addEventListener('input',e=>abSetBackground(e.target.value));}
  let abCamStream=null,abSrcMode='cam';
  document.getElementById('ab-src-cam-tab').addEventListener('click',()=>{if(abSrcMode==='cam')return;abSrcMode='cam';document.getElementById('ab-src-cam-tab').classList.add('active');document.getElementById('ab-src-vid-tab').classList.remove('active');document.getElementById('ab-cam-start-btn').style.display='inline-flex';document.getElementById('ab-vid-import-btn').style.display='none';abStopSrcVideo();abFeedIdleMsg.textContent='Start camera to paint';});
  document.getElementById('ab-src-vid-tab').addEventListener('click',()=>{if(abSrcMode==='vid')return;abSrcMode='vid';document.getElementById('ab-src-vid-tab').classList.add('active');document.getElementById('ab-src-cam-tab').classList.remove('active');document.getElementById('ab-vid-import-btn').style.display='inline-flex';document.getElementById('ab-cam-start-btn').style.display='none';abStopCamera();abFeedIdleMsg.textContent='Import a video to analyse';});
  document.getElementById('ab-cam-start-btn').addEventListener('click',async()=>{abSetSt('Requesting camera…');try{abCamStream=await CameraHub.attach(abWebcamEl);abWebcamEl.style.display='block';abPoseOv.style.display='block';abFeedIdle.style.display='none';document.getElementById('ab-cam-start-btn').style.display='none';document.getElementById('ab-cam-stop-btn').style.display='inline-flex';abResize();await abInitBP(abWebcamEl,true);}catch(err){abSetSt('Camera error: '+err.message);}});
  document.getElementById('ab-cam-stop-btn').addEventListener('click',()=>{abStopCamera();abFeedIdle.style.display='flex';abSetSt('Camera stopped');});
  function abStopCamera(){abMainPipe.stop();abActiveVid=null;if(abCamStream){CameraHub.detach(abWebcamEl);abCamStream=null;}abWebcamEl.srcObject=null;abWebcamEl.style.display='none';abPoseOv.style.display='none';document.getElementById('ab-cam-start-btn').style.display='inline-flex';document.getElementById('ab-cam-stop-btn').style.display='none';abResetTrails();if(abDiagEl)abDiagEl.textContent='Start the camera to see live numbers.';if(abCamInfoEl)abCamInfoEl.textContent='';abDrawIdleZone();}
  document.getElementById('ab-vid-file-input').addEventListener('change',async e=>{const f=e.target.files[0];if(!f)return;document.getElementById('ab-sv-filename').textContent=f.name.length>28?'…'+f.name.slice(-25):f.name;abStopSrcVideo();abSrcVidEl.src=URL.createObjectURL(f);abSrcVidEl.style.display='block';abFeedIdle.style.display='none';abPoseOv.style.display='block';abVidCtrl.style.display='flex';abResize();await new Promise(res=>{abSrcVidEl.onloadedmetadata=res;});await abInitBP(abSrcVidEl,false);abSrcVidEl.play();abSetSt('Analysing video',true);});
  document.getElementById('ab-sv-play').addEventListener('click',()=>{abSrcVidEl.paused?abSrcVidEl.play():abSrcVidEl.pause();});
  document.getElementById('ab-sv-speed').addEventListener('input',function(){document.getElementById('ab-sv-speed-disp').textContent=parseFloat(this.value).toFixed(1)+'×';abSrcVidEl.playbackRate=parseFloat(this.value);});
  abSrcVidEl.addEventListener('play',()=>{document.getElementById('ab-sv-play-icon').style.display='none';document.getElementById('ab-sv-pause-icon').style.display='block';});
  abSrcVidEl.addEventListener('pause',()=>{document.getElementById('ab-sv-play-icon').style.display='block';document.getElementById('ab-sv-pause-icon').style.display='none';});
  function abStopSrcVideo(){abMainPipe.stop();abActiveVid=null;abSrcVidEl.pause();abSrcVidEl.src='';abSrcVidEl.style.display='none';abPoseOv.style.display='none';abVidCtrl.style.display='none';abResetTrails();}
  document.getElementById('ab-mode1-btn').addEventListener('click',()=>{document.getElementById('ab-mode1-btn').classList.add('active');document.getElementById('ab-mode2-btn').classList.remove('active');document.getElementById('ab-mode1-panel').classList.add('active');document.getElementById('ab-mode2-panel').classList.remove('active');abGhost.style.display='none';abM2Ov.style.display='none';abStopM2Cam();});
  document.getElementById('ab-mode2-btn').addEventListener('click',()=>{document.getElementById('ab-mode2-btn').classList.add('active');document.getElementById('ab-mode1-btn').classList.remove('active');document.getElementById('ab-mode2-panel').classList.add('active');document.getElementById('ab-mode1-panel').classList.remove('active');abGhost.style.display='block';abM2Ov.style.display='block';});
  let abIsRec=false,abMR=null,abRCh=[];
  function abStartRec(){abRCh=[];const canvasStream=abCanvas.captureStream(30);const tracks=[...canvasStream.getVideoTracks()];if(abMusicEl&&abMusicEl.src&&abAudioDest&&abMusicEl.currentTime<abMusicEl.duration&&!abMusicEl.paused){const audioTracks=abAudioDest.stream.getAudioTracks();if(audioTracks.length)tracks.push(...audioTracks);}const mime=MediaRecorder.isTypeSupported('video/webm;codecs=vp9')?'video/webm;codecs=vp9':'video/webm';abMR=new MediaRecorder(new MediaStream(tracks),{mimeType:mime,videoBitsPerSecond:5000000});abMR.ondataavailable=e=>{if(e.data.size>0)abRCh.push(e.data);};abMR.onstop=()=>{const a=Object.assign(document.createElement('a'),{download:'artboard-'+Date.now()+'.webm',href:URL.createObjectURL(new Blob(abRCh,{type:'video/webm'}))});a.click();};abMR.start();abIsRec=true;abRecOv.classList.add('visible');}
  function abStopRec(){if(abMR&&abMR.state!=='inactive')abMR.stop();abIsRec=false;abRecOv.classList.remove('visible');}
  const m1Rec=document.getElementById('ab-m1-rec-btn');
  if(m1Rec){m1Rec.addEventListener('click',()=>{if(!abIsRec){abStartRec();m1Rec.classList.add('recording');m1Rec.innerHTML='<span class="record-dot"></span>Stop & Save';abSetSt('Recording…',true);}else{abStopRec();m1Rec.classList.remove('recording');m1Rec.innerHTML='<span class="record-dot"></span>Record MP4';abSetSt('Saved',true);}});}
  const abM1ClearBtn=document.getElementById('ab-m1-clear-btn');
  if(abM1ClearBtn){abM1ClearBtn.addEventListener('click',()=>{abResetTrails();abResetSurface();});}
  let abGhostLoaded=false;
  const abM2FileInput=document.getElementById('ab-m2-file-input');
  if(abM2FileInput){abM2FileInput.addEventListener('change',e=>{const f=e.target.files[0];if(!f)return;abGhostVid.src=URL.createObjectURL(f);abGhostVid.onloadedmetadata=()=>{abGhostLoaded=true;abGhost.style.display='block';abSetSt('Ghost loaded',true);};});}
  const m2PlayBtn=document.getElementById('ab-m2-play-ghost');
  if(m2PlayBtn){m2PlayBtn.addEventListener('click',()=>{if(!abGhostLoaded)return;if(abGhostVid.paused){abGhostVid.play();m2PlayBtn.textContent='⏸ Pause Ghost';(function ghostTick(){if(!abGhostVid.paused&&!abGhostVid.ended){gCtx.clearRect(0,0,abGhost.width,abGhost.height);gCtx.drawImage(abGhostVid,0,0,abGhost.width,abGhost.height);requestAnimationFrame(ghostTick);}})();}else{abGhostVid.pause();m2PlayBtn.textContent='▶ Play Ghost';}});}
  let abM2Cam=null,abM2Active=false;
  const abChunkM2=abCreateChunkPainter();
  const abM2Pipe=abCreatePipeline({frameC:abS2C,frameCtx:abS2Ctx,useZone:()=>true,
    render(people,info){
      const vis=people.filter(p=>p.pose.visibleCount>0);
      info.people=vis;
      abSkeleton(m2Ctx,vis.map(p=>p.pose),abM2Ov.width,abM2Ov.height,info.W,info.H,true);vis.forEach(p=>abFusionDots(m2Ctx,p.pose,abM2Ov.width,abM2Ov.height,info.W,info.H,true));abDrawZone(m2Ctx,abM2Ov.width,abM2Ov.height,true);
      if(abDisplayMode==='hide')abChunkM2.paint(info,true);else abPaint(vis,info.W,info.H,true);
    }});
  abSetPeople(abPeopleMode,false);

  // ───────── Camera / Stage / Diagnostics cards ─────────
  const abCamDevSel=document.getElementById('ab-cam-device'),abCamResSel=document.getElementById('ab-cam-res');
  abCamResSel.value=CameraHub.prefs.res;abFillDevices();
  function abRestartCamera(){const was=!!abCamStream;if(!was)return;abStopCamera();setTimeout(()=>document.getElementById('ab-cam-start-btn').click(),200);}
  abCamDevSel.addEventListener('change',()=>{CameraHub.setPrefs({deviceId:abCamDevSel.value});abRestartCamera();});
  abCamResSel.addEventListener('change',()=>{CameraHub.setPrefs({res:abCamResSel.value});abRestartCamera();});
  if(navigator.mediaDevices&&navigator.mediaDevices.addEventListener)navigator.mediaDevices.addEventListener('devicechange',abFillDevices);
  const abLowSl=document.getElementById('ab-lowlight'),abLowV=document.getElementById('ab-lowlight-v');
  abLowSl.value=abLowLight;abLowV.textContent=abLowLight;
  abLowSl.addEventListener('input',()=>{abLowLight=parseInt(abLowSl.value,10)||0;abLowV.textContent=abLowLight;try{localStorage.setItem('abLowLight',String(abLowLight));}catch(e){}});

  const abZSet=document.getElementById('ab-zone-set'),abZClear=document.getElementById('ab-zone-clear'),abZOn=document.getElementById('ab-zone-on'),abZInfo=document.getElementById('ab-zone-info');
  const abZoneMirror=()=>abWebcamEl.style.display==='block'?true:abActiveMirror;
  function abZoneInfoRefresh(){abZInfo.textContent=abZoneDraft?'Click corner '+(abZoneDraft.length+1)+' of 4 on the camera preview':(abZone.pts.length===4?(abZone.on?'Zone active':'Zone off'):'No zone');}
  function abDrawIdleZone(){if(abMainPipe.active||abM2Pipe.active)return;oCtx.clearRect(0,0,abPoseOv.width,abPoseOv.height);abDrawZone(oCtx,abPoseOv.width,abPoseOv.height,abZoneMirror());}
  abZOn.checked=abZone.on;abZoneInfoRefresh();
  abZSet.addEventListener('click',()=>{
    if(!abCamStream){abZInfo.textContent='Start the camera first';return;}
    abZoneDraft=[];abPoseOv.style.pointerEvents='auto';abPoseOv.style.cursor='crosshair';abZoneInfoRefresh();abDrawIdleZone();
  });
  abZClear.addEventListener('click',()=>{abZone.pts=[];abZoneDraft=null;abPoseOv.style.pointerEvents='none';abPoseOv.style.cursor='';abZoneSave();abZoneInfoRefresh();abDrawIdleZone();});
  abZOn.addEventListener('change',()=>{abZone.on=abZOn.checked;abZoneSave();abZoneInfoRefresh();abDrawIdleZone();});
  abPoseOv.addEventListener('click',e=>{
    if(!abZoneDraft)return;
    const r=abPoseOv.getBoundingClientRect(),mx=(e.clientX-r.left)/r.width,my=(e.clientY-r.top)/r.height;
    abZoneDraft.push({x:Math.max(0,Math.min(1,abZoneMirror()?1-mx:mx)),y:Math.max(0,Math.min(1,my))});
    if(abZoneDraft.length===4){
      const c={x:abZoneDraft.reduce((a,p)=>a+p.x,0)/4,y:abZoneDraft.reduce((a,p)=>a+p.y,0)/4};
      abZone.pts=abZoneDraft.slice().sort((a,b)=>Math.atan2(a.y-c.y,a.x-c.x)-Math.atan2(b.y-c.y,b.x-c.x));   // any click order gives a proper quadrilateral
      abZone.on=true;abZOn.checked=true;abZoneDraft=null;abPoseOv.style.pointerEvents='none';abPoseOv.style.cursor='';abZoneSave();
    }
    abZoneInfoRefresh();abDrawIdleZone();
  });

  const abLockStatus=document.getElementById('ab-lock-status');
  const abActivePipe=()=>abMainPipe.active?abMainPipe:(abM2Pipe.active?abM2Pipe:null);
  document.getElementById('ab-lock-btn').addEventListener('click',()=>{
    const p=abActivePipe(),t=p&&p.tr;
    if(!t||!t.lockNearest){abLockStatus.textContent='Multi only';return;}
    let cx=t.W/2,cy=t.H/2;if(abZoneReady()){cx=abZone.pts.reduce((a,q)=>a+q.x,0)/4*t.W;cy=abZone.pts.reduce((a,q)=>a+q.y,0)/4*t.H;}
    abLockStatus.textContent=t.lockNearest(cx,cy)!=null?'Locked':'Nobody found';
  });
  document.getElementById('ab-unlock-btn').addEventListener('click',()=>{const p=abActivePipe();if(p&&p.tr&&p.tr.unlock){p.tr.unlock();abLockStatus.textContent='Off';}});

  const abLogBtn=document.getElementById('ab-log-btn'),abLogDl=document.getElementById('ab-log-dl'),abLogInfo=document.getElementById('ab-log-info');
  const AB_LOG_HEAD='time_s,camera,width,height,cam_fps,pose_fps,seg_fps,flow_pct,joints_avg,conf_avg,tracked_pct,people,rejected,outside_zone,low_light,zone_on';
  abLogBtn.addEventListener('click',()=>{
    abLogOn=!abLogOn;
    if(abLogOn){abLogRows=[];abLogT0=performance.now();abLogLast=0;abLogDl.disabled=true;abLogBtn.textContent='Stop log';abLogInfo.textContent='recording…';}
    else{abLogBtn.textContent='Record log';abLogDl.disabled=!abLogRows.length;abLogInfo.textContent=abLogRows.length+' rows';}
  });
  abLogDl.addEventListener('click',()=>{
    const blob=new Blob([AB_LOG_HEAD+'\n'+abLogRows.join('\n')+'\n'],{type:'text/csv'}),a=document.createElement('a');
    a.href=URL.createObjectURL(blob);a.download='motion-artboard-log-'+new Date().toISOString().replace(/[:.]/g,'-').slice(0,19)+'.csv';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  });
  const abM2StartBtn=document.getElementById('ab-m2-start-cam-btn');
  const abM2StopBtn=document.getElementById('ab-m2-stop-cam-btn');
  const abM2Status=document.getElementById('ab-m2-cam-status');
  if(abM2StartBtn){abM2StartBtn.addEventListener('click',async()=>{abSetSt('Starting artboard camera…');try{abM2Cam=await CameraHub.attach(abM2VidEl);await abM2VidEl.play();abM2Active=true;abM2Ov.style.display='block';abM2StartBtn.style.display='none';if(abM2StopBtn)abM2StopBtn.style.display='inline-flex';if(abM2Status)abM2Status.textContent='● Camera live on artboard';abChunkM2.reset();await abM2Pipe.start(abM2VidEl);abSetSt('Artboard camera tracking',true);}catch(err){abSetSt('Artboard camera error: '+err.message);}});}
  function abStopM2Cam(){abM2Active=false;abM2Pipe.stop();if(abM2Cam){CameraHub.detach(abM2VidEl);abM2Cam=null;}abM2VidEl.srcObject=null;m2Ctx.clearRect(0,0,abM2Ov.width,abM2Ov.height);abM2Ov.style.display='none';if(abM2StartBtn)abM2StartBtn.style.display='inline-flex';if(abM2StopBtn)abM2StopBtn.style.display='none';if(abM2Status)abM2Status.textContent='';}
  if(abM2StopBtn){abM2StopBtn.addEventListener('click',()=>{abStopM2Cam();abSetSt('Artboard camera stopped');});}
  const m2Rec=document.getElementById('ab-m2-rec-btn');
  if(m2Rec){m2Rec.addEventListener('click',()=>{if(!abIsRec){abStartRec();m2Rec.classList.add('recording');m2Rec.innerHTML='<span class="record-dot"></span>Stop & Save';abSetSt('Recording follow-along…',true);}else{abStopRec();m2Rec.classList.remove('recording');m2Rec.innerHTML='<span class="record-dot"></span>Record MP4';abSetSt('Saved',true);}});}
  const abM2ClearBtn=document.getElementById('ab-m2-clear-btn');
  if(abM2ClearBtn){abM2ClearBtn.addEventListener('click',()=>{abResetTrails();abResetSurface();});}
  abSetAspectRatio('16:9');
  abSetBrushStyle('soft');
  abSetBackground('#ffffff');
  abSetOverlayVisibility(false);
  abSetOverlayOpacity(40);
  abResize();
  window.addEventListener('resize',abResize);
})();
