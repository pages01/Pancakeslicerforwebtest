#!/usr/bin/env node
/**
 * Slice a curved-top fixture through the actual Pancake one-slicer API.
 * This is run before a WASM release is published. It fails unless G-code
 * contains non-planar extrusion moves, not merely a non-planar mode setting.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadEngineArtifact, trianglesToStl } from "../wasm-builder/scripts/lib/engine-harness.mjs";

function args(argv) {
  const result = { wasmDir: "wasm-builder/artifacts", profile: null, head: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--wasm-dir") result.wasmDir = argv[++i];
    else if (argv[i] === "--profile") result.profile = argv[++i];
    else if (argv[i] === "--head") result.head = argv[++i];
  }
  if (!result.profile || !result.head) {
    throw new Error("--profile and --head are required");
  }
  return result;
}

function domeStl(radius = 24, rings = 24, segments = 64) {
  const vertices = [[0, 0, radius]];
  const ringIndex = (ring, segment) => 1 + (ring - 1) * segments + (segment % segments);
  for (let ring = 1; ring <= rings; ring++) {
    const theta = (Math.PI / 2) * ring / rings;
    for (let segment = 0; segment < segments; segment++) {
      const phi = (2 * Math.PI * segment) / segments;
      const radial = radius * Math.sin(theta);
      vertices.push([
        radial * Math.cos(phi),
        radial * Math.sin(phi),
        radius * Math.cos(theta)
      ]);
    }
  }
  const faces = [];
  for (let segment = 0; segment < segments; segment++) {
    faces.push([0, ringIndex(1, segment), ringIndex(1, segment + 1)]);
  }
  for (let ring = 1; ring < rings; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const a = ringIndex(ring, segment);
      const b = ringIndex(ring, segment + 1);
      const c = ringIndex(ring + 1, segment + 1);
      const d = ringIndex(ring + 1, segment);
      faces.push([a, d, b], [b, d, c]);
    }
  }
  const bottomCenter = vertices.length;
  vertices.push([0, 0, 0]);
  for (let segment = 0; segment < segments; segment++) {
    faces.push([
      bottomCenter,
      ringIndex(rings, segment + 1),
      ringIndex(rings, segment)
    ]);
  }
  return trianglesToStl(vertices, faces);
}

function hasVariableHeightExtrusion(gcode) {
  let z = 0;
  let e = 0;
  let xyzAbsolute = true;
  let eAbsolute = true;
  let variableHeightMoves = 0;
  const zValues = new Set();
  const tokenPattern = /([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/gi;
  for (const raw of gcode.split(/\r?\n/)) {
    const line = raw.split(";")[0].trim();
    if (!line) continue;
    const command = line.match(/^([GMT]\d+)/i)?.[1]?.toUpperCase();
    if (!command) continue;
    const values = new Map();
    for (const match of line.slice(command.length).matchAll(tokenPattern)) {
      const value = Number(match[2]);
      if (Number.isFinite(value)) values.set(match[1].toUpperCase(), value);
    }
    if (command === "G90") { xyzAbsolute = true; continue; }
    if (command === "G91") { xyzAbsolute = false; continue; }
    if (command === "M82") { eAbsolute = true; continue; }
    if (command === "M83") { eAbsolute = false; continue; }
    if (command === "G92") {
      if (values.has("Z")) z = values.get("Z");
      if (values.has("E")) e = values.get("E");
      continue;
    }
    if (command !== "G0" && command !== "G1") continue;
    const nextZ = values.has("Z")
      ? (xyzAbsolute ? values.get("Z") : z + values.get("Z"))
      : z;
    let extrusionDelta = 0;
    if (values.has("E")) {
      const nextE = values.get("E");
      extrusionDelta = eAbsolute ? nextE - e : nextE;
      e = eAbsolute ? nextE : e + nextE;
    }
    if (extrusionDelta > 1e-6 && values.has("Z") && Math.abs(nextZ - z) > 1e-4) {
      variableHeightMoves++;
      zValues.add(Math.round(nextZ * 10000) / 10000);
    }
    z = nextZ;
  }
  return { variableHeightMoves, distinctExtrusionZ: zValues.size };
}

async function main() {
  const options = args(process.argv.slice(2));
  const profile = JSON.parse(readFileSync(resolve(options.profile), "utf8"));
  const headSnapshot = JSON.parse(readFileSync(resolve(options.head), "utf8"));
  if (profile.schema !== "pancakeslicer.browser-printer-profile.v1" ||
      profile.printer?.settings?.nonplanar_head !== "flashforge-ad5m" ||
      headSnapshot.reference !== "flashforge-ad5m" ||
      headSnapshot.envelope?.calibrated !== false) {
    throw new Error("The AD5M profile and uncalibrated head snapshot did not pass identity checks.");
  }
  const filament = profile.filaments?.PLA;
  if (!filament?.settings) throw new Error("The AD5M profile has no PLA preset.");

  console.log("[nonplanar-smoke] loading Pancake WASM engine…");
  const { artifact, runtime } = await loadEngineArtifact(options.wasmDir, "slicer-mt");
  const engine = await artifact.createEngine({ runtime });
  const session = await engine.createSession();
  try {
    const config = {
      ...profile.printer.settings,
      ...profile.process.settings,
      ...filament.settings,
      bed_size_x: 220,
      bed_size_y: 220,
      printable_height: 220,
      nozzle_diameter: ["0.4"],
      layer_height: 0.2,
      initial_layer_print_height: 0.2,
      nonplanar_mode: "nonplanar_top",
      nonplanar_top_shells: 3,
      nonplanar_curved_top_layers: 3,
      nonplanar_head: "flashforge-ad5m",
      nonplanar_head_snapshot: JSON.stringify(headSnapshot),
      // Warn mode lets CI inspect curved output even when this inferred head
      // envelope reports a possible touch. The deployed app uses block mode.
      nonplanar_collision_check: "warn"
    };
    await session.init(new TextEncoder().encode(JSON.stringify(config)));

    const mesh = domeStl();
    const manifest = {
      schemaVersion: "0.7.0",
      plates: [{ id: "plate-0", label: "AD5M curved dome smoke", index: 0 }],
      meshes: [{
        id: "mesh-dome",
        format: "stl",
        dataRange: { offset: 0, length: mesh.byteLength }
      }],
      objects: [{ id: "object-dome", meshId: "mesh-dome", extruderId: 0 }],
      instances: [{
        id: "instance-dome",
        objectId: "object-dome",
        plateId: "plate-0",
        transform: { matrix: [
          1, 0, 0, 0,
          0, 1, 0, 0,
          0, 0, 1, 0,
          0, 0, 0, 1
        ] }
      }],
      modifierVolumes: []
    };
    await session.setObjects(mesh, manifest);
    console.log("[nonplanar-smoke] slicing curved dome with AD5M profile…");
    const result = await session.slice({
      schemaVersion: "0.7.0",
      plateSelection: "selected",
      plateIds: ["plate-0"],
      includeGcode: true,
      includeStatistics: true
    });
    const plate = result?.plateResults?.find((entry) => entry.plateId === "plate-0");
    const asset = plate?.assets?.find((entry) => entry.kind === "gcode");
    if (!asset) throw new Error("Pancake returned no G-code asset for the curved dome.");
    const bytes = await session.getAsset(asset.id);
    const gcode = new TextDecoder().decode(bytes);
    if (gcode.length < 1000 || !/\nG1\s/.test("\n" + gcode)) {
      throw new Error("Pancake returned empty or invalid G-code.");
    }
    if (!/pancakeslicer_build\s*=/.test(gcode) ||
        !/nonplanar_clearance_mode\s*=/.test(gcode)) {
      throw new Error("G-code is missing PancakeSlicer non-planar metadata.");
    }
    const curvedSurfaces = gcode.match(/;\\s*nonplanar_curved_surfaces\\s*=\\s*(\\d+)\\/(\\d+)/);
    const curvedLength = gcode.match(/;\\s*curved_extrusion_length_mm\\s*=\\s*([0-9]+(?:\\.[0-9]+)?)/);
    if (!curvedSurfaces || Number(curvedSurfaces[1]) < 1) {
      throw new Error("Pancake did not keep any curved top surfaces: " + (gcode.match(/;\\s*planar_fallback_reason\\s*=\\s*(.+)/)?.[1] || "no curved-surface report"));
    }
    if (!curvedLength || Number(curvedLength[1]) <= 0) {
      throw new Error("Pancake did not report any curved extrusion length.");
    }
    const motion = hasVariableHeightExtrusion(gcode);
    if (motion.variableHeightMoves < 8 || motion.distinctExtrusionZ < 5) {
      throw new Error(
        "The dome slice did not emit enough variable-height extrusion moves: " +
        JSON.stringify(motion)
      );
    }
    console.log("[nonplanar-smoke] PASS " + JSON.stringify({
      bytes: bytes.byteLength,
      curvedSurfacesKept: Number(curvedSurfaces[1]),
      curvedSurfacesTotal: Number(curvedSurfaces[2]),
      curvedExtrusionLengthMm: Number(curvedLength[1]),
      variableHeightMoves: motion.variableHeightMoves,
      distinctExtrusionZ: motion.distinctExtrusionZ,
      warnings: plate.warnings?.length ?? 0
    }));
  } finally {
    if (typeof session.dispose === "function") await session.dispose();
    if (typeof engine.dispose === "function") await engine.dispose();
  }
}

main().catch((error) => {
  console.error("[nonplanar-smoke] FAIL", error);
  process.exitCode = 1;
});
