'use strict';
/**
 * SaraSonix CI: no external npm dependencies required.
 * Checks current committed JS syntax and basic encoder regression guards.
 * This does NOT claim an Electron build or hardware-encoding test.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const failures = [];
const excluded = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', 'out']);
const files = [];

function scan(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!excluded.has(entry.name)) scan(full);
    } else if (entry.isFile() && /\.(?:js|cjs|mjs)$/.test(entry.name)) {
      files.push(full);
    }
  }
}
function error(file, message) {
  const normalized = file.replace(/\\/g, '/');
  console.error(`::error file=${normalized}::${message.replace(/\r?\n/g, ' ')}`);
  failures.push(`${normalized}: ${message}`);
}
scan('.');
if (!files.length) error('tests/ci-check.cjs', 'No JavaScript files found to check.');
for (const file of files.sort()) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    error(file, (result.stderr || result.error?.message || 'node --check failed').trim());
  } else {
    console.log(`PASS syntax: ${file}`);
  }
}

const server = 'desktop/app/server.js';
if (!fs.existsSync(server)) {
  error(server, 'Recovered desktop server is missing.');
} else {
  const code = fs.readFileSync(server, 'utf8');
  const amf = code.match(/\bamf:\s*\{([\s\S]*?)\n\s*\},/);
  if (!amf) error(server, 'AMD encoder section missing or not terminated correctly.');
  else {
    for (const role of ['probe', 'export']) {
      const line = amf[1].split(/\r?\n/).find(s => s.trim().startsWith(role + ':'));
      if (!line || !line.includes("'h264_amf'") || !line.includes("'yuv420p'")) {
        error(server, `AMD ${role} must use h264_amf with the proven yuv420p pixel format.`);
      } else console.log(`PASS AMD ${role}: h264_amf + yuv420p`);
    }
  }
  if (!code.includes("encodeWith('openh264'")) error(server, 'CPU retry path is missing.');
  else console.log('PASS: OpenH264 export retry exists');
  if (!code.includes('encoderProbeResults')) error(server, 'Encoder failure diagnostics are missing.');
  else console.log('PASS: encoder diagnostics retained');
}

const summary = process.env.GITHUB_STEP_SUMMARY;
if (summary) {
  fs.appendFileSync(summary,
    `## SaraSonix source checks\n\nChecked ${files.length} JavaScript file(s).\n\n` +
    (failures.length ? failures.map(f => `- ❌ ${f}\n`).join('') :
      '- ✅ Syntax and encoder guards passed.\n') +
    '\nThis check does **not** validate an Electron build or actual GPU exports.\n');
}
if (failures.length) {
  console.error(`FAIL: ${failures.length} check(s) failed.`);
  process.exitCode = 1;
} else {
  console.log(`PASS: ${files.length} JS files checked, encoder guards passed.`);
}
