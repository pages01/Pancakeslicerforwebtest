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
    if build_text.count(".math_built_mt_native_eh_v1") != 1:
        raise SystemExit("Could not find the existing CGAL dependency cache stamp")
    build_text = build_text.replace(
        ".math_built_mt_native_eh_v1",
        ".math_built_mt_native_eh_v2",
        1,
    )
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
    # CGAL is header-only. Install its configured headers and CMake package
    # directly; using the generated build-system install target can pull in
    # unrelated default targets and waste substantial time on a clean runner.
    cgal_install_command = "cmake --build /tmp/cgal-build --target install"
    if build_text.count(cgal_install_command) != 1:
        raise SystemExit("Could not locate exactly one CGAL install command")
    build_text = build_text.replace(
        cgal_install_command,
        "cmake --install /tmp/cgal-build",
        1,
    )
    build_script.write_text(build_text, encoding="utf-8")

    # OrcaWasm's upstream patcher rewrites WallToolPaths.cpp after the engine
    # checkout is prepared. Re-apply the Emscripten size_t fix immediately
    # after that patcher, so the actual source compiled by Ninja is corrected.
    patcher_anchor = "python3 patches/apply.py" + chr(10) + ")"
    patcher_hook = """python3 patches/apply.py
# Emscripten has a 32-bit size_t while coord_t is 64-bit. The upstream
# patcher rewrites this file, so apply the size_t-safe saturation after it.
python3 - <<'PY'
from pathlib import Path
path = Path("orca/src/libslic3r/Arachne/WallToolPaths.cpp")
old = "    const size_t max_bead_count = (inset_count < std::numeric_limits<coord_t>::max() / 2) ? 2 * inset_count : std::numeric_limits<coord_t>::max();"
new = "    const size_t max_bead_count = inset_count <= std::numeric_limits<size_t>::max() / 2 ? 2 * inset_count : std::numeric_limits<size_t>::max();"
text = path.read_text(encoding="utf-8")
if text.count(old) == 1:
    path.write_text(text.replace(old, new, 1), encoding="utf-8")
    print("[pancake-wasm-patch] applied Emscripten-safe Arachne size_t limit")
elif text.count(new) == 1:
    print("[pancake-wasm-patch] Arachne size_t limit already corrected before post-patcher hook")
else:
    raise SystemExit(
        "Expected one original or corrected Arachne bead-count expression after OrcaWasm patching; "
        f"found original={text.count(old)}, corrected={text.count(new)}"
    )
PY
)"""
    if build_text.count(patcher_anchor) != 1:
        raise SystemExit("Could not locate the OrcaWasm source patcher hook")
    build_text = build_text.replace(patcher_anchor, patcher_hook, 1)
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
    # Keep the builder's Arachne guard patch compatible with this newer
    # upstream struct. Its verifier looks for the exact canonical first field;
    # normalise all fields and retain non-zero, profile-equivalent defaults.
    defaults = (
        ("float", "min_bead_width", "0.34f"),
        ("float", "min_feature_size", "0.1f"),
        ("float", "min_length_factor", "0.5f"),
        ("float", "wall_transition_length", "0.4f"),
        ("float", "wall_transition_angle", "10.f"),
        ("float", "wall_transition_filter_deviation", "0.1f"),
        ("int", "wall_distribution_count", "1"),
        ("bool", "is_top_or_bottom_layer", "false"),
    )
    for field_type, field_name, value in defaults:
        pattern = (
            r"^([ \\t]*)" + re.escape(field_type) + r"[ \\t]+"
            + re.escape(field_name) + r"[ \\t]*=.*;[ \\t]*$"
        )
        wall_text, count = re.subn(
            pattern,
            lambda match, t=field_type, n=field_name, v=value: (
                match.group(1) + t + "   " + n + " = " + v + ";"
            ),
            wall_text,
            count=1,
            flags=re.MULTILINE,
        )
        if count != 1:
            raise SystemExit(f"Could not normalize Arachne parameter: {field_name}")
    wall_header.write_text(wall_text, encoding="utf-8")
    for field_type, field_name, value in defaults:
        expected = f"{field_type}   {field_name} = {value};"
        if expected not in wall_text:
            raise SystemExit(f"Arachne fallback verification failed for {field_name}")

    # The pinned Pancake source uses an older TBB.cmake conditional layout
    # than OrcaWasm's patcher expects. Insert the same Emscripten-specific
    # oneTBB native-EH patch command into that current layout before running
    # the upstream compatibility patcher.
    tbb_cmake = engine / "deps/TBB/TBB.cmake"
    tbb_text = tbb_cmake.read_text(encoding="utf-8")
    tbb_anchor = """if (MSVC)
    set(_patch_command ${CMAKE_COMMAND} -E copy ${CMAKE_CURRENT_LIST_DIR}/MSVC.cmake ./cmake/compilers/MSVC.cmake)
elseif (FLATPAK AND "${CMAKE_CXX_COMPILER_ID}" STREQUAL "GNU")
    set(_patch_command ${CMAKE_COMMAND} -E copy ${CMAKE_CURRENT_LIST_DIR}/GNU.cmake ./cmake/compilers/GNU.cmake)
else()
    set(_patch_command "")
endif()"""
    tbb_branch = """if (EMSCRIPTEN)
    set(_patch_command ${CMAKE_COMMAND} -DTBB_SOURCE_DIR=<SOURCE_DIR> -P ${CMAKE_CURRENT_LIST_DIR}/wasm-exceptions.cmake)
elseif (MSVC)
    set(_patch_command ${CMAKE_COMMAND} -E copy ${CMAKE_CURRENT_LIST_DIR}/MSVC.cmake ./cmake/compilers/MSVC.cmake)
elseif (FLATPAK AND "${CMAKE_CXX_COMPILER_ID}" STREQUAL "GNU")
    set(_patch_command ${CMAKE_COMMAND} -E copy ${CMAKE_CURRENT_LIST_DIR}/GNU.cmake ./cmake/compilers/GNU.cmake)
else()
    set(_patch_command "")
endif()"""
    if "${CMAKE_CURRENT_LIST_DIR}/wasm-exceptions.cmake" not in tbb_text:
        replace_once(tbb_cmake, tbb_anchor, tbb_branch, "Emscripten oneTBB patch command")
    if "${CMAKE_CURRENT_LIST_DIR}/wasm-exceptions.cmake" not in tbb_cmake.read_text(encoding="utf-8"):
        raise SystemExit("Emscripten oneTBB patch command verification failed")

    # Emscripten uses a 32-bit size_t while coord_t is 64-bit. The upstream
    # bead-count guard compares size_t against a 64-bit limit and is rejected
    # under the builder's -Werror flags. Saturate using size_t's own limit.
    wall_tool_paths = engine / "src/libslic3r/Arachne/WallToolPaths.cpp"
    replace_once(
        wall_tool_paths,
        "    const size_t max_bead_count = (inset_count < std::numeric_limits<coord_t>::max() / 2) ? 2 * inset_count : std::numeric_limits<coord_t>::max();",
        "    const size_t max_bead_count = inset_count <= std::numeric_limits<size_t>::max() / 2 ? 2 * inset_count : std::numeric_limits<size_t>::max();",
        "Emscripten-safe Arachne bead-count limit",
    )

    # The upstream engine unconditionally asks for a native CPython 3.12.13
    # interpreter plus Development.Embed, but the browser FDM slicer does not
    # link any Python embedding target. pybind11::embed is only declared here
    # and is not linked by the slicing targets. Keep the target available for
    # CMake compatibility while avoiding an unnecessary host-Python dependency
    # that cannot be satisfied by the Emscripten toolchain.
    engine_cmake = engine / "CMakeLists.txt"
    python_find = """find_package(Python3 ${_bundled_python_version} EXACT REQUIRED
    COMPONENTS Interpreter Development.Embed
)"""
    python_wasm = """if (SLIC3R_WASM)
    if (NOT TARGET Python3::Python)
        add_library(Python3::Python INTERFACE IMPORTED)
    endif()
else()
    find_package(Python3 ${_bundled_python_version} EXACT REQUIRED
        COMPONENTS Interpreter Development.Embed
    )
endif()"""
    replace_once(
        engine_cmake,
        python_find,
        python_wasm,
        "Skip unused native Python embedding dependency for browser builds",
    )

    # This browser build accepts STL/OBJ. Pancake's Assimp scene importer adds
    # FBX/GLB and textured-scene paths; preserve its API while reporting these
    # unsupported formats instead of linking native Assimp into WebAssembly.
    # Texture-painting sources depend on OpenCV and are not needed for the
    # STL/OBJ geometry-only workflow supported by this browser build.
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
            + f'    "{source_dir}/TexturePainting.cpp"\n'
            + f'    "{source_dir}/ObjColorUtils.cpp"\n'
            + f'    "{source_dir}/TextureToColor/TextureToColor.cpp"\n'
            + f'    "{source_dir}/TextureToColor/ColorUtils.cpp"\n'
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
