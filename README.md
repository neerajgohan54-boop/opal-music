# Opal

Opal is a 3D liquid-glass music web app with listening parties.

Live: https://opal-music-664763866138.asia-south1.run.app

## Run locally

```bash
bun install # or: npm install
bun run build
node server.js
```

## Configuration

These local files and environment variables are required locally and must never be committed:

- src/yt-client-config.json
- firebase-applet-config.json
- .env
- YOUTUBE_API_KEY
- OPAL_SESSION_SECRET

## Updating Opal

Edit Opal in Antigravity, then run these commands in the Antigravity terminal from /home/antigravity:

```bash
git status
git add .gitignore .gcloudignore package.json bun.lock server.js firestore.rules src public desktop README.md
git commit -m "describe change"
git push
```

Never run git add . blindly here, because /home/antigravity is also the home directory. Add only the safe project paths listed above (or the specific changed project files).

Excluded local config files (src/yt-client-config.json, firebase-applet-config.json, and .env) must stay local and never be committed. public/app.bundle.js is a build artifact, is gitignored, and is rebuilt with bun run build.

Live deployment is currently Cloud Run (https://opal-music-664763866138.asia-south1.run.app). Pushing to GitHub does not deploy it; redeploying to Cloud Run is a separate step after pushing.
