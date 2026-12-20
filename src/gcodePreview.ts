import * as THREE from "three";

export type GCodePreviewSummary = {
  extrusionMoves: number;
  travelMoves: number;
  segmentCount: number;
  zLevels: number;
  minZ: number;
  maxZ: number;
  layerCount: number;
};

export type GCodePreview = {
  group: THREE.Group;
  summary: GCodePreviewSummary;
};

const MAX_SEGMENTS = 350_000;
const FEATURE_COLORS: Record<string, string> = {
  "Outer wall": "#f2a84b",
  "Inner wall": "#e6cf82",
  "Top surface": "#8bd3c7",
  "Infill": "#9b9fe8",
  "Support": "#d889ba",
  "Bridge": "#79b9e8",
  "Other": "#c6cbd4",
  "Travel": "#6b91bd"
};

function featureBucket(type: string) {
  const value = type.toLowerCase();
  if (value.includes("outer wall") || value.includes("external perimeter")) return "Outer wall";
  if (value.includes("inner wall") || value.includes("perimeter")) return "Inner wall";
  if (value.includes("top") || value.includes("skin") || value.includes("solid infill")) return "Top surface";
  if (value.includes("support")) return "Support";
  if (value.includes("bridge")) return "Bridge";
  if (value.includes("infill")) return "Infill";
  return "Other";
}

function makeLineSegments(
  values: number[],
  color: string,
  opacity: number,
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

type LayerData = Map<string, number[]>;

function getLayer(map: Map<number, LayerData>, layer: number) {
  let value = map.get(layer);
  if (!value) {
    value = new Map<string, number[]>();
    map.set(layer, value);
  }
  return value;
}

/**
 * Parse common Orca/Marlin G-code comments and G0/G1 moves into a feature- and
 * layer-coloured Three.js toolpath. Arc commands are omitted rather than guessed.
 */
export function buildGCodePreview(
  source: string,
  bedWidth = 220,
  bedDepth = 220,
  bedOriginX = bedWidth / 2,
  bedOriginY = bedDepth / 2
): GCodePreview | null {
  let x = 0, y = 0, z = 0, e = 0;
  let xyzAbsolute = true, eAbsolute = true, scale = 1;
  let segmentCount = 0, extrusionMoves = 0, travelMoves = 0;
  let minZ = Number.POSITIVE_INFINITY, maxZ = Number.NEGATIVE_INFINITY;
  let currentLayer = 0, sawLayerMarker = false, currentFeature = "Other";
  const zLevels = new Set<number>();
  const layers = new Map<number, LayerData>();
  const wordsPattern = /([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/gi;

  for (const originalLine of source.split(/\r?\n/)) {
    const commentIndex = originalLine.indexOf(";");
    const comment = commentIndex >= 0 ? originalLine.slice(commentIndex + 1).trim() : "";
    if (comment) {
      if (/^LAYER_CHANGE\b/i.test(comment)) {
        if (sawLayerMarker) currentLayer += 1;
        else currentLayer = 0;
        sawLayerMarker = true;
      } else {
        const explicitLayer = comment.match(/^LAYER:\s*(\d+)/i);
        if (explicitLayer) {
          currentLayer = Math.max(0, Number(explicitLayer[1]));
          sawLayerMarker = true;
        }
      }
      const type = comment.match(/^TYPE:\s*(.+)$/i);
      if (type) currentFeature = featureBucket(type[1]);
    }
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

    const nextX = values.has("X") ? (xyzAbsolute ? values.get("X")! * scale : x + values.get("X")! * scale) : x;
    const nextY = values.has("Y") ? (xyzAbsolute ? values.get("Y")! * scale : y + values.get("Y")! * scale) : y;
    const nextZ = values.has("Z") ? (xyzAbsolute ? values.get("Z")! * scale : z + values.get("Z")! * scale) : z;
    let extrusionDelta = 0;
    if (values.has("E")) {
      const extrusionValue = values.get("E")! * scale;
      if (eAbsolute) { extrusionDelta = extrusionValue - e; e = extrusionValue; }
      else { extrusionDelta = extrusionValue; e += extrusionValue; }
    }
    const moved = Math.abs(nextX - x) > 1e-6 || Math.abs(nextY - y) > 1e-6 || Math.abs(nextZ - z) > 1e-6;
    if (moved && segmentCount < MAX_SEGMENTS) {
      const bucket = extrusionDelta > 1e-7 ? currentFeature : "Travel";
      const layerData = getLayer(layers, currentLayer);
      const valuesForLayer = layerData.get(bucket) || [];
      valuesForLayer.push(x, y, z, nextX, nextY, nextZ);
      layerData.set(bucket, valuesForLayer);
      if (extrusionDelta > 1e-7) {
        extrusionMoves += 1;
        minZ = Math.min(minZ, z, nextZ);
        maxZ = Math.max(maxZ, z, nextZ);
        zLevels.add(Math.round(nextZ * 1000) / 1000);
      } else travelMoves += 1;
      segmentCount += 1;
    }
    x = nextX; y = nextY; z = nextZ;
  }

  if (extrusionMoves === 0) return null;
  const group = new THREE.Group();
  group.name = "gcode-toolpath-preview";
  const sortedLayers = [...layers.entries()].sort((a, b) => a[0] - b[0]);
  for (const [layerIndex, featureLines] of sortedLayers) {
    const layerGroup = new THREE.Group();
    layerGroup.name = "gcode-layer-" + (layerIndex + 1);
    layerGroup.userData.layerIndex = layerIndex + 1;
    for (const [feature, values] of featureLines) {
      const line = makeLineSegments(
        values, FEATURE_COLORS[feature] || FEATURE_COLORS.Other,
        feature === "Travel" ? 0.58 : 1, bedOriginX, bedOriginY
      );
      if (line) layerGroup.add(line);
    }
    group.add(layerGroup);
  }

  return {
    group,
    summary: {
      extrusionMoves, travelMoves, segmentCount, zLevels: zLevels.size,
      minZ: Number.isFinite(minZ) ? minZ : 0,
      maxZ: Number.isFinite(maxZ) ? maxZ : 0,
      layerCount: Math.max(1, sortedLayers.length ? sortedLayers[sortedLayers.length - 1][0] + 1 : 1)
    }
  };
}
