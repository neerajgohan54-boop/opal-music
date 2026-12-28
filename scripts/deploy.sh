#!/usr/bin/env bash
# Free manual deploy for Opal to Cloud Run.
# No auto-deploy: pushing to GitHub does not update the live site.
# Run ./scripts/deploy.sh from Antigravity to update the live site.
# Note: gcloud --source may prompt to enable Artifact Registry. On the free Starter-tier project that cannot be enabled, so answer n and ask the Antigravity agent to deploy instead (its deploy path created the current revisions). Do not upgrade just for this.
# Never commit src/yt-client-config.json or firebase-applet-config.json;
# they stay local (gitignored) and are only needed for the local build.
set -euo pipefail
cd "$(dirname "$0")/.."

for f in src/yt-client-config.json firebase-applet-config.json; do
  if [ -f "$f" ]; then :; else
    echo "ERROR: missing local config file: $f" >&2
    echo "Restore it locally in Antigravity (never commit it), then re-run." >&2
    exit 1
  fi
done

echo "Building public/app.bundle.js ..."
npm run build

if [ -s public/app.bundle.js ]; then :; else
  echo "ERROR: public/app.bundle.js missing or empty after build" >&2
  exit 1
fi

echo "Deploying opal-music to Cloud Run (asia-south1) ..."
gcloud run deploy opal-music --source . --project waking-aquifer-sbcxw --region asia-south1 --port 8080 --cpu 1 --memory 512Mi --concurrency 80 --timeout 300 --max-instances 1 --min-instances 0 --ingress all --allow-unauthenticated

echo "Health check: https://opal-music-664763866138.asia-south1.run.app/api/health"
curl -sS -w "\nhealth_http=%{http_code}\n" https://opal-music-664763866138.asia-south1.run.app/api/health
echo "Done: https://opal-music-664763866138.asia-south1.run.app"
