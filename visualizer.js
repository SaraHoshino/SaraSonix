'use strict';

// Audio vars declared at top so sl() init callbacks don't hit TDZ
var audioCtx=null,analyser=null,srcNode=null,audioEl=null,freqData=null,currentBlobURL=null;

// Global background image and recording variables
var bgImage=null, bgImageEl=null;
var mediaRecorder=null, recordedChunks=[], isRecording=false, recStartTime=0, recTimerInterval=null;

// ═════════════ BACKGROUND ═════════════
// T.bg is the canvas background color — set independently via the BACKGROUND
// swatch in settings (previously driven by a theme preset system, now direct).
let T = { bg: '#070710' };

// ═════════════ SETTINGS ═════════════
const S = {
  bars:100, barGap:0.18, barHeight:0.85,
  barDirection:'up', // 'up'|'down'|'left'|'right' — spectrum mode bar growth direction
  smoothing:0.8, sensitivity:1.0, speed:1.0, loop:false,
  gradDir:'vertical',
  c1:'#00ffff', c2:'#ff00ff', c3:'#ff6600',
  glow:14,
  reflection:false, beatFlash:true,
  smartColor:false, smartAmt:0.6, // dynamic color: blend strength toward audio-reactive hue/sat
  peakHold:false, trails:false, trailAmt:0.85, mirrorBars:false,
  vizMode:'bars', // 'bars'|'circle'
  circleRadius:0.18, circleRot:6, circleMirror:true, circlePulse:true,
};

// Per-frame audio snapshot — populated once in the render loop, read by gradient functions
// so bass/treble/loudness don't need to be recomputed (or passed as params) everywhere.
const AUDIO = { bass:0, mids:0, treble:0, loud:0, bassSm:0, midsSm:0, trebleSm:0, loudSm:0, beatPulse:0 };

// Image background settings
var imgS={mode:'fill',opacity:0.3,blur:8,pulse:true,pulseAmt:0.08,tint:false,tintAmt:0.25};
// Export settings
var exportFPS=30,exportBR=8000000;

// ── Video FX ──
var FX={on:false,brightness:1,contrast:1,saturation:1,hue:0,vignette:0,grain:0,scanlines:false};

// ── Camera motion ──
// Procedural movement keeps static artwork alive without generating new frames.
var CAM={on:false,target:'background',zoom:1.03,drift:18,speed:0.08,rotation:0.35,beatZoom:0.025,shake:4};

// ── Server mode (running via launch.bat / node server.js) ──
const IS_SERVER = location.protocol === 'http:' && location.hostname === 'localhost';
var ffmpegAvailable = false;

if (IS_SERVER) {
  fetch('/ffmpeg-check').then(r=>r.json()).then(d=>{
    ffmpegAvailable = d.available;
    console.log(d.available ? `[server] ffmpeg: ${d.version}` : '[server] ffmpeg not found — export will use browser download');
    if (d.available) {
      const note = document.getElementById('exportNote');
      if (note) note.innerHTML = 'EXPORTS AS .MP4 (H.264+AAC)<br>CONVERTED AUTOMATICALLY \u2014 SAVED TO /EXPORTS';
    }
  }).catch(()=>{});
}

async function sendAudioToServer() {
  if (!currentBlobURL) return false;
  try {
    const resp = await fetch(currentBlobURL);
    const blob = await resp.blob();
    const ext  = (blob.type.split('/')[1] || 'mp3').split(';')[0];
    const r    = await fetch('/audio', { method:'POST', headers:{'X-Ext':ext}, body:blob });
    return r.ok;
  } catch(e) { console.warn('Audio send failed:', e); return false; }
}

async function sendVideoToServer(blob, name, durSec) {
  const statusEl = document.getElementById('recStatus');
  if (statusEl) statusEl.textContent = '⚡ PROCESSING WITH FFMPEG...';
  try {
    const hdrs = {'X-Name':name,'Content-Type':'video/webm'};
    if (durSec > 0) hdrs['X-Duration'] = String(durSec);
    const r    = await fetch('/export', { method:'POST', headers:hdrs, body:blob });
    const data = await r.json();
    if (data.ok) {
      if (statusEl) { statusEl.textContent = `✓ SAVED: ${data.name}`; setTimeout(()=>{statusEl.textContent='';},6000); }
      console.log('[export] Saved:', data.file);
    } else {
      if (statusEl) statusEl.textContent = 'EXPORT ERROR — check console';
      console.error('[export]', data.error);
    }
  } catch(e) {
    console.error('[export] Network error:', e);
    if (statusEl) statusEl.textContent = 'SERVER ERROR';
  }
}

// ═════════════ UTILS ═════════════
function hex2rgb(h) {
  h = h.replace('#','');
  if (h.length===3) h=h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
  return [parseInt(h.slice(0,2),16),parseInt(h.slice(2,4),16),parseInt(h.slice(4,6),16)];
}
function rgbaStr(h, a) { const [r,g,b]=hex2rgb(h); return `rgba(${r},${g},${b},${a})`; }
function lerpHex(c1,c2,t) {
  const [r1,g1,b1]=hex2rgb(c1),[r2,g2,b2]=hex2rgb(c2);
  return `rgb(${~~(r1+(r2-r1)*t)},${~~(g1+(g2-g1)*t)},${~~(b1+(b2-b1)*t)})`;
}
function sweepColor(t) {
  return t<0.5 ? lerpHex(smartShift(S.c1,-1),smartShift(S.c2,0),t*2)
               : lerpHex(smartShift(S.c2,0),smartShift(S.c3,1),(t-0.5)*2);
}
function logBars(data,n) {
  if (!data || data.length === 0) return new Array(n).fill(0);
  const len=data.length, out=new Array(n);
  for(let i=0;i<n;i++){
    const lo=Math.floor(Math.pow(len,i/n)), hi=Math.ceil(Math.pow(len,(i+1)/n));
    let s=0,c=0;
    for(let j=lo;j<Math.min(hi+1,len);j++){s+=data[j]*S.sensitivity;c++;}
    out[i]=c?Math.min(1,(s/c)/255):0;
  }
  return out;
}
function getBass(d){ if(!d || d.length < 10) return 0; let s=0; for(let i=0;i<10;i++)s+=d[i]*S.sensitivity; return Math.min(1,(s/10)/255);}
function getMids(d){
  if(!d || d.length < 8) return 0;
  const lo=Math.floor(d.length*0.08), hi=Math.max(lo+1,Math.floor(d.length*0.38));
  let sum=0,c=0; for(let i=lo;i<hi;i++){sum+=d[i]*S.sensitivity;c++;}
  return c?Math.min(1,(sum/c)/255):0;
}
function getTreble(d){
  if(!d || d.length < 20) return 0;
  const lo=Math.floor(d.length*0.65), hi=d.length;
  let s=0,c=0;
  for(let i=lo;i<hi;i++){s+=d[i]*S.sensitivity;c++;}
  return c ? Math.min(1,(s/c)/255) : 0;
}
function getLoudness(d){
  if(!d || d.length===0) return 0;
  let s=0;
  for(let i=0;i<d.length;i++) s+=d[i]*S.sensitivity;
  return Math.min(1,(s/d.length)/255);
}
function fmt(s){if(isNaN(s))return'0:00';const m=Math.floor(s/60),sec=Math.floor(s%60);return`${m}:${String(sec).padStart(2,'0')}`;}

// ═════════════ MODAL DIALOG (replaces native alert/confirm/prompt) ═════════════
const modalOverlay   = document.getElementById('modalOverlay');
const modalTitleEl   = document.getElementById('modalTitle');
const modalMsgEl     = document.getElementById('modalMsg');
const modalInputEl   = document.getElementById('modalInput');
const modalOkBtn     = document.getElementById('modalOkBtn');
const modalCancelBtn = document.getElementById('modalCancelBtn');
let _modalResolve = null;

function _modalIsPrompt(){ return modalInputEl.style.display !== 'none'; }
function closeModal(result){
  modalOverlay.classList.remove('open');
  if(_modalResolve){ const r=_modalResolve; _modalResolve=null; r(result); }
}
// opts: {title, message, input, defaultValue, okText, cancelText, showCancel}
function showModal(opts={}){
  return new Promise(resolve=>{
    _modalResolve = resolve;
    modalTitleEl.textContent = opts.title || '';
    modalMsgEl.textContent = opts.message || '';
    modalMsgEl.style.display = opts.message ? '' : 'none';
    modalInputEl.style.display = opts.input ? '' : 'none';
    if(opts.input) modalInputEl.value = opts.defaultValue || '';
    modalOkBtn.textContent = opts.okText || 'OK';
    modalCancelBtn.style.display = opts.showCancel===false ? 'none' : '';
    modalCancelBtn.textContent = opts.cancelText || 'CANCEL';
    modalOverlay.classList.add('open');
    setTimeout(()=>{ opts.input ? (modalInputEl.focus(),modalInputEl.select()) : modalOkBtn.focus(); }, 20);
  });
}
modalOkBtn.addEventListener('click',()=>closeModal(_modalIsPrompt() ? modalInputEl.value : true));
modalCancelBtn.addEventListener('click',()=>closeModal(_modalIsPrompt() ? null : false));
modalOverlay.addEventListener('click',e=>{ if(e.target===modalOverlay) closeModal(_modalIsPrompt() ? null : false); });
modalInputEl.addEventListener('keydown',e=>{
  if(e.key==='Enter'){ e.preventDefault(); modalOkBtn.click(); }
  else if(e.key==='Escape'){ e.preventDefault(); modalCancelBtn.click(); }
});
document.addEventListener('keydown', e=>{
  if(modalOverlay.classList.contains('open') && e.key==='Escape' && document.activeElement!==modalInputEl){
    e.preventDefault(); modalCancelBtn.click();
  }
});

function modalAlert(message, title='NOTICE'){ return showModal({title, message, showCancel:false}); }
function modalConfirm(message, title='CONFIRM'){ return showModal({title, message}).then(v=>v===true); }
function modalPrompt(message, defaultValue='', title='INPUT'){
  return showModal({title, message, input:true, defaultValue}).then(v=>v===null ? null : (v||'').trim());
}

