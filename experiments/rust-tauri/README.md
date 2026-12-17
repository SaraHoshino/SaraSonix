# SaraSonix Rust / Tauri experiment

This is an **experimental investigation**, not a replacement for the Electron release.

## Isolation rules

- Branch: `experimental/rust-tauri`, forked from `dev/0.12.7`.
- Do not modify `main`, the v0.12.6 release, or merge the experiment without review.
- Do not remove or rewrite the existing visualizer, project format, FFmpeg pipeline, or encoder fallback just to make a prototype work.
- Keep initial Rust / Tauri prototype files under `experiments/rust-tauri/` until tested.

## First investigation

1. Restore a complete, buildable desktop source baseline on the main development line, or stage the necessary compatible UI assets in this experiment.
2. Create a minimal Tauri 2 / Rust shell that can load the visualizer UI.
3. Verify WebView2 Web Audio, `canvas.captureStream()`, and `MediaRecorder` behavior before replacing the Electron export path.
4. Test project save/load, FFmpeg invocation, and NVENC/AMF/CPU fallback without silently changing output quality.
5. Compare startup, idle memory, CPU usage, frame pacing, and 720p/1080p output against the Electron baseline.

## Status

**Branch created, experiments documented. No Tauri application, Rust build, or performance measurements yet.** The inherited CI still checks the incomplete Electron staging tree and may report missing desktop files; do not interpret this as a Rust test result.
