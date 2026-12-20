/* Browser-side slicer bridge. Flat mode uses the pinned Orca WASM engine;
 * non-planar modes use the separately compiled PancakeSlicer engine.
 */
const ENGINE_DIRS = { orca: "wasm/orca/", pancake: "wasm/pancake/" };
const enginePromises = Object.create(null);
let slicing = false;

function send(message, transfer) {
  self.postMessage(message, transfer || []);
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
    const engineWasm = engineBase + "slicer-mt.wasm";
    enginePromises[engineKind] = (async () => {
      const check = await fetch(engineScript, { method: "HEAD", cache: "no-store" });
      if (!check.ok) {
        throw new Error(engineKind === "pancake"
          ? "The Pancake non-planar WebAssembly engine is not deployed yet. Flat slicing remains available."
          : "The standard OrcaSlicer WebAssembly engine could not be found.");
      }
      self.importScripts(engineScript);
      const api = self.OneSlicerEngine;
      if (!api || typeof api.createEngine !== "function") {
        throw new Error("The " + engineKind + " WebAssembly release did not expose its engine API.");
      }
      return api.createEngine({
        runtime: {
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

async function sliceModel(message) {
  if (slicing) throw new Error("A slice is already running.");
  slicing = true;
  let session = null;
  try {
    const settings = message.settings || {};
    const nonplanarMode = String(settings.nonplanarMode || "off");
    const isNonplanar = nonplanarMode !== "off";
    const engineKind = isNonplanar ? "pancake" : "orca";
    send({ type: "slice-stage", message: "Loading " + (isNonplanar ? "Pancake non-planar" : "OrcaSlicer") + " WebAssembly engine…" });
    const engine = await loadEngine(engineKind);
    send({ type: "slice-stage", message: "Preparing printer and material settings…" });
    session = await engine.createSession();

    const temps = getTemperatures(settings.material || "PLA");
    const config = {
      bed_size_x: 220,
      bed_size_y: 220,
      printable_height: 220,
      nozzle_diameter: Number(settings.nozzle || 0.4),
      layer_height: Number(settings.layerHeight || 0.2),
      initial_layer_print_height: Number(settings.layerHeight || 0.2),
      wall_loops: 2,
      top_shell_layers: 4,
      bottom_shell_layers: 4,
      sparse_infill_density: Number(settings.infill ?? 15),
      sparse_infill_pattern: "grid",
      filament_type: String(settings.material || "PLA"),
      nozzle_temperature: temps.nozzle,
      bed_temperature: temps.bed
    };
    if (isNonplanar) {
      const profile = await loadAd5mMachineProfile();
      const filament = profile.filaments[settings.material];
      if (!filament?.settings) {
        throw new Error("The bundled AD5M profile has matching filament presets for PLA and PETG only.");
      }
      Object.assign(config, profile.printer.settings, profile.process.settings, filament.settings);
      Object.assign(config, {
        bed_size_x: 220,
        bed_size_y: 220,
        printable_height: 220,
        nozzle_diameter: ["0.4"],
        layer_height: Number(settings.layerHeight || 0.2),
        initial_layer_print_height: Number(settings.layerHeight || 0.2),
        sparse_infill_density: String(settings.infill ?? 15) + "%",
        filament_type: settings.material,
        nonplanar_mode: nonplanarMode,
        nonplanar_head: "flashforge-ad5m",
        nonplanar_head_snapshot: await loadAd5mHeadSnapshot(),
        nonplanar_collision_check: "block",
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

    const plateOffset = isNonplanar ? 0 : 110;
    const manifest = {
      schemaVersion: "0.7.0",
      plates: [{ id: "plate-0", label: "Plate 1", index: 0 }],
      meshes: [{
        id: "mesh-0",
        format: "stl",
        dataRange: { offset: 0, length: meshBytes.byteLength }
      }],
      objects: [{ id: "object-0", meshId: "mesh-0", extruderId: 0 }],
      instances: [{
        id: "instance-0",
        objectId: "object-0",
        plateId: "plate-0",
        transform: {
          matrix: [
            1, 0, 0, plateOffset,
            0, 1, 0, plateOffset,
            0, 0, 1, 0,
            0, 0, 0, 1
          ]
        }
      }],
      modifierVolumes: []
    };
    await session.setObjects(meshBytes, manifest);
    send({ type: "slice-stage", message: isNonplanar
      ? "Slicing with PancakeSlicer non-planar engine…"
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

    const safeName = String(message.fileName || "model")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
      .replace(/\.[^.]+$/, "");
    const gcode = new Uint8Array(bytes.byteLength);
    gcode.set(bytes);
    send({
      type: "slice-result",
      fileName: safeName + ".gcode",
      gcode: gcode.buffer,
      statistics: plate.statistics || {}
    }, [gcode.buffer]);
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
    send({
      type: "engine-status",
      ready: isolated,
      message: isolated
        ? "Browser threads ready · Orca WASM loads on first slice"
        : "Waiting for browser isolation (SharedArrayBuffer)"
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
    }
  }
};