// ═════════════ DYNAMIC COLOR (audio-reactive gradient blend) ═════════════
// hex → HSL, so we can push hue/saturation/lightness around based on audio
// without losing the user's chosen base palette.
function hex2hsl(hex){
  let [r,g,b]=hex2rgb(hex); r/=255; g/=255; b/=255;
  const max=Math.max(r,g,b), min=Math.min(r,g,b);
  let h=0,s=0,l=(max+min)/2;
  if(max!==min){
    const d=max-min;
    s=l>0.5 ? d/(2-max-min) : d/(max+min);
    switch(max){
      case r: h=(g-b)/d+(g<b?6:0); break;
      case g: h=(b-r)/d+2; break;
      case b: h=(r-g)/d+4; break;
    }
    h/=6;
  }
  return [h*360,s,l];
}
function hsl2hex(h,s,l){
  h=((h%360)+360)%360; h/=360;
  let r,g,b;
  if(s===0){ r=g=b=l; }
  else{
    const hue2rgb=(p,q,t)=>{
      if(t<0)t+=1; if(t>1)t-=1;
      if(t<1/6)return p+(q-p)*6*t;
      if(t<1/2)return q;
      if(t<2/3)return p+(q-p)*(2/3-t)*6;
      return p;
    };
    const q=l<0.5 ? l*(1+s) : l+s-l*s;
    const p=2*l-q;
    r=hue2rgb(p,q,h+1/3); g=hue2rgb(p,q,h); b=hue2rgb(p,q,h-1/3);
  }
  const toHex=v=>Math.round(v*255).toString(16).padStart(2,'0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

// Returns a modified hex color: hue nudged by treble (bright/cool ↔ warm),
// saturation boosted by overall loudness, lightness lifted briefly on beat hits.
// `bias` is -1..1: negative = bass-leaning (use for lower/base color stops),
// positive = treble-leaning (use for upper/accent color stops).
function smartShift(hex, bias){
  if(!S.smartColor) return hex;
  const amt = S.smartAmt;
  const [h,s,l] = hex2hsl(hex);

  // Hue drifts toward warm (lower hue) on bass-heavy bias, toward cool (higher hue) on treble bias
  const hueDrift = bias * (AUDIO.bassSm - AUDIO.trebleSm) * -40 * amt;
  // Saturation rises with overall loudness — quiet sections look muted, loud sections vivid
  const satBoost = AUDIO.loudSm * 0.4 * amt;
  // Lightness gets a brief lift on beat hits
  const lightBoost = AUDIO.beatPulse * 0.18 * amt;

  const newH = h + hueDrift;
  const newS = Math.min(1, s + satBoost);
  const newL = Math.min(0.92, l + lightBoost);
  return hsl2hex(newH, newS, newL);
}

// ═════════════ GRADIENT BUILDER ═════════════
function barGrad(x,y,bh,t) {
  const bg=T.bg;
  if(S.gradDir==='vertical'){
    const g=ctx.createLinearGradient(0,y,0,y+bh);
    g.addColorStop(0,    smartShift(S.c1,1));   // top of bar = treble-leaning stop
    g.addColorStop(0.42, smartShift(S.c2,0));
    g.addColorStop(0.8,  smartShift(S.c3,-1));  // base of bar = bass-leaning stop
    g.addColorStop(1,    bg);
    return g;
  }
  if(S.gradDir==='sweep'){
    const col=sweepColor(t);
    const g=ctx.createLinearGradient(0,y,0,y+bh);
    g.addColorStop(0,   col);
    g.addColorStop(0.65,col);
    g.addColorStop(1,   bg);
    return g;
  }
  if(S.gradDir==='center'){
    const d=Math.abs(t-0.5)*2;
    const col=lerpHex(smartShift(S.c1,-1),smartShift(S.c3,1),d);
    const g=ctx.createLinearGradient(0,y,0,y+bh);
    g.addColorStop(0,   col);
    g.addColorStop(0.55,lerpHex(smartShift(S.c2,0),col,0.4));
    g.addColorStop(1,   bg);
    return g;
  }
  if(S.gradDir==='angle'){
    const g=ctx.createLinearGradient(x,y+bh,x,y);
    const tOff=(t+0.33)%1;
    g.addColorStop(0,   sweepColor((t+0.66)%1));
    g.addColorStop(0.5, sweepColor(t));
    g.addColorStop(1,   sweepColor(tOff));
    return g;
  }
  return S.c1;
}

// ═════════════ COLOR INIT ═════════════
// CSS custom properties (--p/--s) drive UI accent colors throughout the panel —
// tied to the gradient stops directly now instead of a theme preset.
function updateAccentVars(){
  document.documentElement.style.setProperty('--p',S.c2);
  document.documentElement.style.setProperty('--s',S.c1);
}
updateAccentVars();

function syncColors(){
  // Background swatch
  const bgInp=document.getElementById('sBg'), bgSw=document.getElementById('swBg'), bgHex=document.getElementById('hBg');
  if(bgInp){ bgInp.value=T.bg; bgSw.style.background=T.bg; bgHex.textContent=T.bg; }
  // Gradient stop swatches
  [['sC1','sw1','h1','c1'],['sC2','sw2','h2','c2'],['sC3','sw3','h3','c3']].forEach(([inp,sw,hex,key])=>{
    const v=S[key];
    document.getElementById(inp).value=v;
    document.getElementById(sw).style.background=v;
    document.getElementById(hex).textContent=v;
  });
}
syncColors();

// Background color picker — directly sets the canvas background
(()=>{
  const inp=document.getElementById('sBg'), sw=document.getElementById('swBg'), hex=document.getElementById('hBg');
  if(!inp) return;
  sw.addEventListener('click',()=>inp.click());
  inp.addEventListener('input',()=>{
    T.bg=inp.value;
    sw.style.background=inp.value;
    hex.textContent=inp.value;
  });
})();

// ═════════════ SETTINGS PANEL ═════════════
const sp=document.getElementById('sp');
let spOpen=false;
function toggleSP(open){
  spOpen=open!=null?open:!spOpen;
  sp.classList.toggle('open',spOpen);
  document.getElementById('stBtn').classList.toggle('on',spOpen);
  document.getElementById('ctrl').classList.toggle('sh',spOpen);
  document.getElementById('hints').classList.toggle('sh',spOpen);
}
document.getElementById('stBtn').addEventListener('click',()=>toggleSP());
document.getElementById('spX').addEventListener('click',()=>toggleSP(false));

// ─── Visual history reset ───
// Trails intentionally preserve previous frames, but large visual-state changes
// (especially gain) should never leave a long-lived burn-in/ghost behind.
let _forceVisualClear = true;
// Must exist before slider initialization: sl() invokes its update callback immediately.
let peakVals = null;
function resetVisualHistory(){
  _forceVisualClear = true;
  peakVals = null;
}

// ─── Slider bind helper ───
function sl(id,key,fmt,cb,target=S){
  const el=document.getElementById(id), vEl=document.getElementById(id+'V');
  if(!el) return;
  const update=()=>{
    target[key]=parseFloat(el.value);
    if(vEl)vEl.textContent=fmt?fmt(target[key]):target[key];
    cb?.();
  };
  el.addEventListener('input',update);
  update();
}

sl('sSens',  'sensitivity', v=>v.toFixed(1)+'×', resetVisualHistory);
sl('sSmooth','smoothing',   v=>v.toFixed(2), ()=>{if(analyser)analyser.smoothingTimeConstant=S.smoothing;});
sl('sSpeed', 'speed',       v=>v.toFixed(2)+'×', ()=>{if(audioEl)audioEl.playbackRate=S.speed;});
sl('sBars',  'bars',        v=>v);
sl('sGap',   'barGap',      v=>Math.round(v*100)+'%');
sl('sHeight','barHeight',   v=>Math.round(v*100)+'%');
sl('sGlow',  'glow',        v=>v);
sl('sSmart', 'smartAmt',    v=>Math.round(v*100)+'%');
sl('sTrailAmt','trailAmt',  v=>Math.round(v*100)+'%');
sl('sCircleR',  'circleRadius', v=>Math.round(v*100)+'%');
sl('sCircleRot','circleRot',    v=>v+'°/s');

// ─── Color pickers ───
[['sC1','sw1','h1','c1'],['sC2','sw2','h2','c2'],['sC3','sw3','h3','c3']].forEach(([inp,sw,hex,key])=>{
  const input=document.getElementById(inp);
  const swEl=document.getElementById(sw);
  const hexEl=document.getElementById(hex);
  if(!input || !swEl) return;
  swEl.addEventListener('click',()=>input.click());
  input.addEventListener('input',()=>{
    const v=input.value;
    S[key]=v;
    swEl.style.background=v;
    hexEl.textContent=v;
    // c1/c2 drive the --s/--p CSS accent vars used throughout the UI
    if(key==='c1'||key==='c2') updateAccentVars();
  });
});

// ─── Single-select button groups ───
// Generic handler for any "pick one of these buttons" control: click → clear
// .on from siblings sharing the same data-attr → add .on to self → write value.
// Replaces what used to be ~6 nearly-identical hand-written blocks.
function btnGroup(attr, target, key, transform){
  document.querySelectorAll(`[data-${attr}]`).forEach(b=>{
    b.addEventListener('click',()=>{
      document.querySelectorAll(`[data-${attr}]`).forEach(x=>x.classList.remove('on'));
      b.classList.add('on');
      const raw=b.dataset[attr];
      target[key]=transform?transform(raw):raw;
    });
  });
}
btnGroup('dir',     S,     'gradDir');
btnGroup('bardir',  S,     'barDirection');
btnGroup('vizmode', S,     'vizMode');
document.querySelectorAll('[data-vizmode]').forEach(b=>b.addEventListener('click',updateVizModeUI));
function updateVizModeUI(){
  const isCircle = S.vizMode === 'circle';
  const bd = document.getElementById('bardirWrap');
  const cc = document.getElementById('circleCtrls');
  if(bd) bd.style.display = isCircle ? 'none' : '';
  if(cc) cc.style.display = isCircle ? '' : 'none';
}
updateVizModeUI();

// ─── Toggles ───
function tog(id,key,target=S){
  const el=document.getElementById(id);
  if(!el) return;
  const update=()=>{
    el.classList.toggle('on',target[key]);
    el.style.background=target[key]?rgbaStr(S.c2,0.45):'';
  };
  el.addEventListener('click',()=>{target[key]=!target[key];update();});
  update();
}
tog('tRefl',  'reflection');
tog('tFlash', 'beatFlash');
tog('tSmart', 'smartColor');
tog('tPeakHold', 'peakHold');
tog('tTrails', 'trails');
document.getElementById('tTrails')?.addEventListener('click', resetVisualHistory);
tog('tMirrorBars', 'mirrorBars');
tog('tCircleMirror', 'circleMirror');
tog('tCirclePulse', 'circlePulse');
tog('tLoop', 'loop');
document.getElementById('tLoop')?.addEventListener('click', ()=>{ if(audioEl) audioEl.loop = S.loop; });

// (Mode switching removed — spectrum is the only visual mode now)

// ═════════════ AUDIO ═════════════
function initAudio(){
  audioCtx=new(window.AudioContext||window.webkitAudioContext)();
  analyser=audioCtx.createAnalyser();
  analyser.fftSize=2048;
  analyser.smoothingTimeConstant=S.smoothing;
  freqData=new Uint8Array(analyser.frequencyBinCount);
  audioEl=new Audio();
  srcNode=audioCtx.createMediaElementSource(audioEl);
  window._masterGain=audioCtx.createGain(); // output gain — stays at 1 normally, set to 0 during silent export
  srcNode.connect(analyser);
  analyser.connect(window._masterGain);
  window._masterGain.connect(audioCtx.destination);
  // Audio path: audioEl → srcNode → analyser → masterGain → speakers
  // analyser sits BEFORE the gain node so it always sees the full signal
  audioEl.volume=+document.getElementById('volBar').value;
  audioEl.addEventListener('timeupdate',syncSeek);
  audioEl.addEventListener('loadedmetadata',syncSeek);
  audioEl.addEventListener('loadedmetadata',updateExportEstimate);
  audioEl.addEventListener('ended',()=>{document.getElementById('playBtn').textContent='▶';document.getElementById('playBtn').classList.add('hint');});
  audioEl.addEventListener('play',()=>syncVideoLayers(true));
  audioEl.addEventListener('pause',()=>syncVideoLayers(true));
  audioEl.addEventListener('seeked',()=>{ syncVideoLayers(true); resetVisualHistory(); });
}

function loadFile(f){
  if(isRecording || isAutoExporting){
    modalAlert('Finish or cancel the current recording before loading a new track.', 'RECORDING IN PROGRESS');
    return;
  }
  if(!audioCtx)initAudio();
  audioCtx.resume();
  if(currentBlobURL){URL.revokeObjectURL(currentBlobURL);currentBlobURL=null;}
  currentBlobURL=URL.createObjectURL(f);
  audioEl.pause();
  audioEl.src=currentBlobURL;
  audioEl.load();
  audioEl.playbackRate=S.speed;
  audioEl.loop=S.loop;
  document.getElementById('playBtn').textContent='▶';
  document.getElementById('track').textContent=f.name.replace(/\.[^/.]+$/,'').toUpperCase();
  document.title=f.name.replace(/\.[^/.]+$/,'')+' · Visualizer';
  document.getElementById('dz').classList.add('gone');
  document.getElementById('hud').classList.remove('hidden');
  resetVisualHistory(); // don't carry trails/peak history from the previous track
  playBtn.classList.add('hint');
  showHUD();
}

const audioFileInput=document.getElementById('fi');
// The visible CHOOSE FILE / OPEN controls are native <label for="fi"> controls.
// This deliberately does not depend on JavaScript calling input.click(), which can be
// blocked or fail if another startup error occurs before click handlers are installed.
// Clear the picker on pointer-down so selecting the same file again still emits change.
document.querySelectorAll('label[for="fi"]').forEach(el=>{
  el.addEventListener('pointerdown',()=>{ audioFileInput.value=''; });
  el.addEventListener('keydown',e=>{
    if(e.key==='Enter'||e.key===' '){ e.preventDefault(); audioFileInput.value=''; audioFileInput.click(); }
  });
});
audioFileInput.addEventListener('change',e=>{
  const f=e.target.files?.[0];
  if(f) loadFile(f);
  e.target.value='';
});
const dzEl=document.getElementById('dz');
document.body.addEventListener('dragover',e=>{e.preventDefault();if(!document.getElementById('dz').classList.contains('gone'))dzEl.classList.add('drag');});
document.body.addEventListener('dragleave',e=>{dzEl.classList.remove('drag');});
document.body.addEventListener('drop',e=>{
  e.preventDefault();dzEl.classList.remove('drag');
  const f=[...e.dataTransfer.files].find(f=>f.type.startsWith('audio/')||/\.(mp3|wav|flac|ogg|aac|m4a|opus)$/i.test(f.name));
  if(f)loadFile(f);
});

// ═════════════ CONTROLS ═════════════
const playBtn=document.getElementById('playBtn');
const seekBar=document.getElementById('seekBar');
const volBar=document.getElementById('volBar');
const muteBtn=document.getElementById('muteBtn');
const ctmEl=document.getElementById('ctm'),ttmEl=document.getElementById('ttm');

playBtn.addEventListener('click',togglePlay);
document.getElementById('rstBtn').addEventListener('click',()=>{if(audioEl)audioEl.currentTime=0;});

let seeking=false;
seekBar.addEventListener('mousedown',()=>seeking=true);
seekBar.addEventListener('mouseup',()=>{seeking=false;if(audioEl?.duration)audioEl.currentTime=(seekBar.value/1000)*audioEl.duration;});
seekBar.addEventListener('input',()=>{if(audioEl?.duration)ctmEl.textContent=fmt((seekBar.value/1000)*audioEl.duration);});
volBar.addEventListener('input',()=>{if(audioEl)audioEl.volume=+volBar.value;});

let muted=false;
muteBtn.addEventListener('click',()=>{muted=!muted;if(audioEl)audioEl.muted=muted;muteBtn.textContent=muted?'🔇':'🔊';});

function togglePlay(){
  if(!audioEl)return;
  if(audioCtx?.state==='suspended')audioCtx.resume();
  if(audioEl.paused){audioEl.play();playBtn.textContent='⏸';playBtn.classList.remove('hint');}
  else{audioEl.pause();playBtn.textContent='▶';}
  showHUD();
}
function syncSeek(){
  if(!audioEl?.duration||seeking)return;
  seekBar.value=(audioEl.currentTime/audioEl.duration)*1000;
  ctmEl.textContent=fmt(audioEl.currentTime);
  ttmEl.textContent=fmt(audioEl.duration);
}

// ═════════════ KEYBOARD ═════════════
document.addEventListener('keydown',e=>{
  if(['INPUT','BUTTON'].includes(e.target.tagName))return;
  // If an image layer is selected, arrow keys nudge it instead of seeking/volume
  if(typeof selectedLayer!=='undefined' && selectedLayer && ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)){
    e.preventDefault();
    const step=e.shiftKey?10:1;
    if(e.key==='ArrowUp')selectedLayer.state.y-=step;
    if(e.key==='ArrowDown')selectedLayer.state.y+=step;
    if(e.key==='ArrowLeft')selectedLayer.state.x-=step;
    if(e.key==='ArrowRight')selectedLayer.state.x+=step;
    return;
  }
  showHUD();
  switch(e.key){
    case ' ':e.preventDefault();togglePlay();break;
    case 'm':case'M':muteBtn.click();break;
    case 'l':case'L':document.getElementById('tLoop')?.click();break;
    case ',':toggleSP();break;
    case 'Escape':if(typeof deselectLayer!=='undefined'&&selectedLayer)deselectLayer();break;
    case 'ArrowLeft':if(audioEl)audioEl.currentTime=Math.max(0,audioEl.currentTime-5);break;
    case 'ArrowRight':if(audioEl&&audioEl.duration)audioEl.currentTime=Math.min(audioEl.duration,audioEl.currentTime+5);break;
    case 'ArrowUp':{
      e.preventDefault();
      volBar.value=Math.min(1,+volBar.value+0.05).toFixed(2);
      if(audioEl){audioEl.volume=+volBar.value;if(muted){muted=false;audioEl.muted=false;muteBtn.textContent='🔊';}}
      break;
    }
    case 'ArrowDown':{
      e.preventDefault();
      volBar.value=Math.max(0,+volBar.value-0.05).toFixed(2);
      if(audioEl){audioEl.volume=+volBar.value;if(muted){muted=false;audioEl.muted=false;muteBtn.textContent='🔊';}}
      break;
    }
    case 'f':case'F':document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen?.();break;
  }
});

// ═════════════ HUD HIDE ═════════════
const hud=document.getElementById('hud');
let hudT;
function showHUD(){
  hud.classList.remove('hidden');
  document.body.style.cursor='default';
  clearTimeout(hudT);
  hudT=setTimeout(()=>{
    if(audioEl&&!audioEl.paused&&!spOpen){hud.classList.add('hidden');document.body.style.cursor='none';}
  },3200);
}
document.addEventListener('mousemove',showHUD);

// ═════════════ CANVAS ═════════════
const canvas=document.getElementById('viz');
let ctx=canvas.getContext('2d');
let W,H;
function resize(){W=canvas.width=innerWidth;H=canvas.height=innerHeight;}
window.addEventListener('resize',resize);
resize();

// ── Fixed export resolution (decoupled from window/canvas size) ──
// When set, recording draws onto an offscreen canvas at this exact size
// instead of capturing whatever the live window happens to be.
var exportRes = null; // {w,h} or null = use live window size
const RES_PRESETS = {
  window: null,
  '720p':  {w:1280, h:720},
  '1080p': {w:1920, h:1080},
  '1440p': {w:2560, h:1440},
  '4k':    {w:3840, h:2160},
};
let _expCanvas=null, _expCtx=null;
function getExportCanvas(){
  if(!exportRes) return canvas;
  if(!_expCanvas){ _expCanvas=document.createElement('canvas'); _expCtx=_expCanvas.getContext('2d'); }
  if(_expCanvas.width!==exportRes.w||_expCanvas.height!==exportRes.h){
    _expCanvas.width=exportRes.w; _expCanvas.height=exportRes.h;
  }
  return _expCanvas;
}
// Rendering can temporarily target the export canvas. These factors map layer
// positions/sizes authored in the live viewport into the native export resolution.
let _renderScaleX=1, _renderScaleY=1;
function beginExportRender(){
  if(!exportRes) return null;
  const exp=getExportCanvas();
  const prev={ctx,W,H,scaleX:_renderScaleX,scaleY:_renderScaleY};
  _renderScaleX=exp.width/canvas.width;
  _renderScaleY=exp.height/canvas.height;
  ctx=_expCtx; W=exp.width; H=exp.height;
  return prev;
}
function endExportRender(prev){
  if(!prev) return;
  ctx=prev.ctx; W=prev.W; H=prev.H;
  _renderScaleX=prev.scaleX; _renderScaleY=prev.scaleY;
}
function presentExportOnLiveCanvas(){
  if(!exportRes||!_expCanvas) return;
  const live=canvas.getContext('2d');
  live.save();
  live.setTransform(1,0,0,1,0,0);
  live.clearRect(0,0,canvas.width,canvas.height);
  live.drawImage(_expCanvas,0,0,canvas.width,canvas.height);
  live.restore();
}

// ═════════════ BEAT FLASH / DYNAMIC COLOR STATE ═════════════
let prevBass=0, flashAmt=0;

// ═════════════ DRAW: SPECTRUM ═════════════
function drawSpectrum(bars){
  if (!bars || bars.length === 0) return;
  const dir = S.barDirection || 'up'; // 'up' (default, bottom→top), 'down', 'left', 'right'

  // Mirror mode: reflect the spectrum out from center (low freq center, high freq at edges)
  const plot = S.mirrorBars ? [...bars].slice().reverse().concat(bars) : bars;
  const n = plot.length;

  // For left/right, bars run along the vertical axis instead of horizontal —
  // so the "track count" axis is H instead of W, and bar length scales off W instead of H.
  const horizontal = dir==='left' || dir==='right';
  const trackLen = horizontal ? H : W;
  const growLen  = horizontal ? W : H;

  const slot=trackLen/n, bw=slot*(1-S.barGap);
  const gap=slot*S.barGap;

  if (S.peakHold && (!peakVals || peakVals.length!==n)) peakVals = new Array(n).fill(0);

  // Apply a transform so the actual draw code below only ever has to think in
  // terms of "bottom-up" — translate/rotate puts the canvas origin+axis where needed
  // for each direction, then the same fillRect logic works for all four.
  ctx.save();
  if(dir==='down'){
    ctx.translate(0,0); ctx.scale(1,-1); ctx.translate(0,-H);
  } else if(dir==='left'){
    // "right to left" — bars anchored at the right edge, growing leftward.
    // Verified numerically: translate(0,H) + rotate(-90deg) puts the anchor
    // edge at screen x=W and keeps all bar geometry within canvas bounds.
    ctx.translate(0,H); ctx.rotate(-Math.PI/2);
  } else if(dir==='right'){
    // "left to right" — bars anchored at the left edge, growing rightward.
    // Verified numerically: translate(W,0) + rotate(90deg) puts the anchor
    // edge at screen x=0 and keeps all bar geometry within canvas bounds.
    ctx.translate(W,0); ctx.rotate(Math.PI/2);
  }
  // 'up' needs no transform — it's the original bottom-anchored behavior

  plot.forEach((v,i)=>{
    if(S.peakHold){
      if(v>peakVals[i]) peakVals[i]=v; else peakVals[i]=Math.max(0,peakVals[i]-0.006);
    }
    const hasPeak = S.peakHold && peakVals[i]>0.01;
    if(v<0.0004 && !hasPeak) return;
    const x=i*slot+gap/2, t=i/n;
    if(v>=0.0004){
      const bh=Math.max(1,v*growLen*S.barHeight), y=growLen-bh;
      ctx.fillStyle=barGrad(x,y,bh,t);
      ctx.shadowBlur=v>0.3?S.glow:0;
      ctx.shadowColor=S.gradDir==='sweep'?sweepColor(t):S.c1;
      ctx.fillRect(x,y,bw,bh);
      ctx.shadowBlur=0;
      ctx.fillStyle=rgbaStr(S.gradDir==='sweep'?sweepColor(t):S.c1,0.85);
      ctx.fillRect(x,y,bw,2);
    }
    if(hasPeak){
      const ph=Math.max(1,peakVals[i]*growLen*S.barHeight), py=growLen-ph;
      ctx.fillStyle=rgbaStr(S.c1,0.9);
      ctx.fillRect(x,py-2,bw,2);
    }
  });
  ctx.shadowBlur=0;

  if(S.reflection){
    plot.forEach((v,i)=>{
      if(v<0.01)return;
      const x=i*slot+gap/2, bh=Math.max(1,v*growLen*S.barHeight*0.4);
      const rg=ctx.createLinearGradient(0,growLen,0,growLen+bh);
      rg.addColorStop(0,rgbaStr(S.gradDir==='sweep'?sweepColor(i/n):S.c2,0.22));
      rg.addColorStop(1,'transparent');
      ctx.fillStyle=rg;
      ctx.fillRect(x,growLen,bw,bh);
    });
  }
  ctx.restore();
}

// ═════════════ DRAW: CIRCLE (radial spectrum, NCS-style) ═════════════
let circleRotAngle = 0;
let _lastFrameTs = 0;
let _frameDt = 1 / 60;
function circleBarGrad(x0,y0,x1,y1){
  const g=ctx.createLinearGradient(x0,y0,x1,y1);
  g.addColorStop(0,   smartShift(S.c3,-1));  // inner end = base color
  g.addColorStop(0.5, smartShift(S.c2,0));
  g.addColorStop(1,   smartShift(S.c1,1));   // outer tip = tip color
  return g;
}
function drawCircular(bars, bass){
  if (!bars || !bars.length) return;
  const cx=W/2, cy=H/2, minWH=Math.min(W,H);
  const baseR = minWH*S.circleRadius;
  const maxLen = Math.max(10, minWH*0.5 - baseR);

  const ring = S.circleMirror ? [...bars].slice().reverse().concat(bars) : bars;
  const n = ring.length;
  circleRotAngle += (S.circleRot * Math.PI / 180) * _frameDt; // frame-rate independent deg/sec

  const lw = Math.max(1.2, (minWH/n)*(1-S.barGap)*1.3);
  ctx.lineCap = 'round';
  ring.forEach((v,i)=>{
    if(v<0.0004) return;
    const frac=i/n;
    const ang=Math.PI/2 + frac*Math.PI*2 + circleRotAngle;
    const len=Math.max(1, v*maxLen*S.barHeight);
    const x0=cx+Math.cos(ang)*baseR,       y0=cy+Math.sin(ang)*baseR;
    const x1=cx+Math.cos(ang)*(baseR+len), y1=cy+Math.sin(ang)*(baseR+len);
    ctx.strokeStyle=circleBarGrad(x0,y0,x1,y1);
    ctx.lineWidth=lw;
    ctx.shadowBlur=v>0.3?S.glow:0;
    ctx.shadowColor=S.c1;
    ctx.beginPath();ctx.moveTo(x0,y0);ctx.lineTo(x1,y1);ctx.stroke();
  });
  ctx.shadowBlur=0;
  ctx.lineCap = 'butt';

  if(S.circlePulse){
    const pr = baseR*(0.82+bass*0.16);
    const g=ctx.createRadialGradient(cx,cy,0,cx,cy,pr);
    g.addColorStop(0, rgbaStr(S.c2,0.30));
    g.addColorStop(1, rgbaStr(S.c2,0));
    ctx.fillStyle=g;
    ctx.beginPath();ctx.arc(cx,cy,pr,0,Math.PI*2);ctx.fill();
  }
  ctx.strokeStyle=rgbaStr(S.c1,0.22);
  ctx.lineWidth=1;
  ctx.beginPath();ctx.arc(cx,cy,baseR,0,Math.PI*2);ctx.stroke();
}

// ═════════════ IDLE ANIMATION ═════════════
let idleT=0;
function drawIdle(){
  idleT+=0.007;
  const cx=W/2,cy=H/2,min=Math.min(W,H);
  [[min*0.14,S.c1+'44',2.1,15,1.5],[min*0.09,S.c2+'33',1.4,18,1],[min*0.055,S.c3+'22',3,22,0.8]].forEach(([r,col,spd,frq,lw])=>{
    ctx.beginPath();
    for(let i=0;i<=80;i++){
      const a=(i/80)*Math.PI*2, rad=r+Math.sin(idleT*spd+i*(Math.PI*2/frq))*r*0.13;
      const x=cx+Math.cos(a)*rad,y=cy+Math.sin(a)*rad;
      i===0?ctx.moveTo(x,y):ctx.lineTo(x,y);
    }
    ctx.closePath();ctx.strokeStyle=col;ctx.lineWidth=lw;
    ctx.shadowBlur=10;ctx.shadowColor=col;ctx.stroke();ctx.shadowBlur=0;
  });
}

// ═════════════ BACKGROUND IMAGE ═════════════
function loadBgImage(file){
  if(bgImageEl){URL.revokeObjectURL(bgImageEl._blobURL);}
  const url=URL.createObjectURL(file);
  bgImageEl=new Image();
  bgImageEl._blobURL=url;
  bgImageEl.onload=()=>{
    bgImage=bgImageEl;
    const prev=document.getElementById('imgPreview');
    prev.src=url;
    document.getElementById('imgPreviewWrap').style.display='block';
    document.getElementById('imgClear').style.display='';
  };
  bgImageEl.src=url;
}

function clearBgImage(){
  if(bgImageEl&&bgImageEl._blobURL)URL.revokeObjectURL(bgImageEl._blobURL);
  bgImage=null;bgImageEl=null;
  document.getElementById('imgPreviewWrap').style.display='none';
  document.getElementById('imgClear').style.display='none';
  document.getElementById('imgPreview').src='';
}

function drawBgImage(bass){
  if(!bgImage)return;
  const pulse=imgS.pulse&&bass?bass*imgS.pulseAmt:0;
  const scale=1+pulse;
  const iw=bgImage.naturalWidth||bgImage.width, ih=bgImage.naturalHeight||bgImage.height;
  if(!iw||!ih)return;
  const ar=iw/ih, canvasAR=W/H;
  let dx,dy,dw,dh;
  if(imgS.mode==='fill'){
    if(ar>canvasAR){dh=H;dw=dh*ar;dx=(W-dw)/2;dy=0;}
    else{dw=W;dh=dw/ar;dx=0;dy=(H-dh)/2;}
  } else if(imgS.mode==='fit'){
    if(ar>canvasAR){dw=W;dh=dw/ar;dx=0;dy=(H-dh)/2;}
    else{dh=H;dw=dh*ar;dx=(W-dw)/2;dy=0;}
  } else if(imgS.mode==='stretch'){
    dx=0;dy=0;dw=W;dh=H;
  } else {
    dw=iw;dh=ih;dx=(W-dw)/2;dy=(H-dh)/2;
  }
  if(scale>1){const ex=(dw*(scale-1))/2,ey=(dh*(scale-1))/2;dx-=ex;dy-=ey;dw*=scale;dh*=scale;}
  ctx.save();
  ctx.globalAlpha=imgS.opacity;
  if(imgS.blur>0)ctx.filter=`blur(${imgS.blur}px)`;
  ctx.drawImage(bgImage,dx,dy,dw,dh);
  if(imgS.tint&&imgS.tintAmt>0){
    ctx.filter='none';
    ctx.fillStyle=rgbaStr(S.c2,imgS.tintAmt*imgS.opacity*2);
    ctx.fillRect(0,0,W,H);
  }
  ctx.filter='none';
  ctx.globalAlpha=1;
  ctx.restore();
}

// ═════════════ VIDEO EXPORT ═════════════
function startRecording(){
  if(!canvas.captureStream){modalAlert('captureStream not supported in this browser.','EXPORT ERROR');return;}
  const recCanvas=getExportCanvas();
  // Start every fixed-resolution recording from a clean native frame buffer.
  if(exportRes && _expCtx) _expCtx.clearRect(0,0,recCanvas.width,recCanvas.height);
  const canvasStream=recCanvas.captureStream(exportFPS);
  let finalStream=canvasStream;
  if (IS_SERVER && ffmpegAvailable) {
    // Server mode: video only — original audio is sent separately via /audio endpoint
    // and ffmpeg muxes them for perfect quality output
    finalStream = new MediaStream([...canvasStream.getVideoTracks()]);
  } else {
    // File mode: capture audio via Web Audio API (fallback)
    try{
      if(audioCtx&&analyser){
        const audioDest=audioCtx.createMediaStreamDestination();
        analyser.connect(audioDest);
        window._recAudioDest=audioDest;
        finalStream=new MediaStream([...canvasStream.getVideoTracks(),...audioDest.stream.getAudioTracks()]);
      }
    }catch(e){console.warn('Audio capture unavailable:',e);}
  }
  // Server mode deliberately records WebM because FFmpeg transcodes it to MP4.
  // Browser-only mode prefers MP4/H.264 when the browser supports it.
  const mimeChoices = (IS_SERVER && ffmpegAvailable)
    ? ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    : [
        'video/mp4;codecs=avc1,mp4a.40.2',
        'video/mp4;codecs=avc1',
        'video/mp4',
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm',
      ];
  const mime=mimeChoices.find(m=>MediaRecorder.isTypeSupported(m))||'video/webm';
  const ext=mime.startsWith('video/mp4')?'mp4':'webm';
  window._recExt=ext;
  window._recMime=mime;
  recordedChunks=[];
  mediaRecorder=new MediaRecorder(finalStream,{mimeType:mime,videoBitsPerSecond:exportBR});
  mediaRecorder.ondataavailable=e=>{if(e.data.size>0)recordedChunks.push(e.data);};
  mediaRecorder.onstop=saveRecording;
  mediaRecorder.start(200);
  isRecording=true;
  recStartTime=Date.now();
  recTimerInterval=setInterval(updateRecTimer,1000);
  const btn=document.getElementById('recBtn');
  btn.textContent='⏹ STOP & SAVE';
  btn.classList.add('recording');
  updateRecTimer();
}

function stopRecording(){
  if(mediaRecorder&&mediaRecorder.state!=='inactive')mediaRecorder.stop();
  isRecording=false;
  clearInterval(recTimerInterval);
  if(window._recAudioDest){
    try{analyser.disconnect(window._recAudioDest);}catch(e){}
    window._recAudioDest=null;
  }
  const btn=document.getElementById('recBtn');
  btn.textContent='⏺ START RECORDING';
  btn.classList.remove('recording');
  document.getElementById('recStatus').textContent='SAVING…';
}

function saveRecording(){
  if (window._discardRecording) {
    recordedChunks = [];
    window._discardRecording = false;
    document.getElementById('recStatus').textContent = '';
    return;
  }
  const blob = new Blob(recordedChunks, {type: window._recMime || 'video/webm'});
  const name = (document.getElementById('track').textContent||'visualizer')
    .toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'') || 'visualizer';

  if (IS_SERVER && ffmpegAvailable) {
    // Server mode: POST video to server — ffmpeg muxes with original audio → exports/ folder
    // MediaRecorder webms often lack a duration header, so tell the server how long the recording is.
    const durSec = recStartTime ? Math.round((Date.now() - recStartTime) / 1000) : 0;
    sendVideoToServer(blob, name, durSec);
  } else {
    // File mode: browser download fallback
    const url = URL.createObjectURL(blob);
    const a   = document.createElement('a');
    a.download = name + '.' + (window._recExt || 'webm');
    a.href     = url;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    document.getElementById('recStatus').textContent = 'SAVED ✓';
    setTimeout(() => { document.getElementById('recStatus').textContent = ''; }, 4000);
  }
}

