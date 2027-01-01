# Opal

Opal is a 3D liquid-glass music web app with listening parties.

Live: https://opal-music-664763866138.asia-south1.run.app

## Run locally

The application uses a native Rust HTTP server and a Rust/Wasm browser
controller. Browser API calls are isolated in `public/opal-web.js`; music,
search, queue, library, party, and rendering state live in `rust/web`.

```bash
# Rust is required. The repository also supports its dependency-free local
# toolchain when .cache/rust and .cache/wasm-test are present.
npm run build
npm start
# Open http://localhost:8080
```

You can also run `cargo build --release --bin opal-server` on a standard Rust
installation. The checked-in `public/opal-web.wasm` is the browser artifact;
`scripts/build-rust.sh` rebuilds it when the Wasm target/rlibs are available.

## Rust architecture

- `rust/server` is the native HTTP/API server; it has no Express dependency.
- `rust/web` is the `no_std` Rust/Wasm application controller. `public/opal-web.js`
  is only the browser DOM, audio, storage, and network bridge.
- Listening parties use `POST /api/parties`, `POST /api/parties/join`,
  `GET /api/parties/state`, and `POST /api/parties/action`. Rooms, members,
  playback, reactions, and chat are shared through the Rust server and persisted
  to `OPAL_PARTIES_FILE` (default `/tmp/opal-parties.json`).
- Local audio files are stored in IndexedDB and restored into the Rust catalog
  after reload. Fonts, icons, catalog data, and the Wasm artifact are local assets.

## Configuration

The Rust server reads service configuration from environment variables. Set
`YOUTUBE_API_KEY` for YouTube Data API search, `OPAL_PREMIUM_CODES` for unlock
codes, `OPAL_ADMIN_TOKEN` for payment approval, and the SMTP variables described
below for email delivery. `PORT` defaults to `8080`; `OPAL_PUBLIC_DIR` defaults
to `public`; `OPAL_PARTIES_FILE` defaults to `/tmp/opal-parties.json`. Never
commit credentials or `.env` files. The browser Firebase and
payment configuration files in `public/` contain only public web configuration.

## Updating Opal (free manual deploy)

Opal is deployed manually from Antigravity to stay free. There is no auto-deploy: pushing to GitHub does not update the live site. Auto-deploy (GitHub Actions + Workload Identity Federation, or Cloud Build) would need the Google Cloud project to be upgraded and given extra permissions/APIs, so it was intentionally not set up.

Free update flow:

1. Edit the app in Antigravity.
2. Commit and push the code (only safe paths - never the config files):

       git status
       git add .gitignore .gcloudignore Dockerfile Cargo.toml Cargo.lock package.json rust public README.md scripts
       git commit -m "Describe the change"
       git push origin main

   Never run git add . blindly here, because /home/antigravity is also the home directory. Add only the safe project paths above (or the specific changed project files).
3. Update the live site with one command from the repo root in Antigravity:

       ./scripts/deploy.sh

   This runs the Rust build, deploys the Dockerfile-based Cloud Run service (opal-music, asia-south1) with the existing settings, then checks /api/health.
   If gcloud prompts to enable Artifact Registry, answer n: on the free Starter-tier project it cannot be enabled, so ask the Antigravity agent in this conversation to deploy the update instead (that is how the current live revisions were deployed). Do not upgrade the project just for this.
4. Open https://opal-music-664763866138.asia-south1.run.app to verify.

Never commit credentials or `.env`. The Rust server reads service configuration from environment variables. `public/opal-web.wasm` is a checked-in browser artifact; `target/` is a local build artifact. The Dockerfile copies only the Rust server and `public/` assets into the runtime image; the old Express/esbuild application is no longer part of the build.


## Opal Premium (₹50/month)

Premium unlocks Full 3D Liquid Glass graphics and Full Disco mode. Free keeps Low/Medium graphics and all playback. Users DM @neeghost on Instagram with OPAL PREMIUM, pay manually, and receive an unlock code.
The server checks codes in POST /api/premium/unlock against the OPAL_PREMIUM_CODES environment variable (comma-separated code values). Set OPAL_PREMIUM_CODES in the Cloud Run environment / Antigravity deploy settings. Never commit code values to this repo. On success the browser stores opal_premium_until (30 days) in localStorage.
Google sign-in is available through Firebase; payment verification remains a manual MVP. Client-side gating is bypassable by technical users, so treat it as a soft paywall, not DRM.

### Premium payment requests (admin)

Flow: user logs in with Google, pays Rs 50 UPI, submits UTR via POST /api/premium/request. Verify the payment in your UPI app, then approve (generates a code and emails it if SMTP is configured):

    curl -X POST https://opal-music-664763866138.asia-south1.run.app/api/premium/approve -H "Content-Type: application/json" -H "x-admin-token: YOUR_ADMIN_TOKEN" -d "{"requestId":"REQUEST_ID"}"

Admin token is in env OPAL_ADMIN_TOKEN (never commit it). Email needs SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM env vars (free options: Brevo, Resend, or Gmail app password). Without SMTP, approve returns the code in the response and emailSent=false. Requests/codes persist in OPAL_REQUESTS_FILE (default /tmp, lost on instance restart - MVP limit).
