/* Browser-side OrcaSlicer WASM bridge.
 * Engine: Hiosdra/OrcaWasm, immutable v2.4.2 patch 29 release.
 * The engine is downloaded once by the browser and runs locally.
 */
const RELEASE_BASE = "https://github.com/Hiosdra/OrcaWasm/releases/download/wasm-v2.4.2-patch29-multithreaded";
const ENGINE_SCRIPT = RELEASE_BASE + "/slicer-mt.js";
const ENGINE_WASM = RELEASE_BASE + "/slicer-mt.wasm";
let enginePromise = null;
let slicing = false;

function send(message) {
  self.postMessage(message);
}

function loadEngine() {
  if (!self.crossOriginIsolated || typeof SharedArrayBuffer === "undefined") {
    return Promise.reject(new Error(
      "This browser page is not cross-origin isolated. Open the HTTPS GitHub Pages site, allow its service worker, and reload. The slicer needs SharedArrayBuffer for its threaded WASM engine."
    ));
  }
  if (!enginePromise) {
    enginePromise = new Promise((resolve, reject) => {
      try {
        self.importScripts(ENGINE_SCRIPT);
        const api = self.OneSlicerEngine;
        if (!api || typeof api.createEngine !== "function") {
          reject(new Error("The OrcaSlicer WASM release did not expose its engine API."));
          return;
        }
        api.createEngine({
          runtime: {
            locateFile: (path) => path.endsWith(".wasm") ? ENGINE_WASM : RELEASE_BASE + "/" + path
          }
        }).then(resolve).catch(reject);
      } catch (error) {
        reject(error);
      }
    }).catch((error) => {
      enginePromise = null;
      throw error;
    });
  }
  return enginePromise;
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
    send({ type: "slice-stage", message: "Loading OrcaSlicer WebAssembly engine…" });
    const engine = await loadEngine();
    send({ type: "slice-stage", message: "Preparing printer and material settings…" });
    session = await engine.createSession();

    const settings = message.settings || {};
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
            1, 0, 0, 110,
            0, 1, 0, 110,
            0, 0, 1, 0,
            0, 0, 0, 1
          ]
        }
      }],
      modifierVolumes: []
    };
    await session.setObjects(meshBytes, manifest);
    send({ type: "slice-stage", message: "Slicing model with OrcaSlicer…" });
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
        ? "WASM ready · standard planar Orca engine"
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