function updateRecTimer(){
  const el=document.getElementById('recStatus');
  const s=Math.floor((Date.now()-recStartTime)/1000);
  el.textContent=`● REC ${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;
}

// ─── Image settings bindings ───
document.getElementById('imgBtn').addEventListener('click',()=>document.getElementById('imgFi').click());
document.getElementById('imgFi').addEventListener('change',e=>{if(e.target.files[0])loadBgImage(e.target.files[0]);});
document.getElementById('imgClear').addEventListener('click',clearBgImage);

btnGroup('imgmode', imgS, 'mode');

sl('sImgOp',   'opacity',  v=>Math.round(v*100)+'%', null, imgS);
sl('sImgBlur', 'blur',     v=>v.toFixed(1)+'px',     null, imgS);
sl('sImgPulse','pulseAmt', v=>Math.round(v*100)+'%', null, imgS);
sl('sImgTint', 'tintAmt',  v=>Math.round(v*100)+'%', null, imgS);
tog('tImgPulse','pulse', imgS);
tog('tImgTint', 'tint',  imgS);

// ─── Export settings bindings ───
// Plain click handlers — exportRes/FPS/BR are bare module vars, not object props,
// so the generic btnGroup() (which writes to target[key]) doesn't fit cleanly here.
document.querySelectorAll('[data-res]').forEach(b=>b.addEventListener('click',()=>{
  document.querySelectorAll('[data-res]').forEach(x=>x.classList.remove('on'));
  b.classList.add('on'); exportRes=RES_PRESETS[b.dataset.res];
}));
document.querySelectorAll('[data-fps]').forEach(b=>b.addEventListener('click',()=>{
  document.querySelectorAll('[data-fps]').forEach(x=>x.classList.remove('on'));
  b.classList.add('on'); exportFPS=+b.dataset.fps;
  updateExportEstimate();
}));
document.querySelectorAll('[data-br]').forEach(b=>b.addEventListener('click',()=>{
  document.querySelectorAll('[data-br]').forEach(x=>x.classList.remove('on'));
  b.classList.add('on'); exportBR=+b.dataset.br;
  updateExportEstimate();
}));

function updateExportEstimate(){
  const el = document.getElementById('exportEstimate');
  if (!el) return;
  if (!audioEl || !audioEl.duration || isNaN(audioEl.duration)) { el.textContent = ''; return; }
  const bytes = (exportBR/8)*audioEl.duration + (320000/8)*audioEl.duration; // video bitrate + ~320kbps audio, rough
  const mb = bytes/1024/1024;
  el.textContent = `~ESTIMATED SIZE: ${mb.toFixed(1)} MB (based on track length & bitrate)`;
}
document.getElementById('recBtn').addEventListener('click',()=>{
  isRecording?stopRecording():startRecording();
});

// ─── Snapshot — grab current canvas frame as a high-res PNG ───
document.getElementById('snapBtn')?.addEventListener('click',()=>{
  // Render one frame onto the export-resolution canvas if a fixed res is set,
  // otherwise just use the live canvas as-is
  const snapCanvas=exportRes?getExportCanvas():canvas;
  if(exportRes){ snapCanvas.getContext('2d').drawImage(canvas,0,0,snapCanvas.width,snapCanvas.height); }
  const name=(document.getElementById('track').textContent||'visualizer')
    .toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'') || 'visualizer';
  snapCanvas.toBlob(blob=>{
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.download=`${name}_${Date.now()}.png`;
    a.href=url;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(()=>URL.revokeObjectURL(url),2000);
    const st=document.getElementById('recStatus');
    if(st){ st.textContent='SNAPSHOT SAVED ✓'; setTimeout(()=>{st.textContent='';},3000); }
  },'image/png');
});

// ═════════════ THEME ENGINE ═════════════
// Themes are reusable visual starting points and do not themselves include media files.
// Presets store the selected theme, exact current settings, and references to locally persisted media assets.
let currentTheme = 'moon-blossom';
const THEMES = {
  'moon-blossom': {
    label:'Moon Blossom', ui:{p:'#ff6eae',s:'#ffd3e5',ink:'#090713'},
    state:{bg:'#070510', S:{c1:'#ffd9e8',c2:'#ff6eae',c3:'#9b6cff',glow:18,beatFlash:true,smartColor:false,gradDir:'vertical'}, FX:{vignette:.22,grain:.025}}
  },
  neon: {
    label:'Neon', ui:{p:'#00eaff',s:'#ff3bd4',ink:'#03060c'},
    state:{
      bg:'#02050b',
      S:{c1:'#00f5ff',c2:'#7b5cff',c3:'#ff2fcf',glow:30,beatFlash:true,smartColor:true,smartAmt:.72,gradDir:'horizontal',trails:true,trailAmt:.88,peakHold:true},
      FX:{on:true,brightness:1.04,contrast:1.12,saturation:1.18,hue:0,vignette:.16,grain:.012,scanlines:true},
      CAM:{on:true,target:'background',zoom:1.025,drift:10,speed:.11,rotation:.18,beatZoom:.018,shake:2}
    }
  },
  'minimal-dark': {
    label:'Minimal Dark', ui:{p:'#f0f1f4',s:'#8c929d',ink:'#07080a'},
    state:{
      bg:'#07080a',
      S:{c1:'#f7f7f8',c2:'#b6bac2',c3:'#5e636d',glow:2,beatFlash:false,smartColor:false,gradDir:'vertical',trails:false,peakHold:false,reflection:false},
      FX:{on:true,brightness:.96,contrast:1.06,saturation:.72,hue:0,vignette:.24,grain:0,scanlines:false},
      CAM:{on:false,target:'background',zoom:1,drift:0,speed:.05,rotation:0,beatZoom:0,shake:0}
    }
  },
  custom: {label:'Custom',ui:null,state:null}
};
function applyTheme(name, applyLook=true){
  if(!THEMES[name]) name='custom';
  currentTheme=name;
  document.body.dataset.theme=name;
  const th=THEMES[name];
  if(th.ui){
    document.documentElement.style.setProperty('--p',th.ui.p);
    document.documentElement.style.setProperty('--s',th.ui.s);
    document.documentElement.style.setProperty('--ink',th.ui.ink);
  }
  if(applyLook && th.state){
    T.bg=th.state.bg;
    Object.assign(S,th.state.S||{});
    Object.assign(FX,th.state.FX||{});
    Object.assign(CAM,th.state.CAM||{});
    Object.assign(imgS,th.state.imgS||{});
    // Use the existing state synchronizer so every visible control follows the theme.
    applyState({bg:T.bg,S:{...S},imgS:{...imgS},FX:{...FX},CAM:{...CAM},theme:name}, true);
  }
  resetVisualHistory();
  const sel=document.getElementById('themeSelect'); if(sel) sel.value=name;
}
function markThemeCustom(){
  if(window.__applyingTheme) return;
  currentTheme='custom';
  document.body.dataset.theme='custom';
  const sel=document.getElementById('themeSelect'); if(sel) sel.value='custom';
}
document.getElementById('themeSelect')?.addEventListener('change',e=>{
  window.__applyingTheme=true;
  try{ applyTheme(e.target.value,true); } finally { window.__applyingTheme=false; }
});

// ═════════════ PRESETS ═════════════
// Preset metadata is stored in localStorage; media blobs are persisted separately in IndexedDB.
// This keeps preset metadata lightweight while allowing a saved scene to restore its local media layers.
const PRESET_KEY = 'sara_viz_presets_v1';
const PRESET_MEDIA_DB = 'sara_viz_media_v1';
const PRESET_MEDIA_STORE = 'assets';

function openPresetMediaDB(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(PRESET_MEDIA_DB,1);
    req.onupgradeneeded=()=>{ if(!req.result.objectStoreNames.contains(PRESET_MEDIA_STORE)) req.result.createObjectStore(PRESET_MEDIA_STORE); };
    req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error);
  });
}
async function putPresetMedia(blob, name, type){
  const db=await openPresetMediaDB();
  const id=(crypto.randomUUID?crypto.randomUUID():('asset_'+Date.now()+'_'+Math.random().toString(36).slice(2)));
  await new Promise((resolve,reject)=>{const tx=db.transaction(PRESET_MEDIA_STORE,'readwrite');tx.objectStore(PRESET_MEDIA_STORE).put({blob,name,type},id);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
  db.close(); return id;
}
async function getPresetMedia(id){
  if(!id) return null;
  const db=await openPresetMediaDB();
  const value=await new Promise((resolve,reject)=>{const r=db.transaction(PRESET_MEDIA_STORE,'readonly').objectStore(PRESET_MEDIA_STORE).get(id);r.onsuccess=()=>resolve(r.result||null);r.onerror=()=>reject(r.error);});
  db.close(); return value;
}
async function deletePresetMedia(ids=[]){
  if(!ids.length) return;
  const db=await openPresetMediaDB();
  await new Promise((resolve,reject)=>{const tx=db.transaction(PRESET_MEDIA_STORE,'readwrite');const st=tx.objectStore(PRESET_MEDIA_STORE);ids.forEach(id=>id&&st.delete(id));tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
  db.close();
}

function loadPresetList() {
  try { return JSON.parse(localStorage.getItem(PRESET_KEY) || '{}'); }
  catch (e) { return {}; }
}
function savePresetList(presets) {
  localStorage.setItem(PRESET_KEY, JSON.stringify(presets));
}
function refreshPresetDropdown() {
  const sel = document.getElementById('presetSelect');
  if (!sel) return;
  const presets = loadPresetList();
  const current = sel.value;
  sel.innerHTML = '<option value="">— select preset —</option>';
  Object.keys(presets).sort().forEach(name => {
    const opt = document.createElement('option');
    opt.value = name; opt.textContent = name.toUpperCase();
    sel.appendChild(opt);
  });
  if (presets[current]) sel.value = current;
}

async function captureCurrentState() {
  const layers=[];
  for(const layer of imageLayers){
    let assetId=null;
    try{
      const src=layer.sourceFile;
      if(src) assetId=await putPresetMedia(src,src.name||layer.fileName||'media',src.type||'application/octet-stream');
    }catch(err){ console.warn('Could not store preset media:',err); }
    layers.push({assetId,fileName:layer.fileName||layer.sourceFile?.name||'media',fileType:layer.sourceFile?.type||'',type:layer.type,state:{...layer.state,reactor:{...(layer.state.reactor||{}),env:0}}});
  }
  return {
    theme: currentTheme,
    bg: T.bg,
    S: { ...S },
    imgS: { ...imgS },
    FX: { ...FX },
    CAM: { ...CAM },
    layers
  };
}

async function restorePresetLayers(savedLayers){
  if(!Array.isArray(savedLayers)) return;
  // A preset with media represents a complete scene, so replace current media layers.
  [...imageLayers].forEach(l=>removeLayer(l.id));
  for(const saved of savedLayers){
    if(!saved.assetId) continue;
    try{
      const asset=await getPresetMedia(saved.assetId);
      if(!asset?.blob) continue;
      const file=new File([asset.blob],asset.name||saved.fileName||'media',{type:asset.type||saved.fileType||asset.blob.type});
      const layer=createNewLayer(file,saved.state);
      if(layer) syncLayerControlUI(layer);
    }catch(err){ console.warn('Could not restore preset media:',err); }
  }
}

async function applyState(state, fromTheme=false) {
  if (!state) return;
  if (state.theme) {
    currentTheme = THEMES[state.theme] ? state.theme : 'custom';
    document.body.dataset.theme = currentTheme;
    const th=THEMES[currentTheme];
    if(th?.ui){ document.documentElement.style.setProperty('--p',th.ui.p); document.documentElement.style.setProperty('--s',th.ui.s); document.documentElement.style.setProperty('--ink',th.ui.ink); }
    const themeSel=document.getElementById('themeSelect'); if(themeSel) themeSel.value=currentTheme;
  }
  // Background color
  if (state.bg) T.bg = state.bg;
  // S settings — push into S object then re-sync every slider/toggle's display value
  if (state.S) Object.assign(S, state.S);
  if (state.imgS) Object.assign(imgS, state.imgS);
  if (state.FX) Object.assign(FX, state.FX);
  if (state.CAM) Object.assign(CAM, state.CAM);
  updateAccentVars();

  // Re-sync UI controls to match restored values
  syncColors();
  document.querySelectorAll('[data-dir]').forEach(b => b.classList.toggle('on', b.dataset.dir === S.gradDir));
  document.querySelectorAll('[data-imgmode]').forEach(b => b.classList.toggle('on', b.dataset.imgmode === imgS.mode));
  document.querySelectorAll('[data-bardir]').forEach(b => b.classList.toggle('on', b.dataset.bardir === S.barDirection));
  document.querySelectorAll('[data-vizmode]').forEach(b => b.classList.toggle('on', b.dataset.vizmode === S.vizMode));
  if (typeof updateVizModeUI === 'function') updateVizModeUI();
  if (audioEl) { audioEl.playbackRate = S.speed; audioEl.loop = S.loop; }

  const syncSlider = (id, val, fmt) => {
    const el = document.getElementById(id), vEl = document.getElementById(id + 'V');
    if (el) el.value = val;
    if (vEl && fmt) vEl.textContent = fmt(val);
  };
  syncSlider('sSens',  S.sensitivity, v => v.toFixed(1) + '×');
  syncSlider('sSmooth',S.smoothing,   v => v.toFixed(2));
  syncSlider('sBars',  S.bars,        v => v);
  syncSlider('sGap',   S.barGap,      v => Math.round(v*100) + '%');
  syncSlider('sHeight',S.barHeight,   v => Math.round(v*100) + '%');
  syncSlider('sGlow',  S.glow,        v => v);
  syncSlider('sSmart', S.smartAmt,    v => Math.round(v*100)+'%');
  syncSlider('sSpeed', S.speed,       v => v.toFixed(2)+'×');
  syncSlider('sTrailAmt', S.trailAmt, v => Math.round(v*100)+'%');
  syncSlider('sCircleR',  S.circleRadius, v => Math.round(v*100)+'%');
  syncSlider('sCircleRot',S.circleRot,    v => v+'°/s');
  syncSlider('sImgOp', imgS.opacity,  v => Math.round(v*100) + '%');
  syncSlider('sImgBlur',imgS.blur,    v => v.toFixed(1) + 'px');
  syncSlider('sImgPulse',imgS.pulseAmt,v => Math.round(v*100) + '%');
  syncSlider('sImgTint', imgS.tintAmt,v => Math.round(v*100) + '%');
  syncSlider('sFXBr',  FX.brightness, v => (v>1?'+':'')+Math.round((v-1)*100)+'%');
  syncSlider('sFXCo',  FX.contrast,   v => (v>1?'+':'')+Math.round((v-1)*100)+'%');
  syncSlider('sFXSa',  FX.saturation, v => Math.round(v*100)+'%');
  syncSlider('sFXHu',  FX.hue,        v => v+'°');
  syncSlider('sFXVi',  FX.vignette,   v => Math.round(v*100)+'%');
  syncSlider('sFXGr',  FX.grain,      v => Math.round(v*100)+'%');

  syncSlider('sCamZoom', CAM.zoom, v => v.toFixed(2)+'×');
  syncSlider('sCamDrift', CAM.drift, v => Math.round(v)+'px');
  syncSlider('sCamSpeed', CAM.speed, v => v.toFixed(2)+'×');
  syncSlider('sCamRot', CAM.rotation, v => v.toFixed(2)+'°');
  syncSlider('sCamBeat', CAM.beatZoom, v => Math.round(v*100)+'%');
  syncSlider('sCamShake', CAM.shake, v => Math.round(v)+'px');
  const camTarget=document.getElementById('sCamTarget'); if(camTarget) camTarget.value=CAM.target||'background';

  const syncTog = (id, val) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle('on', val);
    el.style.background = val ? rgbaStr(S.c2, 0.45) : '';
  };
  syncTog('tRefl', S.reflection);
  syncTog('tFlash', S.beatFlash);
  syncTog('tSmart', S.smartColor);
  syncTog('tPeakHold', S.peakHold);
  syncTog('tTrails', S.trails);
  syncTog('tMirrorBars', S.mirrorBars);
  syncTog('tCircleMirror', S.circleMirror);
  syncTog('tCirclePulse', S.circlePulse);
  syncTog('tLoop', S.loop);
  syncTog('tImgPulse', imgS.pulse);
  syncTog('tImgTint', imgS.tint);
  syncTog('tFXOn', FX.on);
  syncTog('tFXSc', FX.scanlines);
  syncTog('tCamOn', CAM.on);
  const fxCt = document.getElementById('fxCtrls');
  if (fxCt) fxCt.style.display = FX.on ? '' : 'none';
  if (Array.isArray(state.layers)) await restorePresetLayers(state.layers);
}

document.getElementById('presetSaveBtn')?.addEventListener('click', async () => {
  const name = await modalPrompt('Enter a name for this preset:', '', 'SAVE PRESET');
  if (!name) return;
  const presets = loadPresetList();
  const oldAssetIds=(presets[name]?.layers||[]).map(l=>l.assetId).filter(Boolean);
  presets[name] = await captureCurrentState();
  savePresetList(presets);
  await deletePresetMedia(oldAssetIds);
  refreshPresetDropdown();
  document.getElementById('presetSelect').value = name;
});

document.getElementById('presetSelect')?.addEventListener('change', async e => {
  const name = e.target.value;
  if (!name) return;
  const presets = loadPresetList();
  if (presets[name]) await applyState(presets[name]);
});

document.getElementById('presetRenameBtn')?.addEventListener('click', async () => {
  const sel = document.getElementById('presetSelect');
  const oldName = sel.value;
  if (!oldName) return;
  const newName = await modalPrompt('Enter a new name for this preset:', oldName, 'RENAME PRESET');
  if (!newName || newName === oldName) return;
  const presets = loadPresetList();
  if (presets[newName]) {
    const ok = await modalConfirm(`"${newName}" already exists and will be overwritten. Continue?`, 'RENAME PRESET');
    if (!ok) return;
  }
  presets[newName] = presets[oldName];
  delete presets[oldName];
  savePresetList(presets);
  refreshPresetDropdown();
  document.getElementById('presetSelect').value = newName;
});

document.getElementById('presetDelBtn')?.addEventListener('click', async () => {
  const sel = document.getElementById('presetSelect');
  const name = sel.value;
  if (!name) return;
  const ok = await modalConfirm(`Delete preset "${name}"? This can't be undone.`, 'DELETE PRESET');
  if (!ok) return;
  const presets = loadPresetList();
  const assetIds=(presets[name]?.layers||[]).map(l=>l.assetId).filter(Boolean);
  delete presets[name];
  savePresetList(presets);
  await deletePresetMedia(assetIds);
  refreshPresetDropdown();
});

