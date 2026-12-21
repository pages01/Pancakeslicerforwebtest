/* Layer-based manual filament swaps for the Flashforge Adventurer 5M.
 * The 5M is a single-extruder machine: M25 pauses the current job so the user
 * can change filament on the printer and resume the same file. This deliberately
 * does not split the job into independently-startable files (which would re-home).
 */
(function (root) {
  "use strict";

  function insertPauses(source, changes) {
    if (typeof source !== "string" || source.length < 100) {
      return { ok: false, reason: "The slicer returned no usable G-code." };
    }
    if (!Array.isArray(changes) || changes.length === 0) {
      return { ok: true, modified: false, gcode: source, pauseCount: 0, report: "" };
    }

    const requested = new Map();
    for (const change of changes) {
      const layer = Number(change && change.layer);
      const color = String(change && change.color || "").replace(/[\r\n\x00-\x1f\x7f]/g, " ").trim().slice(0, 32);
      if (!Number.isInteger(layer) || layer < 2 || layer > 10000) {
        return { ok: false, reason: "Each filament change must target layer 2 or later." };
      }
      if (requested.has(layer)) {
        return { ok: false, reason: "Only one filament change can be scheduled at each layer." };
      }
      requested.set(layer, color || "New color");
    }

    const lines = source.split(/\r?\n/);
    let layer = 0;
    let markerCount = 0;
    const found = new Set();
    const output = [];
    for (const line of lines) {
      const comment = line.match(/^\s*;\s*(?:LAYER_CHANGE\b|LAYER:\s*(\d+))/i);
      if (comment) {
        if (comment[1] !== undefined) {
          layer = Number(comment[1]) + 1;
        } else {
          layer += 1;
        }
        markerCount += 1;
        const color = requested.get(layer);
        if (color && !found.has(layer)) {
          output.push("; PANCAKESLICER MANUAL COLOR CHANGE · layer " + layer + " · " + color);
          output.push("M25 ; Pause on Adventurer 5M for manual filament change");
          found.add(layer);
        }
      }
      output.push(line);
    }

    if (markerCount === 0) {
      return { ok: false, reason: "No recognized layer markers were found. The color-change file was not exported." };
    }
    const missing = [...requested.keys()].filter((value) => !found.has(value));
    if (missing.length) {
      return { ok: false, reason: "These requested layer numbers do not exist in the sliced file: " + missing.join(", ") + "." };
    }
    const labels = [...requested.entries()].sort((a, b) => a[0] - b[0])
      .map(([number, color]) => "L" + number + " " + color);
    return {
      ok: true,
      modified: true,
      gcode: output.join("\n"),
      pauseCount: found.size,
      report: found.size + " M25 filament pause(s) added: " + labels.join(" → ") + "."
    };
  }

  root.PancakeManualColors = { insertPauses };
})(typeof self !== "undefined" ? self : globalThis);
