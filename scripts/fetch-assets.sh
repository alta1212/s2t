#!/usr/bin/env bash
# Downloads the tinyasr engine (WASM) and models into public/.
# Usage: scripts/fetch-assets.sh [model ...]   default: vi en-ru-uk   ("all" models: see src/languages.ts)
# A model that is not here is loaded from dkaraush.github.io on first use.
set -euo pipefail
cd "$(dirname "$0")/.."
SITE=https://dkaraush.github.io/tinyasr
mkdir -p public/engine public/models
get() {
  [ -s "$2" ] && return
  echo "↓ $2"; curl -fL --retry 3 -sS "$1" -o "$2.part"; mv "$2.part" "$2"
}
for f in tinyasr tinyasr-relaxed tinyasr-mt tinyasr-mt-relaxed; do get "$SITE/web/$f.wasm" "public/engine/$f.wasm"; done
[ $# -gt 0 ] || set -- vi en-ru-uk
for f in silero_vad.onnx tinypar.tpar tinylid.bin "${@/%/.tzf}"; do get "$SITE/models/$f.gz" "public/models/$f.gz"; done