document.getElementById('presetExportBtn')?.addEventListener('click', () => {
  const presets = loadPresetList();
  if (!Object.keys(presets).length) { modalAlert('No presets saved yet.', 'EXPORT PRESETS'); return; }
  const blob = new Blob([JSON.stringify(presets, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.download = 'visualizer_presets.json';
  a.href = url;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
});

document.getElementById('presetImportBtn')?.addEventListener('click', () => {
  document.getElementById('presetImportFi').click();
});

document.getElementById('presetImportFi')?.addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const incoming = JSON.parse(await f.text());
    if (typeof incoming !== 'object' || !incoming) throw new Error('bad format');
    const presets = loadPresetList();
    const names = Object.keys(incoming);
    const dupes = names.filter(n => presets[n]);
    if (dupes.length) {
      const ok = await modalConfirm(`${dupes.length} preset(s) already exist and will be overwritten. Continue?`, 'IMPORT PRESETS');
      if (!ok) return;
    }
    Object.assign(presets, incoming);
    savePresetList(presets);
    refreshPresetDropdown();
    modalAlert(`Imported ${names.length} preset(s).`, 'IMPORT PRESETS');
  } catch (err) {
    modalAlert("Could not read that file — make sure it's a presets JSON exported from this app.", 'IMPORT ERROR');
  }
});

