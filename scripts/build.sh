#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="${HOME}/.cargo/bin:${PATH}"
cd "$ROOT"

echo "== wasm-pack"
wasm-pack build crates/f1dash-core --target web --release --out-dir "$ROOT/web/classic/wasm"

WASM="$ROOT/web/classic/wasm/f1dash_core_bg.wasm"
if command -v wasm-opt >/dev/null; then
  echo "== wasm-opt"
  if wasm-opt -Oz --enable-bulk-memory --enable-sign-ext --enable-nontrapping-float-to-int --strip-debug -o "$WASM.opt" "$WASM"; then
    mv "$WASM.opt" "$WASM"
  else
    echo "wasm-opt skipped (feature mismatch)"
    rm -f "$WASM.opt"
  fi
fi

# Drop npm packaging leftovers; keep the glue + wasm only
rm -f "$ROOT/web/classic/wasm/.gitignore" "$ROOT/web/classic/wasm/package.json" "$ROOT/web/classic/wasm/README.md" \
      "$ROOT/web/classic/wasm/"*.d.ts "$ROOT/web/classic/wasm/LICENSE" || true

# GitHub Pages serves /docs
echo "== docs/"
rm -rf "$ROOT/docs"
mkdir -p "$ROOT/docs"
# copy site, following no extra junk
cp -a "$ROOT/web/." "$ROOT/docs/"
# do not publish empty placeholder packs
find "$ROOT/docs/classic/data" -name "*.json" -size 0 -delete 2>/dev/null || true

ls -lh "$ROOT/docs/classic/wasm/f1dash_core_bg.wasm" "$ROOT/docs/classic/wasm/f1dash_core.js"
echo "build ok"
