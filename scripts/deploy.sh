#!/usr/bin/env bash
# Free manual deploy for Opal to Cloud Run. No auto-deploy: pushing to GitHub
# does not update the live site. Run from the repository root.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "Building the Rust server and Rust/Wasm client ..."
npm run build

echo "Deploying opal-music to Cloud Run (asia-south1) ..."
gcloud run deploy opal-music --source . --project waking-aquifer-sbcxw --region asia-south1 --port 8080 --cpu 1 --memory 512Mi --concurrency 80 --timeout 300 --max-instances 1 --min-instances 0 --ingress all --allow-unauthenticated

echo "Health check: https://opal-music-664763866138.asia-south1.run.app/api/health"
curl -sS -w "\nhealth_http=%{http_code}\n" https://opal-music-664763866138.asia-south1.run.app/api/health
echo "Done: https://opal-music-664763866138.asia-south1.run.app"