refreshPresetDropdown();
// Start with the editor's signature theme without overwriting user settings loaded later.
applyTheme(currentTheme, false);

// ─── Reset to defaults (captured once, before any user changes) ───
const DEFAULTS = { bg: T.bg, S: { ...S }, imgS: { ...imgS }, FX: { ...FX }, CAM: { ...CAM } };
document.getElementById('resetDefaultsBtn')?.addEventListener('click', async () => {
  const ok = await modalConfirm("Reset all appearance settings to their defaults? Presets, layers, and the background image aren't affected.", 'RESET TO DEFAULTS');
  if (!ok) return;
  applyState(DEFAULTS);
});

// ═════════════ VIDEO FX ═════════════
function applyFX() {
  if (!FX.on) return;

  // Color grade — draw canvas onto itself with CSS filters applied
  const needsGrade = FX.brightness!==1||FX.contrast!==1||FX.saturation!==1||FX.hue!==0;
  if (needsGrade) {
    ctx.save();
    ctx.filter=`brightness(${FX.brightness}) contrast(${FX.contrast}) saturate(${FX.saturation}) hue-rotate(${FX.hue}deg)`;
    ctx.drawImage(canvas,0,0);
    ctx.restore();
  }

  // Vignette
  if (FX.vignette>0) {
    const vg=ctx.createRadialGradient(W/2,H/2,Math.min(W,H)*0.25,W/2,H/2,Math.max(W,H)*0.78);
    vg.addColorStop(0,'transparent');
    vg.addColorStop(1,`rgba(0,0,0,${FX.vignette})`);
    ctx.fillStyle=vg; ctx.fillRect(0,0,W,H);
  }

  // Scanlines
  if (FX.scanlines) {
    ctx.fillStyle='rgba(0,0,0,0.12)';
    for(let y=0;y<H;y+=3) ctx.fillRect(0,y,W,1);
  }

  // Grain
  if (FX.grain>0) {
    const n=Math.floor(W*H*FX.grain*0.002)|0;
    ctx.save();
    for(let i=0;i<n;i++){
      const v=(Math.random()*255)|0;
      ctx.fillStyle=`rgba(${v},${v},${v},${0.2+Math.random()*0.35})`;
      ctx.fillRect(Math.random()*W|0,Math.random()*H|0,1,1);
    }
    ctx.restore();
  }
}


// ─── FX bindings ───
(()=>{
  const fxBtn=document.getElementById('tFXOn');
  const fxCt =document.getElementById('fxCtrls');
  if(fxBtn){
    fxBtn.addEventListener('click',()=>{
      FX.on=!FX.on;
      fxBtn.classList.toggle('on',FX.on);
      fxBtn.style.background=FX.on?rgbaStr(S.c2,0.45):'';
      if(fxCt) fxCt.style.display=FX.on?'':'none';
    });
  }
  function slFX(id,key,fmt){
    const el=document.getElementById(id),vEl=document.getElementById(id+'V');
    if(!el)return;
    el.addEventListener('input',()=>{FX[key]=parseFloat(el.value);if(vEl&&fmt)vEl.textContent=fmt(FX[key]);});
  }
  slFX('sFXBr','brightness',v=>(v>1?'+':'')+Math.round((v-1)*100)+'%');
  slFX('sFXCo','contrast',  v=>(v>1?'+':'')+Math.round((v-1)*100)+'%');
  slFX('sFXSa','saturation',v=>Math.round(v*100)+'%');
  slFX('sFXHu','hue',       v=>v+'°');
  slFX('sFXVi','vignette',  v=>Math.round(v*100)+'%');
  slFX('sFXGr','grain',     v=>Math.round(v*100)+'%');
  const tSc=document.getElementById('tFXSc');
  if(tSc) tSc.addEventListener('click',()=>{
    FX.scanlines=!FX.scanlines;
    tSc.classList.toggle('on',FX.scanlines);
    tSc.style.background=FX.scanlines?rgbaStr(S.c2,0.45):'';
  });
})();

// ═════════════ CAMERA MOTION ═════════════
(function initCameraControls(){
  const tog=document.getElementById('tCamOn');
  const target=document.getElementById('sCamTarget');
  if(target){ target.value=CAM.target||'background'; target.addEventListener('change',()=>{CAM.target=target.value;}); }
  if(tog) tog.addEventListener('click',()=>{ CAM.on=!CAM.on; tog.classList.toggle('on',CAM.on); tog.style.background=CAM.on?rgbaStr(S.c2,0.45):''; });
  function camSl(id,key,fmt){
    const el=document.getElementById(id), v=document.getElementById(id+'V');
    if(!el)return;
    el.addEventListener('input',()=>{ CAM[key]=parseFloat(el.value); if(v)v.textContent=fmt(CAM[key]); });
  }
  camSl('sCamZoom','zoom',v=>v.toFixed(2)+'×');
  camSl('sCamDrift','drift',v=>Math.round(v)+'px');
  camSl('sCamSpeed','speed',v=>v.toFixed(2)+'×');
  camSl('sCamRot','rotation',v=>v.toFixed(2)+'°');
  camSl('sCamBeat','beatZoom',v=>Math.round(v*100)+'%');
  camSl('sCamShake','shake',v=>Math.round(v)+'px');
})();

function beginCameraTransform(){
  if(!CAM.on) return false;
  const t=(audioEl && Number.isFinite(audioEl.currentTime)) ? audioEl.currentTime : performance.now()/1000;
  const phase=t*CAM.speed*Math.PI*2;
  const beat=AUDIO.beatPulse||0;
  const sx=Math.sin(phase*1.37)*CAM.drift + Math.sin(phase*13.1)*CAM.shake*beat;
  const sy=Math.cos(phase*0.91)*CAM.drift*0.62 + Math.cos(phase*11.7)*CAM.shake*beat;
  const zoom=Math.max(1, CAM.zoom + beat*CAM.beatZoom);
  const rot=Math.sin(phase*0.73)*CAM.rotation*Math.PI/180;
  ctx.save();
  ctx.translate(W/2+sx*_renderScaleX,H/2+sy*_renderScaleY);
  ctx.rotate(rot);
  ctx.scale(zoom,zoom);
  ctx.translate(-W/2,-H/2);
  return true;
}
function endCameraTransform(active){ if(active)ctx.restore(); }

// ═════════════ RENDER LOOP ═════════════
function renderScene(active, bars, bass){
  if(_forceVisualClear){
    // A hard clear is required after gain/theme/seek/trail changes so a huge
    // transient cannot remain embedded in the trail buffer.
    ctx.save();
    ctx.setTransform(1,0,0,1,0,0);
    ctx.globalAlpha=1;
    ctx.globalCompositeOperation='source-over';
    ctx.fillStyle=T.bg;
    ctx.fillRect(0,0,W,H);
    ctx.restore();
    _forceVisualClear=false;
  } else if(S.trails){
    // Clamp the fade floor so old frames always decay instead of effectively
    // becoming permanent when Trail Amount is set extremely high.
    ctx.fillStyle=rgbaStr(T.bg, Math.max(0.045,1-S.trailAmt));
    ctx.fillRect(0,0,W,H);
  } else { ctx.fillStyle=T.bg; ctx.fillRect(0,0,W,H); }

  const target=CAM.target||'background';
  const camBackground=CAM.on && target==='background';
  const camMedia=CAM.on && target==='media';
  const camAll=CAM.on && target==='all';

  // BACKGROUND target deliberately moves only the true background plane:
  // background artwork + portrait-video blur copies. The sharp/main media stays locked.
  let cam=camBackground||camAll ? beginCameraTransform() : false;
  if(bgImage) drawBgImage(active?bass:0);
  if(active && camBackground) drawPortraitBackgroundLayers(bass,'behind');
  const bl=ctx.createRadialGradient(W/2,H/2,0,W/2,H/2,Math.max(W,H)*0.52);
  bl.addColorStop(0,rgbaStr(S.c2,0.07));bl.addColorStop(1,'transparent');
  ctx.fillStyle=bl;ctx.fillRect(0,0,W,H);
  if(cam) endCameraTransform(cam);
  // Hard-reset the canvas transform before drawing sharp media.  BACKGROUND
  // camera motion must never leak into the main portrait/video pass, even if
  // a nested background draw changes canvas state.  Each render target uses
  // canvas pixel coordinates directly, so identity is the correct base here.
  if(camBackground) ctx.setTransform(1,0,0,1,0,0);

  if(active){
    if(camMedia){
      cam=beginCameraTransform();
      drawLayersOnCanvas(bass,'behind',false,true);
      endCameraTransform(cam);
      if(S.vizMode==='circle') drawCircular(bars,bass); else drawSpectrum(bars);
      cam=beginCameraTransform();
      drawLayersOnCanvas(bass,'front',true,true);
      endCameraTransform(cam);
    }else if(camAll){
      cam=beginCameraTransform();
      // Portrait backgrounds were not drawn separately in ALL mode.
      drawLayersOnCanvas(bass,'behind',false,true);
      if(S.vizMode==='circle') drawCircular(bars,bass); else drawSpectrum(bars);
      drawLayersOnCanvas(bass,'front',true,true);
      endCameraTransform(cam);
    }else{
      // Background camera mode: blur/background plane has already moved; sharp media and bars stay stable.
      drawLayersOnCanvas(bass,'behind',false,!camBackground);
      if(S.vizMode==='circle') drawCircular(bars,bass); else drawSpectrum(bars);
      drawLayersOnCanvas(bass,'front',true,!camBackground);
    }
  } else drawIdle();

  // Flash and post FX stay screen-space so the camera never exposes their edges.
  if(S.beatFlash&&flashAmt>0.01){
    ctx.fillStyle=rgbaStr(S.c1,flashAmt*0.13);ctx.fillRect(0,0,W,H);
    flashAmt=Math.max(0,flashAmt-0.07);
  }
  applyFX();
}
function render(ts=performance.now()){
  requestAnimationFrame(render);
  _frameDt = _lastFrameTs ? Math.min(0.1, Math.max(0, (ts - _lastFrameTs) / 1000)) : 1 / 60;
  _lastFrameTs = ts;
  const active=!!(audioEl&&!audioEl.paused&&audioEl.src);
  let bars=null, bass=0;

  if(active){
    analyser.getByteFrequencyData(freqData);
    bars=logBars(freqData,S.bars);
    bass=getBass(freqData);
    if(S.beatFlash&&bass>0.72&&bass>prevBass+0.08)flashAmt=bass;

    // Audio-reactive values are always maintained; smart color and layer reactors
    // can consume the same analysis without doing duplicate FFT work.
    AUDIO.bass   = bass;
    AUDIO.mids   = getMids(freqData);
    AUDIO.treble = getTreble(freqData);
    AUDIO.loud   = getLoudness(freqData);
    const k = 1 - Math.exp(-_frameDt * 10);
    AUDIO.bassSm   += (AUDIO.bass   - AUDIO.bassSm)   * k;
    AUDIO.midsSm   += (AUDIO.mids   - AUDIO.midsSm)   * k;
    AUDIO.trebleSm += (AUDIO.treble - AUDIO.trebleSm) * k;
    AUDIO.loudSm   += (AUDIO.loud   - AUDIO.loudSm)   * k;
    if (bass > 0.7 && bass > prevBass + 0.06) AUDIO.beatPulse = 1;
    else AUDIO.beatPulse = Math.max(0, AUDIO.beatPulse - _frameDt * 3.5);
  }

  // During fixed-resolution recording, render the scene directly at the target
  // dimensions. The live canvas becomes only a preview of that native frame.
  if(isRecording && exportRes){
    const prev=beginExportRender();
    renderScene(active,bars,bass);
    endExportRender(prev);
    presentExportOnLiveCanvas();
  } else {
    renderScene(active,bars,bass);
  }

  if(active) prevBass=bass;
}
render();

// ═════════════ MEDIA LAYERS (IMAGE + VIDEO) ═════════════
// Media layers render directly on canvas (so recordings capture them).
// Controls are built by cloning a <template> — no innerHTML string building.
const layerAddBtn = document.getElementById('layerAddBtn');
const layerFi = document.getElementById('layerFi');
const layerList = document.getElementById('layerList');
const layerTemplate = document.getElementById('layerCtrlTemplate');

let imageLayers = [];
let layerCounter = 0;

