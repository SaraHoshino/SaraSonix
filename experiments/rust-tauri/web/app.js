// Minimal WebView2 compatibility experiment. No external web dependencies.
const canvas = document.querySelector('#spectrum');
const ctx = canvas.getContext('2d');
const audio = document.querySelector('#audio');
const input = document.querySelector('#file');
const play = document.querySelector('#play');
const record = document.querySelector('#record');
const status = document.querySelector('#status');
let context, analyser, source, frequencyData, fileUrl;
let recorderBusy = false;
const setStatus = message => { status.textContent = message; };

function draw() {
  const { width: w, height: h } = canvas;
  ctx.fillStyle = '#080814';
  ctx.fillRect(0, 0, w, h);
  const bars = 72, gap = 3, band = w / bars;
  let active = Boolean(analyser && frequencyData);
  if (active) analyser.getByteFrequencyData(frequencyData);
  for (let i = 0; i < bars; i++) {
    const index = active ? Math.min(frequencyData.length - 1, Math.floor((i / bars) ** 1.7 * frequencyData.length)) : 0;
    const strength = active ? frequencyData[index] / 255 : 0.12 + 0.08 * Math.sin(performance.now() / 340 + i / 7);
    const height = Math.max(5, strength * (h - 40));
    const x = i * band;
    const grad = ctx.createLinearGradient(0, h - height, 0, h);
    grad.addColorStop(0, '#27f4ee');
    grad.addColorStop(0.58, '#b54ce5');
    grad.addColorStop(1, '#ff8f57');
    ctx.fillStyle = grad;
    ctx.fillRect(x + gap / 2, h - height, band - gap, height);
  }
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);

input.addEventListener('change', () => {
  const file = input.files?.[0];
  if (!file) return;
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = URL.createObjectURL(file);
  audio.src = fileUrl;
  play.disabled = false;
  record.disabled = false;
  setStatus('Selected: ' + file.name);
});
async function ensureAudio() {
  if (context) {
    if (context.state === 'suspended') await context.resume();
    return;
  }
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) throw new Error('Web Audio API is unavailable in this WebView.');
  context = new AudioContextClass();
  analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  frequencyData = new Uint8Array(analyser.frequencyBinCount);
  source = context.createMediaElementSource(audio);
  source.connect(analyser);
  analyser.connect(context.destination);
}
play.addEventListener('click', async () => {
  try {
    await ensureAudio();
    if (audio.paused) { await audio.play(); setStatus('Audio playing — Web Audio analysis active.'); }
    else { audio.pause(); setStatus('Paused.'); }
  } catch (error) { setStatus('Audio test failed: ' + error.message); }
});
record.addEventListener('click', async () => {
  if (recorderBusy) return;
  recorderBusy = true;
  record.disabled = true;
  let stream;
  try {
    if (!canvas.captureStream) throw new Error('canvas.captureStream is unavailable.');
    if (!window.MediaRecorder) throw new Error('MediaRecorder is unavailable.');
    stream = canvas.captureStream(30);
    const types = ['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'];
    const mimeType = types.find(type => MediaRecorder.isTypeSupported(type));
    if (!mimeType) throw new Error('No supported WebM recording MIME type.');
    const parts = [];
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
    recorder.addEventListener('dataavailable', event => { if (event.data.size) parts.push(event.data); });
    const ended = new Promise((resolve, reject) => {
      recorder.addEventListener('stop', resolve, { once: true });
      recorder.addEventListener('error', event => reject(new Error(event.error?.message || 'MediaRecorder error')), { once: true });
    });
    recorder.start(250);
    setStatus('Recording 3 seconds (' + mimeType + ')…');
    await new Promise(resolve => setTimeout(resolve, 3000));
    if (recorder.state !== 'inactive') recorder.stop();
    await ended;
    const blob = new Blob(parts, { type: mimeType });
    if (!blob.size) throw new Error('Recorder produced zero bytes.');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sarasonix-rustlab-recording.webm';
    a.click();
    setStatus('Recording produced ' + blob.size + ' bytes. Check whether WebView2 permits the download.');
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  } catch (error) { setStatus('Recorder test failed: ' + error.message); }
  finally {
    stream?.getTracks().forEach(track => track.stop());
    recorderBusy = false;
    record.disabled = !audio.src;
  }
});
document.querySelector('#rust').addEventListener('click', async () => {
  try {
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke) throw new Error('Tauri IPC unavailable; run this inside the Tauri desktop application.');
    setStatus(await invoke('prototype_status'));
  } catch (error) { setStatus('Rust bridge failed: ' + error.message); }
});
