#!/usr/bin/env bash
# Build the native Rust server and the no-std Rust/Wasm browser controller.
set -euo pipefail
cd "$(dirname "$0")/.."

RUSTC_BIN="${RUSTC:-}"
if [[ -z "$RUSTC_BIN" ]]; then
  if command -v rustc >/dev/null 2>&1; then RUSTC_BIN="$(command -v rustc)"
  elif [[ -x .cache/rust/bin/rustc ]]; then RUSTC_BIN="$PWD/.cache/rust/bin/rustc"
  else
    echo "Rust compiler not found. Install Rust or set RUSTC to its path." >&2
    exit 1
  fi
fi

mkdir -p target/release
"$RUSTC_BIN" --edition=2021 rust/server/main.rs -O -o target/release/opal-server

WASM_LIB_DIR="${WASM_LIB_DIR:-$PWD/.cache/wasm-test}"
if [[ -f "$WASM_LIB_DIR/core/libcore.rlib" && -f "$WASM_LIB_DIR/alloc/liballoc.rlib" && -f "$WASM_LIB_DIR/builtins/libcompiler_builtins.rlib" ]]; then
  # The sandbox toolchain is intentionally dependency-free. These rlibs are
  # built from the matching Rust source and let the no-std client compile
  # without downloading crates or a second Rust toolchain.
  "$RUSTC_BIN" --edition=2021 --crate-name opal_web --crate-type cdylib \
    rust/web/src/lib.rs --target wasm32-unknown-unknown \
    -C panic=abort -C opt-level=s \
    -L "dependency=$WASM_LIB_DIR/core" \
    -L "dependency=$WASM_LIB_DIR/builtins" \
    -L "dependency=$WASM_LIB_DIR/alloc" \
    --extern "core=$WASM_LIB_DIR/core/libcore.rlib" \
    --extern "alloc=$WASM_LIB_DIR/alloc/liballoc.rlib" \
    --extern "compiler_builtins=$WASM_LIB_DIR/builtins/libcompiler_builtins.rlib" \
    -o public/opal-web.wasm
else
  # Normal Rust installations can use the standard wasm32 target instead of
  # the sandbox's manually assembled rlibs.
  CARGO_BIN="${CARGO:-}"
  if [[ -z "$CARGO_BIN" ]]; then
    if command -v cargo >/dev/null 2>&1; then CARGO_BIN="$(command -v cargo)"
    elif [[ -x .cache/rust/bin/cargo ]]; then CARGO_BIN="$PWD/.cache/rust/bin/cargo"
    else
      echo "Wasm target libraries not found. Install wasm32-unknown-unknown or set WASM_LIB_DIR." >&2
      exit 1
    fi
  fi
  CARGO_HOME="${CARGO_HOME:-$PWD/.cache/cargo}" CARGO_NET_OFFLINE=true \
    "$CARGO_BIN" build --release -p opal-web --target wasm32-unknown-unknown
  cp target/wasm32-unknown-unknown/release/opal_web.wasm public/opal-web.wasm
fi

echo "Built target/release/opal-server and public/opal-web.wasm"
