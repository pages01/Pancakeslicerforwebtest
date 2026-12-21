/* Browser-side slicer bridge. Flat mode uses the pinned Orca WASM engine;
 * non-planar modes use the separately compiled PancakeSlicer engine.
 */
const ENGINE_DIRS = { orca: "wasm/orca/", pancake: "wasm/pancake/" };
importScripts(
  new URL("ad5m-toolpath.js", self.location.href).href,
  new URL("nonplanar-slant.js", self.location.href).href,
  new URL("gcode-interlocking.js", self.location.href).href,
  new URL("gcode-multicolor.js", self.location.href).href
);
const enginePromises = Object.create(null);
let slicing = false;

function send(message, transfer) {
  self.postMessage(message, transfer || []);
}

async function artifactExists(url) {
  try {
    const probe = await fetch(url, {method: "HEAD"});
    return probe.ok && !(probe.headers.get("content-type") || "").includes("text/html");
  } catch { return false; }
}

const enginePaths = new Map();
async function findEngine(kind) {
  if (enginePaths.has(kind)) return enginePaths.get(kind);
  const base = new URL(ENGINE_DIRS[kind], self.location.href).href;
  if (!await artifactExists(base + "slicer-mt.js")) return null;
  for (const name of ["slicer-mt.wasm.gz", "slicer-mt.wasm"]) {
    const url = base + name;
    if (await artifactExists(url)) { enginePaths.set(kind, url); return url; }
  }
  return null;
}

function loadEngine(engineKind = "orca") {
  if (!self.crossOriginIsolated || typeof SharedArrayBuffer === "undefined") {
    return Promise.reject(new Error(
      "This browser page is not cross-origin isolated. Open the HTTPS GitHub Pages site, allow its service worker, and reload. The slicer needs SharedArrayBuffer for its threaded WASM engine."
    ));
  }
  const directory = ENGINE_DIRS[engineKind];
  if (!directory) return Promise.reject(new Error("Unknown slicing engine: " + engineKind));
  if (!enginePromises[engineKind]) {
    const engineBase = new URL(directory, self.location.href).href;
    const engineScript = engineBase + "slicer-mt.js";

    enginePromises[engineKind] = (async () => {
      const engineWasm = await findEngine(engineKind);
      if (!engineWasm) throw new Error("The selected slicing engine is unavailable on this host.");
      let wasmBinary;
      if (engineWasm.endsWith(".gz")) {
        const response = await fetch(engineWasm);
        if (!response.ok) throw new Error("The slicing engine download failed.");
        // Some hosts transparently decompress .gz assets.
        const bytes = new Uint8Array(await response.arrayBuffer());
        wasmBinary = bytes[0] === 0x1f && bytes[1] === 0x8b
          ? new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())
          : bytes;
      }
      self.importScripts(engineScript);
      const api = self.OneSlicerEngine;
      if (!api || typeof api.createEngine !== "function") {
        throw new Error("The " + engineKind + " WebAssembly release did not expose its engine API.");
      }
      return api.createEngine({
        runtime: {
          wasmBinary,
          mainScriptUrlOrBlob: engineScript,
          locateFile: (path) => path.endsWith(".wasm") ? engineWasm : engineBase + path
        }
      });
    })().catch((error) => {
      delete enginePromises[engineKind];
      throw error;
    });
  }
  return enginePromises[engineKind];
}

async function loadAd5mMachineProfile() {
  const url = new URL("profiles/flashforge-ad5m-0.4.json", self.location.href);
  const response = await fetch(url);
  if (!response.ok) throw new Error("The Flashforge Adventurer 5M printer profile could not be loaded.");
  const profile = await response.json();
  if (profile.schema !== "pancakeslicer.browser-printer-profile.v1" ||
      !profile.printer?.settings || !profile.process?.settings || !profile.filaments) {
    throw new Error("The bundled Flashforge Adventurer 5M profile is invalid.");
  }
  return profile;
}

async function loadAd5mHeadSnapshot() {
  const url = new URL("profiles/nonplanar/flashforge-ad5m-snapshot.json", self.location.href);
  const response = await fetch(url);
  if (!response.ok) throw new Error("The Flashforge Adventurer 5M non-planar head snapshot could not be loaded.");
  const snapshot = await response.json();
  if (snapshot.reference !== "flashforge-ad5m" || snapshot.envelope?.calibrated !== false) {
    throw new Error("The AD5M head snapshot failed its identity or calibration-state check.");
  }
  return JSON.stringify(snapshot);
}

