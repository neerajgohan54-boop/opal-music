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

## Updating Opal (free manual deploy)

Opal is deployed manually from Antigravity to stay free. There is no auto-deploy: pushing to GitHub does not update the live site. Auto-deploy (GitHub Actions + Workload Identity Federation, or Cloud Build) would need the Google Cloud project to be upgraded and given extra permissions/APIs, so it was intentionally not set up.

Free update flow:

1. Edit the app in Antigravity.
2. Commit and push the code (only safe paths - never the config files):

       git status
       git add .gitignore .gcloudignore package.json bun.lock server.js firestore.rules src public desktop README.md scripts/deploy.sh
       git commit -m "Describe the change"
       git push origin main

   Never run git add . blindly here, because /home/antigravity is also the home directory. Add only the safe project paths above (or the specific changed project files).
3. Update the live site with one command from the repo root in Antigravity:

       ./scripts/deploy.sh

   This checks the local config files exist, runs npm run build, deploys to Cloud Run (service opal-music, asia-south1) with the existing settings, then checks /api/health.
   If gcloud prompts to enable Artifact Registry, answer n: on the free Starter-tier project it cannot be enabled, so ask the Antigravity agent in this conversation to deploy the update instead (that is how the current live revisions were deployed). Do not upgrade the project just for this.
4. Open https://opal-music-664763866138.asia-south1.run.app to verify.

Never commit src/yt-client-config.json, firebase-applet-config.json, or .env. They are gitignored, stay only in Antigravity, and are needed locally for the build. public/app.bundle.js is a build artifact, is gitignored, and is rebuilt by the deploy script. .gcloudignore excludes src/ and the config files from the deploy upload, so the pre-built bundle is what ships.


## Opal Premium (₹50/month)

Premium unlocks Full 3D Liquid Glass graphics and Full Disco mode. Free keeps Low/Medium graphics and all playback. Users DM @neeghost on Instagram with OPAL PREMIUM, pay manually, and receive an unlock code.
The server checks codes in POST /api/premium/unlock against the OPAL_PREMIUM_CODES environment variable (comma-separated code values). Set OPAL_PREMIUM_CODES in the Cloud Run environment / Antigravity deploy settings. Never commit code values to this repo. On success the browser stores opal_premium_until (30 days) in localStorage.
This is a manual MVP until Razorpay + Firebase Auth are added. Client-side gating is bypassable by technical users, so treat it as a soft paywall, not DRM.

### Premium payment requests (admin)

Flow: user logs in with Google, pays Rs 50 UPI, submits UTR via POST /api/premium/request. Verify the payment in your UPI app, then approve (generates a code and emails it if SMTP is configured):

    curl -X POST https://opal-music-664763866138.asia-south1.run.app/api/premium/approve -H "Content-Type: application/json" -H "x-admin-token: YOUR_ADMIN_TOKEN" -d "{"requestId":"REQUEST_ID"}"

Admin token is in env OPAL_ADMIN_TOKEN (never commit it). Email needs SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM env vars (free options: Brevo, Resend, or Gmail app password). Without SMTP, approve returns the code in the response and emailSent=false. Requests/codes persist in OPAL_REQUESTS_FILE (default /tmp, lost on instance restart - MVP limit).