if (layerAddBtn && layerFi) {
  layerAddBtn.addEventListener('click', () => layerFi.click());
  layerFi.addEventListener('change', e => {
    Array.from(e.target.files).forEach(f => createNewLayer(f));
    layerFi.value = '';
  });
}

const _blendMap = { normal:'source-over', screen:'screen', overlay:'overlay', 'color-dodge':'color-dodge' };

let selectedLayer = null;
function selectLayer(layer){
  selectedLayer = layer;
  imageLayers.forEach(l => l.el.classList.toggle('selected', l === layer));
}
function deselectLayer(){
  selectedLayer = null;
  imageLayers.forEach(l => l.el.classList.remove('selected'));
}

function reactorValue(state){
  const r=state.reactor;
  if(!r || r.source==='off') return 0;
  let raw=0;
  if(r.source==='bass') raw=AUDIO.bassSm;
  else if(r.source==='mids') raw=AUDIO.midsSm;
  else if(r.source==='treble') raw=AUDIO.trebleSm;
  else if(r.source==='loud') raw=AUDIO.loudSm;
  else if(r.source==='beat') raw=AUDIO.beatPulse;
  const threshold=Math.min(0.95,Math.max(0,r.threshold||0));
  const target=Math.max(0,Math.min(1,(raw-threshold)/(1-threshold)));
  const tau=target>(r.env||0) ? Math.max(0.005,r.attack||0.06) : Math.max(0.005,r.release||0.2);
  const a=1-Math.exp(-_frameDt/tau);
  r.env=(r.env||0)+(target-(r.env||0))*a;
  return r.env;
}

function mediaDims(layer){
  if(layer.type==='video'){
    const v=layer.media;
    return (v.videoWidth && v.videoHeight) ? [v.videoWidth,v.videoHeight] : [0,0];
  }
  const img=layer.media;
  return (img.complete && img.naturalWidth) ? [img.naturalWidth,img.naturalHeight] : [0,0];
}

function layerDrawSize(layer,mw,mh,reactScale=1){
  const st=layer.state;
  const mode=(layer.type==='video' ? (st.videoSizeMode||'free') : 'free');
  let w,h;
  if(mode==='fit'){
    const k=Math.min(W/mw,H/mh); w=mw*k; h=mh*k;
  }else if(mode==='fill'){
    const k=Math.max(W/mw,H/mh); w=mw*k; h=mh*k;
  }else if(mode==='height'){
    h=H; w=h*(mw/mh);
  }else if(mode==='stretch'){
    // Lock the source to the canvas height, then widen it independently.
    // This intentionally changes aspect ratio without increasing/cropping height.
    h=H; w=h*(mw/mh)*Math.max(1,Math.min(3,st.videoWidthStretch||1));
  }else if(mode==='width'){
    w=W; h=w*(mh/mw);
  }else{
    w=st.width*_renderScaleX; h=(mh/mw)*w;
  }
  return [w*reactScale,h*reactScale];
}

function drawVideoPortraitBackground(layer,op,mix){
  const st=layer.state;
  if(layer.type!=='video' || !st.videoBlurBg) return;
  const [mw,mh]=mediaDims(layer); if(!mw||!mh)return;
  const k=Math.max(W/mw,H/mh)*1.08;
  const bw=mw*k,bh=mh*k;
  const blur=Math.max(0,(st.videoBgBlur||0)*Math.max(_renderScaleX,_renderScaleY));
  const dim=Math.max(0,Math.min(0.9,st.videoBgDim??0.45));
  ctx.save();
  ctx.globalCompositeOperation='source-over';
  ctx.filter=`blur(${blur}px) brightness(${Math.max(0.15,1-dim)}) saturate(0.85)`;
  const draw=(m,a)=>{ctx.globalAlpha=op*a;try{ctx.drawImage(m,W/2-bw/2,H/2-bh/2,bw,bh);}catch(_){}};
  // Keep the outgoing frame opaque and dissolve the incoming frame over it.
  // Drawing both copies at complementary alpha makes the lower copy visibly
  // translucent, which reads as a ghost/duplicate character during the seam.
  if(mix>0 && layer.altMedia){draw(layer.media,1);draw(layer.altMedia,mix);}else draw(layer.media,1);
  ctx.restore();
}

function videoLoopFrame(layer){
  const v=layer.media, st=layer.state;
  if(!v.duration || !Number.isFinite(v.duration)) return null;
  const speed=Math.max(0.25,Math.min(2,st.videoSpeed||1));
  const dur=v.duration;
  const start=Math.max(0,Math.min(dur-0.05,st.videoStart||0));
  const end=Math.max(start+0.05,Math.min(dur,Number.isFinite(st.videoEnd)?st.videoEnd:dur));
  const len=Math.max(0.05,end-start);
  const source=st.videoPreview ? ((performance.now()-st.videoPreviewT0)/1000)*speed : (audioEl?.currentTime||0)*speed+(st.videoOffset||0);
  if(st.videoLoop==='once') return {primary:Math.min(Math.max(start,start+source),end-0.02), secondary:null, mix:0, speed};
  const phase=((source%len)+len)%len;
  const primary=start+phase;
  if(st.videoLoop!=='crossfade') return {primary,secondary:null,mix:0,speed};
  const fade=Math.min(Math.max(0.05,st.videoFade||0.75),len*0.45);

  // Crossfade loops overlap consecutive copies by `fade` seconds.  After the
  // dissolve finishes, the incoming copy is already `fade` seconds into the
  // region; continuing from region start would visibly jump backwards.  Use
  // an overlap-adjusted cycle so the incoming copy becomes the next primary
  // at exactly the frame/time it reached during the dissolve.
  const stride=Math.max(0.05,len-fade);
  if(source < stride){
    // Preserve the very first pass from the selected region start.
    if(phase<stride) return {primary,secondary:null,mix:0,speed};
    const mix=Math.max(0,Math.min(1,(phase-stride)/fade));
    return {primary,secondary:start+(phase-stride),mix,speed};
  }
  const q=((source-stride)%stride+stride)%stride;
  const steadyPhase=fade+q;
  const steadyPrimary=start+steadyPhase;
  if(steadyPhase<stride) return {primary:steadyPrimary,secondary:null,mix:0,speed};
  const mix=Math.max(0,Math.min(1,(steadyPhase-stride)/fade));
  return {primary:steadyPrimary,secondary:start+(steadyPhase-stride),mix,speed};
}

function syncOneVideo(v,target,speed,playing,force=false){
  if(!v || target==null || !Number.isFinite(target)) return;
  v.playbackRate=speed;
  const now=performance.now();
  const drift=Math.abs((v.currentTime||0)-target);

  // Do not seek a decoder again while Chromium is still resolving the previous
  // seek. Under a heavy 4K export the old 180 ms correction could fire every
  // animation frame, continually flushing the decoder. The result was exactly
  // what a finished export showed: one frozen video frame, then an occasional
  // jump to another frame. During recording, let normal video playback advance
  // decoded frames and only make a guarded correction when drift is substantial.
  const threshold=isRecording ? 0.55 : 0.18;
  const cooldown=isRecording ? 850 : 120;
  const maySeek=!v._hzSeekPending && (force || (drift>threshold && now-(v._hzLastSeek||0)>cooldown));
  if(maySeek){
    v._hzSeekPending=true;
    v._hzLastSeek=now;
    const clear=()=>{v._hzSeekPending=false;};
    v.addEventListener('seeked',clear,{once:true});
    try{
      if(typeof v.fastSeek==='function' && !force) v.fastSeek(target);
      else v.currentTime=target;
    }catch(_){
      v.removeEventListener('seeked',clear);
      v._hzSeekPending=false;
    }
    // Safety valve for browsers that fail to dispatch seeked after a cancelled seek.
    setTimeout(()=>{v._hzSeekPending=false;},1200);
  }
  if(playing){ if(v.paused)v.play().catch(()=>{}); }
  else if(!v.paused)v.pause();
}

function waitForVideoFrame(v,target,timeout=1800){
  if(!v || !Number.isFinite(target)) return Promise.resolve();
  return new Promise(resolve=>{
    let done=false, timer=0;
    const finish=()=>{if(done)return;done=true;clearTimeout(timer);v.removeEventListener('seeked',onSeek);resolve();};
    const onSeek=()=>{
      // requestVideoFrameCallback confirms a decoded/presentable frame rather
      // than merely a changed currentTime. Fall back to a short RAF on browsers
      // without it.
      if(typeof v.requestVideoFrameCallback==='function') v.requestVideoFrameCallback(()=>finish());
      else requestAnimationFrame(()=>finish());
    };
    timer=setTimeout(finish,timeout);
    v.pause();
    v._hzSeekPending=true; v._hzLastSeek=performance.now();
    v.addEventListener('seeked',onSeek,{once:true});
    try{v.currentTime=Math.max(0,target);}catch(_){finish();}
    if(Math.abs((v.currentTime||0)-target)<0.015 && v.readyState>=2) onSeek();
  }).finally(()=>{v._hzSeekPending=false;});
}

async function warmVideoDecoder(v,target,frames=4,timeout=1800){
  if(!v || !Number.isFinite(target)) return;
  // Warm Chromium's decoder before recording.  A decoded frame at the seek
  // target is not always enough: the first later loop can still pay decoder
  // startup cost.  Briefly advance several presented frames while the element
  // is invisible, then return to the exact requested starting frame.
  await waitForVideoFrame(v,target,timeout);
  const oldMuted=v.muted, oldRate=v.playbackRate;
  v.muted=true;
  v.playbackRate=1;
  try{
    await v.play();
    if(typeof v.requestVideoFrameCallback==='function'){
      await new Promise(resolve=>{
        let seen=0, done=false;
        const timer=setTimeout(()=>{if(!done){done=true;resolve();}},timeout);
        const tick=()=>v.requestVideoFrameCallback(()=>{
          if(done)return;
          if(++seen>=frames){done=true;clearTimeout(timer);resolve();}
          else tick();
        });
        tick();
      });
    }else{
      await new Promise(resolve=>setTimeout(resolve,180));
    }
  }catch(_){}
  try{v.pause();}catch(_){}
  v.muted=oldMuted;
  v.playbackRate=oldRate;
  await waitForVideoFrame(v,target,timeout);
}

async function prepareVideoLayersForExport(){
  const jobs=[];
  imageLayers.forEach(layer=>{
    if(layer.type!=='video') return;
    layer._hzAltReady=false;
    layer._hzAltPreparing=false;
    layer._wasCrossfading=false;
    const frame=videoLoopFrame(layer); if(!frame)return;
    jobs.push(warmVideoDecoder(layer.media,frame.primary));
    if(layer.altMedia){
      // Prime the spare at the loop start even though it is not visible at
      // frame zero. This prevents loops 2–3 from becoming its decoder warm-up.
      const dur=layer.media.duration||0;
      const start=Math.max(0,Math.min(Math.max(0,dur-0.05),layer.state.videoStart||0));
      jobs.push(warmVideoDecoder(layer.altMedia,frame.secondary!=null?frame.secondary:start));
    }
  });
  if(jobs.length){
    const status=document.getElementById('recStatus');
    if(status) status.textContent='⚡ WARMING VIDEO DECODERS...';
    await Promise.all(jobs);
  }
}

function syncVideoLayers(force=false){
  if(!imageLayers.length) return;
  const masterPlaying=!!audioEl && !audioEl.paused && !audioEl.ended;
  imageLayers.forEach(layer=>{
    if(layer.type!=='video') return;
    const frame=videoLoopFrame(layer);
    if(!frame) return;
    const st=layer.state;

    // Crossfade handoff: the incoming decoder is already showing the frame we
    // need after the dissolve. Make that decoder the new primary instead of
    // seeking the currently visible video back into the loop region. This
    // avoids Chromium briefly presenting an old/static frame at the seam.
    const inFade=frame.secondary!=null && frame.mix>0;
    if(!force && layer._wasCrossfading && !inFade && layer.altMedia){
      const oldPrimary=layer.media;
      layer.media=layer.altMedia;
      layer.altMedia=oldPrimary;
      // The new primary is already decoded and running. The old primary is now
      // the invisible spare and must be prepared afresh for the next wrap.
      layer._hzAltReady=false;
      layer._hzAltPreparing=false;
      try{ layer.altMedia.pause(); }catch(_){}
    }
    layer._wasCrossfading=inFade;

    const onceDone=st.videoLoop==='once' && frame.primary >= Math.min(layer.media.duration,st.videoEnd||layer.media.duration)-0.05;
    syncOneVideo(layer.media,frame.primary,frame.speed,(masterPlaying||st.videoPreview)&&!onceDone,force);
    if(layer.altMedia){
      if(frame.secondary!=null){
        // The spare decoder is only allowed to become visible after it has
        // actually landed on the incoming loop frame.  In export mode this is
        // especially important after the first wrap: seeking + immediately
        // playing the spare decoder can leave Chromium decoding only an
        // occasional frame for the rest of the song.
        if(!layer._hzAltReady && !layer._hzAltPreparing){
          layer._hzAltPreparing=true;
          waitForVideoFrame(layer.altMedia,frame.secondary,2200).then(()=>{
            layer._hzAltReady=true;
            layer._hzAltPreparing=false;
            if((masterPlaying||st.videoPreview) && layer.altMedia.paused) layer.altMedia.play().catch(()=>{});
          });
        }else if(layer._hzAltReady){
          syncOneVideo(layer.altMedia,frame.secondary,frame.speed,masterPlaying||st.videoPreview,false);
        }
      }else{
        // Recycle the outgoing decoder only while it is completely invisible.
        // Prime it at the loop start and leave it paused.  The next crossfade
        // can then start from an already-decoded frame instead of flushing the
        // decoder at the seam.
        if(!layer.altMedia.paused) layer.altMedia.pause();
        if(st.videoLoop==='crossfade' && !layer._hzAltReady && !layer._hzAltPreparing){
          const dur=layer.media.duration||0;
          const start=Math.max(0,Math.min(Math.max(0,dur-0.05),st.videoStart||0));
          layer._hzAltPreparing=true;
          waitForVideoFrame(layer.altMedia,start,2200).then(()=>{
            layer._hzAltReady=true;
            layer._hzAltPreparing=false;
          });
        }
      }
    }

    // Never reveal the incoming copy until its requested frame is decoded.
    // Keep the outgoing copy opaque for a couple of frames if decoding lags.
    let safeMix=frame.mix;
    if(frame.secondary!=null && layer.altMedia){
      const ready=layer.altMedia.readyState>=2;
      const close=Math.abs((layer.altMedia.currentTime||0)-frame.secondary)<0.14;
      if(!ready || !close) safeMix=0;
    }
    layer._videoMix=safeMix;
  });
}

function drawPortraitBackgroundLayers(bass, depth='behind') {
  if(!imageLayers.length) return;
  syncVideoLayers(false);
  imageLayers.forEach(layer=>{
    if(layer.type!=='video') return;
    const layerDepth=layer.state.videoDepth||'behind';
    if(layerDepth!==depth || !layer.state.videoBlurBg) return;
    const rv=reactorValue(layer.state);
    const op=Math.max(0,Math.min(1,layer.state.opacity + rv*(layer.state.reactor?.opacity||0)/100));
    const mix=layer.altMedia ? Math.max(0,Math.min(1,layer._videoMix||0)) : 0;
    drawVideoPortraitBackground(layer,op,mix);
  });
}