function getTemperatures(material) {
  if (material === "PETG") return { nozzle: 245, bed: 75 };
  if (material === "ABS") return { nozzle: 255, bed: 95 };
  if (material === "TPU") return { nozzle: 225, bed: 50 };
  return { nozzle: 220, bed: 55 };
}

function getStlBounds(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 84) {
    throw new Error("The converted mesh is too small to be a valid STL.");
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const includeVertex = (x, y, z) => {
    if (![x, y, z].every(Number.isFinite)) throw new Error("The mesh contains a non-finite vertex.");
    minX = Math.min(minX, x); minY = Math.min(minY, y); minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); maxZ = Math.max(maxZ, z);
  };

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triangleCount = view.getUint32(80, true);
  if (84 + triangleCount * 50 === bytes.byteLength) {
    for (let face = 0; face < triangleCount; face++) {
      const faceOffset = 84 + face * 50 + 12;
      for (let vertex = 0; vertex < 3; vertex++) {
        const offset = faceOffset + vertex * 12;
        includeVertex(
          view.getFloat32(offset, true),
          view.getFloat32(offset + 4, true),
          view.getFloat32(offset + 8, true)
        );
      }
    }
  } else {
    const text = new TextDecoder().decode(bytes);
    const vertexPattern = /\bvertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/gi;
    for (const match of text.matchAll(vertexPattern)) {
      includeVertex(Number(match[1]), Number(match[2]), Number(match[3]));
    }
  }
  if (![minX, minY, minZ, maxX, maxY, maxZ].every(Number.isFinite)) {
    throw new Error("The STL contains no valid triangle vertices.");
  }
  if (maxX - minX <= 0 || maxY - minY <= 0 || maxZ - minZ < 0) {
    throw new Error("The STL has invalid or degenerate bounds.");
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function createSupportBrushStl() {
  const corners = [
    [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5],
    [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5],
    [-0.5, -0.5, 0.5], [0.5, -0.5, 0.5],
    [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]
  ];
  const faces = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5],
    [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]
  ];
  const output = new Uint8Array(84 + faces.length * 50);
  const view = new DataView(output.buffer);
  view.setUint32(80, faces.length, true);
  let offset = 84;
  for (const face of faces) {
    offset += 12; // Normal is recomputed by the slicer from the triangle vertices.
    for (const vertex of face) {
      for (const coordinate of corners[vertex]) {
        view.setFloat32(offset, coordinate, true);
        offset += 4;
      }
    }
    offset += 2;
  }
  return output;
}

function finishGcode(gcode, settings) {
  const reports = [];
  if (settings.interlockingPerimeters) {
    const result = self.PancakeBrickLayers.processGcode(gcode, settings);
    if (!result.ok || !result.modified) throw new Error(result.reason || "No interlocking paths were generated.");
    gcode = result.gcode;
    reports.push(result.report);
  }
  if (settings.colorChanges?.length) {
    const result = self.PancakeManualColors.insertPauses(gcode, settings.colorChanges);
    if (!result.ok || !result.modified) throw new Error(result.reason || "No spool-change pauses were generated.");
    gcode = result.gcode;
    reports.push(result.report);
  }
  return { gcode, report: reports.join(" ") };
}

function sendResult(message, text, postProcessReport, statistics = {}) {
  const stem = String(message.fileName || "plate").replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_ .-]/g, "_");
  const gcode = new TextEncoder().encode(text).buffer;
  send({ type: "slice-result", fileName: stem + ".gcode", gcode, bedOriginX: 0, bedOriginY: 0, statistics, postProcessReport }, [gcode]);
}

