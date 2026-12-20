#!/usr/bin/env python3
"""Prepare the pinned PancakeSlicer C++ engine for the OrcaWasm Emscripten builder.

This applies build-compatibility changes in the ephemeral checkout used by CI.
The source commits and transformations are pinned and version-controlled here.
"""
from __future__ import annotations

import argparse
import re
from pathlib import Path


def replace_once(path: Path, old: str, new: str, description: str) -> None:
    text = path.read_text(encoding="utf-8")
    count = text.count(old)
    if count != 1:
        raise SystemExit(f"{description}: expected one exact match in {path}, found {count}")
    path.write_text(text.replace(old, new, 1), encoding="utf-8")


def regex_replace_once(path: Path, pattern: str, replacement: str, description: str) -> None:
    text = path.read_text(encoding="utf-8")
    updated, count = re.subn(pattern, replacement, text, count=1, flags=re.MULTILINE | re.DOTALL)
    if count != 1:
        raise SystemExit(f"{description}: expected one regex match in {path}, found {count}")
    path.write_text(updated, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--builder", type=Path, required=True)
    parser.add_argument("--engine", type=Path, required=True)
    args = parser.parse_args()

    builder = args.builder.resolve()
    engine = args.engine.resolve()
    if not (builder / "scripts/build-local-wsl.sh").is_file():
        raise SystemExit(f"OrcaWasm builder not found: {builder}")
    if not (engine / "src/libslic3r/CMakeLists.txt").is_file():
        raise SystemExit(f"PancakeSlicer engine not found: {engine}")

    build_script = builder / "scripts/build-local-wsl.sh"
    old_checkout = """if [ -d orca/.git ]; then
  echo "[checkout] orca already present — skip"
else
  rm -rf orca
  git clone --depth 1 --branch "$ORCA_VERSION" \\
    https://github.com/SoftFever/OrcaSlicer.git \\
    orca
fi"""
    new_checkout = """if [ -z "$PANCAKE_ENGINE_SOURCE" ] || [ ! -f "$PANCAKE_ENGINE_SOURCE/CMakeLists.txt" ]; then
  echo "PANCAKE_ENGINE_SOURCE must point to the pinned PancakeSlicer/engine checkout" >&2
  exit 1
fi
rm -rf orca
ln -s "$PANCAKE_ENGINE_SOURCE" orca"""
    replace_once(build_script, old_checkout, new_checkout, "Pancake engine checkout")

    build_text = build_script.read_text(encoding="utf-8")
    build_text, count = re.subn(
        r'STAMP="\\$\\{INSTALL\\}/\\.math_built_mt_native_eh_v1"',
        'STAMP="$INSTALL/.math_built_mt_native_eh_v2"',
        build_text,
        count=1,
    )
    if count != 1:
        raise SystemExit("Could not find the existing CGAL dependency cache stamp")
    if build_text.count("CGAL_VERSION=5.6.2") != 1:
        raise SystemExit("Could not find the builder's pinned CGAL 5.6.2 version")
    build_text = build_text.replace("CGAL_VERSION=5.6.2", "CGAL_VERSION=6.2.1", 1)
    configure_anchor = "  -DSLIC3R_STATIC=ON \\\n"
    if build_text.count(configure_anchor) != 1:
        raise SystemExit("Could not locate exactly one WASM CMake SLIC3R_STATIC option")
    build_text = build_text.replace(
        configure_anchor,
        configure_anchor + "  -DSLIC3R_CAD=OFF \\\n",
        1,
    )
    build_script.write_text(build_text, encoding="utf-8")

    # Current Pancake Thread.cpp still calls Linux thread-name APIs that
    # Emscripten does not implement. Add a no-op implementation for WASM.
    thread_cpp = engine / "src/libslic3r/Thread.cpp"
    emscripten_branch = """#elif defined(__EMSCRIPTEN__)

bool set_thread_name(std::thread &, const char *)
{
    return false;
}

bool set_thread_name(boost::thread &, const char *)
{
    return false;
}

bool set_current_thread_name(const char *)
{
    return false;
}

std::optional<std::string> get_current_thread_name()
{
    return std::nullopt;
}

"""
    regex_replace_once(
        thread_cpp,
        r"(#ifdef __APPLE__[\s\S]*?std::optional<std::string> get_current_thread_name\(\)\s*\{\s*return std::nullopt;\s*\}\s*)#else",
        r"\1" + emscripten_branch + "#else",
        "Emscripten thread-name compatibility branch",
    )

    # Keep deterministic fallback values so the existing Emscripten patcher
    # accepts the modern Pancake version of Arachne's parameter structure.
    wall_header = engine / "src/libslic3r/Arachne/WallToolPaths.hpp"
    wall_text = wall_header.read_text(encoding="utf-8")
    replacements = {
        r"(float\s+min_bead_width\s*=\s*)0\.f;": r"\g<1>0.34f;",
        r"(float\s+min_feature_size\s*=\s*)0\.f;": r"\g<1>0.1f;",
        r"(float\s+wall_transition_length\s*=\s*)0\.f;": r"\g<1>0.4f;",
        r"(float\s+wall_transition_filter_deviation\s*=\s*)0\.f;": r"\g<1>0.1f;",
    }
    for pattern, replacement in replacements.items():
        wall_text, count = re.subn(pattern, replacement, wall_text, count=1)
        if count != 1:
            raise SystemExit(f"Could not apply WASM Arachne fallback patch: {pattern}")
    wall_header.write_text(wall_text, encoding="utf-8")
    for field, value in (
        ("min_bead_width", "0.34f"),
        ("min_feature_size", "0.1f"),
        ("wall_transition_length", "0.4f"),
        ("wall_transition_filter_deviation", "0.1f"),
    ):
        if not re.search(r"float\s+" + field + r"\s*=\s*" + re.escape(value), wall_text):
            raise SystemExit(f"Arachne fallback verification failed for {field}")

    # This browser build accepts STL/OBJ. Pancake's Assimp scene importer adds
    # FBX/GLB and textured-scene paths; preserve its API while reporting these
    # unsupported formats instead of linking native Assimp into WebAssembly.
    overrides = builder / "overrides/src/libslic3r/Format"
    overrides.mkdir(parents=True, exist_ok=True)
    (overrides / "AssimpImport.cpp").write_text(
        """#include "AssimpImport.hpp"

namespace Slic3r {
bool load_assimp_textured_model(const std::string &, TexturedMesh &, std::string *error_message)
{
    if (error_message)
        *error_message = "Assimp scene formats are not included in this browser build; use STL or OBJ.";
    return false;
}
}
""",
        encoding="utf-8",
    )

    libslic3r_cmake = engine / "src/libslic3r/CMakeLists.txt"
    cmake_text = libslic3r_cmake.read_text(encoding="utf-8")
    marker = "# WASM Assimp import exclusion (generated by prepare-pancake-wasm.py)"
    if marker not in cmake_text:
        source_dir = chr(36) + "{CMAKE_CURRENT_SOURCE_DIR}"
        overrides_dir = chr(36) + "{ORCA_WEB_OVERRIDES_DIR}"
        cmake_text += (
            "\n\n"
            + marker
            + "\nif(SLIC3R_WASM)\n"
            + "  set_source_files_properties(\n"
            + f'    "{source_dir}/Format/AssimpImport.cpp"\n'
            + "    PROPERTIES HEADER_FILE_ONLY TRUE\n"
            + "  )\n"
            + "  target_sources(libslic3r PRIVATE\n"
            + f'    "{overrides_dir}/src/libslic3r/Format/AssimpImport.cpp"\n'
            + "  )\n"
            + "endif()\n"
        )
        libslic3r_cmake.write_text(cmake_text, encoding="utf-8")

    # CMake module names are case-sensitive on Linux.
    (builder / "cmake/Findassimp.cmake").write_text(
        """if(NOT TARGET assimp::assimp)
  add_library(assimp::assimp INTERFACE IMPORTED GLOBAL)
endif()
set(assimp_FOUND TRUE)
""",
        encoding="utf-8",
    )
    current_list_dir = chr(36) + "{CMAKE_CURRENT_LIST_DIR}"
    (builder / "cmake/FindDraco.cmake").write_text(
        'include("' + current_list_dir + '/Finddraco.cmake")\nset(Draco_FOUND TRUE)\n',
        encoding="utf-8",
    )

    print("Prepared the pinned PancakeSlicer engine for the OrcaWasm Emscripten build.")
    print(f"  Builder: {builder}")
    print(f"  Engine:  {engine}")
    print("  CGAL:    6.2.1")
    print("  CAD:     disabled (not required for FDM slicing)")
    print("  Assimp:  FBX/GLB scene importer excluded; STL/OBJ retained")


if __name__ == "__main__":
    main()
