#!/usr/bin/env bash
# Build the Rust/WebAssembly app into web/app/pkg (served at /Slipstream/app/) and mirror web/ into docs/.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="${HOME}/.cargo/bin:${PATH}"
cd "$ROOT"
python3 scripts/make_app_tracks.py
python3 scripts/make_app_elevation.py  # build-time elevation (OpenF1 z, cached); the app never calls OpenF1
cargo build -p slipstream-app --target wasm32-unknown-unknown --release
rm -rf web/app/pkg
wasm-bindgen --target web --no-typescript --out-dir web/app/pkg target/wasm32-unknown-unknown/release/slipstream_app.wasm
OPT="$(command -v wasm-opt || ls "$HOME"/tools/binaryen-*/bin/wasm-opt "$HOME"/.cache/worker-build/*/bin/wasm-opt 2>/dev/null | head -1 || true)"
if [ -n "$OPT" ]; then
  "$OPT" -Oz --enable-bulk-memory --enable-sign-ext --enable-nontrapping-float-to-int --enable-mutable-globals --enable-reference-types \
    -o web/app/pkg/slipstream_app_bg.opt.wasm web/app/pkg/slipstream_app_bg.wasm && mv web/app/pkg/slipstream_app_bg.opt.wasm web/app/pkg/slipstream_app_bg.wasm
fi
ls -lh web/app/pkg
mkdir -p docs/app
rm -rf docs/app
cp -a web/app docs/app
cp web/index.html web/landing.css docs/
echo "app build ok"
