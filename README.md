# Sara Hoshino Visualizer

A lightweight local, audio-reactive music visualizer and video compositor built with plain HTML, CSS, JavaScript, Node.js, and FFmpeg. Turn artwork, short animations, and a full-quality song into finished visualizer videos without generating an entire music video frame-by-frame.

![Hoshino Visualizer interface showing an audio-reactive character composition and settings panel](assets/hoshino-visualizer-hero.png)

## Example Output

![Example Hoshino Visualizer output with a portrait video, Portrait BG, and audio-reactive spectrum](assets/example-output.png)

> **Local-first project:** the current release is developed and tested locally on Windows with Opera GX (Chromium). Compatibility outside that environment is not guaranteed yet.

## Highlights

- **Video layers & loop engine** — import MP4, WebM, MOV, or M4V clips, choose Hard Loop, Crossfade, or Play Once, trim the active loop region, change playback speed/offset, and keep playback tied to the song timeline.
- **Seam Finder** — searches a short clip for visually similar start/end frames, favors useful loop length, and compares coarse motion direction to help hide AI-video seams.
- **Portrait Background** — fills widescreen empty space with an enlarged blurred/dimmed copy of a portrait video while keeping the sharp foreground clip intact.
- **Video layout & depth** — Free, Fit, Fill, Height, Width, and Stretch W sizing plus Behind Visualizer / In Front placement. Height + Portrait BG is recommended for character footage. Stretch W intentionally changes aspect ratio and is better suited to scenery, abstract motion, or deliberate distortion.
- **Theme Engine** — Moon Blossom, Neon, Minimal Dark, and Custom visual identities. Themes set a starting visual language while presets preserve the exact resulting scene settings.
- **Spectrum visualizers** — bars and circular modes with mirroring, direction controls, peak hold, trails, glow, reflection, beat flash, and audio-reactive color shifting.
- **Audio Reactor** — bass, mids, treble, loudness, or beat can independently drive media-layer scale, vertical motion, rotation, and opacity with threshold/attack/release controls.
- **Camera Motion** — procedural zoom, drift, rotation, beat punch, and shake with Background, Media, or All targeting.
- **Local scene presets** — presets restore visual/audio/camera/FX settings and locally stored image/video layers. Media blobs are kept in IndexedDB; exported preset JSON does not currently embed those files.
- **Native-resolution export** — 720p, 1080p, 1440p, and 4K render to an offscreen canvas at the selected target resolution rather than simply upscaling the browser window.
- **Local MP4 finishing** — the Node server sends the browser recording plus original source audio through FFmpeg for H.264/AAC MP4 output, with a runtime NVENC probe and libx264 fallback.
- No npm packages required; the included server binds to localhost only (`127.0.0.1`).

## Recommended short-video workflow

1. Load the full-quality song.
2. Add a short generated animation as a video layer.
3. For portrait character footage, use **Height** plus **Portrait BG**.
4. Choose **Crossfade**, set the useful loop region, then use **Find Seam** and **Preview Loop**.
5. Place the video Behind Visualizer or In Front and add Audio Reactor / Camera Motion as desired.
6. Export at **30 FPS** for the currently most reliable looping-video path.
7. If a 60 FPS delivery is required, a 30 FPS visualizer export can be finished/interpolated in an editor such as DaVinci Resolve.

## Requirements

- Windows for the included `launch.bat`
- Node.js
- FFmpeg in `PATH` for automatic MP4 export
- A modern Chromium browser with Canvas, Web Audio, MediaRecorder, `captureStream()`, IndexedDB, and local video playback support. Development/testing has primarily used **Opera GX on Windows**. Other Chromium-based browsers may work, but they are not currently the primary tested configuration.

FFmpeg is optional. Without it, the app falls back to browser-side recording/download.

## Quick start

1. Clone or download the repository.
2. Make sure Node.js is installed.
3. For MP4 export, install FFmpeg and make sure `ffmpeg` is available from Command Prompt.
4. Double-click `launch.bat`.
5. Open `http://localhost:3000`. The port is intentionally fixed so saved IndexedDB media remains attached to one browser origin.
6. Drop an audio file onto the page and build the scene.

You can also start it manually:

```bash
node server.js
```

## Export behavior

