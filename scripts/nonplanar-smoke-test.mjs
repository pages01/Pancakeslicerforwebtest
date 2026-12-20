#!/usr/bin/env node
/**
 * Real PancakeSlicer non-planar regression test for the browser WASM build.
 *
 * Slices a small flat-bottom dome with the Adventurer 5M printer profile and
 * its upstream head-envelope snapshot. The test requires the engine's own
 * curved-surface report and curved extrusion length to be nonzero; a planar
 * slice that merely accepts non-planar configuration does not pass.
 */
import { readFileSync } from "node:fs";
import {
  loadEngineArtifact,
  trianglesToStl,
} from "../wasm-builder/scripts/lib/engine-harness.mjs";

const wasmDir = process.argv.includes("--wasm-dir")
  ? process.argv[process.argv.indexOf("--wasm-dir") + 1]
  : "artifacts";
const profilePath = new URL("../public/profiles/flashforge-ad5m-0.4.json", import.meta.url);
const snapshotPath = new URL("../public/profiles/nonplanar/flashforge-ad5m-snapshot.json", import.meta.url);

function makeDomeStl(radius = 12, segments = 40, rings = 16) {
  const vertices = [[0, 0, 0]];
  const ringIndices = [];
  for (let ring = 0; ring < rings; ring += 1) {
    const phi = (ring / rings) * Math.PI / 2;
    const radial = radius * Math.cos(phi);
    const z = radius * Math.sin(phi);
    const indices = [];
    for (let segment = 0; segment < segments; segment += 1) {
      const theta = (segment / segments) * Math.PI * 2;
      indices.push(vertices.length);
      vertices.push([radial * Math.cos(theta), radial * Math.sin(theta), z]);
    }
    ringIndices.push(indices);
  }

  const apex = vertices.length;
  vertices.push([0, 0, radius]);
  const faces = [];
  const first = ringIndices[0];

  // Flat bottom disk, outward normal toward -Z.
  for (let segment = 0; segment < segments; segment += 1) {
    const next = (segment + 1) % segments;
    faces.push([0, first[next], first[segment]]);
  }

  // Curved dome surface, consistently wound outward.
  for (let ring = 0; ring < rings - 1; ring += 1) {
    const lower = ringIndices[ring];
    const upper = ringIndices[ring + 1];
    for (let segment = 0; segment < segments; segment += 1) {
      const next = (segment + 1) % segments;
      const a = lower[segment];
      const b = upper[segment];
      const c = lower[next];
      const d = upper[next];
      faces.push([a, c, b], [c, d, b]);
    }
  }

  const last = ringIndices[rings - 1];
  for (let segment = 0; segment < segments; segment += 1) {
    const next = (segment + 1) % segments;
    faces.push([last[segment], last[next], apex]);
  }

  return trianglesToStl(vertices, faces);
}

function requireSetting(config, key) {
  if (!(key in config)) {
    throw new Error('The AD5M profile is missing required setting "' + key + '".');
  }
}

