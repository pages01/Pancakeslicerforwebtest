#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
upstream="$root/upstream"
toolchain="${EMSDK:?EMSDK must be set by setup-emsdk}/upstream/emscripten/cmake/Modules/Platform/Emscripten.cmake"
deps_build="$root/build/wasm-deps"
engine_build="$root/build/wasm-engine"
jobs="${BUILD_JOBS:-2}"

test -f "$upstream/engine/CMakeLists.txt"
test -f "$toolchain"

cmake -S "$upstream/engine/deps" -B "$deps_build" -G Ninja \
  -DCMAKE_TOOLCHAIN_FILE="$toolchain" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
  -DSLIC3R_GUI=OFF \
  -DSLIC3R_CAD=OFF \
  -DDESTDIR="$deps_build/OrcaSlicer_dep"

mapfile -t requested_targets < <(tr ' ' '\n' < "$upstream/.github/scripts/build/deps-targets.txt")
available_targets=()
for target in "${requested_targets[@]}"; do
  if ninja -C "$deps_build" -t targets all | grep -Fq "$target:"; then
    available_targets+=("$target")
  else
    printf 'Skipping unavailable optional dependency target: %s\n' "$target"
  fi
done
test "${#available_targets[@]}" -gt 0
cmake --build "$deps_build" --target "${available_targets[@]}" --parallel "$jobs"

link_flags="-sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=268435456 -sMAXIMUM_MEMORY=2147483648 -sSTACK_SIZE=16777216 -sFORCE_FILESYSTEM=1 -sEXPORTED_RUNTIME_METHODS=FS,callMain -sINVOKE_RUN=0 -sEXIT_RUNTIME=0"

emcmake cmake -S "$upstream/engine" -B "$engine_build" -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_PREFIX_PATH="$deps_build/OrcaSlicer_dep/usr/local" \
  -DDEP_BUILD_DIR="$deps_build" \
  -DSLIC3R_STATIC=ON \
  -DSLIC3R_GUI=OFF \
  -DSLIC3R_CAD=OFF \
  -DSLIC3R_PCH=OFF \
  -DSLIC3R_WARNINGS=OFF \
  -DBUILD_TESTS=OFF \
  -DSLIC3R_BUILD_SLICE_TOOL=ON \
  -DORCA_TOOLS=OFF \
  -DCMAKE_EXE_LINKER_FLAGS="$link_flags"

cmake --build "$engine_build" --target nonplanar_slice_tool --parallel "$jobs"

mkdir -p "$root/build/wasm-artifact"
find "$engine_build" -type f \\( -name 'nonplanar_slice_tool.js' -o -name 'nonplanar_slice_tool.wasm' \\) -exec cp {} "$root/build/wasm-artifact/" \\;
test -s "$root/build/wasm-artifact/nonplanar_slice_tool.js"
test -s "$root/build/wasm-artifact/nonplanar_slice_tool.wasm"
