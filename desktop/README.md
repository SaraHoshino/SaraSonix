# SaraSonix Electron source staging

This directory is **not yet a complete buildable Electron application**. It is deliberately separate from the legacy root-level browser visualizer on `main`.

## Currently committed

- `app/server.js`: recovered v0.12.6.1 AMD Edition server source (from the development attachment), with its missing `},` after the AMF configuration repaired. AMD `probe` and `export` both use `yuv420p` as tested on the Radeon Vega 10 laptop.

## Still to integrate from the recovered v0.12.6 desktop application

- `main.js` and a development-ready `package.json` with pinned dependency versions and build scripts.
- `app/visualizer.js`, `app/visualizer.html`, `app/visualizer.css`.
- `app/project-format.js`, `app/projects.js`, `app/export-files.js`.
- Application assets, icons, licensing and notices.
- Bundled FFmpeg runtime packaging or verified reproducible download instructions (do **not** blindly commit Windows DLLs or distributable binaries).

The v0.12.6 executable's packaged `package.json` is **not** a complete developer manifest, so it must not be treated as one. Validate all dependencies and builds before releasing.

## Verification boundaries

- JavaScript syntax check for the corrected `server.js` passed locally with Node.js.
- AMD hardware encoding worked in the laptop's one-frame probe after switching AMF to `yuv420p`; a final successful export and quality regression matrix are still required.
- No Electron application integration or Windows runtime test was performed for the GitHub branch.
- The public `main` branch and v0.12.6 release remain untouched.

See `docs/0.12.7-universal-gpu.md` for the development plan and acceptance gates.