function drawLayersOnCanvas(bass, depth='front', drawSelection=true, drawPortraitBg=true) {
  if (!imageLayers.length) return;
  syncVideoLayers(false);
  const legacyPulse = (imgS.pulse && bass > 0.5) ? 1 + bass * 0.06 : 1;
  imageLayers.forEach(layer => {
    const layerDepth = layer.type==='video' ? (layer.state.videoDepth||'behind') : 'front';
    if(layerDepth !== depth) return;
    const { media, state } = layer;
    const [mw,mh]=mediaDims(layer);
    if(!mw || !mh) return;
    const rv=reactorValue(state);
    const scale=Math.max(0.05, legacyPulse * (1 + rv*(state.reactor?.scale||0)/100));
    const [w,h]=layerDrawSize(layer,mw,mh,scale);
    const yOff=rv*(state.reactor?.y||0)*_renderScaleY;
    const rot=state.rotation + rv*(state.reactor?.rotation||0);
    const op=Math.max(0,Math.min(1,state.opacity + rv*(state.reactor?.opacity||0)/100));
    const mix=(layer.type==='video' && layer.altMedia) ? Math.max(0,Math.min(1,layer._videoMix||0)) : 0;
    if(drawPortraitBg) drawVideoPortraitBackground(layer,op,mix);
    ctx.save();
    ctx.globalAlpha = op;
    ctx.globalCompositeOperation = _blendMap[state.blendMode] || 'source-over';
    ctx.translate(state.x * _renderScaleX, state.y * _renderScaleY + yOff);
    ctx.rotate(rot * Math.PI / 180);
    try{
      if(mix>0){
        // Clean dissolve: keep the outgoing video fully opaque and fade the
        // incoming copy over it. This prevents the canvas/background from
        // showing through as a second transparent-looking Dahlia.
        ctx.globalAlpha=op;
        ctx.drawImage(media,-w/2,-h/2,w,h);
        ctx.globalAlpha=op*mix;
        ctx.drawImage(layer.altMedia,-w/2,-h/2,w,h);
      }else ctx.drawImage(media,-w/2,-h/2,w,h);
    }catch(_){}
    ctx.restore();
  });
  if (drawSelection && !isRecording && !isAutoExporting && selectedLayer) {
    const selectedDepth=selectedLayer.type==='video' ? (selectedLayer.state.videoDepth||'behind') : 'front';
    if(selectedDepth!==depth) return;
    const [mw,mh]=mediaDims(selectedLayer);
    if(!mw || !mh) return;
    const { state } = selectedLayer;
    const rv=state.reactor?.env||0;
    const scale=Math.max(0.05,legacyPulse*(1+rv*(state.reactor?.scale||0)/100));
    const [w,h]=layerDrawSize(selectedLayer,mw,mh,scale);
    const yOff=rv*(state.reactor?.y||0)*_renderScaleY;
    const rot=state.rotation+rv*(state.reactor?.rotation||0);
    ctx.save();
    ctx.translate(state.x*_renderScaleX,state.y*_renderScaleY+yOff);
    ctx.rotate(rot*Math.PI/180);
    ctx.strokeStyle=S.c1; ctx.lineWidth=1.5; ctx.setLineDash([6,4]);
    ctx.strokeRect(-w/2,-h/2,w,h);
    ctx.restore();
  }
}
function _hitTest(layer, mx, my) {
  const { state } = layer;
  const [mw,mh]=mediaDims(layer);
  if(!mw || !mh) return false;
  const w = state.width, h = (mh / mw) * w;
  const dx = mx - state.x, dy = my - state.y;
  const ang = -state.rotation * Math.PI / 180;
  const lx = dx * Math.cos(ang) - dy * Math.sin(ang);
  const ly = dx * Math.sin(ang) + dy * Math.cos(ang);
  return Math.abs(lx) <= w/2 && Math.abs(ly) <= h/2;
}

// ── Canvas drag ──
let _dragTarget = null, _dragSX, _dragSY, _dragIX, _dragIY;

canvas.addEventListener('mousedown', e => {
  if (e.button !== 0) return;
  if (!imageLayers.length) { deselectLayer(); return; }
  let hit = null;
  for (let i = imageLayers.length - 1; i >= 0; i--) {
    if (_hitTest(imageLayers[i], e.clientX, e.clientY)) { hit = imageLayers[i]; break; }
  }
  if (hit) {
    selectLayer(hit);
    _dragTarget = hit;
    _dragSX = e.clientX; _dragSY = e.clientY;
    _dragIX = hit.state.x; _dragIY = hit.state.y;
    canvas.style.cursor = 'grabbing';
    e.preventDefault();
    hit.el.querySelectorAll('.layer-snap .dir-btn').forEach(b => b.classList.remove('on'));
  } else {
    deselectLayer();
  }
});
document.addEventListener('mousemove', e => {
  if (_dragTarget) {
    _dragTarget.state.x = _dragIX + (e.clientX - _dragSX);
    _dragTarget.state.y = _dragIY + (e.clientY - _dragSY);
  } else if (imageLayers.length) {
    canvas.style.cursor = imageLayers.some(l => _hitTest(l, e.clientX, e.clientY)) ? 'grab' : '';
  }
});
document.addEventListener('mouseup', () => {
  if (_dragTarget) { _dragTarget = null; canvas.style.cursor = ''; }
});

async function findVideoSeam(blobURL, duration, fade=0.75, onProgress=()=>{}){
  // Sample tiny frames and compare their visual fingerprints.  This is not AI:
  // it is a local pixel-distance search for two frames that should dissolve well.
  const probe=document.createElement('video');
  probe.src=blobURL; probe.muted=true; probe.playsInline=true; probe.preload='auto';
  await new Promise((resolve,reject)=>{
    if(probe.readyState>=1) return resolve();
    probe.addEventListener('loadedmetadata',resolve,{once:true});
    probe.addEventListener('error',()=>reject(new Error('Could not decode video')), {once:true});
  });
  const d=Math.min(duration||probe.duration,probe.duration);
  if(!Number.isFinite(d)||d<1) throw new Error('Video is too short to analyze');
  const c=document.createElement('canvas'); c.width=40; c.height=40;
  const g=c.getContext('2d',{willReadFrequently:true});
  const step=d<=12?0.20:d<=30?0.35:0.5;
  const times=[]; for(let t=0;t<=d-0.04;t+=step) times.push(t);
  if(times[times.length-1] < d-0.12) times.push(d-0.05);
  const frames=[];
  const seek=t=>new Promise((resolve,reject)=>{
    const done=()=>{cleanup();resolve();}, bad=()=>{cleanup();reject(new Error('Frame seek failed'));};
    const cleanup=()=>{probe.removeEventListener('seeked',done);probe.removeEventListener('error',bad);};
    probe.addEventListener('seeked',done,{once:true}); probe.addEventListener('error',bad,{once:true});
    try{probe.currentTime=Math.max(0,Math.min(probe.duration-0.01,t));}catch(e){cleanup();reject(e);}
  });
  for(let i=0;i<times.length;i++){
    await seek(times[i]);
    g.drawImage(probe,0,0,c.width,c.height);
    const px=g.getImageData(0,0,c.width,c.height).data;
    // 10x10 luminance + coarse color fingerprint; enough to match pose/composition.
    const fp=[];
    for(let y=2;y<40;y+=4) for(let x=2;x<40;x+=4){
      const k=(y*40+x)*4, r=px[k], gg=px[k+1], b=px[k+2];
      fp.push((r*0.299+gg*0.587+b*0.114)/255,(r-b)/255,(gg-b)/255);
    }
    frames.push(fp); if(i%5===0) onProgress(i/times.length);
  }
  probe.removeAttribute('src'); probe.load();
  // A visually perfect 2-second loop is not useful when the source is 10 seconds long.
  // Preserve at least ~65% of the clip (and enough room for the dissolve), then rank
  // candidates by appearance, motion continuity, and how much source footage survives.
  const minLen=Math.min(d-0.10,Math.max(fade*2.5,d*0.65));
  let best=null;
  const frameMSE=(a,b)=>{let v=0;for(let k=0;k<a.length;k++){const q=a[k]-b[k];v+=q*q;}return v/a.length;};
  const motionMSE=(i,j)=>{
    if(i+1>=frames.length||j+1>=frames.length) return 0.02;
    const a0=frames[i],a1=frames[i+1],b0=frames[j],b1=frames[j+1];
    let v=0;
    for(let k=0;k<a0.length;k++){
      const q=(a1[k]-a0[k])-(b1[k]-b0[k]); v+=q*q;
    }
    return v/a0.length;
  };
  for(let i=0;i<frames.length;i++) for(let j=i+1;j<frames.length;j++){
    const span=times[j]-times[i]; if(span<minLen) continue;
    const mse=frameMSE(frames[i],frames[j]);
    const motion=motionMSE(i,j);
    const kept=span/d;
    // Frame likeness remains the main signal, but short loops and opposing motion
    // now lose even when their still frames happen to match slightly better.
    const durationPenalty=(1-kept)*0.030;
    const motionPenalty=motion*0.35;
    const edgeBonus=(i<=1||j>=frames.length-2)?-0.0015:0;
    const score=mse+durationPenalty+motionPenalty+edgeBonus;
    if(!best||score<best.score) best={start:times[i],end:times[j],score,mse,motion,span,kept};
  }
  if(!best) throw new Error('No usable seam pair found');
  return best;
}

