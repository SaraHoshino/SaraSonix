# Changelog

## v0.12.1 - Origin & Documentation Patch

### Changed
- Pinned the local server to `http://localhost:3000` instead of silently falling back to ports 3001-3009. This keeps IndexedDB preset media on a stable browser origin.
- Standardized the documented/browser-opened origin on `http://localhost:3000`; `127.0.0.1:3000` is documented as separate browser storage. Preset media is also browser/profile specific.
- Added a clear startup error when port 3000 is already occupied.
- Clarified that Portrait BG uses the same A/B decoder mix as the sharp foreground video during crossfade seams.

### Documentation
- Added real application and example-output screenshots to the README.
- Documented Opera GX on Windows as the primary local test environment; other environments are not currently guaranteed.
- Documented real-time export duration and the additional rendering headroom needed for 1440p/4K.
- Added Camera Motion target modes (Background, Media, All) to the release history.
- Corrected native-resolution documentation to include 720p alongside 1080p, 1440p, and 4K.
- Clarified IndexedDB persistence limits: browser site-data clearing/eviction can remove locally stored preset media, and exported preset JSON is not yet a media backup.

### Fixed
- Prevented silent port fallback from making existing IndexedDB preset media appear missing under a different browser origin.

### Known limitations
- Port 3000 must be free. The server intentionally does not fall back to another port.
- Preset media is tied to the exact browser origin and browser profile. Use `http://localhost:3000` consistently; `127.0.0.1:3000` has separate storage.

## v0.12.0 - Themes, Seam Finder & Scene Workflow

### Added
- **Theme Engine** with Moon Blossom, Neon, Minimal Dark, and Custom themes.
- **Seam Finder** for short video layers. It searches for visually similar start/end frames, favors retaining a useful portion of the source clip, and considers coarse motion direction.
- **Preview Loop** for checking the selected seam before a full export.
- **Stretch W** sizing for deliberately widening a video while keeping its height locked to the canvas.
- Per-video **Depth** control: Behind Visualizer or In Front. Video layers default behind the spectrum.
- Local media persistence for presets. Saved image/video blobs are stored in IndexedDB and restored when the preset is selected.
- Real FFmpeg **NVENC runtime probe** plus automatic libx264 fallback when hardware encoding cannot initialize.
- Video-decoder pre-roll before automated recording to prepare crossfade sources before frame 0.

### Changed
- Reworked Moon Blossom, Neon, and Minimal Dark into distinct visual identities rather than simple color swaps. Theme switching can apply matching visualizer, FX, and camera defaults.
- Camera Motion supports **Background, Media, or All** targeting so motion can be isolated to the intended scene plane.
- Presets now remember the selected theme and restore complete media-layer scene configuration in addition to visual/audio/camera/FX settings. Exported preset JSON still does not embed the media blobs.
- Crossfade looping uses an A/B decoder handoff with decoded-frame readiness checks so the visible decoder is not reset at the seam.
- Portrait-video workflow now favors **Height + Portrait BG**. Stretch W remains available but intentionally changes aspect ratio and is better suited to scenery, abstract motion, or deliberate distortion.
- **30 FPS is now the recommended/default export rate** for compositions with looping video layers.
- **60 FPS and 120 FPS are grouped as Experimental High FPS** because repeated video-loop handoffs can become choppy or frozen on some systems.
- Export diagnostics now retain more useful FFmpeg failure information.
- Version badge updated to v0.12.0.

### Fixed
- Fixed stale/static flashes during crossfade handoff by waiting for a presentable incoming video frame before retiring the outgoing decoder.
- Fixed export video playback that could freeze for long stretches and jump between frames.
- Fixed secondary crossfade copies leaking into the visible composition/native export path.
- Fixed preset restoration so presets saved with image/video layers can bring those local assets back when selected.
- Fixed H.264 conversion failures caused by odd browser-recording dimensions by padding to the next even pixel instead of rescaling/cropping the composition.
- Fixed export fallback flow so a completed browser recording can be retried with libx264 instead of requiring the visualizer to render the song again after an NVENC failure.
- Fixed visual-history/peak initialization ordering that could stop the app during startup.

