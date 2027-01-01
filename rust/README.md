# Opal Music — Rust Backend & Desktop App Launcher

High-speed, single-binary Rust port of Opal Music's backend (`axum` + `tokio` + `reqwest`/`rustls`) with a built-in native app-window launcher (`--app`). It serves the exact same `public/` 3D Liquid Glass UI, YouTube/Spotify playback, keyless YouTube Music `RDAMVM` / `RD` radio engine, Spotify/Apple Music playlist importer, Top 100 charts, lyrics, and editorial/genre playlists with tiny memory overhead and zero Node.js runtime required.

## Quick Run (Linux)

From the repo root (after `npm run build` once to generate `public/app.bundle.js`):

```bash
cd rust
cargo build --release
./target/release/opal-music --app
```

Headless server mode (e.g. for local/LAN hosting or systemd):

```bash
./target/release/opal-music --host 127.0.0.1 --port 8080 --public-dir ../public
```

### Flags

- `--app`, `--open`: Start the Rust backend and open Opal in a standalone frameless app window (native or Flatpak Chrome/Chromium/Edge/Brave/Vivaldi/Opera with Wayland crispness `--ozone-platform-hint=auto --class=opal-music`, falling back to Firefox/LibreWolf/Floorp/Zen/`xdg-open`).
- `--port <PORT>`: Bind port (default: `$PORT` or `8080`).
- `--host <ADDR>`: Bind address (default: `127.0.0.1`, or `0.0.0.0` if `K_SERVICE` is set).
- `--public-dir <PATH>`: Path to built Opal `public/` folder (auto-detected if omitted).

## Build for Windows (`.exe`) and macOS

Because this crate uses pure-Rust `rustls-tls` (no OpenSSL system dependency), compiling on Windows or macOS works out of the box:

- **Windows:**
  ```powershell
  cd rust
  cargo build --release
  .\target\release\opal-music.exe --app
  ```
- **macOS (Apple Silicon / Intel):**
  ```bash
  cd rust
  cargo build --release
  ./target/release/opal-music --app
  ```
- **Cross-compile Windows `.exe` from Linux (optional):**
  ```bash
  rustup target add x86_64-pc-windows-gnu
  cargo build --release --target x86_64-pc-windows-gnu
  ```
  *(Requires `mingw-w64` installed on Linux, e.g. `sudo apt-get install gcc-mingw-w64-x86-64`.)*

## What's Inside

- `src/main.rs` — CLI flags, `axum` router, gzip compression, security headers, SPA static serving, graceful Ctrl+C/SIGTERM shutdown
- `src/state.rs` — Shared pooled `reqwest` (`rustls`) client, bounded TTL caches, and 24 embedded editorial playlists (`data/editorial_playlists.json`)
- `src/youtube.rs` — Keyless YouTube Innertube search, HTML `ytInitialData` fallback, YouTube Music `RDAMVM` (`WEB_REMIX`) & `RD<id>` (`WEB`) radio engine
- `src/routes_music.rs` — `/api/health`, `/api/trending`, `/api/music-search`, `/api/album-tracks`, `/api/artwork`, `/api/artwork-proxy`, `/api/lyrics`, `/api/yt-oembed`, `/api/yt-search`, `/api/related`, `/api/for-you`
- `src/routes_catalog.rs` — `/api/top-charts`, `/api/latest-releases`, `/api/editorial-playlists`, `/api/editorial-playlist`, `/api/genre-playlist`, `/api/import-playlist`, `/api/spotify-oembed`, `/api/video-suggestions`, `/api/video-catalog`
- `src/routes_platform.rs` — `/install.sh`, `/install.ps1`, `/api/desktop-launcher`, native app-window launcher

## Optional `ytmusicapi` Integration

Opal bundles `scripts/ytm_bridge.py` to hook directly into [`ytmusicapi`](https://ytmusicapi.readthedocs.io/en/stable/) when installed locally:

```bash
pip install ytmusicapi
```

Once installed, both the Node.js and Rust backends automatically detect it (check `GET /api/ytm-status`) and use `ytmusicapi` for YouTube Music watch-playlist radio, lyrics fallback, and sparse search enrichment — with zero login needed (or set `YTMUSIC_AUTH_FILE=/path/to/oauth.json` for authenticated mode). Audio/video playback always runs inside Opal's YouTube IFrame Player because `ytmusicapi` does not stream raw audio CDN files. Without `ytmusicapi`, Opal seamlessly falls back to its built-in pure Innertube engine.

*(Live Cloud Run stays on Node.js 22 unless upgraded from Starter Tier for custom Dockerfiles; this `rust/` crate is excluded from Cloud Run uploads via `.gcloudignore`.)*
