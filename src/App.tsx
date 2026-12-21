import { useEffect, useRef, useState } from "react";
import {
  Box, ChevronDown, Cpu, Download, FileCode2, FolderOpen, Grid2X2, Layers3, LoaderCircle,
  Maximize2, MousePointer2, Printer, RotateCcw, SlidersHorizontal, TriangleAlert, Upload,
  ZoomIn, ZoomOut, X, Plus, Trash2, Sparkles, Palette, Move3d, Library, ChevronRight, CircleHelp, Check, Thermometer
} from "lucide-react";
import PrinterControl, { pairedKey, type Status } from "./PrinterControl";
import DeviceProfiles from "./DeviceProfiles";
import { DeviceLink } from "./deviceLink";
import { CanvasPlateRenderer } from "./CanvasPlateRenderer";
import { makeFlutedVase } from "./flutedVase";
import * as THREE from "three";
import { buildGCodePreview, type GCodePreviewSummary } from "./gcodePreview";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { parseDrc, encodeBinaryStl } from "./draco";
import { transformObjectToStl } from "./modelTransforms";

type ModelInfo = { name: string; size: string; vertices: number };
const SAMPLE_MODELS = [
  { id: "benchy", name: "3DBenchy", description: "Classic calibration boat", slopes: [] as number[], preview: "benchy.webp" },
  { id: "serpentine_waves", name: "Serpentine Waves", description: "Flowing curved ridges", slopes: [10, 15, 27, 43, 47], preview: "serpentine_waves.webp" },
  { id: "four_pyramids", name: "Four Pyramids", description: "Four curved peak tests", slopes: [10, 15, 27, 43], preview: "four_pyramids.webp" },
  { id: "chevron_ridges", name: "Chevron Ridges", description: "Angled ridge test", slopes: [10, 15, 27, 43], preview: "chevron_ridges.webp" },
  { id: "ripple_cylinder", name: "Ripple Cylinder", description: "Radial ripple surface", slopes: [10, 15, 27, 43], preview: "ripple_cylinder.webp" },
  { id: "wavy_cylinder", name: "Wavy Cylinder", description: "Wavy cylindrical wall", slopes: [10, 15, 20, 27, 43], preview: "wavy_cylinder.webp" }
];
type WorkerMessage = {
  type: string;
  message?: string;
  ready?: boolean;
  nonplanarReady?: boolean;
  stage?: string;
  percent?: number;
  gcode?: ArrayBuffer;
  fileName?: string;
  statistics?: Record<string, unknown>;
  postProcessReport?: string;
  bedOriginX?: number;
  bedOriginY?: number;
};
type ComparisonResult = {
  label: string;
  state: "done" | "failed";
  summary?: GCodePreviewSummary;
  gcodeUrl?: string;
  gcode?: string;
  bedOriginX?: number;
  bedOriginY?: number;
  sizeKb?: number;
  timeLabel?: string;
  filamentLabel?: string;
  postProcessReport?: string;
  error?: string;
};
type CompareRun = { localKey?: string; label: string; fileName: string; settings: SliceSettings };
function readGcodeComparisonStats(source: string) {
  const time = source.match(/^;\s*estimated printing time(?:\s*\([^)]*\))?\s*=\s*(.+)$/im)?.[1]?.trim();
  const grams = source.match(/^;\s*(?:total\s+)?filament used\s*\[g\]\s*=\s*(.+)$/im)?.[1]?.trim();
  return {
    timeLabel: time && time.length < 80 ? time : undefined,
    filamentLabel: grams && grams.length < 80 ? grams + " g" : undefined
  };
}

type SliceSettings = {
  layerHeight: number;
  nozzle: number;
  infill: number;
  wallLoops: number;
  topLayers: number;
  bottomLayers: number;
  infillPattern: string;
  infillDirection: number;
  outerSpeed: number;
  innerSpeed: number;
  infillSpeed: number;
  travelSpeed: number;
  supportMode: string;
  brimWidth: number;
  interlockingPerimeters: boolean;
  copies: number;
  positionX: number;
  positionY: number;
  copySpacing: number;
  supportStyle: string;
  supportThresholdAngle: number;
  supportSpacing: number;
  seamPosition: string;
  colorChanges: Array<{ layer: number; color: string }>;
  supportPaint: Array<{ x: number; y: number; z: number; radius: number; role: "support-enforcer" | "support-blocker" }>;
  material: string;
  customTemperature: boolean;
  customCooling: boolean;
  fanSpeed: number;
  customRetraction: boolean;
  retractLength: number;
  retractSpeed: number;
  nozzleTemp: number;
  bedTemp: number;
  nonplanarMode: string;
  nonplanarWave: string;
  waveAmplitude: number;
  waveWavelength: number;
  wavePattern: string;
  waveDirection: number;
  curvedMaxAngle: number;
  curvedTopLayers: number;
  curvedTopShells: number;
  curvedBottomShells: number;
  conicalAngle: number;
  slantAngle: number;
  slantDirection: number;
  collisionCheck: string;
};

