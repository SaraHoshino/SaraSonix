'use strict';
// * SaraSonix - Local Server
// Serves the visualizer files and handles ffmpeg export.
// No npm packages needed - uses Node built-ins only.

const http   = require('http');
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const { spawn, exec, execFile } = require('child_process');
const os     = require('os');
const {publishCompleted} = require('./export-files');

// Desktop builds can point SaraSonix at a bundled FFmpeg executable.
// Browser/local builds fall back to the normal PATH lookup.
const FFMPEG_BIN = process.env.SARASONIX_FFMPEG || 'ffmpeg';

let   PORT       = 3000;
const DIR        = __dirname;
const DESKTOP_MODE = process.env.SARASONIX_DESKTOP === '1';
// Electron resolves desktop paths after app.whenReady() and passes them
// directly in-process. Environment variables remain a compatibility fallback.
const DESKTOP_CONFIG = global.__SARASONIX_DESKTOP_CONFIG || {};
const DESKTOP_EXPORT_DIR = DESKTOP_CONFIG.exportDir || process.env.SARASONIX_EXPORT_DIR;
const DESKTOP_WORK_DIR = DESKTOP_CONFIG.workDir || process.env.SARASONIX_WORK_DIR;
const recoveredExports = new Map();
const knownExportFolders = new Set([]);
let exportBusy = false;
if (DESKTOP_MODE && (!DESKTOP_EXPORT_DIR || !DESKTOP_WORK_DIR)) {
  throw new Error('SaraSonix desktop export paths were not supplied by Electron.');
}
const EXPORT_DIR = DESKTOP_MODE ? DESKTOP_EXPORT_DIR : path.join(DIR, 'exports');
const TEMP_DIR = DESKTOP_MODE ? DESKTOP_WORK_DIR : DIR;
const SERVER_BUILD = 'v0.12.6.1 AMD Edition';
knownExportFolders.add(EXPORT_DIR);
if (DESKTOP_CONFIG.fallbackExportDir) knownExportFolders.add(DESKTOP_CONFIG.fallbackExportDir);

function execFileSafe(file, args, cb) {
  execFile(file, args, { windowsHide: true }, cb);
}

if (!fs.existsSync(EXPORT_DIR)) fs.mkdirSync(EXPORT_DIR, { recursive: true });
if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });
const recoveryManifest = path.join(TEMP_DIR, 'completed-exports.json');
try {
  const entries = JSON.parse(fs.readFileSync(recoveryManifest,'utf8'));
  for (const [id,job] of entries) {
    if (typeof id === 'string' && path.dirname(job.path) === TEMP_DIR && fs.existsSync(job.path)) recoveredExports.set(id,job);
  }
} catch {}
function persistRecoveries(){
  try {const staging=recoveryManifest+'.tmp';fs.writeFileSync(staging,JSON.stringify([...recoveredExports]));fs.renameSync(staging,recoveryManifest);}
  catch(error){console.warn('[export] Recovery list could not be saved:',error.message);}
}


const MIME = {
  '.html':'text/html; charset=utf-8',
  '.css' :'text/css',
  '.js'  :'application/javascript',
  '.png' :'image/png',
  '.jpg' :'image/jpeg',
  '.jpeg':'image/jpeg',
  '.webp':'image/webp',
  '.svg' :'image/svg+xml',
  '.ico' :'image/x-icon',
  '.mp3' :'audio/mpeg',
  '.wav' :'audio/wav',
  '.flac':'audio/flac',
  '.ogg' :'audio/ogg',
  '.m4a' :'audio/mp4',
  '.aac' :'audio/aac',
};

let tempAudio = null; // path to the original audio file received from browser
let ffmpegProc = null;
let liveLine = false; // a \r-rewritten status line is currently on screen

function drawBar(label, pct, suffix) {
  const width  = 24;
  const filled = Math.round(width * Math.min(100, pct) / 100);
  const bar    = '█'.repeat(filled) + '░'.repeat(width - filled);
  process.stdout.write(`\r[${label}] ${bar} ${String(Math.min(100, pct)).padStart(3)}%${suffix || ''}  `);
  liveLine = true;
}
function endLiveLine() {
  if (liveLine) { process.stdout.write('\n'); liveLine = false; }
}