function createNewLayer(file, restoredState=null) {
  layerCounter++;
  const id = `layer_${layerCounter}`;
  const blobURL = URL.createObjectURL(file);

  const isVideo = file.type.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(file.name);
  const media = isVideo ? document.createElement('video') : new Image();
  let altMedia=null;
  if(isVideo){
    media.src=blobURL; media.muted=true; media.playsInline=true; media.preload='auto'; media.loop=false;
    altMedia=document.createElement('video');
    altMedia.src=blobURL; altMedia.muted=true; altMedia.playsInline=true; altMedia.preload='auto'; altMedia.loop=false;
    media.addEventListener('loadedmetadata',()=>{
      const max=Math.max(0.1,media.duration);
      const off=el?.querySelector('.layer-video-offset'); if(off)off.max=max.toFixed(2);
      const ss=el?.querySelector('.layer-video-start'); if(ss)ss.max=Math.max(0,max-0.05).toFixed(2);
      const es=el?.querySelector('.layer-video-end'); if(es){es.max=max.toFixed(2);es.value=max.toFixed(2);}
      const ev=el?.querySelector('.layer-video-end-v'); if(ev)ev.textContent=max.toFixed(2)+'s';
      if(!restoredState || !Number.isFinite(restoredState.videoEnd)) state.videoEnd=max;
      else { state.videoEnd=Math.min(max,Math.max(state.videoStart+0.05,restoredState.videoEnd)); if(es) es.value=state.videoEnd.toFixed(2); if(ev) ev.textContent=state.videoEnd.toFixed(2)+'s'; }
      syncLayerControlUI(imageLayers.find(l=>l.id===id));
      syncVideoLayers(true);
    });
  }else{ media.src=blobURL; }

  const state = { x: innerWidth>>1, y: innerHeight>>1, rotation:0, width:isVideo?360:180, opacity:0.9, blendMode:'normal',
    videoSizeMode:isVideo?'height':'free',videoDepth:isVideo?'behind':'front',videoWidthStretch:1,videoBlurBg:false,videoBgBlur:28,videoBgDim:0.45,
    videoLoop:'loop',videoSpeed:1,videoOffset:0,videoStart:0,videoEnd:Infinity,videoFade:0.75,videoPreview:false,videoPreviewT0:0,
    reactor:{source:'off',scale:8,y:0,rotation:0,opacity:0,threshold:0.2,attack:0.06,release:0.20,env:0} };
  if(restoredState){
    const rr={...state.reactor,...(restoredState.reactor||{}),env:0};
    Object.assign(state,restoredState); state.reactor=rr; state.videoPreview=false;
  }

  // Clone the template — no HTML string building
  const frag = layerTemplate.content.cloneNode(true);
  const el = frag.querySelector('.layer-ctrl');
  el.dataset.id = id;

  const shortName = file.name.length > 20 ? file.name.slice(0,17) + '…' : file.name;
  el.querySelector('.layer-name').textContent = shortName.toUpperCase();
  el.querySelector('.layer-name').textContent += isVideo ? '  [VIDEO]' : '  [IMAGE]';
  const videoControls=el.querySelector('.layer-video-controls');
  if(videoControls) videoControls.hidden=!isVideo;
  if(isVideo){
    const sizeSel=el.querySelector('.layer-video-size');
    const depthSel=el.querySelector('.layer-video-depth');
    const bgTog=el.querySelector('.layer-video-bg');
    const stretchRow=el.querySelector('.layer-video-stretch-settings');
    const stretchSl=el.querySelector('.layer-video-stretch'), stretchV=el.querySelector('.layer-video-stretch-v');
    const bgRows=[...el.querySelectorAll('.layer-video-bg-settings')];
    const bgBlur=el.querySelector('.layer-video-bg-blur'), bgBlurV=el.querySelector('.layer-video-bg-blur-v');
    const bgDim=el.querySelector('.layer-video-bg-dim'), bgDimV=el.querySelector('.layer-video-bg-dim-v');
    const syncStretchUI=()=>{ if(stretchRow) stretchRow.hidden=state.videoSizeMode!=='stretch'; };
    if(depthSel){ depthSel.value=state.videoDepth; depthSel.addEventListener('change',()=>{state.videoDepth=depthSel.value;}); }
    if(sizeSel){ sizeSel.value=state.videoSizeMode; sizeSel.addEventListener('change',()=>{state.videoSizeMode=sizeSel.value; if(state.videoSizeMode!=='free'){state.x=innerWidth/2;state.y=innerHeight/2;} syncStretchUI(); }); }
    stretchSl?.addEventListener('input',()=>{state.videoWidthStretch=+stretchSl.value;if(stretchV)stretchV.textContent=Math.round(state.videoWidthStretch*100)+'%';});
    syncStretchUI();
    bgTog?.addEventListener('click',()=>{state.videoBlurBg=!state.videoBlurBg;bgTog.classList.toggle('on',state.videoBlurBg);bgRows.forEach(r=>r.hidden=!state.videoBlurBg);});
    bgBlur?.addEventListener('input',()=>{state.videoBgBlur=+bgBlur.value;if(bgBlurV)bgBlurV.textContent=Math.round(state.videoBgBlur)+'px';});
    bgDim?.addEventListener('input',()=>{state.videoBgDim=+bgDim.value;if(bgDimV)bgDimV.textContent=Math.round(state.videoBgDim*100)+'%';});
    const loopSel=el.querySelector('.layer-video-loop');
    const speedSl=el.querySelector('.layer-video-speed'), speedV=el.querySelector('.layer-video-speed-v');
    const offSl=el.querySelector('.layer-video-offset'), offV=el.querySelector('.layer-video-offset-v');
    const startSl=el.querySelector('.layer-video-start'), startV=el.querySelector('.layer-video-start-v');
    const endSl=el.querySelector('.layer-video-end'), endV=el.querySelector('.layer-video-end-v');
    const fadeSl=el.querySelector('.layer-video-fade'), fadeV=el.querySelector('.layer-video-fade-v');
    loopSel?.addEventListener('change',()=>{state.videoLoop=loopSel.value;syncVideoLayers(true);});
    speedSl?.addEventListener('input',()=>{state.videoSpeed=+speedSl.value;media.playbackRate=state.videoSpeed;if(altMedia)altMedia.playbackRate=state.videoSpeed;if(speedV)speedV.textContent=state.videoSpeed.toFixed(2)+'×';syncVideoLayers(true);});
    offSl?.addEventListener('input',()=>{state.videoOffset=+offSl.value;if(offV)offV.textContent=state.videoOffset.toFixed(1)+'s';syncVideoLayers(true);});
    startSl?.addEventListener('input',()=>{state.videoStart=+startSl.value;if(state.videoStart>=state.videoEnd-0.05){state.videoEnd=state.videoStart+0.05;endSl.value=state.videoEnd;}if(startV)startV.textContent=state.videoStart.toFixed(2)+'s';if(endV)endV.textContent=state.videoEnd.toFixed(2)+'s';syncVideoLayers(true);});
    endSl?.addEventListener('input',()=>{state.videoEnd=Math.max(state.videoStart+0.05,+endSl.value);endSl.value=state.videoEnd;if(endV)endV.textContent=state.videoEnd.toFixed(2)+'s';syncVideoLayers(true);});
    fadeSl?.addEventListener('input',()=>{state.videoFade=+fadeSl.value;if(fadeV)fadeV.textContent=state.videoFade.toFixed(2)+'s';});
    const seamBtn=el.querySelector('.layer-find-seam');
    const previewBtn=el.querySelector('.layer-preview-seam');
    const seamStatus=el.querySelector('.layer-seam-status');
    seamBtn?.addEventListener('click',async()=>{
      if(!Number.isFinite(media.duration)||media.duration<1){if(seamStatus)seamStatus.textContent='VIDEO METADATA NOT READY';return;}
      seamBtn.disabled=true; state.videoPreview=false; if(previewBtn)previewBtn.classList.remove('on');
      if(seamStatus)seamStatus.textContent='ANALYZING FRAMES LOCALLY…';
      try{
        const hit=await findVideoSeam(blobURL,media.duration,state.videoFade,p=>{if(seamStatus)seamStatus.textContent=`ANALYZING… ${Math.round(p*100)}%`;});
        state.videoStart=hit.start; state.videoEnd=hit.end; state.videoLoop='crossfade';
        if(loopSel)loopSel.value='crossfade';
        if(startSl){startSl.value=hit.start.toFixed(2);} if(endSl){endSl.value=hit.end.toFixed(2);}
        if(startV)startV.textContent=hit.start.toFixed(2)+'s'; if(endV)endV.textContent=hit.end.toFixed(2)+'s';
        const quality=Math.max(0,Math.min(99,Math.round((1-Math.min(1,hit.mse*7))*100)));
        const kept=Math.round(hit.kept*100);
        if(seamStatus)seamStatus.textContent=`SUGGESTED ${hit.start.toFixed(2)}s → ${hit.end.toFixed(2)}s  •  MATCH ${quality}%  •  KEEPS ${kept}%`;
        syncVideoLayers(true);
      }catch(err){if(seamStatus)seamStatus.textContent='SEAM SEARCH FAILED: '+(err?.message||'UNKNOWN ERROR');}
      finally{seamBtn.disabled=false;}
    });
    previewBtn?.addEventListener('click',()=>{
      state.videoPreview=!state.videoPreview;
      previewBtn.classList.toggle('on',state.videoPreview);
      previewBtn.textContent=state.videoPreview?'STOP PREVIEW':'PREVIEW LOOP';
      if(state.videoPreview){
        state.videoPreviewT0=performance.now();
        if(seamStatus)seamStatus.textContent=`PREVIEWING ${state.videoStart.toFixed(2)}s → ${Number.isFinite(state.videoEnd)?state.videoEnd.toFixed(2):'END'}s`;
      }else if(seamStatus) seamStatus.textContent='FINDS VISUALLY SIMILAR START / END FRAMES';
      syncVideoLayers(true);
    });
  }

  // Remove button
  el.querySelector('.layer-remove').addEventListener('click', async () => {
    const ok = await modalConfirm("Remove this image layer? This can't be undone.", 'REMOVE LAYER');
    if (ok) removeLayer(id);
  });

  // Snap buttons — computed at click time so resize doesn't break them
  el.querySelectorAll('.layer-snap .dir-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      el.querySelectorAll('.layer-snap .dir-btn').forEach(b => b.classList.remove('on'));
      btn.classList.add('on');
      const sw = innerWidth, sh = innerHeight;
      const snaps = { tl:{x:150,y:80}, tr:{x:sw-150,y:80}, ctr:{x:sw>>1,y:sh>>1}, br:{x:sw-150,y:sh-130} };
      const s = snaps[btn.dataset.snap];
      state.x = s.x; state.y = s.y;
    });
  });

  // Width / opacity / rotation sliders
  const wSl = el.querySelector('.layer-width'), wV = el.querySelector('.layer-width-v');
  if(isVideo){ wSl.value=360; wV.textContent='360px'; }
  wSl.addEventListener('input', () => { state.width = +wSl.value; wV.textContent = wSl.value + 'px'; if(isVideo){state.videoSizeMode='free';const ss=el.querySelector('.layer-video-size');if(ss)ss.value='free';} });

  const oSl = el.querySelector('.layer-opacity'), oV = el.querySelector('.layer-opacity-v');
  oSl.addEventListener('input', () => { state.opacity = +oSl.value; oV.textContent = Math.round(oSl.value*100) + '%'; });

  const rSl = el.querySelector('.layer-rot'), rV = el.querySelector('.layer-rot-v');
  rSl.addEventListener('input', () => { state.rotation = +rSl.value; rV.textContent = rSl.value + '°'; });

  // Audio reactor controls
  const r=state.reactor;
  const src=el.querySelector('.layer-react-src');
  if(src) src.addEventListener('change',()=>{r.source=src.value;r.env=0;});
  function reactSl(cls,key,fmt){
    const sl=el.querySelector('.'+cls), out=el.querySelector('.'+cls+'-v');
    if(!sl)return;
    sl.addEventListener('input',()=>{r[key]=parseFloat(sl.value);if(out)out.textContent=fmt(r[key]);});
  }
  reactSl('layer-react-scale','scale',v=>(v>=0?'+':'')+Math.round(v)+'%');
  reactSl('layer-react-y','y',v=>(v>=0?'+':'')+Math.round(v)+'px');
  reactSl('layer-react-rot','rotation',v=>(v>=0?'+':'')+v.toFixed(1)+'°');
  reactSl('layer-react-op','opacity',v=>(v>=0?'+':'')+Math.round(v)+'%');
  reactSl('layer-react-thresh','threshold',v=>Math.round(v*100)+'%');
  reactSl('layer-react-attack','attack',v=>Math.round(v*1000)+'ms');
  reactSl('layer-react-release','release',v=>Math.round(v*1000)+'ms');

  // Blend mode buttons
  el.querySelectorAll('[data-blend]').forEach(btn => {
    btn.addEventListener('click', () => {
      el.querySelectorAll('[data-blend]').forEach(b => b.classList.remove('on'));
      btn.classList.add('on');
      state.blendMode = btn.dataset.blend;
    });
  });

  layerList.appendChild(frag);
  const layer={ id, type:isVideo?'video':'image', media, altMedia, blobURL, state, el, _videoMix:0, sourceFile:file, fileName:file.name };
  imageLayers.push(layer);
  syncLayerControlUI(layer);
  return layer;
}


function syncLayerControlUI(layer){
  if(!layer?.el) return;
  const el=layer.el, st=layer.state, isVideo=layer.type==='video';
  const setVal=(sel,val)=>{const n=el.querySelector(sel);if(n&&val!=null)n.value=val;};
  const setText=(sel,val)=>{const n=el.querySelector(sel);if(n)n.textContent=val;};
  setVal('.layer-width',st.width); setText('.layer-width-v',Math.round(st.width)+'px');
  setVal('.layer-opacity',st.opacity); setText('.layer-opacity-v',Math.round(st.opacity*100)+'%');
  setVal('.layer-rot',st.rotation); setText('.layer-rot-v',st.rotation+'°');
  el.querySelectorAll('[data-blend]').forEach(b=>b.classList.toggle('on',b.dataset.blend===st.blendMode));
  const r=st.reactor||{};
  setVal('.layer-react-src',r.source||'off');
  const vals=[['scale',v=>(v>=0?'+':'')+Math.round(v)+'%'],['y',v=>(v>=0?'+':'')+Math.round(v)+'px'],['rot',v=>(v>=0?'+':'')+Number(v).toFixed(1)+'°'],['op',v=>(v>=0?'+':'')+Math.round(v)+'%'],['thresh',v=>Math.round(v*100)+'%'],['attack',v=>Math.round(v*1000)+'ms'],['release',v=>Math.round(v*1000)+'ms']];
  const keys={scale:'scale',y:'y',rot:'rotation',op:'opacity',thresh:'threshold',attack:'attack',release:'release'};
  vals.forEach(([c,fmt])=>{const v=r[keys[c]];setVal('.layer-react-'+c,v);setText('.layer-react-'+c+'-v',fmt(v||0));});
  if(isVideo){
    setVal('.layer-video-depth',st.videoDepth||'behind'); setVal('.layer-video-size',st.videoSizeMode||'height');
    setVal('.layer-video-stretch',st.videoWidthStretch||1); setText('.layer-video-stretch-v',Math.round((st.videoWidthStretch||1)*100)+'%');
    const sr=el.querySelector('.layer-video-stretch-settings'); if(sr) sr.hidden=st.videoSizeMode!=='stretch';
    const bg=el.querySelector('.layer-video-bg'); if(bg) bg.classList.toggle('on',!!st.videoBlurBg);
    el.querySelectorAll('.layer-video-bg-settings').forEach(n=>n.hidden=!st.videoBlurBg);
    setVal('.layer-video-bg-blur',st.videoBgBlur); setText('.layer-video-bg-blur-v',Math.round(st.videoBgBlur||0)+'px');
    setVal('.layer-video-bg-dim',st.videoBgDim); setText('.layer-video-bg-dim-v',Math.round((st.videoBgDim||0)*100)+'%');
    setVal('.layer-video-loop',st.videoLoop||'loop'); setVal('.layer-video-speed',st.videoSpeed||1); setText('.layer-video-speed-v',(st.videoSpeed||1).toFixed(2)+'×');
    setVal('.layer-video-offset',st.videoOffset||0); setText('.layer-video-offset-v',(st.videoOffset||0).toFixed(1)+'s');
    setVal('.layer-video-start',st.videoStart||0); setText('.layer-video-start-v',(st.videoStart||0).toFixed(2)+'s');
    if(Number.isFinite(st.videoEnd)){setVal('.layer-video-end',st.videoEnd);setText('.layer-video-end-v',st.videoEnd.toFixed(2)+'s');}
    setVal('.layer-video-fade',st.videoFade||0.75); setText('.layer-video-fade-v',(st.videoFade||0.75).toFixed(2)+'s');
  }
}

window.removeLayer = function(id) {
  const idx = imageLayers.findIndex(l => l.id === id);
  if (idx > -1) {
    if (selectedLayer === imageLayers[idx]) selectedLayer = null;
    if(imageLayers[idx].type==='video'){ const l=imageLayers[idx]; [l.media,l.altMedia].filter(Boolean).forEach(v=>{v.pause();v.removeAttribute('src');v.load();}); }
    URL.revokeObjectURL(imageLayers[idx].blobURL);
    imageLayers[idx].el.remove();
    imageLayers.splice(idx, 1);
  }
};

// ═════════════ ONE-CLICK AUTOMATED EXPORT ENGINE ═════════════
const autoExportBtn = document.getElementById('autoExportBtn');
let isAutoExporting = false;
let _autoExportPrevLoop = null;

if (autoExportBtn) {
  autoExportBtn.addEventListener('click', () => {
    if (!audioEl || !audioEl.src) {
      modalAlert('Please load an audio file first before exporting!', 'NO AUDIO LOADED');
      return;
    }
    
    if (isAutoExporting) {
      cancelAutoExport();
    } else {
      startAutoExport().catch(console.error);
    }
  });
}

async function startAutoExport() {
  isAutoExporting = true;
  _autoExportPrevLoop = audioEl.loop;
  audioEl.loop = false; // automated export must be allowed to reach the ended event
  _lastSentPct = -1; // reset console progress mirror for this run
  autoExportBtn.textContent = '✕ CANCEL EXPORT';
  autoExportBtn.style.borderColor = '#ff3344';
  autoExportBtn.style.color = '#ff3344';

  // Silence speakers via masterGain (NOT audioEl.volume — that stops audio processing)
  if (window._masterGain) window._masterGain.gain.value = 0;

  // In server mode, send original audio to server BEFORE recording starts
  // so ffmpeg can mux it with the video at perfect quality
  if (IS_SERVER && ffmpegAvailable && currentBlobURL) {
    document.getElementById('recStatus').textContent = '⚡ SENDING AUDIO...';
    const audioReady = await sendAudioToServer();
    if (!audioReady) {
      finalizeAutoExportUI();
      document.getElementById('recStatus').textContent = 'AUDIO UPLOAD FAILED — EXPORT STOPPED';
      return;
    }
  }

  audioEl.currentTime = 0;

  // Prime every video decoder at the exact frame needed for export before the
  // recorder/audio clock starts. This keeps the sharp layer and Portrait BG on
  // the same decoded source frame and prevents the first seconds from holding a
  // stale thumbnail while a large native canvas is already recording.
  await prepareVideoLayersForExport();
  syncVideoLayers(true);
  if (!isRecording) startRecording();
  if (audioEl.paused) togglePlay();

  audioEl.removeEventListener('ended', autoExportEndCheck);
  audioEl.addEventListener('ended', autoExportEndCheck);
  audioEl.removeEventListener('timeupdate', updateAutoExportProgress);
  audioEl.addEventListener('timeupdate', updateAutoExportProgress);
  document.getElementById('recStatus').textContent = IS_SERVER && ffmpegAvailable
    ? '⚡ RECORDING (SILENT)...'
    : '⚡ EXPORTING SILENTLY...';
}

let _lastSentPct = -1;
function updateAutoExportProgress() {
  if (!isAutoExporting || !audioEl.duration) return;
  const pct = Math.min(100, Math.round((audioEl.currentTime / audioEl.duration) * 100));
  const remain = Math.max(0, audioEl.duration - audioEl.currentTime);
  document.getElementById('recStatus').textContent = `⚡ EXPORTING… ${pct}% (${fmt(remain)} LEFT)`;

  // Mirror progress to the server console (fire-and-forget, at most once per %)
  if (IS_SERVER && ffmpegAvailable && pct !== _lastSentPct) {
    _lastSentPct = pct;
    fetch('/progress', { method:'POST', headers:{ 'X-Pct':String(pct), 'X-Left':fmt(remain) } }).catch(()=>{});
  }
}

function autoExportEndCheck() {
  if (isAutoExporting) {
    // Song is done rendering! Stop recording and clean up
    stopRecording();
    finalizeAutoExportUI();
  }
}

function cancelAutoExport() {
  window._discardRecording = true;
  if (isRecording) stopRecording();
  finalizeAutoExportUI();
  document.getElementById('recStatus').textContent = 'EXPORT CANCELED';
  setTimeout(() => { document.getElementById('recStatus').textContent = ''; }, 3000);
}

function finalizeAutoExportUI() {
  isAutoExporting = false;
  audioEl.removeEventListener('ended', autoExportEndCheck);
  audioEl.removeEventListener('timeupdate', updateAutoExportProgress);

  // Restore speaker output and loop state
  if(window._masterGain) window._masterGain.gain.value = 1;
  if (_autoExportPrevLoop !== null) {
    audioEl.loop = _autoExportPrevLoop;
    _autoExportPrevLoop = null;
  }
  
  autoExportBtn.textContent = '⚡ AUTOMATED EXPORT';
  autoExportBtn.style.borderColor = 'var(--s)';
  autoExportBtn.style.color = 'var(--s)';
}

// ═════════════ UNLOAD GUARD ═════════════
// Warn before closing/reloading the tab mid-recording or mid-auto-export
window.addEventListener('beforeunload', e => {
  if (isRecording || isAutoExporting) {
    e.preventDefault();
    e.returnValue = '';
  }
});