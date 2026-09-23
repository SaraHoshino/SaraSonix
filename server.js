'use strict';
// ◈ Sara Hoshino Visualizer — Local Server
// Serves the visualizer files and handles ffmpeg export.
// No npm packages needed — uses Node built-ins only.

const http   = require('http');
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const { spawn, exec } = require('child_process');

let   PORT       = 3000;
const DIR        = __dirname;
const EXPORT_DIR = path.join(DIR, 'exports');
const SERVER_BUILD = 'v0.12.1';

if (!fs.existsSync(EXPORT_DIR)) fs.mkdirSync(EXPORT_DIR, { recursive: true });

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

// ── NVENC detection ──
// Do a real one-frame encode instead of only checking whether ffmpeg lists
// h264_nvenc. Some FFmpeg builds expose the encoder even when the installed
// NVIDIA driver / runtime cannot actually open it.
let useNvenc = false;
function probeNvenc(cb) {
  const probeArgs = [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=128x128:r=30:d=0.1',
    '-frames:v', '1',
    '-c:v', 'h264_nvenc', '-preset', 'p5', '-pix_fmt', 'yuv420p',
    '-f', 'null', '-'
  ];
  const probe = spawn('ffmpeg', probeArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  probe.stderr.on('data', d => { stderr = (stderr + d.toString()).slice(-4000); });
  probe.on('error', () => cb(false, 'ffmpeg could not be started'));
  probe.on('close', code => cb(code === 0, stderr.trim()));
}
console.log(`  [server] ${SERVER_BUILD}`);
probeNvenc((ok, detail) => {
  useNvenc = ok;
  if (ok) {
    console.log('  [encoder] h264_nvenc test passed — GPU export enabled');
  } else {
    console.log('  [encoder] NVENC unavailable at runtime — using libx264 (CPU)');
    if (detail) console.log('            ' + detail.split('\n').slice(-1)[0]);
  }
});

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

  const url = req.url.split('?')[0];

  // ── GET /ffmpeg-check ──
  if (url === '/ffmpeg-check') {
    exec('ffmpeg -version', (err, stdout) => {
      const ver = stdout ? stdout.split('\n')[0] : null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ available: !err, version: ver, build: SERVER_BUILD, nvenc: useNvenc }));
    });
    return;
  }

  // ── POST /progress — phase-1 recording progress from the browser ──
  if (req.method === 'POST' && url === '/progress') {
    const pct  = parseInt(req.headers['x-pct'] || '0', 10);
    const left = req.headers['x-left'] || '';
    drawBar('record', pct, left ? `  (${left} left)` : '');
    if (pct >= 100) endLiveLine();
    res.writeHead(200); res.end('ok');
    return;
  }

  // ── POST /audio — receive original audio file ──
  if (req.method === 'POST' && url === '/audio') {
    const ext = (req.headers['x-ext'] || 'mp3').replace(/[^a-z0-9]/g, '');
    tempAudio  = path.join(DIR, `_tmp_audio.${ext}`);
    const out  = fs.createWriteStream(tempAudio);
    req.pipe(out);
    out.on('finish', () => {
      console.log(`[audio]  Received → ${path.basename(tempAudio)}`);
      res.writeHead(200); res.end('ok');
    });
    out.on('error', e => { res.writeHead(500); res.end(e.message); });
    return;
  }

  // ── POST /export — receive video blob, mux with audio via ffmpeg ──
  if (req.method === 'POST' && url === '/export') {
    const rawName = (req.headers['x-name'] || 'visualizer').replace(/[^a-z0-9_\- ]/gi, '').trim() || 'visualizer';
    const ts      = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const outFile = path.join(EXPORT_DIR, `${rawName}_${ts}.mp4`);
    const tmpVid  = path.join(DIR, '_tmp_video.webm');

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
        try { if (fs.existsSync(outFile)) fs.unlinkSync(outFile); } catch {}
      }

      function encodeWith(encoder, onDone) {
        removePartialOutput();
        const args = ['-y', '-i', tmpVid];
        if (hasAudio) args.push('-i', tempAudio);

        // H.264/yuv420p requires even frame dimensions. Browser MediaRecorder can
        // occasionally produce an odd canvas size (for example 1878x923), which
        // makes both NVENC and libx264 reject the stream. Pad only the missing
        // pixel(s) instead of rescaling/cropping the rendered composition.
        args.push('-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2');

        if (encoder === 'nvenc') {
          // Conservative NVENC settings for broad RTX/driver compatibility.
          args.push('-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', '19', '-pix_fmt', 'yuv420p');
        } else {
          args.push('-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-pix_fmt', 'yuv420p');
        }

        args.push(
          '-c:a', 'aac', '-b:a', '320k',
          '-movflags', '+faststart',
          '-shortest',
          outFile
        );

        const label = encoder === 'nvenc' ? 'GPU / h264_nvenc' : 'CPU / libx264';
        console.log(`[ffmpeg] Starting (${label}) → ${path.basename(outFile)}`);
        if (!hasAudio) console.log('[ffmpeg] No audio file found — video only');

        ffmpegProc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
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
            const tick = `\r[export] encoding… ${fmt(cur)}${sp ? `  (${sp[1]}x realtime)` : ''}   `;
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
          onDone({ ok: code === 0, code, stderr: stderrAll });
        });
      }

      function finishSuccess(encoder) {
        cleanupInputs();
        const size = (fs.statSync(outFile).size / 1024 / 1024).toFixed(1);
        drawBar('export', 100, ' '.repeat(14)); endLiveLine();
        console.log(`[export] ✓ Done — ${path.basename(outFile)} (${size} MB, ${encoder === 'nvenc' ? 'NVENC' : 'libx264'})\n`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, file: outFile, name: path.basename(outFile), encoder }));
      }

      function finishFailure(result) {
        cleanupInputs();
        removePartialOutput();
        endLiveLine();
        if (result.spawnError) {
          console.error('[ffmpeg] Could not start:', result.spawnError.message);
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'ffmpeg not found — is it installed and in PATH?' }));
          return;
        }
        console.error(`[export] ✗ ffmpeg exited with code ${result.code}`);
        console.error('[export] Diagnostic output from ffmpeg:');
        console.error((result.stderr || '(no stderr)').trim().split('\n').slice(-30).map(l => '         ' + l).join('\n'));
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: `ffmpeg exited with code ${result.code}` }));
      }

      const firstEncoder = useNvenc ? 'nvenc' : 'x264';
      console.log(`[export] Encoder plan: ${firstEncoder === 'nvenc' ? 'NVENC → automatic libx264 fallback' : 'libx264'}`);
      encodeWith(firstEncoder, first => {
        if (first.ok) { finishSuccess(firstEncoder); return; }

        if (firstEncoder === 'nvenc' && !first.spawnError) {
          endLiveLine();
          console.warn('[ffmpeg] ⚠ NVENC failed — retrying the completed render with CPU / libx264');
          const useful = (first.stderr || '').trim().split('\n').filter(Boolean).slice(-12);
          if (useful.length) console.warn(useful.map(l => '         ' + l).join('\n'));
          // Disable NVENC for later exports in this server session; it has just
          // proven unusable with a real project encode.
          useNvenc = false;
          encodeWith('x264', second => {
            if (second.ok) finishSuccess('x264');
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
  const relPath = decodeURIComponent(url === '/' ? '/visualizer.html' : url);
  const filePath = path.join(DIR, relPath.replace(/\.\./g, ''));
  serveFile(res, filePath);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('\n  ERROR: localhost:3000 is already in use.');
    console.error('  Hoshino Visualizer keeps port 3000 fixed so browser presets and IndexedDB media stay on one origin.');
    console.error('  Close the other app/server using port 3000, then launch Hoshino Visualizer again.\n');
  } else {
    console.error('  Server error:', err.message);
  }
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('\n  ◈  Sara Hoshino Visualizer');
  console.log(`     http://localhost:${PORT}`);
  console.log(`     Exports → ${EXPORT_DIR}`);
  console.log('     Close this window to stop.\n');

  // Open in default browser
  const openCmd = process.platform === 'darwin' ? 'open'     :
                  process.platform === 'linux'   ? 'xdg-open' : 'start';
  exec(`${openCmd} http://localhost:${PORT}`);
});

process.on('SIGINT', () => {
  console.log('\nShutting down...');
  if (ffmpegProc) ffmpegProc.kill();
  process.exit(0);
});