// ── Hardware encoder detection ──
// SaraSonix verifies hardware encoders with a real one-frame transcode.
// The bundled release FFmpeg is intentionally slim: it can decode the VP8/VP9
// recordings SaraSonix produces and mux MP4, but it does not include FFmpeg's
// synthetic wrapped_avframe decoder or null muxer. The probe therefore uses a
// tiny embedded VP8/WebM frame and writes a temporary MP4, matching the real
// export path much more closely than the old lavfi -> null test.
let selectedEncoder = 'openh264';
let encoderProbeDone = false;
let detectedGpus = [];
const encoderProbeResults = {}; // Per-encoder diagnostic results for the AMD test edition


function detectGpuNames(cb) {
  if (process.platform === 'win32') {
    const ps = 'powershell -NoProfile -Command "Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }"';
    exec(ps, { windowsHide: true }, (err, stdout) => {
      cb(err || !stdout ? [] : stdout.split(/\r?\n/).map(x => x.trim()).filter(Boolean));
    });
    return;
  }
  if (process.platform === 'darwin') {
    exec('system_profiler SPDisplaysDataType', (err, stdout) => {
      if (err || !stdout) { cb([]); return; }
      const names = [...stdout.matchAll(/Chipset Model:\s*(.+)/g)].map(m => m[1].trim());
      cb(names);
    });
    return;
  }
  if (process.platform === 'linux') {
    exec('lspci 2>/dev/null', (err, stdout) => {
      if (err || !stdout) { cb([]); return; }
      cb(stdout.split(/\r?\n/).filter(l => /VGA compatible controller|3D controller|Display controller/i.test(l))
        .map(l => l.replace(/^.*?:\s*/, '').trim()).filter(Boolean));
    });
    return;
  }
  cb([]);
}

const ENCODERS = {
  nvenc: {
    ffmpeg: 'h264_nvenc', label: 'NVIDIA NVENC', platforms: ['win32','linux'],
    probe: ['-c:v','h264_nvenc','-preset','p5','-cq','19','-pix_fmt','yuv420p'],
    export: ['-c:v','h264_nvenc','-preset','p5','-cq','19','-pix_fmt','yuv420p']
  },
  amf: {
    ffmpeg: 'h264_amf', label: 'AMD AMF', platforms: ['win32'],
    probe: ['-c:v','h264_amf','-quality','balanced','-pix_fmt','yuv420p'],
    export: ['-c:v','h264_amf','-quality','balanced','-pix_fmt','yuv420p']
  },
  qsv: {
    ffmpeg: 'h264_qsv', label: 'Intel Quick Sync', platforms: ['win32','linux'],
    probe: ['-c:v','h264_qsv','-preset','medium','-global_quality','19','-pix_fmt','nv12'],
    export: ['-c:v','h264_qsv','-preset','medium','-global_quality','19','-pix_fmt','nv12']
  },
  videotoolbox: {
    ffmpeg: 'h264_videotoolbox', label: 'Apple VideoToolbox', platforms: ['darwin'],
    probe: ['-c:v','h264_videotoolbox','-q:v','65','-pix_fmt','yuv420p'],
    export: ['-c:v','h264_videotoolbox','-q:v','65','-pix_fmt','yuv420p']
  },
  vaapi: {
    ffmpeg: 'h264_vaapi', label: 'Linux VAAPI', platforms: ['linux'],
    device: '/dev/dri/renderD128',
    probeFilter: 'format=nv12,hwupload',
    exportFilter: 'pad=ceil(iw/2)*2:ceil(ih/2)*2,format=nv12,hwupload',
    probe: ['-c:v','h264_vaapi','-qp','19'],
    export: ['-c:v','h264_vaapi','-qp','19']
  },
  openh264: {
    ffmpeg: 'libopenh264', label: 'CPU / OpenH264', platforms: ['win32'],
    // OpenH264 is the LGPL-build software fallback. It is bitrate-driven rather
    // than CRF-driven like libx264; 12 Mbps is a conservative 1080p60 fallback.
    export: ['-c:v','libopenh264','-b:v','12M','-pix_fmt','yuv420p']
  }
};

function encoderOrderForPlatform() {
  if (process.platform === 'darwin') return ['videotoolbox'];
  if (process.platform === 'linux') return ['nvenc', 'qsv', 'vaapi'];
  if (process.platform === 'win32') return ['amf', 'nvenc', 'qsv']; // AMD Edition: test AMF first
  return [];
}

