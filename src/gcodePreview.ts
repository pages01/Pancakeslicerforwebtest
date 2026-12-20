import * as THREE from "three";

export type GCodePreviewSummary = {
  extrusionMoves: number;
  travelMoves: number;
  segmentCount: number;
  zLevels: number;
  minZ: number;
  maxZ: number;
};

export type GCodePreview = {
  group: THREE.Group;
  summary: GCodePreviewSummary;
};

const MAX_SEGMENTS = 350_000;

function makeLineSegments(
  values: number[],
  color: string,
  opacity: number,
  bedWidth: number,
  bedDepth: number,
  bedOriginX: number,
  bedOriginY: number
): THREE.LineSegments | null {
  if (values.length === 0) return null;
  const positions = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 3) {
    positions[i] = values[i] - bedOriginX;
    positions[i + 1] = values[i + 2];
    positions[i + 2] = -(values[i + 1] - bedOriginY);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.computeBoundingSphere();
  const material = new THREE.LineBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    depthTest: false,
    depthWrite: false
  });
  return new THREE.LineSegments(geometry, material);
}

/**
 * Convert common Marlin/RepRap G0/G1 tool moves into a Three.js preview.
 * Coordinates are retained as XYZ millimetres and mapped to a Y-up viewport.
 * Arc commands are intentionally omitted rather than approximated incorrectly.
 */
export function buildGCodePreview(
  source: string,
  bedWidth = 220,
  bedDepth = 220,
  bedOriginX = bedWidth / 2,
  bedOriginY = bedDepth / 2
): GCodePreview | null {
  let x = 0;
  let y = 0;
  let z = 0;
  let e = 0;
  let xyzAbsolute = true;
  let eAbsolute = true;
  let scale = 1;
  let segmentCount = 0;
  let extrusionMoves = 0;
  let travelMoves = 0;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  const zLevels = new Set<number>();
  const extrusion: number[] = [];
  const travel: number[] = [];
  const wordsPattern = /([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/gi;

  for (const originalLine of source.split(/\r?\n/)) {
    const commentIndex = originalLine.indexOf(";");
    const line = (commentIndex >= 0 ? originalLine.slice(0, commentIndex) : originalLine).trim();
    if (!line) continue;

    const commandMatch = line.match(/^([GMT]\d+)/i);
    if (!commandMatch) continue;
    const command = commandMatch[1].toUpperCase();
    const values = new Map<string, number>();
    const remainder = line.slice(commandMatch[0].length);
    for (const match of remainder.matchAll(wordsPattern)) {
      const value = Number(match[2]);
      if (Number.isFinite(value)) values.set(match[1].toUpperCase(), value);
    }

    if (command === "G20") { scale = 25.4; continue; }
    if (command === "G21") { scale = 1; continue; }
    if (command === "G90") { xyzAbsolute = true; continue; }
    if (command === "G91") { xyzAbsolute = false; continue; }
    if (command === "M82") { eAbsolute = true; continue; }
    if (command === "M83") { eAbsolute = false; continue; }

    if (command === "G92") {
      if (values.has("X")) x = values.get("X")! * scale;
      if (values.has("Y")) y = values.get("Y")! * scale;
      if (values.has("Z")) z = values.get("Z")! * scale;
      if (values.has("E")) e = values.get("E")! * scale;
      continue;
    }

    if (command !== "G0" && command !== "G1") continue;

    const nextX = values.has("X")
      ? (xyzAbsolute ? values.get("X")! * scale : x + values.get("X")! * scale)
      : x;
    const nextY = values.has("Y")
      ? (xyzAbsolute ? values.get("Y")! * scale : y + values.get("Y")! * scale)
      : y;
    const nextZ = values.has("Z")
      ? (xyzAbsolute ? values.get("Z")! * scale : z + values.get("Z")! * scale)
      : z;
    let extrusionDelta = 0;
    if (values.has("E")) {
      const extrusionValue = values.get("E")! * scale;
      if (eAbsolute) {
        extrusionDelta = extrusionValue - e;
        e = extrusionValue;
      } else {
        extrusionDelta = extrusionValue;
        e += extrusionValue;
      }
    }

    const moved = Math.abs(nextX - x) > 1e-6 ||
      Math.abs(nextY - y) > 1e-6 ||
      Math.abs(nextZ - z) > 1e-6;
    if (moved && segmentCount < MAX_SEGMENTS) {
      const target = extrusionDelta > 1e-7 ? extrusion : travel;
      target.push(x, y, z, nextX, nextY, nextZ);
      if (extrusionDelta > 1e-7) {
        extrusionMoves += 1;
        minZ = Math.min(minZ, z, nextZ);
        maxZ = Math.max(maxZ, z, nextZ);
        zLevels.add(Math.round(nextZ * 1000) / 1000);
      } else {
        travelMoves += 1;
      }
      segmentCount += 1;
    }
    x = nextX;
    y = nextY;
    z = nextZ;
  }

  if (extrusion.length === 0) return null;
  const group = new THREE.Group();
  group.name = "gcode-toolpath-preview";
  const extrusionLines = makeLineSegments(extrusion, "#e9a84a", 1, bedWidth, bedDepth, bedOriginX, bedOriginY);
  const travelLines = makeLineSegments(travel, "#6b91bd", 0.62, bedWidth, bedDepth, bedOriginX, bedOriginY);
  if (extrusionLines) group.add(extrusionLines);
  if (travelLines) group.add(travelLines);

  return {
    group,
    summary: {
      extrusionMoves,
      travelMoves,
      segmentCount,
      zLevels: zLevels.size,
      minZ: Number.isFinite(minZ) ? minZ : 0,
      maxZ: Number.isFinite(maxZ) ? maxZ : 0
    }
  };
}
