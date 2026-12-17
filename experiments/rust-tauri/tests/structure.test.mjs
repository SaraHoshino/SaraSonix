import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
test('Tauri config references the static frontend', () => {
  const config = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(config.build.frontendDist, '../web');
  assert.equal(config.bundle.active, false);
  assert.equal(config.identifier, 'dev.sarasonix.rustlab');
});
test('Rust command and frontend bridge agree', () => {
  assert.match(read('src-tauri/src/lib.rs'), /fn prototype_status\(/);
  assert.match(read('web/app.js'), /invoke\('prototype_status'\)/);
});
test('prototype provides real captureStream and MediaRecorder tests', () => {
  assert.match(read('web/app.js'), /canvas\.captureStream\(30\)/);
  assert.match(read('web/app.js'), /new MediaRecorder\(/);
});
test('prototype files all exist', () => {
  for (const filename of ['src-tauri/Cargo.toml','src-tauri/build.rs','src-tauri/src/main.rs','src-tauri/src/lib.rs','web/index.html','web/style.css','web/app.js']) {
    assert.ok(existsSync(fileURLToPath(new URL(filename, root))), filename);
  }
});