const ENCODER_PROBE_WEBM_B64 =
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJPEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEkTbuMU6uEHFO7a1OsggI57AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAQIAAAAAAABZUrmvJrgEAAAAAAABA14EBc8WIYWA48aK44SucgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QB/KBV4JGwggFAuoG0moECVbCEVbmBARJUw2f7c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2MS43LjEwM3Nz1mPAi2PFiGFgOPGiuOErZ8ihRaOHRU5DT0RFUkSHlExhdmM2MS4xOS4xMDEgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMC4wMzMwMDAwMDAAH0O2dUCP54EAo0CJgQAAgPAOAJ0BKkABtAACxwiFhYiZhIgPggAGFgT3BoFkn2vbmyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eycuAP76d0AcU7trkbuPs4EAt4r3gQHxggGk8IED';

function probeHardwareEncoder(key, cb) {
  const cfg = ENCODERS[key];
  if (!cfg || !cfg.platforms.includes(process.platform)) { cb(false, 'not applicable to this platform'); return; }
  if (cfg.device && !fs.existsSync(cfg.device)) { cb(false, `${cfg.device} not found`); return; }

  const stamp = `${process.pid}_${Date.now()}_${key}`;
  const probeIn = path.join(TEMP_DIR, `_encoder_probe_${stamp}.webm`);
  const probeOut = path.join(TEMP_DIR, `_encoder_probe_${stamp}.mp4`);
  const cleanup = () => {
    for (const file of [probeIn, probeOut]) {
      try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch (_) {}
    }
  };

  try {
    fs.writeFileSync(probeIn, Buffer.from(ENCODER_PROBE_WEBM_B64, 'base64'));
  } catch (e) {
    cb(false, `could not create encoder probe input: ${e.message || e}`);
    return;
  }

  const probeArgs = ['-hide_banner','-loglevel','error','-y'];
  if (cfg.device) probeArgs.push('-vaapi_device', cfg.device);
  probeArgs.push('-i', probeIn, '-frames:v','1');
  if (cfg.probeFilter) probeArgs.push('-vf', cfg.probeFilter);
  probeArgs.push(...cfg.probe, '-an', '-f','mp4', probeOut);

  const probe = spawn(FFMPEG_BIN, probeArgs, { stdio: ['ignore','ignore','pipe'], windowsHide: true });
  let stderr = '', settled = false;
  const watchdog = setTimeout(() => {
    if (!settled) {
      settled = true;
      try { probe.kill(); } catch (_) {}
      cleanup();
      cb(false, 'Encoder initialization timed out after 15 seconds');
    }
  }, 15000);
  probe.stderr.on('data', d => { stderr = (stderr + d.toString()).slice(-5000); });
  probe.on('error', e => {
    if (!settled) {
      settled = true;
      clearTimeout(watchdog);
      cleanup();
      cb(false, e.message || 'ffmpeg could not be started');
    }
  });
  probe.on('close', code => {
    if (settled) return;
    settled = true;
    clearTimeout(watchdog);
    let outputOkay = false;
    try { outputOkay = fs.existsSync(probeOut) && fs.statSync(probeOut).size > 0; } catch (_) {}
    const ok = code === 0 && outputOkay;
    cleanup();
    cb(ok, stderr.trim() || (ok ? '' : `probe exited with code ${code}`));
  });
}

