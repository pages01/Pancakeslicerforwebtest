import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const context = {};
context.self = context;
vm.runInNewContext(readFileSync(new URL("../public/gcode-multicolor.js", import.meta.url), "utf8"), context);
const processor = context.PancakeManualColors;
assert.ok(processor && typeof processor.insertPauses === "function");

function fixture(count = 8) {
  const lines = ["; AD5M multicolor fixture", "G21", "G90", "M83"];
  for (let i = 0; i < count; i += 1) {
    lines.push(";LAYER_CHANGE", ";Z:" + ((i + 1) * 0.2).toFixed(2), "G1 Z" + ((i + 1) * 0.2).toFixed(2) + " F1200", ";TYPE:Outer wall", "G1 X10 Y10 E1 F1200");
  }
  return lines.join("\n") + "\n";
}
const source = fixture();
const result = processor.insertPauses(source, [
  { layer: 3, color: "Red" },
  { layer: 6, color: "Blue" }
]);
assert.equal(result.ok, true, result.reason);
assert.equal(result.pauseCount, 2);
assert.equal((result.gcode.match(/^M25\b/gm) || []).length, 2);
assert.match(result.gcode, /MANUAL COLOR CHANGE · layer 3 · Red/);
assert.match(result.gcode, /MANUAL COLOR CHANGE · layer 6 · Blue/);
assert.ok(result.gcode.indexOf("layer 3") < result.gcode.indexOf("layer 6"));

const missing = processor.insertPauses(source, [{ layer: 99, color: "Green" }]);
assert.equal(missing.ok, false, "nonexistent layers fail closed");
const duplicate = processor.insertPauses(source, [{ layer: 3 }, { layer: 3 }]);
assert.equal(duplicate.ok, false, "duplicate pause layers are rejected");
const noMarkers = processor.insertPauses(source.replace(/;LAYER_CHANGE/g, "; just a comment"), [{ layer: 3 }]);
assert.equal(noMarkers.ok, false, "unknown layer structure fails closed");
console.log("AD5M multicolor tests passed: M25 insertion, ordered layers, and fail-closed validation.");