export default function App() {
  const [deviceLink] = useState(() => new DeviceLink());
  const [, setDeviceRevision] = useState(0);
  useEffect(() => { const unsubscribe = deviceLink.subscribe(() => setDeviceRevision(n => n + 1)); deviceLink.start(); return () => { unsubscribe(); deviceLink.stop(); }; }, [deviceLink]);
  const mount = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; start: THREE.Vector3; x: number; y: number; maxX: number; maxY: number } | null>(null);
  const sceneRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer | CanvasPlateRenderer;
    controls: OrbitControls;
    model?: THREE.Object3D;
  } | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const toolpathRef = useRef<THREE.Group | null>(null);
  const modelFileRef = useRef<File | null>(null);
  const sourceModelRef = useRef<THREE.Object3D | null>(null);
  const [model, setModel] = useState<ModelInfo | null>(null);
  const [fileName, setFileName] = useState("");
  const [engine, setEngine] = useState("Checking browser support…");
  const [planarEngineReady, setPlanarEngineReady] = useState(false);
  const [nonplanarEngineReady, setNonplanarEngineReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sliceProgress, setSliceProgress] = useState(0);
  const [previewSummary, setPreviewSummary] = useState<GCodePreviewSummary | null>(null);
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<"prepare" | "preview">("prepare");
  const [layerHeight, setLayerHeight] = useState(0.20);
  const nozzle = 0.4;
  const [infill, setInfill] = useState(15);
  const [wallLoops, setWallLoops] = useState(2);
  const [topLayers, setTopLayers] = useState(4);
  const [bottomLayers, setBottomLayers] = useState(4);
  const [infillPattern, setInfillPattern] = useState("gyroid");
  const [infillDirection, setInfillDirection] = useState(45);
  const [outerSpeed, setOuterSpeed] = useState(200);
  const [innerSpeed, setInnerSpeed] = useState(300);
  const [infillSpeed, setInfillSpeed] = useState(270);
  const [travelSpeed, setTravelSpeed] = useState(500);
  const [supportMode, setSupportMode] = useState("off");
  const [brimWidth, setBrimWidth] = useState(0);
  const [interlockingPerimeters, setInterlockingPerimeters] = useState(false);
  const [copies, setCopies] = useState(1);
  const [placement, setPlacement] = useState({ x: 0, y: 0 });
  const [plateTool, setPlateTool] = useState<"orbit" | "move">("orbit");
  const [copySpacing, setCopySpacing] = useState(5);
  const [supportStyle, setSupportStyle] = useState("normal(auto)");
  const [supportThresholdAngle, setSupportThresholdAngle] = useState(30);
  const [supportSpacing, setSupportSpacing] = useState(2.5);
  const [supportPaintMode, setSupportPaintMode] = useState<"off" | "support-enforcer" | "support-blocker">("off");
  const [supportBrushRadius, setSupportBrushRadius] = useState(4);
  const [supportPaintMarks, setSupportPaintMarks] = useState<Array<{ x: number; y: number; z: number; radius: number; role: "support-enforcer" | "support-blocker" }>>([]);
  const [seamPosition, setSeamPosition] = useState("aligned");
  const [colorChanges, setColorChanges] = useState<Array<{ layer: number; color: string }>>([]);
  const [newColorLayer, setNewColorLayer] = useState(10);
  const [newColorName, setNewColorName] = useState("Blue");
  const [previewLayer, setPreviewLayer] = useState(1);
  const [scaleUniform, setScaleUniform] = useState(100);
  const [scaleX, setScaleX] = useState(100);
  const [scaleY, setScaleY] = useState(100);
  const [scaleZ, setScaleZ] = useState(100);
  const [uniformScale, setUniformScale] = useState(true);
  const [rotationX, setRotationX] = useState(0);
  const [rotationY, setRotationY] = useState(0);
  const [rotationZ, setRotationZ] = useState(0);
  const [autoOrient, setAutoOrient] = useState(false);
  const [material, setMaterial] = useState("PLA");
  const [customTemperature, setCustomTemperature] = useState(false);
  const [customCooling, setCustomCooling] = useState(false);
  const [fanSpeed, setFanSpeed] = useState(100);
  const [customRetraction, setCustomRetraction] = useState(false);
  const [retractLength, setRetractLength] = useState(0.8);
  const [retractSpeed, setRetractSpeed] = useState(35);
  const [nozzleTemp, setNozzleTemp] = useState(220);
  const [bedTemp, setBedTemp] = useState(60);
  const [quality, setQuality] = useState("Standard");
  const [nonplanarMode, setNonplanarMode] = useState("off");
  const [nonplanarWave, setNonplanarWave] = useState("off");
  const [waveAmplitude, setWaveAmplitude] = useState(0.4);
  const [waveWavelength, setWaveWavelength] = useState(30);
  const [wavePattern, setWavePattern] = useState("waves");
  const [waveDirection, setWaveDirection] = useState(45);
  const [curvedMaxAngle, setCurvedMaxAngle] = useState(30);
  const [curvedTopLayers, setCurvedTopLayers] = useState(3);
  const [curvedTopShells, setCurvedTopShells] = useState(3);
  const [curvedBottomShells, setCurvedBottomShells] = useState(0);
  const [slantAngle, setSlantAngle] = useState(15);
  const [slantDirection, setSlantDirection] = useState(-1);
  const [collisionCheck, setCollisionCheck] = useState("block");
  const [conicalAngle, setConicalAngle] = useState(3);
  const [page, setPage] = useState<"workspace" | "devices">(location.hash === "#printer" ? "devices" : "workspace");
  const [section, setSection] = useState<"process" | "model" | "filament">("process");
  const samplesDialog = useRef<HTMLDialogElement>(null);
  const [sourceRevision, setSourceRevision] = useState(0);
  const [webglAvailable, setWebglAvailable] = useState(true);
  const [exportFile, setExportFile] = useState<{name: string; url: string; size: number} | null>(null);
  const exportUrl = useRef("");
  const inspector = useRef<HTMLElement>(null);
  const [printerPaired, setPrinterPaired] = useState(false);
  const [printerStatus, setPrinterStatus] = useState<Status | null>(null);
  const [sending, setSending] = useState(false);
  const [localPancake, setLocalPancake] = useState(false);
  deviceLink.sliceReady = planarEngineReady;
  deviceLink.nativeReady = localPancake || nonplanarEngineReady;
  deviceLink.printerReady = printerPaired;
  const remoteHost = deviceLink.chosen("host");
  const remotePrinter = deviceLink.chosen("connector");
  const remotePrinterMissing = !!deviceLink.group?.connector && deviceLink.group.connector !== deviceLink.account?.id && !remotePrinter;
  const pancakeReady = nonplanarEngineReady || localPancake || Boolean(remoteHost?.native);
  const useLocalEngine = localPancake && (nonplanarMode !== "off" && nonplanarMode !== "conical" || !planarEngineReady && nonplanarMode === "off");
  const nativeMode = (nonplanarMode === "slant" && !localPancake) || nonplanarMode === "conical";
  const needsPancake = nonplanarMode !== "off" && !nativeMode;
  const modeReady = Boolean(remoteHost && (needsPancake ? remoteHost.native : remoteHost.slicer)) || useLocalEngine || (needsPancake ? pancakeReady : planarEngineReady);
  const reviewRequired = nativeMode && collisionCheck !== "warn";

  const [sampleSlopes, setSampleSlopes] = useState<Record<string, number>>({});
  const [loadingSample, setLoadingSample] = useState<string | null>(null);
  const [comparisonResults, setComparisonResults] = useState<ComparisonResult[]>([]);
  const compareActiveRef = useRef(false);
  const compareAdvanceRef = useRef(false);
  const compareQueueRef = useRef<CompareRun[]>([]);
  const activeCompareRef = useRef<CompareRun | null>(null);
  const comparisonUrlsRef = useRef<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const slicingEnabled = !!model && !busy && !loadingSample && modeReady && !reviewRequired;

  useEffect(() => {
    const worker = new Worker(import.meta.env.BASE_URL + "slicer.worker.js");
    workerRef.current = worker;
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const message = event.data;
      if (message.type === "engine-status") {
        setPlanarEngineReady(Boolean(message.ready));
        setNonplanarEngineReady(Boolean(message.nonplanarReady));
        setEngine(message.message || (message.ready ? "Browser engine ready" : "Engine unavailable"));
      } else if (message.type === "slice-idle") {
        if (compareActiveRef.current && compareAdvanceRef.current) {
          compareAdvanceRef.current = false;
          void runNextComparison();
        }
      } else if (message.type === "slice-stage") {
        setNotice(message.message || "Preparing slice…");
        setSliceProgress(0);
      } else if (message.type === "slice-progress") {
        const percent = Number(message.percent || 0);
        setSliceProgress(Math.max(0, Math.min(100, percent)));
        setNotice((message.stage || "Slicing") + (percent > 0 ? " · " + percent + "%" : ""));
      } else if (message.type === "slice-result" && message.gcode) {
        if (compareActiveRef.current) {
          const run = activeCompareRef.current;
          const blob = new Blob([message.gcode], { type: "text/plain;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          comparisonUrlsRef.current.push(url);
          let summary: GCodePreviewSummary | undefined;
          const gcodeText = new TextDecoder().decode(message.gcode);
          const gcodeStats = readGcodeComparisonStats(gcodeText);
          try {
            const parsed = buildGCodePreview(
              gcodeText, 220, 220,
              Number(message.bedOriginX ?? 0), Number(message.bedOriginY ?? 0)
            );
            const view = sceneRef.current;
            if (parsed && view) {
              if (toolpathRef.current) {
                view.scene.remove(toolpathRef.current);
                toolpathRef.current.traverse((object) => {
                  if (object instanceof THREE.LineSegments) {
                    object.geometry.dispose();
                    const material = object.material;
                    if (Array.isArray(material)) material.forEach((item) => item.dispose());
                    else material.dispose();
                  }
                });
              }
              toolpathRef.current = parsed.group;
              view.scene.add(parsed.group);
              summary = parsed.summary;
              setPreviewSummary(parsed.summary);
              setPreviewLayer(parsed.summary.layerCount);
              setTab("preview");
            }
          } catch { /* The downloadable G-code remains available even if preview parsing fails. */ }
          setComparisonResults((current) => [...current, {
            label: run?.label || message.fileName || "Slicing result",
            state: "done",
            summary,
            gcodeUrl: url,
            gcode: gcodeText,
            bedOriginX: Number(message.bedOriginX ?? 0),
            bedOriginY: Number(message.bedOriginY ?? 0),
            sizeKb: Math.max(1, Math.round(blob.size / 1024)),
            ...gcodeStats,
            postProcessReport: message.postProcessReport
          }]);
          compareAdvanceRef.current = true;
          return;
        }
        setBusy(false);
        try {
          const parsed = buildGCodePreview(
            new TextDecoder().decode(message.gcode),
            220,
            220,
            Number(message.bedOriginX ?? 0),
            Number(message.bedOriginY ?? 0)
          );
          const view = sceneRef.current;
          if (parsed && view) {
            if (toolpathRef.current) {
              view.scene.remove(toolpathRef.current);
              toolpathRef.current.traverse((object) => {
                if (object instanceof THREE.LineSegments) {
                  object.geometry.dispose();
                  const material = object.material;
                  if (Array.isArray(material)) material.forEach((item) => item.dispose());
                  else material.dispose();
                }
              });
            }
            toolpathRef.current = parsed.group;
            view.scene.add(parsed.group);
            setPreviewSummary(parsed.summary);
            setPreviewLayer(parsed.summary.layerCount);
            setTab("preview");
          } else {
            setNotice("G-code exported, but no printable movement paths were found for preview.");
          }
        } catch (error) {
          setNotice("G-code exported, but the preview could not be built: " + (error instanceof Error ? error.message : "unknown error"));
        }
        setSliceProgress(100);
        const blob = new Blob([message.gcode], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        if (exportUrl.current) URL.revokeObjectURL(exportUrl.current);
        exportUrl.current = url;
        setExportFile({ name: message.fileName || "adventurer-5m.gcode", url, size: blob.size });
        setNotice(message.postProcessReport || "Slice complete. Your G-code is ready to download.");

      } else if (message.type === "slice-error") {
        if (compareActiveRef.current) {
          const run = activeCompareRef.current;
          setComparisonResults((current) => [...current, {
            label: run?.label || "Slicing run",
            state: "failed",
            error: message.message || "The slicing engine could not complete this run."
          }]);
          compareAdvanceRef.current = true;
          return;
        }
        setBusy(false);
        setSliceProgress(0);
        setNotice(message.message || "The browser slicer could not complete this job.");
      }
    };
    worker.onerror = (event) => {
      setBusy(false);
      setEngine("WASM worker error");
      setNotice(event.message || "The slicing worker failed to start.");
    };
    worker.postMessage({ type: "status" });
    return () => {
      worker.terminate();
      workerRef.current = null;
      if (exportUrl.current) URL.revokeObjectURL(exportUrl.current);
      for (const url of comparisonUrlsRef.current) URL.revokeObjectURL(url);
    };
  }, []);

  useEffect(() => {
    if (!mount.current) return;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#252627");
    const camera = new THREE.PerspectiveCamera(
      42,
      mount.current.clientWidth / mount.current.clientHeight,
      0.1,
      2000
    );
    camera.position.set(115, 95, 125);
    let renderer: THREE.WebGLRenderer | CanvasPlateRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "low-power" }); }
    catch {
      try { renderer = new CanvasPlateRenderer(); }
      catch { setWebglAvailable(false); return; }
    }
    const renderPixelRatio = () => Math.min(
      window.devicePixelRatio || 1,
      window.innerWidth >= 768 ? 1.75 : 1.5
    );
    renderer.setPixelRatio(renderPixelRatio());
    renderer.setSize(mount.current.clientWidth, mount.current.clientHeight);
    if (renderer instanceof THREE.WebGLRenderer) {
      renderer.shadowMap.enabled = false;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
    }
    mount.current.appendChild(renderer.domElement);
    scene.add(new THREE.HemisphereLight(0xf6fff5, 0x587968, 1.7));
    const key = new THREE.DirectionalLight(0xffffff, 2.3);
    key.position.set(-70, 120, 80);
    key.castShadow = true;
    scene.add(key);
    scene.add(new THREE.GridHelper(220, 44, "#868982", "#4e514f"));
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(220, 220),
      new THREE.ShadowMaterial({ opacity: 0.18 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.08;
    floor.receiveShadow = true;
    scene.add(floor);
    const axes = new THREE.AxesHelper(12);
    axes.position.set(-110, 0.1, -110);
    scene.add(axes);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.dampingFactor = 0.07;
    controls.target.set(0, 18, 0);
    sceneRef.current = { scene, camera, renderer, controls };
    const draw = () => { renderer.render(scene, camera); };
    controls.addEventListener("change", draw);
    draw();
    const resize = () => {
      if (!mount.current?.clientWidth || !mount.current.clientHeight) return;
      camera.aspect = mount.current.clientWidth / mount.current.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(renderPixelRatio());
      renderer.setSize(mount.current.clientWidth, mount.current.clientHeight);
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(mount.current);
    return () => {
      controls.removeEventListener("change", draw);
      sceneRef.current = null;
      observer.disconnect();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          const material = object.material;
          if (Array.isArray(material)) material.forEach((item) => item.dispose());
          else material.dispose();
        }
      });
    };
  }, []);

  const disposeModel = (object: THREE.Object3D) => {
    object.traverse((item) => {
      if (item instanceof THREE.Mesh) {
        item.geometry.dispose();
        const material = item.material;
        if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
        else material.dispose();
      }
    });
  };

  const redraw = () => {
    const view = sceneRef.current;
    if (view) view.renderer.render(view.scene, view.camera);
  };
  const fitView = () => {
    const view = sceneRef.current;
    if (!view) return;
    const bounds = new THREE.Box3();
    view.scene.traverse((object) => {
      if (object.userData.isImported || (tab === "preview" && object === toolpathRef.current)) {
        bounds.expandByObject(object);
      }
    });
    if (bounds.isEmpty()) return;
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    view.controls.target.copy(center);
    const max = Math.max(size.x, size.y, size.z);
    const distance = max * Math.max(1, 0.92 / view.camera.aspect);
    view.camera.position.copy(center).add(new THREE.Vector3(distance * 1.24, distance * 0.79, distance * 1.48));
    view.camera.near = Math.max(0.01, max / 1000);
    view.camera.far = max * 100;
    view.camera.updateProjectionMatrix();
    view.controls.update();
    redraw();
  };

  useEffect(() => {
    const view = sceneRef.current;
    if (!view) return;
    if (view.model) view.model.visible = tab !== "preview";
    if (toolpathRef.current) {
      toolpathRef.current.visible = tab === "preview";
      for (const layerGroup of toolpathRef.current.children) {
        const layerIndex = Number(layerGroup.userData.layerIndex || 0);
        if (layerIndex > 0) layerGroup.visible = layerIndex <= previewLayer;
      }
    }
    redraw();
  }, [tab, previewSummary, previewLayer, page]);


  const viewRemoveToolpath = () => {
    const view = sceneRef.current;
    if (!view || !toolpathRef.current) return;
    view.scene.remove(toolpathRef.current);
    toolpathRef.current.traverse((item) => {
      if (item instanceof THREE.LineSegments) {
        item.geometry.dispose();
        const material = item.material;
        if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
        else material.dispose();
      }
    });
    toolpathRef.current = null;
  };

  const rebuildTransformedModel = (source: THREE.Object3D) => {
    const view = sceneRef.current;
    try {
      const transformed = transformObjectToStl(source, {
        scaleX: scaleX / 100, scaleY: scaleY / 100, scaleZ: scaleZ / 100,
        rotationX, rotationY, rotationZ, autoOrient
      });
      const geometry = new STLLoader().parse(transformed.buffer.slice(0));
      geometry.computeVertexNormals();
      const preview = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({ color: "#dfad45", metalness: 0.14, roughness: 0.47 })
      );
      preview.rotation.x = -Math.PI / 2;
      preview.position.set(placement.x, 0, -placement.y);
      preview.castShadow = true;
      preview.receiveShadow = true;
      preview.userData.isImported = true;
      if (view?.model) {
        view.scene.remove(view.model);
        disposeModel(view.model);
      }
      if (view) { view.scene.add(preview); view.model = preview; }
      const baseName = fileName || "model";
      modelFileRef.current = new File(
        [transformed.buffer],
        baseName.replace(/\.[^.]+$/, "") + "-transformed.stl",
        { type: "model/stl" }
      );
      setModel({
        name: baseName,
        size: [transformed.size.x, transformed.size.y, transformed.size.z].map((value) => value.toFixed(1)).join(" × ") + " mm",
        vertices: geometry.getAttribute("position")?.count ?? 0
      });
      fitView();
      if (!view) disposeModel(preview);
    } catch (error) {
      modelFileRef.current = null;
      setModel(null);
      setNotice("Could not apply model transforms: " + (error instanceof Error ? error.message : "unknown error"));
    }
  };

  useEffect(() => {
    if (!sourceModelRef.current) return;
    rebuildTransformedModel(sourceModelRef.current);
    // Transform controls intentionally regenerate both the viewport mesh and the STL sent to the slicer.
  }, [sourceRevision, scaleX, scaleY, scaleZ, rotationX, rotationY, rotationZ, autoOrient]);

  useEffect(() => {
    const view = sceneRef.current;
    if (!view?.model) return;
    view.model.position.set(placement.x, 0, -placement.y);
    redraw();
  }, [placement, model]);

  useEffect(() => {
    setSupportPaintMarks([]);
  }, [scaleX, scaleY, scaleZ, rotationX, rotationY, rotationZ, autoOrient]);

  useEffect(() => {
    const view = sceneRef.current;
    if (!view) return;
    view.controls.enabled = supportPaintMode === "off";
  }, [supportPaintMode]);

  useEffect(() => {
    const view = sceneRef.current;
    const target = view?.model;
    if (!target || !supportPaintMarks.length) return;
    const group = new THREE.Group();
    group.name = "painted-support-markers";
    for (const mark of supportPaintMarks) {
      const geometry = new THREE.SphereGeometry(Math.max(1.2, mark.radius * 0.48), 14, 10);
      const material = new THREE.MeshBasicMaterial({
        color: mark.role === "support-enforcer" ? "#42d69b" : "#f16f6f",
        transparent: true,
        opacity: 0.78,
        depthWrite: false
      });
      const marker = new THREE.Mesh(geometry, material);
      marker.position.set(mark.x, mark.y, mark.z);
      group.add(marker);
    }
    target.add(group);
    redraw();
    return () => {
      target.remove(group);
      redraw();
      group.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.forEach((entry) => entry.dispose());
        }
      });
    };
  }, [supportPaintMarks, model]);

  const useModel = (object: THREE.Object3D, name: string) => {
    if (sourceModelRef.current) disposeModel(sourceModelRef.current);
    sourceModelRef.current = object;
    setFileName(name);
    setPlacement({ x: 0, y: 0 });
    setPlateTool("orbit");
    setSourceRevision(value => value + 1);
    setSupportPaintMarks([]); setSupportPaintMode("off");
    setScaleUniform(100); setScaleX(100); setScaleY(100); setScaleZ(100);
    setRotationX(0); setRotationY(0); setRotationZ(0); setAutoOrient(false);
    setColorChanges([]); setPreviewSummary(null); setPreviewLayer(1); setTab("prepare");
    setComparisonResults([]);
    viewRemoveToolpath();
    samplesDialog.current?.close();
  };
  useEffect(() => {
    useModel(makeFlutedVase(), "Fluted vase.stl");
    return () => {
      if (sourceModelRef.current) disposeModel(sourceModelRef.current);
      sourceModelRef.current = null;
    };
  }, []);
  const importFile = async (file: File) => {
    if (busy) return;
    setBusy(true); setNotice("Loading model…");
    try {
      let object: THREE.Object3D;
      const extension = file.name.split(".").pop()?.toLowerCase();
      if (extension === "stl") object = new THREE.Mesh(new STLLoader().parse(await file.arrayBuffer()));
      else if (extension === "obj") object = new OBJLoader().parse(await file.text());
      else throw new Error("Choose an STL or OBJ file.");
      const bounds = new THREE.Box3().setFromObject(object);
      if (bounds.isEmpty() || !Number.isFinite(bounds.max.length())) throw new Error("This file contains no valid mesh.");
      useModel(object, file.name);
      setNotice("");
    } catch (error) {
      setNotice("Could not import model. " + (error instanceof Error ? error.message : "Check the file format."));
    } finally { setBusy(false); }
  };
  const loadSample = async (sample: typeof SAMPLE_MODELS[number]) => {
    if (busy || loadingSample) return;
    setLoadingSample(sample.id);
    setNotice("Loading " + sample.name + " sample…");
    try {
      const slope = sample.slopes.length ? (sampleSlopes[sample.id] ?? sample.slopes[0]) : null;
      const suffix = slope !== null && slope !== 10 ? "-" + slope : "";
      const path = import.meta.env.BASE_URL + "samples/" + sample.id + suffix + ".drc";
      const response = await fetch(path);
      if (!response.ok) throw new Error("Sample model could not be downloaded (" + response.status + ").");
      const triangles = await parseDrc(await response.arrayBuffer());
      const binaryStl = encodeBinaryStl(triangles);
      const sampleFile = new File(
        [binaryStl],
        sample.name.replace(/[^a-z0-9_-]/gi, "_") + (slope === null ? "" : "-" + slope + "deg") + ".stl",
        { type: "model/stl" }
      );
      await importFile(sampleFile);
    } catch (error) {
      setNotice("Could not load " + sample.name + ": " + (error instanceof Error ? error.message : "unknown error"));
    } finally {
      setLoadingSample(null);
    }
  };



  deviceLink.handler = async (op, packet, signal) => {
    if (op !== "slice") {
      const key = pairedKey();
      if (!key) throw new Error("The printer connection is unavailable.");
      const path = op === "upload" ? "upload" : op;
      const headers: Record<string, string> = { Authorization: "Bearer " + key };
      let body: BodyInit;
      if (op === "upload") {
        if (!packet.bytes) throw new Error("No G-code was provided.");
        headers["Content-Type"] = "application/octet-stream";
        headers["X-Model-Name"] = String(packet.args.fileName || "print.gcode").replace(/[^a-zA-Z0-9_.-]/g, "_");
        body = packet.bytes;
      } else {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(op === "command" ? packet.args : {});
      }
      const response = await fetch("/api/5m/" + path, { method: "POST", headers, body, signal, redirect: "error" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Printer operation failed.");
      return { args: data };
    }
    if (!packet.bytes) throw new Error("No model was provided.");
    const remoteWorker = new Worker(import.meta.env.BASE_URL + "slicer.worker.js");
    try {
      return await new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("Device disconnected.")), { once: true });
        remoteWorker.onerror = event => reject(new Error(event.message));
        remoteWorker.onmessage = event => {
          const message = event.data as WorkerMessage;
          if (message.type === "slice-result" && message.gcode) resolve({ args: { fileName: message.fileName, postProcessReport: message.postProcessReport, bedOriginX: message.bedOriginX, bedOriginY: message.bedOriginY }, bytes: message.gcode });
          if (message.type === "slice-error") reject(new Error(message.message || "Slicing failed."));
        };
        const settings = packet.args.settings as SliceSettings;
        remoteWorker.postMessage({ type: "slice", model: packet.bytes, extension: packet.args.extension, fileName: packet.args.fileName, settings, localKey: settings.nonplanarMode !== "off" && settings.nonplanarMode !== "conical" && pairedKey() ? pairedKey() : undefined }, [packet.bytes!]);
      });
    } finally { remoteWorker.terminate(); }
  };

  const slice = async () => {
    const file = modelFileRef.current;
    const worker = workerRef.current;
    if (!file || !worker || busy) return;
    if (!modeReady) { setNotice(engine); return; }
    if (reviewRequired) {
      setNotice("Native Slant is blocked by default until its full printhead collision verifier is ported. Choose the explicit Warn/experimental-output policy to create a review-only toolpath.");
      return;
    }
    setBusy(true);
    setSliceProgress(0);
    setNotice("Preparing the browser slicing engine…");
    try {
      const buffer = await file.arrayBuffer();
      const settings: SliceSettings = {
        layerHeight, nozzle, infill, wallLoops, topLayers, bottomLayers, infillPattern, infillDirection, outerSpeed, innerSpeed, infillSpeed, travelSpeed, supportMode, brimWidth, interlockingPerimeters,
          copies, positionX: placement.x, positionY: placement.y, copySpacing, supportStyle, supportThresholdAngle, supportSpacing, supportPaint: nonplanarMode === "off" ? supportPaintMarks : [], seamPosition, colorChanges, material, customTemperature, customCooling, fanSpeed, customRetraction, retractLength, retractSpeed, nozzleTemp, bedTemp, nonplanarMode,
        nonplanarWave, waveAmplitude, waveWavelength, wavePattern, waveDirection,
        curvedMaxAngle, curvedTopLayers, curvedTopShells, curvedBottomShells,
        conicalAngle, slantAngle, slantDirection, collisionCheck
      };
      if (remoteHost) {
        setNotice("Slicing on " + remoteHost.label + "…");
        const result = await deviceLink.call(remoteHost, "slice", { settings, extension: file.name.split(".").pop()?.toLowerCase() || "stl", fileName: file.name }, buffer);
        if (!result.bytes?.byteLength) throw new Error("The slicing device returned no G-code.");
        worker.dispatchEvent(new MessageEvent("message", { data: { type: "slice-result", ...result.args, gcode: result.bytes } }));
        return;
      }
      worker.postMessage({
        type: "slice",
        localKey: useLocalEngine ? pairedKey() : undefined,
        model: buffer,
        extension: file.name.split(".").pop()?.toLowerCase() || "stl",
        fileName: file.name,
        settings
      }, [buffer]);
    } catch (error) {
      setBusy(false);
      setNotice("Could not prepare the model for slicing: " + (error instanceof Error ? error.message : "unknown error"));
    }
  };

  const runNextComparison = async () => {
    const next = compareQueueRef.current.shift();
    if (!next) {
      activeCompareRef.current = null;
      compareActiveRef.current = false;
      setBusy(false);
      setSliceProgress(100);
      setNotice("Comparison finished. Review the results below; failed runs are shown with their actual engine error.");
      setTab("preview");
      return;
    }
    activeCompareRef.current = next;
    const file = modelFileRef.current;
    const worker = workerRef.current;
    if (!file || !worker) {
      setComparisonResults((current) => [...current, { label: next.label, state: "failed", error: "The model or slicing worker is no longer available." }]);
      void runNextComparison();
      return;
    }
    try {
      setSliceProgress(0);
      setNotice("Comparing · " + next.label + "…");
      const buffer = await file.arrayBuffer();
      const compareHost = deviceLink.chosen("host");
      if (compareHost) {
        const result = await deviceLink.call(compareHost, "slice", { settings: next.settings, extension: file.name.split(".").pop()?.toLowerCase() || "stl", fileName: next.fileName }, buffer);
        if (!result.bytes?.byteLength) throw new Error("The slicing device returned no G-code.");
        worker.dispatchEvent(new MessageEvent("message", { data: { type: "slice-result", ...result.args, gcode: result.bytes } }));
        worker.dispatchEvent(new MessageEvent("message", { data: { type: "slice-idle" } }));
        return;
      }
      worker.postMessage({
        type: "slice",
        model: buffer,
        extension: file.name.split(".").pop()?.toLowerCase() || "stl",
        localKey: next.localKey,
        fileName: next.fileName,
        settings: next.settings
      }, [buffer]);
    } catch (error) {
      setComparisonResults((current) => [...current, {
        label: next.label,
        state: "failed",
        error: error instanceof Error ? error.message : "Could not prepare this comparison run."
      }]);
      void runNextComparison();
    }
  };

  const comparePlanarAndSelected = () => {
    const file = modelFileRef.current;
    const worker = workerRef.current;
    if (!file || !worker || busy || nonplanarMode === "off") return;
    if ((!planarEngineReady && !localPancake) || !modeReady) {
      setNotice("The required slicing engine is not available for this comparison.");
      return;
    }
    if (reviewRequired) {
      setNotice("Native Slant comparison is blocked by default until its full printhead collision verifier is ported. Choose the explicit Warn/experimental-output policy first.");
      return;
    }
    for (const url of comparisonUrlsRef.current) URL.revokeObjectURL(url);
    comparisonUrlsRef.current = [];
    setComparisonResults([]);
    const selectedSettings: SliceSettings = {
      layerHeight, nozzle, infill, wallLoops, topLayers, bottomLayers, infillPattern, infillDirection, outerSpeed, innerSpeed, infillSpeed, travelSpeed, supportMode, brimWidth, interlockingPerimeters,
          copies, positionX: placement.x, positionY: placement.y, copySpacing, supportStyle, supportThresholdAngle, supportSpacing, supportPaint: nonplanarMode === "off" ? supportPaintMarks : [], seamPosition, colorChanges, material, customTemperature, customCooling, fanSpeed, customRetraction, retractLength, retractSpeed, nozzleTemp, bedTemp, nonplanarMode,
      nonplanarWave, waveAmplitude, waveWavelength, wavePattern, waveDirection,
      curvedMaxAngle, curvedTopLayers, curvedTopShells, curvedBottomShells,
      conicalAngle, slantAngle, slantDirection, collisionCheck
    };
    const planarSettings: SliceSettings = { ...selectedSettings, nonplanarMode: "off", nonplanarWave: "off" };
    const stem = file.name.replace(/\.[^.]+$/, "");
    compareQueueRef.current = [
      { localKey: planarEngineReady ? undefined : pairedKey(), label: "Planar baseline", fileName: stem + "-planar.gcode", settings: planarSettings },
      { localKey: useLocalEngine ? pairedKey() : undefined, label: "Selected · " + nonplanarMode.replace(/_/g, " "), fileName: stem + "-nonplanar.gcode", settings: selectedSettings }
    ];
    compareActiveRef.current = true;
    compareAdvanceRef.current = false;
    setBusy(true);
    setSliceProgress(0);
    setNotice("Starting planar vs non-planar comparison…");
    void runNextComparison();
  };

  const viewComparisonPreview = (result: ComparisonResult) => {
    if (!result.gcode) return;
    const parsed = buildGCodePreview(
      result.gcode,
      220,
      220,
      Number(result.bedOriginX ?? 0),
      Number(result.bedOriginY ?? 0)
    );
    const view = sceneRef.current;
    if (!parsed || !view) {
      setNotice("This comparison result does not contain a previewable toolpath.");
      return;
    }
    if (toolpathRef.current) {
      view.scene.remove(toolpathRef.current);
      toolpathRef.current.traverse((object) => {
        if (object instanceof THREE.LineSegments) {
          object.geometry.dispose();
          const material = object.material;
          if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
          else material.dispose();
        }
      });
    }
    toolpathRef.current = parsed.group;
    view.scene.add(parsed.group);
    setPreviewSummary(parsed.summary);
    setPreviewLayer(parsed.summary.layerCount);
    setTab("preview");
    setNotice("Showing " + result.label + " toolpath.");
  };

  const removeModel = () => {
    const view = sceneRef.current;
    if (view?.model) {
      view.scene.remove(view.model);
      disposeModel(view.model);
      view.model = undefined;
    }
    modelFileRef.current = null;
    if (sourceModelRef.current) disposeModel(sourceModelRef.current);
    sourceModelRef.current = null;
    setSourceRevision(value => value + 1);
    redraw();
    setSupportPaintMarks([]);
    setSupportPaintMode("off");
    if (toolpathRef.current) {
      view?.scene.remove(toolpathRef.current);
      toolpathRef.current.traverse((item) => {
        if (item instanceof THREE.LineSegments) {
          item.geometry.dispose();
          const material = item.material;
          if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
          else material.dispose();
        }
      });
      toolpathRef.current = null;
    }
    setPreviewSummary(null);
    setTab("prepare");
    setModel(null);
    setFileName("");
    setNotice("Model removed.");
  };

  const settingsKey = JSON.stringify([sourceRevision, scaleX,scaleY,scaleZ,rotationX,rotationY,rotationZ,autoOrient,layerHeight,nozzle,infill,wallLoops,topLayers,bottomLayers,infillPattern,infillDirection,outerSpeed,innerSpeed,infillSpeed,travelSpeed,supportMode,brimWidth,interlockingPerimeters,copies,placement.x,placement.y,copySpacing,supportStyle,supportThresholdAngle,supportSpacing,seamPosition,colorChanges,supportPaintMarks,material,customTemperature,customCooling,fanSpeed,customRetraction,retractLength,retractSpeed,nozzleTemp,bedTemp,nonplanarMode,nonplanarWave,waveAmplitude,waveWavelength,wavePattern,waveDirection,curvedMaxAngle,curvedTopLayers,curvedTopShells,curvedBottomShells,slantAngle,slantDirection,collisionCheck,conicalAngle]);
  useEffect(() => {
    if (exportUrl.current) { URL.revokeObjectURL(exportUrl.current); exportUrl.current = ""; }
    for (const url of comparisonUrlsRef.current) URL.revokeObjectURL(url);
    comparisonUrlsRef.current = [];
    setComparisonResults([]); setExportFile(null); setPreviewSummary(null); setTab("prepare");
    viewRemoveToolpath(); redraw();
  }, [settingsKey]);
  async function sendToPrinter() {
    if (!exportFile || remotePrinterMissing || (!pairedKey() && !remotePrinter) || sending) return;
    setSending(true);
    try {
      const blob = await (await fetch(exportFile.url)).blob();
      if (remotePrinter) {
        const result = await deviceLink.call(remotePrinter, "upload", { fileName: exportFile.name }, await blob.arrayBuffer());
        setNotice("Saved " + String(result.args.name || exportFile.name) + " on the printer. Select it on the touchscreen to print.");
        return;
      }
      const response = await fetch("/api/5m/upload", { method: "POST", redirect: "error",
        headers: { Authorization: "Bearer " + pairedKey(), "Content-Type": "application/octet-stream",
          "X-Model-Name": exportFile.name.replace(/[^a-zA-Z0-9_.-]/g, "_") }, body: blob });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not store the file.");
      setNotice("Saved " + data.name + " on the printer. Select it on the touchscreen to print.");
    } catch (err) { setNotice(err instanceof Error ? err.message : "Could not transfer this file."); }
    finally { setSending(false); }
  }
  const zoom = (factor: number) => {
    const view = sceneRef.current;
    if (!view) return;
    const target = view.controls.target;
    view.camera.position.sub(target).multiplyScalar(factor).add(target);
    view.controls.update(); redraw();
  };
  const platePoint = (view: NonNullable<typeof sceneRef.current>, clientX: number, clientY: number) => {
    const rect = view.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(pointer, view.camera);
    return { ray, point: ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3()) };
  };
  const scalePlateModel = (factor: number) => {
    const scaled = (value: number) => Math.max(10, Math.min(300, Math.round(value * factor)));
    setScaleX(scaled); setScaleY(scaled); setScaleZ(scaled); setScaleUniform(scaled);
  };
  const openSection = (value: typeof section) => {
    setSection(value);
    inspector.current?.scrollIntoView({ block: "nearest" });
  };
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand"><div className="brand-mark"><Layers3 strokeWidth={2.1} size={25} /></div><div>Adventurer <strong>5M</strong> <span>Suite</span></div></div>
          <nav className="page-nav" aria-label="Main navigation">
            <button aria-current={page === "workspace" && tab === "prepare" ? "page" : undefined} onClick={() => { setPage("workspace"); setTab("prepare"); }}>Prepare</button>
            <button aria-current={page === "workspace" && tab === "preview" ? "page" : undefined} disabled={!previewSummary} onClick={() => { setPage("workspace"); setTab("preview"); }}>Preview</button>
            <button aria-current={page === "devices" ? "page" : undefined} onClick={() => setPage("devices")}>Device</button>
          </nav>
          <div className="topbar-actions" hidden={page !== "workspace"}>
            <button disabled={busy} onClick={() => samplesDialog.current?.showModal()}><Library size={16} />Samples</button>
            <button disabled={busy || !!loadingSample} onClick={() => fileInput.current?.click()}><Plus size={16} />Import</button>
            <button className="topbar-slice" disabled={!slicingEnabled} onClick={() => void slice()}>{busy ? "Working…" : "Slice plate"}</button>
          </div>
          <div className={planarEngineReady ? "engine-status ready" : "engine-status"} title={engine}><span className="status-dot"/>{planarEngineReady ? "Engine ready" : "Engine status"}</div>
        </div>
      </header>
      <div hidden={page !== "devices"}>
        <DeviceProfiles link={deviceLink} status={printerStatus}>
          <PrinterControl link={deviceLink} remote={remotePrinter} remoteMissing={remotePrinterMissing} onStatus={setPrinterStatus} onPrinter={setPrinterPaired} onNative={setLocalPancake} onWorkspace={() => setPage("workspace")} />
        </DeviceProfiles>
      </div>
      <main className="workspace-page" hidden={page !== "workspace"}>
        <div className="workspace-heading">
          <div><h1>Slicing workspace</h1></div>
          <div className="heading-actions">
            <button className="secondary-btn" disabled={busy} onClick={() => samplesDialog.current?.showModal()}><Library size={16} />Samples</button>
            <button className="primary-btn" disabled={busy || !!loadingSample} onClick={() => fileInput.current?.click()}><Plus size={17}/>Import model</button>
          </div>
        </div>
        <div className="workspace">
        <div className="stage-column">
          <section className="stage-card" aria-label="Build plate">

          <div
            className={supportPaintMode === "off" ? "viewport" : "viewport support-paint-active"}
            ref={mount}
            onPointerDownCapture={(event) => {
              const view = sceneRef.current;
              if (plateTool !== "move" || supportPaintMode !== "off" || tab !== "prepare" || busy || !view?.model || event.target !== view.renderer.domElement) return;
              const { ray, point } = platePoint(view, event.clientX, event.clientY);
              if (!point || !ray.intersectObject(view.model, false).length) return;
              const geometry = (view.model as THREE.Mesh).geometry;
              geometry.computeBoundingBox();
              const size = geometry.boundingBox?.getSize(new THREE.Vector3());
              if (!size) return;
              const columns = Math.ceil(Math.sqrt(copies)), rows = Math.ceil(copies / columns);
              const width = columns * size.x + (columns - 1) * copySpacing;
              const depth = rows * size.y + (rows - 1) * copySpacing;
              if (width > 220 || depth > 220) { setNotice("The model and copies exceed the build plate."); return; }
              dragRef.current = { pointerId: event.pointerId, start: point, x: placement.x, y: placement.y, maxX: (220 - width) / 2, maxY: (220 - depth) / 2 };
              view.controls.enabled = false;
              event.currentTarget.setPointerCapture(event.pointerId);
              event.preventDefault(); event.stopPropagation();
            }}
            onPointerMove={(event) => {
              const drag = dragRef.current, view = sceneRef.current;
              if (!drag || drag.pointerId !== event.pointerId || !view?.model) return;
              const { point } = platePoint(view, event.clientX, event.clientY);
              if (!point) return;
              const x = THREE.MathUtils.clamp(drag.x + point.x - drag.start.x, -drag.maxX, drag.maxX);
              const y = THREE.MathUtils.clamp(drag.y - (point.z - drag.start.z), -drag.maxY, drag.maxY);
              view.model.position.set(x, 0, -y); redraw(); event.preventDefault();
            }}
            onPointerUp={(event) => {
              const drag = dragRef.current, view = sceneRef.current;
              if (!drag || drag.pointerId !== event.pointerId || !view?.model) return;
              dragRef.current = null;
              setPlacement({ x: Math.round(view.model.position.x * 100) / 100, y: Math.round(-view.model.position.z * 100) / 100 });
              view.controls.enabled = supportPaintMode === "off";
              if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
              event.preventDefault();
            }}
            onPointerCancel={(event) => {
              if (dragRef.current?.pointerId !== event.pointerId) return;
              dragRef.current = null;
              const view = sceneRef.current;
              if (view?.model) { view.model.position.set(placement.x, 0, -placement.y); view.controls.enabled = supportPaintMode === "off"; redraw(); }
            }}
            onPointerDown={(event) => {
              if (supportPaintMode === "off" || tab !== "prepare" || !model || event.target !== sceneRef.current?.renderer.domElement) return;
              const view = sceneRef.current;
              if (!view?.model) return;
              event.preventDefault();
              event.stopPropagation();
              const rect = view.renderer.domElement.getBoundingClientRect();
              const pointer = new THREE.Vector2(
                ((event.clientX - rect.left) / rect.width) * 2 - 1,
                -((event.clientY - rect.top) / rect.height) * 2 + 1
              );
              const raycaster = new THREE.Raycaster();
              raycaster.setFromCamera(pointer, view.camera);
              const hit = raycaster.intersectObject(view.model, false)[0];
              if (!hit) {
                setNotice("Tap directly on the model surface to place a support marker.");
                return;
              }
              const local = view.model.worldToLocal(hit.point.clone());
              const mark = {
                x: Math.round(local.x * 10) / 10,
                y: Math.round(local.y * 10) / 10,
                z: Math.round(local.z * 10) / 10,
                radius: supportBrushRadius,
                role: supportPaintMode
              };
              setSupportPaintMarks((current) => current.length >= 120 ? current : [...current, mark]);
              setNotice((supportPaintMode === "support-enforcer" ? "Support enforcer" : "Support blocker") + " placed at " + mark.x.toFixed(1) + ", " + mark.y.toFixed(1) + ", " + mark.z.toFixed(1) + " mm.");
            }}
            onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }}
            onDrop={(event) => {
              event.preventDefault();
              const file = event.dataTransfer.files?.[0];
              if (file && !loadingSample) void importFile(file);
            }}
          >
            <div className="viewport-meta"><span>Perspective</span></div>
            {tab === "prepare" && model && <div className="plate-tools" aria-label="Model tools">
              <button aria-pressed={plateTool === "orbit"} onClick={() => setPlateTool("orbit")} title="Orbit view"><MousePointer2 size={16} />Orbit</button>
              <button aria-pressed={plateTool === "move"} disabled={busy || supportPaintMode !== "off"} onClick={() => setPlateTool("move")} title="Drag model on plate"><Move3d size={16} />Move</button>
              <button disabled={busy} onClick={() => setRotationZ(value => (value + 90) % 360)} title="Rotate model 90 degrees"><RotateCcw size={16} />Rotate</button>
              <button disabled={busy} onClick={() => scalePlateModel(0.9)} title="Scale model down" aria-label="Scale model down">−</button>
              <button disabled={busy} onClick={() => scalePlateModel(1.1)} title="Scale model up" aria-label="Scale model up">+</button>
              <button disabled={busy} onClick={() => { setPlacement({ x: 0, y: 0 }); setNotice("Model centered on the build plate."); }} title="Center model"><Grid2X2 size={16} />Center</button>
            </div>}
            {webglAvailable && <div className="view-tools" aria-label="Camera controls">
              <button onClick={fitView} title="Fit model" aria-label="Fit model"><Maximize2 size={17}/></button>
              <button onClick={() => zoom(0.84)} title="Zoom in" aria-label="Zoom in"><ZoomIn size={17}/></button>
              <button onClick={() => zoom(1.18)} title="Zoom out" aria-label="Zoom out"><ZoomOut size={17}/></button>
            </div>}
            {(!webglAvailable || !model) && <div className="empty-state"><Box size={28}/><h2>{!webglAvailable ? "3D view unavailable" : "Empty build plate"}</h2><p>{!webglAvailable ? "Enable WebGL to orbit the model. Slicing and export are still available." : "Import an STL or OBJ, or choose a sample."}</p></div>}
            {tab === "preview" && previewSummary && (
              <div className="preview-overlay">
                <strong>G-code toolpath preview</strong>
                <span>{previewSummary.extrusionMoves.toLocaleString()} extrusion moves · {previewSummary.travelMoves.toLocaleString()} travel moves</span>
                <span>{previewSummary.zLevels.toLocaleString()} Z levels · {previewSummary.minZ.toFixed(2)}–{previewSummary.maxZ.toFixed(2)} mm</span>
                <div className="preview-legend">
                  <i style={{ background: "#f2a84b" }} /> Outer wall
                  <i style={{ background: "#e6cf82" }} /> Inner wall
                  <i style={{ background: "#8bd3c7" }} /> Top
                  <i style={{ background: "#9b9fe8" }} /> Infill
                  <i style={{ background: "#d889ba" }} /> Support
                  <i style={{ background: "#6b91bd" }} /> Travel
                </div>
                <label className="preview-layer-control" onPointerDown={(event) => event.stopPropagation()}>
                  <span>Show through layer <b>{previewLayer}</b> / {previewSummary.layerCount}</span>
                  <input type="range" min="1" max={Math.max(1, previewSummary.layerCount)} step="1" value={Math.min(previewLayer, Math.max(1, previewSummary.layerCount))} onChange={(event) => setPreviewLayer(Number(event.target.value))} />
                </label>
              </div>
            )}
            {tab === "prepare" && webglAvailable && <div className="viewport-hint"><MousePointer2 size={13}/>{plateTool === "move" ? "Drag the model to move it" : <><span className="mouse-copy">Drag to orbit · Scroll to zoom</span><span className="touch-copy">Drag to orbit · Pinch to zoom</span></>}</div>}
          </div>
          <div className="stage-footer"><span><span className="machine-dot"/> Flashforge Adventurer 5M</span><span>220 × 220 × 220 mm</span></div>
          </section>
          <section className="models-card">
            <div className="card-title"><div><Box size={16}/>Plate objects <span className="object-count">{model ? 1 : 0}</span></div><button className="text-button" disabled={busy || !!loadingSample} onClick={() => fileInput.current?.click()}><Plus size={15}/>{model ? "Replace" : "Add model"}</button></div>
            {model ? <div className="object-row"><div className="object-icon"><Box size={23} strokeWidth={1.55}/></div><div className="object-meta"><strong>{fileName}</strong><span>{model.size} <i>·</i> {Math.round(model.vertices/3).toLocaleString()} triangles</span><span>Position X {placement.x.toFixed(1)} · Y {placement.y.toFixed(1)} mm</span></div><button className="model-edit" onClick={() => openSection("model")} aria-label="Transform model"><Move3d size={16}/><span>Transform</span></button><button className="icon-btn" disabled={busy || !!loadingSample} onClick={removeModel} aria-label="Remove model"><Trash2 size={16}/></button></div> : <p className="no-model">No model loaded.</p>}
          </section>
          {comparisonResults.length > 0 && (
            <section className="comparison-results" aria-live="polite">
              <div className="comparison-heading"><strong>Slice comparison</strong><span>{comparisonResults.length}/2 runs</span></div>
              {comparisonResults.map((result) => (
                <div className="comparison-row" key={result.label}>
                  <div className="comparison-row-top">
                    <strong>{result.label}</strong>
                    <span className={result.state === "done" ? "comparison-ok" : "comparison-failed"}>{result.state === "done" ? "Complete" : "Unavailable"}</span>
                  </div>
                  {result.state === "done" && result.summary ? (
                    <div className="comparison-metrics">
                      {result.timeLabel && <span>Time: {result.timeLabel}</span>}
                      {result.filamentLabel && <span>Filament: {result.filamentLabel}</span>}
                      <span>{result.summary.extrusionMoves.toLocaleString()} extrusion moves</span>
                      <span>{result.summary.zLevels.toLocaleString()} Z levels</span>
                      <span>{result.sizeKb} KB G-code</span>
                      {result.postProcessReport && <span>{result.postProcessReport}</span>}
                    </div>
                  ) : result.state === "failed" ? <p>{result.error}</p> : null}
                  {result.state === "done" && result.gcode && (
                    <button className="comparison-view-btn" onClick={() => viewComparisonPreview(result)}>View this toolpath</button>
                  )}
                  {result.gcodeUrl && <a href={result.gcodeUrl} download={result.label.toLowerCase().includes("planar") ? "comparison-planar.gcode" : "comparison-selected.gcode"}>Download G-code</a>}
                </div>
              ))}
              {comparisonResults.length < 2 && <div className="comparison-pending">Next comparison run is queued…</div>}
            </section>
          )}

        </div>
        <aside className="right-panel" ref={inspector} aria-label="Print configuration">
          <div className="inspector-title"><span className="settings-icon"><SlidersHorizontal size={18}/></span><h2>Print setup</h2></div>
          <div className="profile-summary"><div className="machine-icon"><Printer size={24} strokeWidth={1.6} /></div><div><strong>Adventurer 5M</strong><span>0.4 mm nozzle · Single extruder</span></div></div>
          <div className="section-tabs" aria-label="Print setup sections">{(["process","model","filament"] as const).map(key => <button key={key} aria-pressed={section === key} onClick={() => setSection(key)}>{key === "process" ? "Process" : key === "model" ? "Model" : "Filament"}</button>)}</div>
          <fieldset className="setting-fields" disabled={busy || loadingSample !== null}>
          {section === "process" && <>
          <label className="field-label">Slicing mode
            <select aria-label="Slicing mode" value={nonplanarMode} onChange={(event) => {
              const mode = event.target.value;
              setNonplanarMode(mode);
              if (mode !== "off") { setSupportPaintMode("off"); setNonplanarWave("off"); }
              if ((localPancake || remoteHost?.native) && mode !== "off") setCopies(1);
              if (mode === "conical" || mode === "slant") { setSupportMode("off"); setCopies(1); }
              if (mode !== "off" && interlockingPerimeters) {
                setInterlockingPerimeters(false);
                setNotice("Brick Layers was turned off because the experimental post-processor currently supports flat planar slicing only.");
              }
              if (mode !== "off" && material !== "PLA" && material !== "PETG") setMaterial("PLA");
            }}>
              <option value="off">Planar · flat layers</option>
              <option value="auto" disabled={!pancakeReady}>Auto · choose suitable curved mode</option>

              <option value="nonplanar_top" disabled={!pancakeReady}>Curved tops</option>
              <option value="smooth_morph" disabled={!pancakeReady}>Smooth morph · domes and lids</option>
              <option value="slant">Slant · Pancake field</option>
              <option value="conformal_layers" disabled={!pancakeReady}>Conformal layers · experimental</option>
            </select>
          </label>
          {!pancakeReady && <p className="setting-note">Slant runs in your browser. <button className="text-button" onClick={() => setPage("devices")}>Pair a local PancakeSlicer engine</button> for curved tops and smooth morph.</p>}
          {nonplanarMode !== "off" && (
            <>
              {nonplanarMode === "conical" && <label className="range-field"><div><span>Cone angle</span><b>{conicalAngle}°</b></div><input type="range" min="1" max="5" step="1" value={conicalAngle} onChange={event => setConicalAngle(Number(event.target.value))}/></label>}
              {!nativeMode && <label className="field-label">Curved surface angle limit
                <div className="range-field"><div><span>Maximum slope the head may follow</span><b>{curvedMaxAngle}°</b></div>
                  <input type="range" min="5" max="45" step="1" value={curvedMaxAngle} onChange={(event) => setCurvedMaxAngle(Number(event.target.value))} />
                </div>
              </label>}
              {(nonplanarMode === "nonplanar_top" || nonplanarMode === "smooth_morph" || nonplanarMode === "conformal_layers") && (
                <>
                  <div className="range-field"><div><span>Curved top layers</span><b>{curvedTopLayers}</b></div>
                    <input type="range" min="1" max="8" step="1" value={curvedTopLayers} onChange={(event) => setCurvedTopLayers(Number(event.target.value))} />
                  </div>
                  <div className="range-field"><div><span>Curved top shells</span><b>{curvedTopShells}</b></div>
                    <input type="range" min="0" max="8" step="1" value={curvedTopShells} onChange={(event) => setCurvedTopShells(Number(event.target.value))} />
                  </div>
                  <div className="range-field"><div><span>Curved bottom shells</span><b>{curvedBottomShells}</b></div>
                    <input type="range" min="0" max="6" step="1" value={curvedBottomShells} onChange={(event) => setCurvedBottomShells(Number(event.target.value))} />
                  </div>
                </>
              )}
              {nonplanarMode === "slant" && (
                <>
                  <div className="range-field"><div><span>Slant angle</span><b>{slantAngle}°</b></div>
                    <input type="range" min="1" max="45" step="1" value={slantAngle} onChange={(event) => setSlantAngle(Number(event.target.value))} />
                  </div>
                  <label className="field-label">Slant direction
                    <select value={slantDirection} onChange={(event) => setSlantDirection(Number(event.target.value))}>
                      <option value={-1}>Auto · choose best direction</option>
                      <option value={0}>0° · +X</option><option value={45}>45°</option><option value={90}>90° · +Y</option><option value={135}>135°</option><option value={180}>180° · −X</option><option value={225}>225°</option><option value={270}>270° · −Y</option><option value={315}>315°</option>
                    </select>
                  </label>
                </>
              )}
              {!nativeMode && <label className="field-label">Non-planar wave overlay
                <select value={nonplanarWave} onChange={(event) => setNonplanarWave(event.target.value)}>
                  <option value="off">Off</option><option value="top">Top shells</option><option value="whole">Whole object</option><option value="infill">Sparse infill</option>
                </select>
              </label>}
              {!nativeMode && nonplanarWave !== "off" && (
                <>
                  <label className="field-label">Wave shape
                    <select value={wavePattern} onChange={(event) => setWavePattern(event.target.value)}>
                      <option value="waves">Directional waves</option><option value="ripple">Ripple</option><option value="crosshatch">Crosshatch</option>
                    </select>
                  </label>
                  <div className="range-field"><div><span>Wave amplitude</span><b>{waveAmplitude.toFixed(1)} mm</b></div>
                    <input type="range" min="0.1" max="2" step="0.1" value={waveAmplitude} onChange={(event) => setWaveAmplitude(Number(event.target.value))} />
                  </div>
                  <div className="range-field"><div><span>Wave wavelength</span><b>{waveWavelength} mm</b></div>
                    <input type="range" min="5" max="100" step="1" value={waveWavelength} onChange={(event) => setWaveWavelength(Number(event.target.value))} />
                  </div>
                  {wavePattern === "waves" && (
                    <div className="range-field"><div><span>Wave direction</span><b>{waveDirection}°</b></div>
                      <input type="range" min="0" max="360" step="5" value={waveDirection} onChange={(event) => setWaveDirection(Number(event.target.value))} />
                    </div>
                  )}
                </>
              )}
              <label className="field-label">Head-clearance policy
                <select value={collisionCheck} onChange={(event) => setCollisionCheck(event.target.value)}>
                  <option value="block">{nativeMode ? "Block experimental export" : "Block export on detected collisions"}</option>
                  <option value="warn">Allow experimental output · review only</option>
                </select>
              </label>
            </>
          )}
          {nativeMode && <p className="setting-note">This field uses three-axis motion. Head clearance has not been calibrated on a physical 5M. Export is for toolpath review.</p>}
          <div className="paired-fields">          <label className="field-label">Material
            <select value={material} onChange={(event) => { const next = event.target.value; setMaterial(next); setNozzleTemp(next === "PETG" ? 255 : 220); setBedTemp(next === "PETG" ? 85 : 60); }}>
              <option>PLA</option><option>PETG</option>
            </select>
          </label>
          <label className="field-label">Quality
            <select value={quality} onChange={(event) => {
              const value = event.target.value;
              setQuality(value);
              setLayerHeight(value === "Draft" ? 0.28 : value === "Fine" ? 0.12 : 0.20);
            }}>
              <option>Draft</option><option>Standard</option><option>Fine</option>
            </select>
          </label>
          </div>
          <div className="range-field"><div><span>Layer height</span><b>{layerHeight.toFixed(2)} mm</b></div>
            <input type="range" min="0.08" max="0.28" step="0.01" value={Math.min(layerHeight, 0.28)} onChange={(event) => setLayerHeight(Number(event.target.value))} />
          </div>
          <div className="range-field"><div><span>Infill density</span><b>{infill}%</b></div>
            <input type="range" min="0" max="100" step="1" value={infill} onChange={(event) => setInfill(Number(event.target.value))} />
          </div>
          <details className="control-group"><summary><Layers3 size={16}/>Walls &amp; infill<ChevronDown size={15}/></summary><div>
          <div className="range-field"><div><span>Wall loops</span><b>{wallLoops}</b></div>
            <input type="range" min="1" max="6" step="1" value={wallLoops} onChange={(event) => setWallLoops(Number(event.target.value))} />
          </div>
          <div className="range-field"><div><span>Top solid layers</span><b>{topLayers}</b></div>
            <input type="range" min="0" max="10" step="1" value={topLayers} onChange={(event) => setTopLayers(Number(event.target.value))} />
          </div>
          <div className="range-field"><div><span>Bottom solid layers</span><b>{bottomLayers}</b></div>
            <input type="range" min="0" max="10" step="1" value={bottomLayers} onChange={(event) => setBottomLayers(Number(event.target.value))} />
          </div>
          <label className="field-label">Infill pattern
            <select value={infillPattern} onChange={(event) => setInfillPattern(event.target.value)}>
              <optgroup label="Lines and grids">
                <option value="rectilinear">Rectilinear</option><option value="alignedrectilinear">Aligned rectilinear</option>
                <option value="line">Line</option><option value="grid">Grid</option><option value="triangles">Triangles</option><option value="tri-hexagon">Tri-hexagon</option>
                <option value="zigzag">Zig zag</option><option value="crosszag">Cross zag</option><option value="lockedzag">Locked zag</option>
              </optgroup>
              <optgroup label="Three-dimensional">
                <option value="gyroid">Gyroid</option><option value="cubic">Cubic</option><option value="adaptivecubic">Adaptive cubic</option>
                <option value="quartercubic">Quarter cubic</option><option value="supportcubic">Support cubic</option>
                <option value="honeycomb">Honeycomb</option><option value="3dhoneycomb">3D honeycomb</option>
                <option value="lateral-honeycomb">Lateral honeycomb</option><option value="lateral-lattice">Lateral lattice</option>
                <option value="crosshatch">Cross hatch</option><option value="tpmsd">TPMS-D</option><option value="tpmsfk">TPMS-FK</option>
              </optgroup>
              <optgroup label="Other patterns">
                <option value="lightning">Lightning</option><option value="concentric">Concentric</option><option value="hilbertcurve">Hilbert curve</option>
                <option value="archimedeanchords">Archimedean chords</option><option value="octagramspiral">Octagram spiral</option>
              </optgroup>
            </select>
          </label>
          <div className="range-field"><div><span>Infill direction</span><b>{infillDirection}°</b></div>
            <input aria-label="Infill direction" type="range" min="0" max="180" step="1" value={infillDirection} onChange={(event) => setInfillDirection(Number(event.target.value))} />
          </div>
          <label className="brick-toggle">
            <input type="checkbox" checked={interlockingPerimeters} disabled={nonplanarMode !== "off"} onChange={(event) => setInterlockingPerimeters(event.target.checked)} />
            <span><strong>Interlocking Perimeters (Brick Layers)</strong><small>{nonplanarMode === "off" ? "Staggers the inner wall stack half a layer above the outer wall." : "Available with flat planar slicing only."}</small></span>
          </label>
          {interlockingPerimeters && (
            <div className="experimental-note brick-note"><TriangleAlert size={15} /><span>Experimental G-code post-processing. Bottom and top layers stay normal; extra Z clearance is added to travel moves on affected layers. Inspect the exported file before printing.</span></div>
          )}
</div></details>
          <details className="control-group"><summary><SlidersHorizontal size={16}/>Speed<ChevronDown size={15}/></summary><div>
            <div className="range-field"><div><span>Outer wall</span><b>{outerSpeed} mm/s</b></div><input aria-label="Outer wall speed" type="range" min="20" max="300" step="10" value={outerSpeed} onChange={event => setOuterSpeed(Number(event.target.value))} /></div>
            <div className="range-field"><div><span>Inner wall</span><b>{innerSpeed} mm/s</b></div><input aria-label="Inner wall speed" type="range" min="20" max="400" step="10" value={innerSpeed} onChange={event => setInnerSpeed(Number(event.target.value))} /></div>
            <div className="range-field"><div><span>Sparse infill</span><b>{infillSpeed} mm/s</b></div><input aria-label="Sparse infill speed" type="range" min="20" max="400" step="10" value={infillSpeed} onChange={event => setInfillSpeed(Number(event.target.value))} /></div>
            <div className="range-field"><div><span>Travel</span><b>{travelSpeed} mm/s</b></div><input aria-label="Travel speed" type="range" min="20" max="500" step="10" value={travelSpeed} onChange={event => setTravelSpeed(Number(event.target.value))} /></div>
          </div></details>
          <details className="control-group"><summary><SlidersHorizontal size={16}/>Supports &amp; adhesion<ChevronDown size={15}/></summary><div>
          <label className="field-label">Support material
            <select disabled={nativeMode} value={supportMode} onChange={(event) => setSupportMode(event.target.value)}>
              <option value="off">Off</option><option value="buildplate">Touching build plate</option><option value="everywhere">Everywhere</option>
            </select>
          </label>
          <label className="field-label">Support style
            <select value={supportStyle} onChange={(event) => setSupportStyle(event.target.value)}>
              <option value="normal(auto)">Normal · automatic</option><option value="tree(auto)">Tree · automatic</option>
            </select>
          </label>
          <div className="range-field"><div><span>Overhang threshold</span><b>{supportThresholdAngle}°</b></div>
            <input type="range" min="15" max="60" step="1" value={supportThresholdAngle} onChange={(event) => setSupportThresholdAngle(Number(event.target.value))} />
          </div>
          <div className="range-field"><div><span>Support spacing</span><b>{supportSpacing.toFixed(1)} mm</b></div>
            <input type="range" min="1.5" max="5" step="0.1" value={supportSpacing} onChange={(event) => setSupportSpacing(Number(event.target.value))} />
          </div>
          <label className="field-label">Paint supports on model
            <select value={supportPaintMode} disabled={nonplanarMode !== "off"} onChange={(event) => setSupportPaintMode(event.target.value as typeof supportPaintMode)}>
              <option value="off">Off · orbit model</option>
              <option value="support-enforcer">Paint support enforcers · green</option>
              <option value="support-blocker">Paint support blockers · red</option>
            </select>
          </label>
          {supportPaintMode !== "off" && (
            <div className="support-paint-panel">
              <div className="range-field"><div><span>Brush radius</span><b>{supportBrushRadius.toFixed(1)} mm</b></div>
                <input type="range" min="2" max="12" step="0.5" value={supportBrushRadius} onChange={(event) => setSupportBrushRadius(Number(event.target.value))} />
              </div>
              <p className="transform-note">Tap the model surface to add a modifier. Orbit controls are paused while painting. Green forces manual support; red blocks automatically generated support. Up to 120 paint points.</p>
              <div className="support-paint-actions">
                <span>{supportPaintMarks.length} paint points</span>
                <button onClick={() => setSupportPaintMarks([])} disabled={!supportPaintMarks.length}>Clear all</button>
              </div>
              {supportPaintMarks.length > 0 && (
                <div className="color-change-list">
                  {supportPaintMarks.map((mark, index) => (
                    <div className="color-change-row" key={index}>
                      <span><b style={{ color: mark.role === "support-enforcer" ? "#42d69b" : "#f16f6f" }}>{mark.role === "support-enforcer" ? "ENFORCE" : "BLOCK"}</b> · {mark.x.toFixed(1)}, {mark.y.toFixed(1)}, {mark.z.toFixed(1)} mm</span>
                      <button onClick={() => setSupportPaintMarks((current) => current.filter((_, i) => i !== index))} aria-label={"Remove painted support point " + (index + 1)}><Trash2 size={13} /></button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="range-field"><div><span>Brim width</span><b>{brimWidth.toFixed(1)} mm</b></div>
            <input type="range" min="0" max="10" step="0.5" value={brimWidth} onChange={(event) => setBrimWidth(Number(event.target.value))} />
          </div>
          <label className="field-label">Seam placement
            <select value={seamPosition} onChange={(event) => setSeamPosition(event.target.value)}>
              <option value="aligned">Aligned</option><option value="nearest">Nearest</option><option value="back">Back</option><option value="random">Random</option>
            </select>
          </label>
</div></details>
          </>}
          {section === "model" && <>
          {model && (
            <section className="transform-panel">
              <div className="transform-heading"><strong>Scale model</strong><span>{uniformScale ? scaleUniform + "%" : "Independent axes"}</span></div>
              <label className="field-label transform-check"><input type="checkbox" checked={uniformScale} onChange={(event) => { const locked = event.target.checked; setUniformScale(locked); if (locked) { setScaleUniform(scaleX); setScaleY(scaleX); setScaleZ(scaleX); } }} /> Keep proportions locked</label>
              {uniformScale ? (
                <div className="range-field"><div><span>Uniform scale</span><b>{scaleUniform}%</b></div>
                  <input type="range" min="10" max="300" step="1" value={scaleUniform} onChange={(event) => {
                    const value = Number(event.target.value);
                    setScaleUniform(value); setScaleX(value); setScaleY(value); setScaleZ(value);
                  }} />
                </div>
              ) : (
                <>
                  {([["X", scaleX, setScaleX], ["Y", scaleY, setScaleY], ["Z", scaleZ, setScaleZ]] as const).map(([axis, value, setter]) => (
                    <div className="range-field" key={axis}><div><span>{axis} scale</span><b>{value}%</b></div>
                      <input type="range" min="10" max="300" step="1" value={value} onChange={(event) => setter(Number(event.target.value))} />
                    </div>
                  ))}
                </>
              )}
              <div className="transform-heading"><strong>Rotate model</strong><button className="subtle-btn" onClick={() => { setRotationX(0); setRotationY(0); setRotationZ(0); setAutoOrient(false); }}>Reset</button></div>
              {([["X", rotationX, setRotationX], ["Y", rotationY, setRotationY], ["Z", rotationZ, setRotationZ]] as const).map(([axis, value, setter]) => (
                <div className="rotation-row" key={axis}>
                  <span>{axis}</span>
                  <button onClick={() => setter((value - 90 + 360) % 360)} aria-label={"Rotate " + axis + " minus 90 degrees"}>−90°</button>
                  <b>{value}°</b>
                  <button onClick={() => setter((value + 90) % 360)} aria-label={"Rotate " + axis + " plus 90 degrees"}>+90°</button>
                </div>
              ))}
              <button className={autoOrient ? "auto-orient-btn active" : "auto-orient-btn"} onClick={() => {
                setAutoOrient((current) => !current);
                setNotice(autoOrient ? "Automatic orientation disabled." : "Auto orient will score mesh-face orientations for support area, bed contact, height, and build-plate fit.");
              }}>
                <Sparkles size={14} /> {autoOrient ? "Auto orient enabled" : "Auto orient · minimize height"}
              </button>
              <button className="transform-reset-btn" onClick={() => {
                setScaleUniform(100); setScaleX(100); setScaleY(100); setScaleZ(100);
                setRotationX(0); setRotationY(0); setRotationZ(0); setAutoOrient(false);
                setNotice("All model transforms reset.");
              }}>Reset all transforms</button>
              <div className="transform-heading"><strong>Exact rotation</strong><span>degrees</span></div>
              <div className="exact-rotation-grid">
                {([["X", rotationX, setRotationX], ["Y", rotationY, setRotationY], ["Z", rotationZ, setRotationZ]] as const).map(([axis, value, setter]) => (
                  <label key={axis}>{axis}<input type="number" min="-180" max="360" step="1" value={value} onChange={(event) => setter(Number(event.target.value) || 0)} /></label>
                ))}
              </div>
              <p className="transform-note">Transforms are baked into the STL. Auto-orient estimates overhang/support area, bed contact, height, and fit on the 220 × 220 mm build plate.</p>
            </section>
          )}
{!model && <p className="setting-note">Import a model to scale or rotate it.</p>}          <div className="range-field"><div><span>Copies · auto-arranged</span><b>{copies}</b></div>
            <input disabled={nativeMode || useLocalEngine || (needsPancake && !!remoteHost?.native)} type="range" min="1" max="9" step="1" value={copies} onChange={(event) => setCopies(Number(event.target.value))} />
          </div>
          <div className="range-field"><div><span>Copy spacing</span><b>{copySpacing} mm</b></div>
            <input type="range" min="2" max="20" step="1" value={copySpacing} onChange={(event) => setCopySpacing(Number(event.target.value))} />
          </div>
          <p className="transform-note">Copies are arranged in a centred grid and checked against the 220 × 220 mm build plate before slicing.</p>
</>}
          {section === "filament" && <>
          <div className="group-heading"><Thermometer size={17}/><h3>Print temperature</h3></div>
          <label className="brick-toggle"><input type="checkbox" checked={customTemperature} onChange={event => setCustomTemperature(event.target.checked)} /><span>Set custom temperatures</span></label>
          {customTemperature && <>
            <div className="range-field"><div><span>Nozzle</span><b>{nozzleTemp} °C</b></div><input aria-label="Print nozzle temperature" type="range" min="150" max="265" step="1" value={nozzleTemp} onChange={event => setNozzleTemp(Number(event.target.value))} /></div>
            <div className="range-field"><div><span>Bed</span><b>{bedTemp} °C</b></div><input aria-label="Print bed temperature" type="range" min="0" max="100" step="1" value={bedTemp} onChange={event => setBedTemp(Number(event.target.value))} /></div>
          </>}

          <label className="field-label">Material
            <select value={material} onChange={(event) => { const next = event.target.value; setMaterial(next); setNozzleTemp(next === "PETG" ? 255 : 220); setBedTemp(next === "PETG" ? 85 : 60); }}>
              <option>PLA</option><option>PETG</option>
            </select>
          </label>
<div className="group-heading"><SlidersHorizontal size={17}/><h3>Cooling and retraction</h3></div>
          <label className="brick-toggle"><input type="checkbox" checked={customCooling} onChange={event => setCustomCooling(event.target.checked)} /><span>Set custom part-cooling speed</span></label>
          {customCooling && <div className="range-field"><div><span>Part-cooling fan</span><b>{fanSpeed}%</b></div><input aria-label="Part-cooling fan speed" type="range" min="0" max="100" step="1" value={fanSpeed} onChange={event => setFanSpeed(Number(event.target.value))} /><small className="setting-note">First-layer and overhang settings can change the fan speed.</small></div>}
          <label className="brick-toggle"><input type="checkbox" checked={customRetraction} onChange={event => setCustomRetraction(event.target.checked)} /><span>Set custom retraction</span></label>
          {customRetraction && <>
            <div className="range-field"><div><span>Retraction distance</span><b>{retractLength.toFixed(1)} mm</b></div><input aria-label="Retraction distance" type="range" min="0" max="3" step="0.1" value={retractLength} onChange={event => setRetractLength(Number(event.target.value))} /></div>
            <div className="range-field"><div><span>Retraction speed</span><b>{retractSpeed} mm/s</b></div><input aria-label="Retraction speed" type="range" min="10" max="100" step="1" value={retractSpeed} onChange={event => setRetractSpeed(Number(event.target.value))} /></div>
          </>}
          <div className="group-heading"><Palette size={17}/><h3>Spool changes</h3></div><p className="setting-note">Schedule a pause before a layer. Swap the spool at the printer, then resume with the new filament.</p>

          <fieldset className="swap-fields">
          <div className="color-change-editor">
            <label>Pause at layer
              <input type="number" min="2" max="10000" value={newColorLayer} onChange={(event) => setNewColorLayer(Number(event.target.value))} />
            </label>
            <label>Next color
              <input type="text" maxLength={32} value={newColorName} onChange={(event) => setNewColorName(event.target.value)} />
            </label>
            <button className="color-add-btn" onClick={() => {
              if (!Number.isInteger(newColorLayer) || newColorLayer < 2 || newColorLayer > 10000) { setNotice("Choose a whole layer between 2 and 10,000."); return; }
              if (colorChanges.some((item) => item.layer === newColorLayer)) {
                setNotice("There is already a filament change at that layer.");
                return;
              }
              setColorChanges((current) => [...current, { layer: newColorLayer, color: newColorName.trim() || "New color" }].sort((a, b) => a.layer - b.layer));
              setNotice("Filament change added for layer " + newColorLayer + ".");
            }}><Plus size={14} /> Add change</button>
          </div>
          {colorChanges.length > 0 && (
            <div className="color-change-list">
              {colorChanges.map((change) => (
                <div className="color-change-row" key={change.layer}>
                  <span><b>Layer {change.layer}</b> · {change.color}</span>
                  <button onClick={() => setColorChanges((current) => current.filter((item) => item.layer !== change.layer))} aria-label={"Remove layer " + change.layer + " color change"}><Trash2 size={13} /></button>
                </div>
              ))}
            </div>
          )}
          {colorChanges.length > 0 && <button className="compare-btn" onClick={() => {
            const rows = ["Layer,Next color,Pause command", ...colorChanges.map((item) => [item.layer, '"' + item.color.replace(/"/g, '""') + '"', "M25"].join(","))];
            const url = URL.createObjectURL(new Blob([rows.join("\n") + "\n"], { type: "text/csv;charset=utf-8" }));
            const link = document.createElement("a"); link.href = url; link.download = "adventurer-5m-color-change-plan.csv"; link.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1500);
          }}>Download color-change schedule (.csv)</button>}
</fieldset></>}
          </fieldset>
          <div className="slice-actions">
            {busy && <progress value={sliceProgress} max="100" aria-label="Slice progress"/>}
            <button className="slice-btn" onClick={() => void slice()} disabled={!slicingEnabled}>{busy ? <LoaderCircle size={17} className="spin"/> : <Layers3 size={17}/>} {busy ? "Working…" : "Slice plate"}</button>
            {exportFile && <a className="download-btn" download={exportFile.name} href={exportFile.url}><Download size={16}/>Download G-code <small>{Math.ceil(exportFile.size/1024).toLocaleString()} KB</small></a>}
            {exportFile && !remotePrinterMissing && (printerPaired || remotePrinter) && !reviewRequired && collisionCheck !== "warn" && <button className="secondary-btn" disabled={sending || busy} onClick={() => void sendToPrinter()}><Upload size={16}/>{sending ? "Transferring…" : "Save file to printer"}</button>}
            {nonplanarMode !== "off" && <button className="compare-btn" disabled={!slicingEnabled} onClick={comparePlanarAndSelected}>Compare with planar</button>}
            {(!modeReady || reviewRequired) && <p className="setting-note">{!modeReady ? engine : "Select review-only export under head clearance to slice this field."}</p>}
          </div>
        </aside>
        </div>
        {notice && <div className="feedback" role="status"><Cpu size={16}/><span>{notice}</span><button onClick={() => setNotice("")} aria-label="Dismiss message"><X size={14}/></button></div>}
        <footer className="page-footer"><span><Cpu size={14}/> {useLocalEngine ? "Local PancakeSlicer engine" : "Browser-local processing"}</span><a href={import.meta.env.BASE_URL+"wasm/orca/NOTICE.md"} target="_blank" rel="noreferrer">Engine notices</a></footer>
      </main>
      <dialog ref={samplesDialog} className="sample-dialog" onClick={event => { if (event.target === event.currentTarget) samplesDialog.current?.close(); }}>
        <div className="dialog-body"><div className="dialog-title"><div><Library size={19}/><h2>Sample library</h2></div><button className="icon-btn" aria-label="Close sample library" onClick={() => samplesDialog.current?.close()}><X size={18}/></button></div>
                  <div className="sample-grid">
                    {SAMPLE_MODELS.map((sample) => (
                      <div className="sample-card" key={sample.id}>
                        <button className="sample-card-main" onClick={() => void loadSample(sample)} disabled={busy || loadingSample !== null}>
                          <img src={import.meta.env.BASE_URL + "samples/" + sample.preview} alt="" />
                          <span className="sample-card-copy"><strong>{sample.name}</strong><small>{loadingSample === sample.id ? "Loading…" : sample.description}</small></span>
                        </button>
                        {sample.slopes.length > 0 && (
                          <label className="sample-slope">Slope
                            <select value={sampleSlopes[sample.id] ?? sample.slopes[0]} onChange={(event) => setSampleSlopes((current) => ({ ...current, [sample.id]: Number(event.target.value) }))}>
                              {sample.slopes.map((slope) => <option key={slope} value={slope}>{slope}°</option>)}
                            </select>
                          </label>
                        )}
                      </div>
                    ))}
                  </div>
                <button className="demo-sample" disabled={busy || !!loadingSample} onClick={() => { useModel(makeFlutedVase(), "Fluted vase.stl"); setNotice(""); }}><Box size={17}/> Load fluted vase</button></div>
      </dialog>
      <input ref={fileInput} type="file" accept=".stl,.obj,model/stl,model/obj" aria-label="Choose an STL or OBJ model" hidden onChange={(event) => {
        const file = event.target.files?.[0];
        if (file && !loadingSample) void importFile(file);
        event.currentTarget.value = "";
      }} />
    </div>
  );
}
