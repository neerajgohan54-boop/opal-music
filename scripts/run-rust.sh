#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ! -x target/release/opal-server ]]; then
  bash scripts/build-rust.sh
fi
exec target/release/opal-server