async function main() {
  const profile = JSON.parse(readFileSync(profilePath, "utf8"));
  const headSnapshot = JSON.parse(readFileSync(snapshotPath, "utf8"));
  if (headSnapshot.reference !== "flashforge-ad5m" || headSnapshot.envelope?.calibrated !== false) {
    throw new Error("The Adventurer 5M head snapshot or its uncalibrated marker changed unexpectedly.");
  }

  const config = {
    ...profile.printer.settings,
    ...profile.process.settings,
    ...profile.filaments.PLA.settings,
    nonplanar_head: "flashforge-ad5m",
    nonplanar_head_snapshot: JSON.stringify(headSnapshot),
    nonplanar_mode: "nonplanar_top",
    nonplanar_top_shells: 3,
    nonplanar_curved_top_layers: 3,
    nonplanar_curved_max_angle: 30,
    nonplanar_collision_check: "warn",
  };
  for (const key of [
    "printable_area",
    "machine_start_gcode",
    "machine_end_gcode",
    "nozzle_diameter",
    "layer_height",
    "nonplanar_head",
    "nonplanar_head_snapshot",
  ]) requireSetting(config, key);

  console.log("[nonplanar] loading PancakeSlicer WASM engine...");
  const loaded = await loadEngineArtifact(wasmDir, "slicer-mt");
  const engine = await loaded.artifact.createEngine({ runtime: loaded.runtime });
  const session = await engine.createSession();

  try {
    await session.init(new TextEncoder().encode(JSON.stringify(config)));
    const mesh = makeDomeStl();
    const manifest = {
      schemaVersion: "0.7.0",
      plates: [{ id: "plate-0", label: "AD5M test plate", index: 0 }],
      meshes: [{
        id: "mesh-0",
        format: "stl",
        dataRange: { offset: 0, length: mesh.byteLength },
      }],
      objects: [{ id: "object-0", meshId: "mesh-0", extruderId: 0 }],
      instances: [{
        id: "instance-0",
        objectId: "object-0",
        plateId: "plate-0",
        transform: {
          matrix: [
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1,
          ],
        },
      }],
      modifierVolumes: [],
    };

    await session.setObjects(mesh, manifest);
    console.log("[nonplanar] slicing a dome with nonplanar_mode=nonplanar_top...");
    const result = await session.slice({
      schemaVersion: "0.7.0",
      plateSelection: "selected",
      plateIds: ["plate-0"],
      includeGcode: true,
      includeStatistics: true,
    }, {
      onProgress: (event) => {
        if (event.percent != null) {
          process.stdout.write(
            "\r[nonplanar] " + (event.stage || "slicing") + " " + event.percent + "%"
          );
        }
      },
    });
    process.stdout.write("\n");

    const plate = result?.plateResults?.find((entry) => entry.plateId === "plate-0");
    const asset = plate?.assets?.find((entry) => entry.kind === "gcode");
    if (!asset) throw new Error("The Pancake engine returned no G-code asset.");
    const gcode = new TextDecoder().decode(await session.getAsset(asset.id));
    if (gcode.length < 1000) throw new Error("The G-code output is unexpectedly small.");

    const curvedSurfaces = gcode.match(/;\s*nonplanar_curved_surfaces\s*=\s*(\d+)\s*\/\s*(\d+)/);
    const curvedLength = gcode.match(/;\s*curved_extrusion_length_mm\s*=\s*([0-9]+(?:\.[0-9]+)?)/);
    const buildLabel = gcode.match(/;\s*pancakeslicer_build\s*=\s*(.+)/);
    if (!buildLabel) throw new Error("G-code is missing PancakeSlicer's build marker; this may be a standard Orca engine.");
    if (!curvedSurfaces) throw new Error("G-code is missing Pancake's curved-surface report.");
    const kept = Number(curvedSurfaces[1]);
    const candidates = Number(curvedSurfaces[2]);
    const curvedMm = curvedLength ? Number(curvedLength[1]) : 0;

    console.log("[nonplanar] build: " + buildLabel[1].trim());
    console.log("[nonplanar] curved surfaces kept: " + kept + "/" + candidates);
    console.log("[nonplanar] curved extrusion length: " + curvedMm.toFixed(2) + " mm");

    if (kept < 1 || curvedMm <= 0) {
      const fallback = gcode.match(/;\s*planar_fallback_reason\s*=\s*(.+)/);
      throw new Error(
        "The engine accepted the non-planar setting but produced no curved toolpaths."
        + (fallback ? " Engine reason: " + fallback[1].trim() : "")
      );
    }

    if (!gcode.includes("; nonplanar_clearance_mode =")) {
      throw new Error("G-code is missing the head-clearance mode marker.");
    }
    console.log("[nonplanar] PASS: real curved toolpaths were generated by PancakeSlicer.");
  } finally {
    if (typeof session.dispose === "function") await session.dispose();
  }
}

main().catch((error) => {
  console.error("[nonplanar] FAIL:", error?.stack ?? error);
  process.exitCode = 1;
});