### Known issues
- 60/120 FPS browser export remains experimental for looping video layers. Use 30 FPS when loop stability matters.
- Preset JSON export is not yet a portable project package: media assets remain in the browser's local IndexedDB.
- NVENC can be listed by FFmpeg yet still fail its runtime initialization test depending on the local FFmpeg/driver configuration; libx264 is used when that happens.

## v0.11.3 - Video Layout & Portrait Background

- Added video sizing modes: Free, Fit, Fill, Height, and Width.
- Video layers now default to Height mode so portrait Suno clips arrive at a useful size instead of a small native-width overlay.
- Added optional Portrait Background mode that fills the canvas with a blurred, darkened copy of the same video behind the foreground clip.
- Added adjustable background blur and dim controls.
- Increased manual layer width range to 3000px; moving the width slider automatically switches a video back to Free sizing.
- Fit/Fill/Height/Width sizing works against the active render target, including native-resolution exports.
- Version badge updated to v0.11.3.

## v0.11.2

- Fixed the **Add Image / Video** file picker so MP4, WebM, MOV, and M4V video files are selectable on Windows.

## v0.11.1 - Seam Hider

### Added
- Crossfade loop mode for short AI-generated video layers.
- Selectable loop-region start and end points, so awkward opening/ending motion can be excluded.
- Adjustable crossfade duration from 0.10s to 2.00s.
- A second synchronized decoder is used only during the seam so the end of the region can dissolve into its beginning.

### Changed
- Hard Loop remains available for clips that already loop cleanly.
- Play Once now respects the selected loop region.
- Video-layer synchronization is region-aware and remains tied to the master song timeline.
- Version badge updated to v0.11.1.

## v0.11.0 - Video Layers & Loop Engine

### Added
- Local video files can be imported as media layers alongside images.
- MP4, WebM, MOV, and M4V layer input support.
- Video layers synchronize their playback position to the loaded song.
- Loop and play-once modes for short source animations.
- Per-video playback speed from 0.25x to 2x.
- Per-video timeline offset controls.
- Video layers support the existing Audio Reactor, transforms, opacity, and blend modes.
- Video source audio is muted; final automated exports continue using the original loaded song audio.

### Changed
- Image Layers UI is now Media Layers.
- Video playback is drift-corrected against the master song timeline during rendering and after seeks.
- Version badge updated to v0.11.0.

## v0.10.0 - Audio Reactor & Camera Motion

### Added
- Per-image-layer Audio Reactor with bass, mids, treble, loudness, and beat sources.
- Reactor mappings for scale, vertical movement, rotation, and opacity.
- Per-layer threshold, attack, and release envelope controls.
- Mid-frequency analysis and shared per-frame audio analysis for reactive systems.
- Procedural camera motion with base zoom, drift, speed, rotation, beat punch, and beat shake.
- Camera settings are included in visual presets.

### Changed
- Audio analysis now runs whenever a track is active instead of only when dynamic color is enabled.
- Audio smoothing and beat-pulse decay are frame-rate independent.
- Camera transforms are rendered natively at fixed export resolutions.
- Version badge updated to v0.10.0.

## v0.9.0 - Native-resolution export

### Added
- Fixed-resolution recording now renders directly at the selected output resolution instead of scaling the live canvas.
- 720p, 1080p, 1440p, and 4K exports use a native offscreen render target.
- The live canvas shows a downscaled preview of the native export frame while recording.
- Image-layer positions and widths are mapped proportionally into the export resolution.

### Changed
- Export frame buffers are cleared when a new fixed-resolution recording starts.
- Version badge updated to v0.9.0.

## v0.8.3 - GitHub cleanup

### Fixed
- Recording blobs now preserve the MIME type selected by `MediaRecorder`.
- Server export deliberately records WebM before FFmpeg conversion instead of potentially sending MP4 bytes as WebM.
- Circular visualizer rotation is frame-rate independent.
- Canceling automated export discards the partial recording instead of saving it.
- Automated export temporarily disables track looping so the track can reach its `ended` event, then restores the previous loop state.
- Layer selection outlines are hidden while recording/exporting so UI selection marks are not captured.
- Automated server export stops cleanly if the original audio cannot be sent to the server.
- Browser fallback export copy now reflects codec-dependent output instead of always claiming WebM.

### Repository
- Added README, changelog, MIT license, and `.gitignore`.

### Known
- Fixed export resolutions are still scaled from the live canvas rather than rendered natively at the target resolution.