Automated export renders the composition in real time in the browser, so the recording stage takes approximately the length of the track. It then sends the completed recording and original source audio to the local server, where FFmpeg creates the final H.264/AAC MP4. 1440p and especially 4K need substantially more GPU/browser rendering headroom than lower resolutions. The server performs a real runtime NVENC encode probe rather than assuming that an encoder listed by FFmpeg is usable. If hardware encoding is unavailable, export uses libx264. Browser recordings with odd dimensions are padded by at most one pixel to satisfy H.264's even-dimension requirement.

Finished server exports are written to the local `exports/` directory.

### Frame rates

**24 FPS and 30 FPS** are the standard export choices. **30 FPS is recommended for scenes containing looping video layers.**

**60 FPS and 120 FPS are experimental.** High-FPS browser recording can cause short video layers to become choppy or appear frozen around repeated loop handoffs on some systems. The options remain available for experimentation and for compositions that do not trigger the issue.

### Native-resolution export

Fixed-resolution recording renders directly on an offscreen canvas at the selected target size. Choosing 720p, 1080p, 1440p, or 4K therefore produces a native 1280×720, 1920×1080, 2560×1440, or 3840×2160 render. The on-screen canvas becomes a scaled preview while recording, and media positions/sizes are mapped proportionally into the export canvas.

Video decoders are pre-rolled before automated recording begins so the A/B crossfade sources can have decoded frames ready before the first seam. Video playback remains synchronized to the song timeline rather than becoming the final audio source; the original loaded song is muxed back into the finished MP4.

## Video layers

Video layers are muted in the composition and synchronized to the loaded song, allowing a short animation to be reused across a full track while preserving the original song as final export audio. Each layer supports transforms, opacity, rotation, blend mode, depth, layout modes, Portrait BG, Audio Reactor, speed/offset, loop-region controls, and loop behavior.

Crossfade looping uses a second video decoder around the seam so the outgoing end and incoming beginning can overlap. The spare decoder is prepared outside the visible handoff to reduce stale-frame flashes. **Portrait BG uses the same A/B mix value and decoder pair as the sharp foreground video**, so its blurred background copy follows the same crossfade handoff rather than snapping separately at the seam.

## Presets

A saved preset represents the scene, not just the visualizer knobs. Selecting it restores its theme, visualizer/audio/camera/FX settings, and saved image/video layers with their layer configuration.

Media files are stored locally in browser IndexedDB under the fixed `http://localhost:3000` origin. **Always use `http://localhost:3000`; `http://127.0.0.1:3000` is a separate browser origin with separate storage.** IndexedDB data is also browser-profile specific, so presets/media saved in Opera GX will not automatically appear in Chrome, Edge, or another browser/profile. The server deliberately does not fall back to another port: if port 3000 is occupied, it exits with a clear error so saved preset media does not appear to vanish under a different origin. Browser storage can still be cleared or evicted, so IndexedDB should not be treated as a permanent backup. The current **Export Presets** JSON contains preset metadata but does **not** package the image/video blobs, so media-backed presets are not yet portable between browsers or computers.

## Controls

The in-app settings panel contains the full theme, visualizer, audio, media-layer, effects, preset, and export controls. Keyboard shortcuts are shown in the HUD.

## Privacy

The included server listens only on `127.0.0.1`. Audio/video processing stays on the local machine unless you modify the project to expose or upload it elsewhere.

## Project structure

- `visualizer.html` — app markup and controls
- `visualizer.css` — interface and theme styling
- `visualizer.js` — audio analysis, rendering, media layers, loop engine, presets, effects, and recording
- `server.js` — local static server and FFmpeg export pipeline
- `launch.bat` — Windows launcher with Node.js/FFmpeg checks

## Known limitations

- The interface is primarily designed for desktop use.
- Port 3000 must be free; the server intentionally refuses to move to another port because doing so would create a different IndexedDB origin.
- Always open the app as `http://localhost:3000`. Opening `http://127.0.0.1:3000` uses separate browser storage. Preset media is also separate between browser profiles/applications.
- 60/120 FPS export is experimental for looping video layers; 30 FPS is the recommended stable path.
- Preset JSON export does not yet bundle IndexedDB media assets.
- NVENC availability depends on the local FFmpeg build, NVIDIA driver, and runtime encoder initialization; libx264 remains the fallback.
- `visualizer.js` is still a single large module; splitting rendering, audio, export, layers, presets, and UI into separate modules is a future maintainability improvement.

## License

MIT. See `LICENSE`.