async function sliceModel(message) {
  if (slicing) throw new Error("A slice is already running.");
  slicing = true;
  let session = null;
  try {
    const settings = message.settings || {};
    const nonplanarMode = String(settings.nonplanarMode || "off");
    const isNonplanar = nonplanarMode !== "off";
    const usesNativeSlant = nonplanarMode === "slant";
    if (settings.interlockingPerimeters && isNonplanar) {
      throw new Error("Brick Layers currently supports flat planar G-code only. Switch to Flat layers before enabling it.");
    }
    const supportPaint = Array.isArray(settings.supportPaint) ? settings.supportPaint : [];
    if (supportPaint.length && isNonplanar) {
      throw new Error("Painted supports currently use OrcaSlicer modifier volumes and require Flat layers.");
    }
    if (message.localKey) {
      send({ type: "slice-stage", message: "Slicing on your local PancakeSlicer engine…" });
      // The authenticated bridge serves the same origin as this worker.
      const response = await fetch(new URL("/api/native-slice", self.location.href), {
        method: "POST", redirect: "error", cache: "no-store",
        headers: { Authorization: "Bearer " + message.localKey, "Content-Type": "application/octet-stream",
          "X-Slice-Settings": JSON.stringify({...settings, colorChanges: []}) },
        body: message.model
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || "The local slicing engine is unavailable.");
      }
      let text = await response.text();
      let report = response.headers.get("X-Slice-Report") || "Local PancakeSlicer";
      const result = finishGcode(text, settings);
      sendResult(message, result.gcode, [report, result.report].filter(Boolean).join(". "));
      return;
    }
    if (usesNativeSlant) {
      if (settings.collisionCheck !== "warn") {
        throw new Error("Native Slant output is blocked by default because Pancake's complete printhead collision-repair verifier has not been ported. Select the explicit Warn/experimental-output policy to generate a review-only toolpath.");
      }
      if (settings.supportMode !== "off") {
        throw new Error("The first native Slant port currently requires supports to be Off. Support paths have not yet been validated through the inverse height-field transform.");
      }
      if (String(settings.nonplanarWave || "off") !== "off") {
        throw new Error("The first native Slant port does not yet combine Slant with the separate wave-overlay algorithm. Turn the wave overlay Off.");
      }
      if (Math.round(Number(settings.copies || 1)) !== 1) {
        throw new Error("The first native Slant port supports one model instance at a time. Set Copies to 1.");
      }
    }
    const engineKind = isNonplanar && !usesNativeSlant ? "pancake" : "orca";
    const engineLabel = usesNativeSlant ? "OrcaSlicer + native Pancake Slant port"
      : isNonplanar ? "Pancake non-planar" : "OrcaSlicer";
    send({ type: "slice-stage", message: "Loading " + engineLabel + " browser engine…" });
    const engine = await loadEngine(engineKind);
    send({ type: "slice-stage", message: "Preparing printer and material settings…" });
    session = await engine.createSession();

    // Use one real machine/material profile for both engines so planar-versus-
    // non-planar comparisons differ only by the slicing mode, not by printer setup.
    const profile = await loadAd5mMachineProfile();
    const material = String(settings.material || "PLA");
    const filament = profile.filaments[material];
    if (!filament?.settings) {
      throw new Error("The bundled AD5M profile includes PLA and PETG presets only.");
    }
    const activeLayerHeight = Number(settings.layerHeight || 0.2);
    const config = {
      ...profile.printer.settings,
      ...profile.process.settings,
      ...filament.settings,
      bed_size_x: 220,
      bed_size_y: 220,
      printable_height: 220,
      nozzle_diameter: ["0.4"],
      printable_area: ["0x0", "220x0", "220x220", "0x220"],
      machine_start_gcode: profile.printer.settings.machine_start_gcode + "\n; AD5M_MODEL_BEGIN",
      machine_end_gcode: "; AD5M_MODEL_END\n" + profile.printer.settings.machine_end_gcode,
      layer_height: activeLayerHeight,
      initial_layer_print_height: activeLayerHeight,
      sparse_infill_density: String(settings.infill ?? 15) + "%",
      wall_loops: Number(settings.wallLoops ?? 2),
      top_shell_layers: Number(settings.topLayers ?? 4),
      bottom_shell_layers: Number(settings.bottomLayers ?? 4),
      sparse_infill_pattern: String(settings.infillPattern || "gyroid"),
      infill_direction: Number(settings.infillDirection ?? 45),
      outer_wall_speed: String(settings.outerSpeed ?? profile.process.settings.outer_wall_speed),
      inner_wall_speed: String(settings.innerSpeed ?? profile.process.settings.inner_wall_speed),
      sparse_infill_speed: String(settings.infillSpeed ?? profile.process.settings.sparse_infill_speed),
      travel_speed: String(settings.travelSpeed ?? profile.process.settings.travel_speed),
      enable_support: settings.supportMode !== "off" || supportPaint.some((mark) => mark.role === "support-enforcer"),
      support_material_auto: settings.supportMode !== "off" && !supportPaint.some((mark) => mark.role === "support-enforcer"),
      support_on_build_plate_only: settings.supportMode === "buildplate",
      support_type: supportPaint.some((mark) => mark.role === "support-enforcer")
        ? "normal(manual)"
        : String(settings.supportStyle || profile.process.settings.support_type || "normal(auto)"),
      support_threshold_angle: Number(settings.supportThresholdAngle ?? 30),
      support_base_pattern_spacing: Number(settings.supportSpacing ?? 2.5),
      seam_position: String(settings.seamPosition || profile.process.settings.seam_position || "aligned"),
      brim_type: Number(settings.brimWidth ?? 0) > 0 ? "outer_only" : "no_brim",
      brim_width: Number(settings.brimWidth ?? 0),
      filament_type: [material]
    };
    if (settings.customTemperature) {
      const nozzleTemp = Number(settings.nozzleTemp), bedTemp = Number(settings.bedTemp);
      if (!Number.isInteger(nozzleTemp) || nozzleTemp < 150 || nozzleTemp > 265 || !Number.isInteger(bedTemp) || bedTemp < 0 || bedTemp > 100) {
        throw new Error("Custom temperatures are outside the Adventurer 5M profile limits.");
      }
      config.nozzle_temperature_initial_layer = [String(nozzleTemp)];
      config.nozzle_temperature = [String(nozzleTemp)];
      for (const plate of ["cool", "eng", "hot", "textured", "supertack"]) {
        config[plate + "_plate_temp"] = [String(bedTemp)];
        config[plate + "_plate_temp_initial_layer"] = [String(bedTemp)];
      }
    }
    if (settings.customCooling) {
      const fanSpeed = Number(settings.fanSpeed);
      if (!Number.isInteger(fanSpeed) || fanSpeed < 0 || fanSpeed > 100) throw new Error("Fan speed must be between 0 and 100%.");
      config.fan_min_speed = [String(fanSpeed)];
      config.fan_max_speed = [String(fanSpeed)];
    }
    if (settings.customRetraction) {
      const length = Number(settings.retractLength), speed = Number(settings.retractSpeed);
      if (!Number.isFinite(length) || length < 0 || length > 3 || !Number.isFinite(speed) || speed < 10 || speed > 100) throw new Error("Retraction settings are outside the profile limits.");
      config.retraction_length = [String(length)];
      config.retraction_speed = [String(speed)];
    }
    if (isNonplanar && !usesNativeSlant) {
      Object.assign(config, {
        bed_size_x: 220,
        bed_size_y: 220,
        printable_height: 220,
        nozzle_diameter: ["0.4"],
        layer_height: Number(settings.layerHeight || 0.2),
        initial_layer_print_height: Number(settings.layerHeight || 0.2),
        sparse_infill_density: String(settings.infill ?? 15) + "%",
        filament_type: [material],
        nonplanar_mode: nonplanarMode,
        nonplanar_top_shells: Number(settings.curvedTopShells ?? 3),
        nonplanar_bottom_shells: Number(settings.curvedBottomShells ?? 0),
        nonplanar_curved_top_layers: Number(settings.curvedTopLayers ?? 3),
        nonplanar_curved_max_angle: Number(settings.curvedMaxAngle ?? 30),
        nonplanar_slant_angle: Number(settings.slantAngle ?? 15),
        nonplanar_slant_direction: Number(settings.slantDirection ?? -1),
        nonplanar_wave: String(settings.nonplanarWave || "off"),
        nonplanar_wave_amplitude: Number(settings.waveAmplitude ?? 0.4),
        nonplanar_wave_wavelength: Number(settings.waveWavelength ?? 30),
        nonplanar_wave_pattern: String(settings.wavePattern || "waves"),
        nonplanar_wave_direction: Number(settings.waveDirection ?? 45),
        nonplanar_head: "flashforge-ad5m",
        nonplanar_head_snapshot: await loadAd5mHeadSnapshot(),
        nonplanar_collision_check: settings.collisionCheck === "warn" ? "warn" : "block",
        nonplanar_repair_iterations: 3
      });
    }
    await session.init(new TextEncoder().encode(JSON.stringify(config)));

    let meshBytes = new Uint8Array(message.model);
    const extension = String(message.extension || "stl").toLowerCase();
    if (extension === "obj") {
      send({ type: "slice-stage", message: "Converting OBJ geometry for the slicing engine…" });
      meshBytes = await engine.objToStl(meshBytes);
    } else if (extension !== "stl") {
      throw new Error("This engine adapter currently accepts STL and OBJ models.");
    }
    if (!(meshBytes instanceof Uint8Array) || meshBytes.byteLength < 84) {
      throw new Error("The model did not convert into a valid STL mesh.");
    }

    const bounds = getStlBounds(meshBytes);
    if (bounds.maxZ - bounds.minZ > 220.0001) throw new Error("Model height exceeds the Adventurer 5M’s 220 mm build height.");
    const bedOrigin = 0; // AD5M printable_area is centered on the machine origin (-110..110).
    // Centre the raw mesh on the selected bed and put its lowest point at Z=0.
    // The visible Three.js model uses the same normalization.
    const positionX = Number(settings.positionX ?? 0), positionY = Number(settings.positionY ?? 0);
    if (!Number.isFinite(positionX) || !Number.isFinite(positionY) || Math.abs(positionX) > 110 || Math.abs(positionY) > 110) {
      throw new Error("Model position is outside the Adventurer 5M build plate.");
    }
    const offsetX = bedOrigin - (bounds.minX + bounds.maxX) / 2 + positionX;
    const offsetY = bedOrigin - (bounds.minY + bounds.maxY) / 2 + positionY;
    const offsetZ = -bounds.minZ;

    // Native Slant uses the same field-coordinate transform as Pancake's C++
    // SlantField. Orca then slices the warped mesh in its normal planar engine.
    let nativeSlant = null;
    if (usesNativeSlant) {
      send({ type: "slice-stage", message: "Applying Pancake's native Slant height-field transform…" });
      const module = self.PancakeNativeSlant;
      if (!module || typeof module.prepareStl !== "function") {
        throw new Error("The native Slant browser module did not load; no G-code was exported.");
      }
      const snapshot = JSON.parse(await loadAd5mHeadSnapshot());
      nativeSlant = module.prepareStl(meshBytes, { x: offsetX, y: offsetY, z: offsetZ }, {
        layerHeight: activeLayerHeight,
        firstLayer: activeLayerHeight,
        nozzle: 0.4,
        angle: Number(settings.slantAngle ?? 15),
        direction: Number(settings.slantDirection ?? -1),
        headSnapshot: snapshot,
        overhangAngle: Number(settings.supportThresholdAngle ?? 30)
      });
      meshBytes = nativeSlant.meshBytes;
    }
    const baseMeshLength = meshBytes.byteLength;
    const manifest = {
      schemaVersion: "0.7.0",
      plates: [{ id: "plate-0", label: "Plate 1", index: 0 }],
      meshes: [{
        id: "mesh-0",
        format: "stl",
        dataRange: { offset: 0, length: baseMeshLength }
      }],
      objects: [{ id: "object-0", meshId: "mesh-0", extruderId: 0 }],
      instances: [],
      modifierVolumes: []
    };
    if (supportPaint.length) {
      const brushMesh = createSupportBrushStl();
      const combined = new Uint8Array(baseMeshLength + brushMesh.byteLength);
      combined.set(meshBytes, 0);
      combined.set(brushMesh, baseMeshLength);
      meshBytes = combined;
      manifest.meshes.push({
        id: "support-brush",
        format: "stl",
        dataRange: { offset: baseMeshLength, length: brushMesh.byteLength }
      });
      manifest.modifierVolumes = supportPaint.map((mark, index) => {
        const radius = Math.max(1, Math.min(12, Number(mark.radius) || 4));
        const px = Number(mark.x) + positionX, py = Number(mark.y) + positionY, pz = Number(mark.z);
        if (![px, py, pz].every(Number.isFinite)) {
          throw new Error("A painted support position is invalid; no G-code was exported.");
        }
        const role = mark.role === "support-blocker" ? "support-blocker"
          : mark.role === "support-enforcer" ? "support-enforcer" : null;
        if (!role) throw new Error("A painted support has an unknown role; no G-code was exported.");
        return {
          id: "support-paint-" + index,
          meshId: "support-brush",
          role,
          objectId: "object-0",
          plateId: "plate-0",
          transform: {
            matrix: [
              radius * 2, 0, 0, px,
              0, radius * 2, 0, py,
              0, 0, radius * 2, pz,
              0, 0, 0, 1
            ]
          }
        };
      });
    }
    const copyCount = Math.max(1, Math.min(9, Math.round(Number(settings.copies ?? 1))));
    const copySpacing = Math.max(2, Math.min(20, Number(settings.copySpacing ?? 5)));
    const columns = Math.ceil(Math.sqrt(copyCount));
    const rows = Math.ceil(copyCount / columns);
    const arrangedWidth = columns * (bounds.maxX - bounds.minX) + (columns - 1) * copySpacing;
    const arrangedDepth = rows * (bounds.maxY - bounds.minY) + (rows - 1) * copySpacing;
    if (arrangedWidth + 2 * Math.abs(positionX) > 220.0001 || arrangedDepth + 2 * Math.abs(positionY) > 220.0001) {
      throw new Error("The requested copies and spacing do not fit on the Adventurer 5M 220 × 220 mm build plate.");
    }
    manifest.instances = Array.from({ length: copyCount }, (_, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      const countInRow = Math.min(columns, copyCount - row * columns);
      const shiftX = (column - (countInRow - 1) / 2) * ((bounds.maxX - bounds.minX) + copySpacing);
      const shiftY = ((rows - 1) / 2 - row) * ((bounds.maxY - bounds.minY) + copySpacing);
      return {
        id: "instance-" + index,
        objectId: "object-0",
        plateId: "plate-0",
        transform: {
          matrix: [
            1, 0, 0, 110 + (usesNativeSlant ? shiftX : offsetX + shiftX),
            0, 1, 0, 110 + (usesNativeSlant ? shiftY : offsetY + shiftY),
            0, 0, 1, usesNativeSlant ? 0 : offsetZ,
            0, 0, 0, 1
          ]
        }
      };
    });
    await session.setObjects(meshBytes, manifest);
    send({ type: "slice-stage", message: usesNativeSlant
      ? "Slicing Slant-field mesh with the existing OrcaSlicer browser engine…"
      : isNonplanar ? "Slicing with PancakeSlicer non-planar engine…"
      : "Slicing model with OrcaSlicer…" });
    const result = await session.slice({
      schemaVersion: "0.7.0",
      plateSelection: "selected",
      plateIds: ["plate-0"],
      includeGcode: true,
      includeStatistics: true
    }, {
      onProgress: (event) => {
        send({
          type: "slice-progress",
          percent: Number.isFinite(event.percent) ? event.percent : 0,
          stage: event.stage || "Slicing"
        });
      }
    });

    const plate = result && Array.isArray(result.plateResults)
      ? result.plateResults.find((entry) => entry.plateId === "plate-0")
      : null;
    const asset = plate && Array.isArray(plate.assets)
      ? plate.assets.find((entry) => entry.kind === "gcode")
      : null;
    if (!asset) throw new Error("The slicer finished but returned no G-code asset.");
    const bytes = await session.getAsset(asset.id);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1000) {
      throw new Error("The slicer returned an unexpectedly small G-code file.");
    }
    if (isNonplanar && !usesNativeSlant) {
      const outputText = new TextDecoder().decode(bytes);
      const hasPancakeBuildMarker = /^;\s*pancakeslicer_build\s*=/mi.test(outputText);
      const hasClearanceMarker = /^;\s*nonplanar_clearance_mode\s*=/mi.test(outputText);
      if (!hasPancakeBuildMarker || !hasClearanceMarker) {
        throw new Error("The selected Pancake engine did not mark its G-code as PancakeSlicer output. Nothing was exported.");
      }
    }

    const mapped = self.Ad5mToolpath.mapToolpath(new TextDecoder().decode(bytes), nativeSlant?.field, activeLayerHeight);
    const resultGcode = finishGcode(mapped, settings);
    sendResult(message, resultGcode.gcode, [nativeSlant?.report, resultGcode.report].filter(Boolean).join(" "), plate.statistics);
  } finally {
    if (session && typeof session.dispose === "function") {
      try { await session.dispose(); } catch (_) {}
    }
    slicing = false;
  }
}

self.onmessage = async (event) => {
  const message = event.data || {};
  if (message.type === "status") {
    const isolated = self.crossOriginIsolated && typeof SharedArrayBuffer !== "undefined";
    let planarReady = false;
    let nonplanarReady = false;
    if (isolated) {
      const paths = await Promise.all([findEngine("orca"), findEngine("pancake")]);
      [planarReady, nonplanarReady] = paths.map(Boolean);
    }
    send({
      type: "engine-status",
      ready: planarReady,
      nonplanarReady,
      message: !isolated
        ? "Open the suite in its own HTTPS tab or on localhost for browser slicing."
        : !planarReady
          ? "OrcaSlicer WASM files are unavailable"
          : nonplanarReady
            ? "Planar and Pancake WASM engines available"
            : "Browser slicer ready · Pancake Slant available"
    });
    return;
  }
  if (message.type === "slice") {
    try {
      await sliceModel(message);
    } catch (error) {
      send({
        type: "slice-error",
        message: error instanceof Error ? error.message : String(error)
      });
    } finally {
      // Lets the UI safely enqueue the next comparison run after WASM disposal.
      send({ type: "slice-idle" });
    }
  }
};