function beginEncoderDetection() {
  console.log(`  [platform] ${process.platform} ${process.arch} - ${os.release()}`);
  detectGpuNames(names => {
    detectedGpus = names;
    if (names.length) names.forEach(name => console.log(`  [GPU] detected: ${name}`));
    else console.log('  [GPU] adapter name unavailable - probing supported hardware encoders directly');

    const order = encoderOrderForPlatform();
    const tryNext = i => {
      if (i >= order.length) {
        selectedEncoder = 'openh264'; encoderProbeDone = true;
        console.log('  [encoder] No hardware H.264 probe passed - using CPU / OpenH264');
        return;
      }
      const key = order[i], cfg = ENCODERS[key];
      probeHardwareEncoder(key, (ok, detail) => {
        if (ok) {
          encoderProbeResults[key] = { passed: true, detail: 'One-frame WebM-to-MP4 encode succeeded' };
          selectedEncoder = key; encoderProbeDone = true;
          console.log(`  [encoder] ${cfg.ffmpeg} real VP8 -> MP4 test passed - ${cfg.label} enabled`);
          return;
        }
        encoderProbeResults[key] = { passed: false, detail: String(detail || 'Probe failed').slice(-1800) };
        console.log(`  [encoder] ${cfg.ffmpeg} probe did not pass`);
        const vendorHint = key === 'nvenc' ? /nvidia/i : key === 'amf' ? /amd|radeon/i : key === 'qsv' ? /intel/i : key === 'videotoolbox' ? /apple|intel|amd/i : /amd|radeon|intel/i;
        if (detail && (names.length === 0 || names.some(n => vendorHint.test(n)))) {
          const lines = detail.split('\n').filter(Boolean).slice(-6);
          if (lines.length) console.log(lines.map(l => '            ' + l).join('\n'));
        }
        tryNext(i + 1);
      });
    };
    tryNext(0);
  });
}
console.log(`  [server] ${SERVER_BUILD}`);
beginEncoderDetection();

// ── Serve a file ──
function serveFile(res, filePath) {
  const safe = path.normalize(filePath).startsWith(DIR + path.sep);
  if (!safe) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    const mime = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime });
    res.end(data);
  });
}

// ── Collect POST body ──
function collectBody(req, cb) {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end',  () => cb(Buffer.concat(chunks)));
  req.on('error', e => { console.error('Body error:', e); });
}

