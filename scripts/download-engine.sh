#!/usr/bin/env bash
set -euo pipefail

ENGINE_TAG="wasm-v2.4.2-patch29-multithreaded"
ENGINE_BASE="https://github.com/Hiosdra/OrcaWasm/releases/download/${ENGINE_TAG}"
DEST="public/wasm/orca"

mkdir -p "${DEST}"
curl --fail --location --retry 3 "${ENGINE_BASE}/slicer-mt.js" --output "${DEST}/slicer-mt.js"
curl --fail --location --retry 3 "${ENGINE_BASE}/slicer-mt.wasm" --output "${DEST}/slicer-mt.wasm"
curl --fail --location --retry 3 "https://raw.githubusercontent.com/Hiosdra/OrcaWasm/master/LICENSE" --output "${DEST}/LICENSE.txt"
curl --fail --location --retry 3 "https://raw.githubusercontent.com/Hiosdra/OrcaWasm/master/NOTICE.md" --output "${DEST}/NOTICE.md"

test -s "${DEST}/slicer-mt.js"
test -s "${DEST}/slicer-mt.wasm"
test -s "${DEST}/LICENSE.txt"
test -s "${DEST}/NOTICE.md"
echo "Downloaded OrcaSlicer WASM engine ${ENGINE_TAG} into ${DEST}"
