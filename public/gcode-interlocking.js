/* Experimental, fail-closed Brick Layers G-code post-processor.
 * This runs in the browser worker after planar slicing; it does not modify the WASM engine.
 */
(function registerPancakeBrickLayers(root) {
  "use strict";

  const EPSILON = 0.00001;

  function commandInfo(line) {
    const code = String(line).split(";")[0].trim();
    const commandMatch = code.match(/^([GMT])\s*([+-]?\d+(?:\.\d+)?)/i);
    if (!commandMatch) return null;
    const command = commandMatch[1].toUpperCase() + String(Number(commandMatch[2]));
    const params = Object.create(null);
    for (const match of code.matchAll(/([A-Z])\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)/gi)) {
      params[match[1].toUpperCase()] = Number(match[2]);
    }
    return { command, params, code };
  }

  function numberText(value) {
    return Number(value.toFixed(5)).toString();
  }

  function isInnerWall(type) {
    return type === "inner wall" || type === "inner perimeter";
  }

  function fail(reason) {
    return { ok: false, modified: false, gcode: null, report: "", reason };
  }

  function processGcode(source, options) {
    if (typeof source !== "string" || source.length < 100) {
      return fail("The slicer did not return a readable G-code file.");
    }

    const settings = options || {};
    const defaultLayerHeight = Number(settings.layerHeight || 0.2);
    const nozzle = Number(settings.nozzle || 0.4);
    const bottomSkip = Math.max(1, Math.floor(Number(settings.bottomLayers ?? 1) || 0));
    const topSkip = Math.max(1, Math.floor(Number(settings.topLayers ?? 1) || 0));
    if (!Number.isFinite(defaultLayerHeight) || defaultLayerHeight <= 0 ||
        !Number.isFinite(nozzle) || nozzle <= 0) {
      return fail("The configured layer height or nozzle diameter is invalid.");
    }

    const lines = source.split(/\r?\n/);
    const layers = [];
    let layerIndex = -1;
    let featureType = "";
    let extrusionMode = null;
    let currentE = null;
    let sawAbsoluteXYZ = false;
    let sawMetricUnits = false;
    let sawExtrusionMode = false;
    let sawInnerWallTag = false;
    let unsupportedRelativeXYZ = false;
    let unsupportedInches = false;

    // First pass: discover layer Z/height and identify layers with actual inner-wall extrusion.
    for (const line of lines) {
      if (/^\s*;\s*LAYER_CHANGE\b/i.test(line)) {
        layerIndex += 1;
        layers.push({ index: layerIndex, z: null, height: defaultLayerHeight, hasInnerWall: false });
        featureType = "";
        continue;
      }

      const zComment = line.match(/^\s*;\s*Z\s*:\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+))/i);
      if (zComment && layerIndex >= 0) {
        layers[layerIndex].z = Number(zComment[1]);
        continue;
      }
      const heightComment = line.match(/^\s*;\s*HEIGHT\s*:\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+))/i);
      if (heightComment && layerIndex >= 0) {
        const height = Number(heightComment[1]);
        if (Number.isFinite(height) && height > 0) layers[layerIndex].height = height;
        continue;
      }
      const typeComment = line.match(/^\s*;\s*TYPE\s*:\s*(.+?)\s*$/i);
      if (typeComment) {
        featureType = typeComment[1].trim().toLowerCase();
        if (isInnerWall(featureType)) sawInnerWallTag = true;
        continue;
      }

      const info = commandInfo(line);
      if (!info) continue;
      if (info.command === "G90") sawAbsoluteXYZ = true;
      if (info.command === "G91") unsupportedRelativeXYZ = true;
      if (info.command === "G20") unsupportedInches = true;
      if (info.command === "G21") sawMetricUnits = true;
      if (info.command === "M82") { extrusionMode = "absolute"; sawExtrusionMode = true; }
      if (info.command === "M83") { extrusionMode = "relative"; sawExtrusionMode = true; }
      if (info.command === "G92" && info.params.E !== undefined) {
        currentE = info.params.E;
        continue;
      }
      if ((info.command !== "G0" && info.command !== "G1") || info.params.E === undefined) continue;
      if (!extrusionMode) continue;
      const eValue = info.params.E;
      let eDelta = eValue;
      if (extrusionMode === "absolute") {
        eDelta = currentE === null ? eValue : eValue - currentE;
        currentE = eValue;
      }
      if (layerIndex >= 0 && isInnerWall(featureType) && eDelta > EPSILON) {
        layers[layerIndex].hasInnerWall = true;
      }
    }

    if (unsupportedRelativeXYZ) return fail("Relative XYZ mode (G91) is present. Brick Layers only edits absolute-coordinate G-code.");
    if (unsupportedInches) return fail("The file switches to inch units (G20). Only metric G-code is supported.");
    if (!sawAbsoluteXYZ || !sawMetricUnits || !sawExtrusionMode) {
      return fail("The G-code is missing an explicit G90, G21, or M82/M83 mode declaration.");
    }
    if (layers.length < 4 || !sawInnerWallTag) {
      return fail("The G-code does not contain enough layer metadata and explicit inner-wall type markers.");
    }

    const shiftedLayers = new Set();
    const clearanceLayers = new Set();
    const lastEligibleLayer = layers.length - topSkip;
    for (const layer of layers) {
      const eligible = layer.index >= bottomSkip &&
        layer.index < lastEligibleLayer &&
        layer.hasInnerWall;
      if (!eligible) continue;
      if (!Number.isFinite(layer.z) || !Number.isFinite(layer.height) || layer.height <= 0) {
        return fail("A selected inner-wall layer is missing its nominal Z height or layer height.");
      }
      if (layer.z + layer.height / 2 + Math.max(nozzle * 1.5, layer.height * 2) > 220) {
        return fail("Clearance hops would exceed the Adventurer 5M build height.");
      }
      shiftedLayers.add(layer.index);
      clearanceLayers.add(layer.index);
      if (layer.index + 1 < layers.length) clearanceLayers.add(layer.index + 1);
    }
    if (shiftedLayers.size === 0) {
      return fail("No eligible inner-wall layers remain after excluding the configured bottom/top layers. Reduce the excluded layer counts or use a taller model.");
    }

    const output = [];
    layerIndex = -1;
    featureType = "";
    extrusionMode = null;
    currentE = null;
    let physicalZ = null;
    let lastInnerExtrusion = false;
    let travelAfterLastInner = false;
    let travelHops = 0;

    let originalFeed = null;
    let extrusionAdjustment = 0;
    let inputZ = 0;
    const emitZ = (z, reason) => {
      output.push("G1 Z" + numberText(z) + " F300 ; " + reason);
      if (originalFeed !== null) output.push("G1 F" + numberText(originalFeed));
      physicalZ = z;
    };

    // Keep the inner wall stack half a layer out of phase with its outer shell.
    // Travel moves on those layers and the following layer receive a conservative Z-hop.
    for (let line of lines) {
      if (/^\s*;\s*LAYER_CHANGE\b/i.test(line)) {
        layerIndex += 1;
        featureType = "";
        lastInnerExtrusion = false;
        travelAfterLastInner = false;
        output.push(line);
        continue;
      }

      const typeComment = line.match(/^\s*;\s*TYPE\s*:\s*(.+?)\s*$/i);
      if (typeComment) {
        featureType = typeComment[1].trim().toLowerCase();
        output.push(line);
        continue;
      }

      const info = commandInfo(line);
      if (!info) {
        output.push(line);
        continue;
      }

      if (info.command === "M82") extrusionMode = "absolute";
      else if (info.command === "M83") extrusionMode = "relative";
      else if (info.command === "G92" && info.params.E !== undefined) {
        currentE = info.params.E;
        extrusionAdjustment = 0;
        output.push(line);
        continue;
      }

      if (info.command === "G2" || info.command === "G3") {
        if (clearanceLayers.has(layerIndex) && (info.params.X !== undefined || info.params.Y !== undefined)) {
          return fail("Arc moves (G2/G3) occur on a layer needing clearance. The original G-code was left untouched.");
        }
      }

      if (info.command !== "G0" && info.command !== "G1") {
        output.push(line);
        continue;
      }

      const params = info.params;
      if (params.F !== undefined) originalFeed = params.F;
      const hasXY = params.X !== undefined || params.Y !== undefined;
      const hasZ = params.Z !== undefined;
      let eDelta = 0;
      if (params.E !== undefined && extrusionMode) {
        if (extrusionMode === "relative") {
          eDelta = params.E;
        } else {
          eDelta = currentE === null ? params.E : params.E - currentE;
          currentE = params.E;
        }
      }
      if (hasZ) inputZ = params.Z;

      const layer = layerIndex >= 0 ? layers[layerIndex] : null;
      const isShifted = shiftedLayers.has(layerIndex);
      const needsTravelClearance = clearanceLayers.has(layerIndex);

      if (needsTravelClearance && hasXY) {
        // Preserve the slicer's retraction/wipe and XY feed while replacing its
        // diagonal travel with an explicit lift, XY travel, then a vertical landing.
        if (hasZ) {
          if (eDelta > EPSILON && Math.abs(params.Z - layer.z) > EPSILON) return fail("Variable-height extrusion cannot be brick-layered.");
          line = line.replace(/\sZ[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?=\s|;|$)/i, "");
        }
        const isExtrusion = eDelta > EPSILON;
        if (isExtrusion) {
          const inner = isShifted && isInnerWall(featureType);
          const offset = inner ? layer.height / 2 : 0;
          const targetZ = layer.z + offset;

          if (!inner && lastInnerExtrusion && !travelAfterLastInner) {
            return fail("An inner wall transitions directly into another extrusion without a travel move. Safe vertical clearance cannot be established.");
          }

          if (physicalZ === null || Math.abs(physicalZ - targetZ) > EPSILON) {
            emitZ(targetZ, inner ? "Brick Layers inner-wall offset" : "Brick Layers restore nominal layer height");
          }
          if (isInnerWall(featureType)) {
            const previous = shiftedLayers.has(layerIndex - 1) ? layers[layerIndex - 1].height / 2 : 0;
            const extra = eDelta * (offset - previous) / layer.height;
            if (extrusionMode === "absolute") extrusionAdjustment += extra;
            else if (extra) line = line.replace(/\sE[-+.\d]+/i, " E" + numberText(params.E + extra));
          }
          if (extrusionMode === "absolute" && extrusionAdjustment) line = line.replace(/\sE[-+.\d]+/i, " E" + numberText(params.E + extrusionAdjustment));
          output.push(line);
          physicalZ = targetZ;

          if (inner) {
            lastInnerExtrusion = true;
            travelAfterLastInner = false;
          } else if (lastInnerExtrusion) {
            lastInnerExtrusion = false;
            travelAfterLastInner = false;
          }
        } else {
          if (lastInnerExtrusion) travelAfterLastInner = true;
          const offset = isShifted ? layer.height / 2 : 0;
          const clearance = Math.max(nozzle * 1.5, layer.height * 2);
          const travelZ = Math.max(inputZ, layer.z + offset + clearance);
          if (physicalZ === null || physicalZ < travelZ - EPSILON) {
            emitZ(travelZ, "Brick Layers travel clearance");
            travelHops += 1;
          }
          if (extrusionMode === "absolute" && params.E !== undefined && extrusionAdjustment) line = line.replace(/\sE[-+.\d]+/i, " E" + numberText(params.E + extrusionAdjustment));
          output.push(line);
        }
      } else {
        if (extrusionMode === "absolute" && params.E !== undefined && extrusionAdjustment) line = line.replace(/\sE[-+.\d]+/i, " E" + numberText(params.E + extrusionAdjustment));
        output.push(line);
        if (hasZ) physicalZ = params.Z;
      }
    }

    const halfLayer = shiftedLayers.size
      ? Math.min(...Array.from(shiftedLayers).map((index) => layers[index].height / 2))
      : defaultLayerHeight / 2;
    const report = "Applied to " + shiftedLayers.size + " interior inner-wall layers with a " +
      numberText(halfLayer) + " mm half-layer offset; added " + travelHops +
      " travel-clearance hops. Excluded at least " + bottomSkip + " bottom and " + topSkip +
      " top layers. Experimental G-code—inspect before printing.";

    return {
      ok: true,
      modified: true,
      gcode: output.join("\n"),
      report,
      shiftedLayerCount: shiftedLayers.size,
      travelHopCount: travelHops
    };
  }

  root.PancakeBrickLayers = Object.freeze({ processGcode });
})(typeof self !== "undefined" ? self : globalThis);