// ── HTTP server ──
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin',  `http://localhost:${PORT}`);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Ext,X-Name,X-Duration,X-Pct,X-Left');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  if (![ `localhost:${PORT}`, `127.0.0.1:${PORT}` ].includes(req.headers.host) || (req.headers.origin && req.headers.origin !== `http://localhost:${PORT}`)) {res.writeHead(403);res.end('Invalid local origin');return;}
  const url = req.url.split('?')[0];

  if (req.method === 'GET' && url === '/recoverable-exports') {res.writeHead(200, {'Content-Type':'application/json'});res.end(JSON.stringify([...recoveredExports].map(([recoveryId,job])=>({recoveryId,recoveryPath:job.path,name:job.name}))));return;}
  if (req.method === 'POST' && url === '/retry-save') {
    const job = recoveredExports.get(req.headers['x-recovery-id']);
    if (!job || exportBusy) { res.writeHead(409); res.end(JSON.stringify({ok:false,error:'Recovery unavailable or another export is processing.'})); return; }
    exportBusy = true;
    res.on('finish', () => { exportBusy = false; });
    publishCompleted(job.path, job.name, [EXPORT_DIR, DESKTOP_CONFIG.fallbackExportDir]).then(saved => {
      recoveredExports.delete(req.headers['x-recovery-id']);
      persistRecoveries();
      res.writeHead(200, {'Content-Type':'application/json'}); res.end(JSON.stringify({ok:true,...saved}));
    }).catch(error => { res.writeHead(500, {'Content-Type':'application/json'}); res.end(JSON.stringify({ok:false,error:error.message,recoveryId:req.headers['x-recovery-id'],recoveryPath:job.path})); });
    return;
  }
  if (req.method === 'POST' && url === '/open-export-folder') {
    const directory = req.headers['x-export-folder'] || EXPORT_DIR;
    if (!knownExportFolders.has(directory) || !DESKTOP_CONFIG.openFolder) { res.writeHead(403); res.end('Folder unavailable.'); return; }
    Promise.resolve(DESKTOP_CONFIG.openFolder(directory)).then(error => {res.writeHead(error ? 500 : 200);res.end(error || 'ok');}).catch(() => {res.writeHead(500);res.end('Could not open folder.');});
    return;
  }

  // ── GET /ffmpeg-check ──
  if (url === '/ffmpeg-check') {
    execFileSafe(FFMPEG_BIN, ['-version'], (err, stdout) => {
      const ver = stdout ? stdout.split('\n')[0] : null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        available: !err,
        version: ver,
        ffmpegPath: FFMPEG_BIN,
        ffmpegSource: process.env.SARASONIX_FFMPEG ? 'bundled' : 'path',
        build: SERVER_BUILD,
        encoderReady: encoderProbeDone,
        encoder: selectedEncoder,
        encoderLabel: ENCODERS[selectedEncoder].label,
        hardware: selectedEncoder !== 'openh264',
        edition: 'AMD',
        encoderProbeResults,
        platform: process.platform,
		arch: process.arch,
		gpus: detectedGpus,
		audioDebug: global.__SARASONIX_LAST_AUDIO_DEBUG || null
      }));
    });
    return;
  }

  // ── POST /progress - phase-1 recording progress from the browser ──
  if (req.method === 'POST' && url === '/progress') {
    const pct  = parseInt(req.headers['x-pct'] || '0', 10);
    const left = req.headers['x-left'] || '';
    drawBar('record', pct, left ? `  (${left} left)` : '');
    if (pct >= 100) endLiveLine();
    res.writeHead(200); res.end('ok');
    return;
  }

  // ── POST /audio - receive original audio file ──
  if (req.method === 'POST' && url === '/audio') {
    if (exportBusy) { res.writeHead(409); res.end('An export is already processing.'); return; }
    exportBusy = true;
    res.on('finish', () => { exportBusy = false; });
    const ext = (req.headers['x-ext'] || 'mp3').replace(/[^a-z0-9]/g, '');
    tempAudio  = path.join(TEMP_DIR, `_tmp_audio.${ext}`);
    const out  = fs.createWriteStream(tempAudio);
    req.pipe(out);
    out.on('finish', () => {
      console.log(`[audio]  Received -> ${path.basename(tempAudio)}`);
      res.writeHead(200); res.end('ok');
    });
    out.on('error', e => { res.writeHead(500); res.end(e.message); });
    return;
  }

  // ── POST /export - receive video blob, mux with audio via ffmpeg ──
  if (req.method === 'POST' && url === '/export') {
    if (exportBusy) { res.writeHead(409); res.end(JSON.stringify({ok:false,error:'An export is already processing.'})); return; }
    exportBusy = true;
    res.on('finish', () => { exportBusy = false; });
    const rawName = (req.headers['x-name'] || 'visualizer').replace(/[^a-z0-9_\- ]/gi, '').trim() || 'visualizer';
    const ts      = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    // Always render beside the temporary inputs first. Only after FFmpeg has
    // completely closed the MP4 do we publish it to the user-facing export
    // folder. The same server code owns both operations so cleanup cannot race
    // a second module that is still trying to copy the staged file.
    fs.mkdirSync(EXPORT_DIR, { recursive: true });
    const suggestedName = `${rawName}_${ts}.mp4`;
    const outFile = path.join(EXPORT_DIR, suggestedName);
    const stagedOutFile = path.join(TEMP_DIR, `_tmp_output_${Date.now()}.mp4`);
    const tmpVid  = path.join(TEMP_DIR, '_tmp_video.webm');

    endLiveLine();
    console.log(`[export] Receiving video...`);
    const ws = fs.createWriteStream(tmpVid);
    req.pipe(ws);

    ws.on('error', e => { res.writeHead(500); res.end(e.message); });
    ws.on('finish', () => {
      const hasAudio = tempAudio && fs.existsSync(tempAudio);
      const durationHeader = parseFloat(req.headers['x-duration']);
      const requestedDuration = durationHeader > 0 ? durationHeader : null;
	  
      // Keep tmpVid + tempAudio until an encoder succeeds (or all attempts fail).
      // This lets us retry the completed browser render without recording it again.
      function cleanupInputs() {
        try { fs.unlinkSync(tmpVid); } catch {}
        if (tempAudio) { try { fs.unlinkSync(tempAudio); } catch {} tempAudio = null; }
      }

      function removePartialOutput() {
        // This is only the unfinished FFmpeg staging file. A successfully
        // published file in EXPORT_DIR is never removed by failure cleanup.
        try { if (fs.existsSync(stagedOutFile)) fs.unlinkSync(stagedOutFile); } catch {}
      }

      async function publishOutput() {
        return publishCompleted(stagedOutFile, suggestedName, [EXPORT_DIR, DESKTOP_CONFIG.fallbackExportDir]);
      }

      function encodeWith(encoder, onDone) {
        removePartialOutput();
        const args = ['-y', '-i', tmpVid];
        if (hasAudio) args.push('-i', tempAudio);

        // H.264 requires even frame dimensions. VAAPI also needs frames uploaded
        // to its hardware context; other encoders accept normal software frames.
        const encoderCfg = ENCODERS[encoder] || ENCODERS.openh264;
        if (encoderCfg.device) args.unshift('-vaapi_device', encoderCfg.device);
        args.push('-vf', encoderCfg.exportFilter || 'pad=ceil(iw/2)*2:ceil(ih/2)*2');
        args.push(...encoderCfg.export);

        if (hasAudio) {
			args.push('-map', '0:v:0', '-map', '1:a:0');
		} else {
			args.push('-map', '0:v:0');
		}

		args.push(
			'-c:a', 'aac', '-b:a', '320k',
			'-movflags', '+faststart',
			'-shortest',
		stagedOutFile
		);

        const label = encoder === 'openh264' ? 'CPU / OpenH264' : `GPU / ${ENCODERS[encoder].ffmpeg}`;
        console.log(`[ffmpeg] Starting (${label}) -> staged temp output`);
        console.log(`[export] Final destination after staging: ${EXPORT_DIR}`);
        if (!hasAudio) console.log('[ffmpeg] No audio file found - video only');

        ffmpegProc = spawn(FFMPEG_BIN, args, { stdio: ['ignore', 'ignore', 'pipe'] });
        let durationSec = requestedDuration;
        let lastPct = -1;
        let lastTick = '';
        let stderrAll = '';
        let settled = false;

        ffmpegProc.stderr.on('data', d => {
          const text = d.toString();
          // Keep enough output to show the real encoder-init failure, not only its tail.
          stderrAll = (stderrAll + text).slice(-16000);

          if (durationSec === null) {
            const m = text.match(/Duration: (\d+):(\d+):(\d+\.\d+)/);
            if (m) durationSec = (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
          }
          const t = text.match(/time=(\d+):(\d+):(\d+\.\d+)/);
          if (!t) return;
          const cur = (+t[1]) * 3600 + (+t[2]) * 60 + (+t[3]);
          const fmt = sec => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

          if (durationSec) {
            const capped = Math.min(cur, durationSec);
            const pct = Math.min(100, Math.round(capped / durationSec * 100));
            if (pct !== lastPct) {
              lastPct = pct;
              drawBar('export', pct, `  ${fmt(capped)} / ${fmt(durationSec)}`);
            }
          } else {
            const sp = text.match(/speed=\s*([\d.]+)x/);
            const tick = `\r[export] encoding... ${fmt(cur)}${sp ? `  (${sp[1]}x realtime)` : ''}   `;
            if (tick !== lastTick) { lastTick = tick; process.stdout.write(tick); liveLine = true; }
          }
        });

        ffmpegProc.on('error', e => {
          if (settled) return;
          settled = true;
          ffmpegProc = null;
          onDone({ ok: false, spawnError: e, stderr: stderrAll });
        });

        ffmpegProc.on('close', code => {
          if (settled) return;
          settled = true;
          ffmpegProc = null;

          // A zero FFmpeg exit code is not enough for a packaged desktop export:
          // verify that the staged MP4 was actually created and contains data.
          // If a hardware encoder ever reports success without producing a file,
          // treat that as an encoder failure so the OpenH264 fallback can run.
          let outputExists = false;
          let outputBytes = 0;
          try {
            const st = fs.statSync(stagedOutFile);
            outputExists = st.isFile();
            outputBytes = outputExists ? st.size : 0;
          } catch {}
          const outputOK = outputExists && outputBytes > 0;
          if (code === 0 && !outputOK) {
            const extra = `[SaraSonix] FFmpeg returned success but no staged MP4 was created at ${stagedOutFile}`;
            stderrAll = (stderrAll + `\n${extra}`).slice(-16000);
            console.error(extra);
          } else if (code === 0) {
            console.log(`[export] Staged MP4 ready: ${stagedOutFile} (${outputBytes} bytes)`);
          }
          onDone({ ok: code === 0 && outputOK, code: code === 0 && !outputOK ? 'NO_OUTPUT' : code, stderr: stderrAll });
        });
      }

      async function finishSuccess(encoder) {
        let published;
        try {
          published = await publishOutput();
        } catch (e) {
          cleanupInputs();
          const recoveryId = crypto.randomUUID();
          recoveredExports.set(recoveryId, {path:stagedOutFile, name:suggestedName});
          persistRecoveries();
          endLiveLine();
          console.error('[export] Could not publish completed MP4:', e);
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Could not save completed MP4.', diagnostic: e.message || String(e), recoveryId, recoveryPath:stagedOutFile, encoder, ffmpegPath: FFMPEG_BIN }));
          return;
        }

        cleanupInputs();
        const size = (published.bytes / 1024 / 1024).toFixed(1);
        drawBar('export', 100, ' '.repeat(14)); endLiveLine();
        console.log(`[export] OK Done - ${published.name} (${size} MB, ${ENCODERS[encoder].label})\n`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, file: published.file, folder:published.folder, name: published.name, encoder, hasAudio: !!hasAudio }));
      }

      function finishFailure(result) {
        cleanupInputs();
        removePartialOutput();
        endLiveLine();
        if (result.spawnError) {
          console.error('[ffmpeg] Could not start:', result.spawnError.message);
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'FFmpeg could not be started.', diagnostic: result.spawnError.message || '', encoder: selectedEncoder, ffmpegPath: FFMPEG_BIN }));
          return;
        }
        console.error(`[export] ERROR ffmpeg exited with code ${result.code}`);
        console.error('[export] Diagnostic output from ffmpeg:');
        console.error((result.stderr || '(no stderr)').trim().split('\n').slice(-30).map(l => '         ' + l).join('\n'));
        res.writeHead(500, { 'Content-Type': 'application/json' });
        const diagnostic = (result.stderr || '').trim().split('\n').filter(Boolean).slice(-20).join('\n');
        res.end(JSON.stringify({ ok: false, error: `ffmpeg exited with code ${result.code}`, diagnostic, encoder: selectedEncoder, ffmpegPath: FFMPEG_BIN }));
      }

      const firstEncoder = selectedEncoder;
      const firstLabel = ENCODERS[firstEncoder].label;
      console.log(`[export] Encoder plan: ${firstEncoder === 'openh264' ? firstLabel : `${firstLabel} -> automatic OpenH264 fallback`}`);
      encodeWith(firstEncoder, first => {
        if (first.ok) { void finishSuccess(firstEncoder); return; }

        if (firstEncoder !== 'openh264' && !first.spawnError) {
          endLiveLine();
          console.warn(`[ffmpeg] WARNING: ${firstLabel} failed - retrying the completed render with CPU / OpenH264`);
          const useful = (first.stderr || '').trim().split('\n').filter(Boolean).slice(-12);
          if (useful.length) console.warn(useful.map(l => '         ' + l).join('\n'));
          // CPU fallback is for this export only. Keep the hardware encoder as
          // the preferred choice so the next export gets a fresh GPU attempt.
          encodeWith('openh264', second => {
            if (second.ok) void finishSuccess('openh264');
            else finishFailure(second);
          });
        } else {
          finishFailure(first);
        }
      });
    });
    return;
  }

  // ── Static files ──
  let relPath;
  try { relPath = decodeURIComponent(url === '/' ? '/visualizer.html' : url); }
  catch { res.writeHead(400); res.end('Invalid URL'); return; }
  const filePath = path.join(DIR, relPath.replace(/\.\./g, ''));
  serveFile(res, filePath);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('\n  ERROR: localhost:3000 is already in use.');
    console.error('  SaraSonix keeps port 3000 fixed so browser presets and IndexedDB media stay on one origin.');
    console.error('  Close the other app/server using port 3000, then launch SaraSonix again.\n');
  } else {
    console.error('  Server error:', err.message);
  }
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('\n  *  SaraSonix');
  console.log(`     http://localhost:${PORT}`);
  console.log(`     Exports -> ${EXPORT_DIR}`);
  console.log('     Close this window to stop.\n');

  // Browser build opens the default browser. The Electron desktop shell sets
  // SARASONIX_DESKTOP=1 and owns the application window itself.
  if (!DESKTOP_MODE) {
    const url = `http://localhost:${PORT}`;
    const opener = process.platform === 'darwin' ? ['open', [url]] :
                   process.platform === 'linux'  ? ['xdg-open', [url]] :
                   ['cmd', ['/c', 'start', '', url]];
    const child = spawn(opener[0], opener[1], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  }
});

process.on('SIGINT', () => {
  console.log('\nShutting down...');
  if (ffmpegProc) ffmpegProc.kill();
  process.exit(0);
});