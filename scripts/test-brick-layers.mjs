import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const context = {};
context.self = context;
vm.runInNewContext(readFileSync(new URL("../public/gcode-interlocking.js", import.meta.url), "utf8"), context);
const processor = context.PancakeBrickLayers;
assert.ok(processor && typeof processor.processGcode === "function", "processor registers in the worker global");

function makeFixture(layerCount = 10) {
  const lines = ["; generated fixture", "G21", "G90", "M82", "G92 E0"];
  let e = 0;
  for (let layer = 0; layer < layerCount; layer += 1) {
    const z = (layer + 1) * 0.2;
    lines.push(
      ";LAYER_CHANGE",
      ";Z:" + z.toFixed(3),
      ";HEIGHT:0.2",
      "G1 Z" + z.toFixed(3) + " F1200",
      ";TYPE:Outer wall",
      "G0 X0 Y" + layer + " F6000",
      "G1 X1 Y" + layer + " E" + (++e).toFixed(4) + " F1200",
      ";TYPE:Inner wall",
      "G0 X2 Y" + layer + " F6000",
      "G1 X3 Y" + layer + " E" + (++e).toFixed(4) + " F1200",
      "G0 X4 Y" + layer + " F6000",
      "G1 X5 Y" + layer + " E" + (++e).toFixed(4) + " F1200",
      ";TYPE:Sparse infill",
      "G0 X6 Y" + layer + " F6000",
      "G1 X7 Y" + layer + " E" + (++e).toFixed(4) + " F1200"
    );
  }
  return lines.join("\n") + "\n";
}

const source = makeFixture();
const result = processor.processGcode(source, {
  layerHeight: 0.2,
  nozzle: 0.4,
  bottomLayers: 2,
  topLayers: 2
});
assert.equal(result.ok, true, result.reason);
assert.equal(result.modified, true);
assert.equal(result.shiftedLayerCount, 3, "every other eligible layer is shifted");
assert.ok(result.travelHopCount > 0, "travel clearance hops are inserted");

const output = result.gcode;
assert.match(output, /; Brick Layers inner-wall offset/, "inner walls receive explicit half-layer Z offsets");
assert.match(output, /; Brick Layers travel clearance/, "travel moves receive clearance hops");

function layerSection(gcode, index) {
  const chunks = gcode.split(/(?=^;LAYER_CHANGE\\s*$)/m).filter((chunk) => chunk.startsWith(";LAYER_CHANGE"));
  return chunks[index] || "";
}
for (const index of [0, 1, 8, 9]) {
  assert.doesNotMatch(layerSection(output, index), /Brick Layers inner-wall offset/,
    "bottom/top excluded layer " + index + " stays at normal Z");
}
for (const index of [2, 4, 6]) {
  assert.match(layerSection(output, index), /Brick Layers inner-wall offset/,
    "alternating eligible layer " + index + " is offset");
}
for (const index of [3, 5, 7]) {
  assert.doesNotMatch(layerSection(output, index), /Brick Layers inner-wall offset/,
    "intermediate layer " + index + " remains nominal");
}

const unsafeRelative = source.replace("G90\n", "G91\n");
const refused = processor.processGcode(unsafeRelative, {
  layerHeight: 0.2, nozzle: 0.4, bottomLayers: 2, topLayers: 2
});
assert.equal(refused.ok, false, "relative XYZ mode is rejected");
assert.match(refused.reason, /G91/);

const noTypeMarkers = source.replace(/;TYPE:Inner wall/g, ";TYPE:Perimeter");
const noInner = processor.processGcode(noTypeMarkers, {
  layerHeight: 0.2, nozzle: 0.4, bottomLayers: 2, topLayers: 2
});
assert.equal(noInner.ok, false, "G-code without inner-wall roles is rejected");

console.log("Brick Layers tests passed: layer alternation, surface exclusions, travel hops, and fail-closed guards.");
