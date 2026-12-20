import { useEffect, useRef, useState } from "react";
import {
  Box, ChevronDown, CircleHelp, CloudUpload, FileCode2, FolderOpen, Grid2X2,
  Layers3, LoaderCircle, Maximize2, MousePointer2, RotateCcw, Settings2,
  ShieldCheck, SlidersHorizontal, Sparkles, TriangleAlert, Upload, ZoomIn, ZoomOut, X, Palette, Plus, Trash2
} from "lucide-react";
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
type CompareRun = { label: string; fileName: string; settings: SliceSettings };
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
  supportMode: string;
  brimWidth: number;
  interlockingPerimeters: boolean;
  copies: number;
  copySpacing: number;
  supportStyle: string;
  supportThresholdAngle: number;
  supportSpacing: number;
  seamPosition: string;
  colorChanges: Array<{ layer: number; color: string }>;
  supportPaint: Array<{ x: number; y: number; z: number; radius: number; role: "support-enforcer" | "support-blocker" }>;
  material: string;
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
  slantAngle: number;
  slantDirection: number;
  collisionCheck: string;
};

export default function App() {
  const mount = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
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
  const [notice, setNotice] = useState("Import an STL or OBJ to begin.");
  const [tab, setTab] = useState<"prepare" | "preview">("prepare");
  const [layerHeight, setLayerHeight] = useState(0.20);
  const [nozzle, setNozzle] = useState(0.4);
  const [infill, setInfill] = useState(15);
  const [wallLoops, setWallLoops] = useState(2);
  const [topLayers, setTopLayers] = useState(4);
  const [bottomLayers, setBottomLayers] = useState(4);
  const [infillPattern, setInfillPattern] = useState("gyroid");
  const [supportMode, setSupportMode] = useState("off");
  const [brimWidth, setBrimWidth] = useState(0);
  const [interlockingPerimeters, setInterlockingPerimeters] = useState(false);
  const [copies, setCopies] = useState(1);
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
  const [panelOpen, setPanelOpen] = useState(false);
  const [sampleSlopes, setSampleSlopes] = useState<Record<string, number>>({});
  const [loadingSample, setLoadingSample] = useState<string | null>(null);
  const [comparisonResults, setComparisonResults] = useState<ComparisonResult[]>([]);
  const compareActiveRef = useRef(false);
  const compareAdvanceRef = useRef(false);
  const compareQueueRef = useRef<CompareRun[]>([]);
  const activeCompareRef = useRef<CompareRun | null>(null);
  const comparisonUrlsRef = useRef<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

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
        const link = document.createElement("a");
        link.href = url;
        link.download = message.fileName || "pancakeslicer-output.gcode";
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 2500);
        const kb = Math.max(1, Math.round(blob.size / 1024));
        setNotice("Real G-code exported (" + kb + " KB). " + (message.postProcessReport ? message.postProcessReport + " " : "") + "Review it in a G-code viewer before printing.");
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
    };
  }, []);

  useEffect(() => {
    if (!mount.current) return;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#15191f");
    const camera = new THREE.PerspectiveCamera(
      42,
      mount.current.clientWidth / mount.current.clientHeight,
      0.1,
      2000
    );
    camera.position.set(115, 95, 125);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    const renderPixelRatio = () => Math.min(
      window.devicePixelRatio || 1,
      window.innerWidth >= 768 ? 1.75 : 1.5
    );
    renderer.setPixelRatio(renderPixelRatio());
    renderer.setSize(mount.current.clientWidth, mount.current.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    mount.current.appendChild(renderer.domElement);
    scene.add(new THREE.HemisphereLight(0xdde8ff, 0x343b48, 2.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.3);
    key.position.set(80, 120, 60);
    key.castShadow = true;
    scene.add(key);
    scene.add(new THREE.GridHelper(220, 44, "#424b58", "#292f38"));
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(220, 220),
      new THREE.ShadowMaterial({ opacity: 0.18 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.08;
    floor.receiveShadow = true;
    scene.add(floor);
    const axes = new THREE.AxesHelper(35);
    axes.position.set(-110, 0.1, -110);
    scene.add(axes);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.target.set(0, 18, 0);
    sceneRef.current = { scene, camera, renderer, controls };
    let frame = 0;
    const animate = () => {
      frame = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();
    const resize = () => {
      if (!mount.current) return;
      camera.aspect = mount.current.clientWidth / mount.current.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(renderPixelRatio());
      renderer.setSize(mount.current.clientWidth, mount.current.clientHeight);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(mount.current);
    return () => {
      cancelAnimationFrame(frame);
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
    view.camera.position.copy(center).add(new THREE.Vector3(max * 1.5, max * 1.15, max * 1.5));
    view.camera.near = Math.max(0.01, max / 1000);
    view.camera.far = max * 100;
    view.camera.updateProjectionMatrix();
    view.controls.update();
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
    fitView();
  }, [tab, previewSummary, previewLayer]);

  const viewModel = () => Boolean(sceneRef.current);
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
    if (!view) return;
    try {
      const transformed = transformObjectToStl(source, {
        scaleX: scaleX / 100, scaleY: scaleY / 100, scaleZ: scaleZ / 100,
        rotationX, rotationY, rotationZ, autoOrient
      });
      const geometry = new STLLoader().parse(transformed.buffer.slice(0));
      geometry.computeVertexNormals();
      const preview = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({ color: "#b8c4d4", metalness: 0.22, roughness: 0.42 })
      );
      preview.rotation.x = -Math.PI / 2;
      preview.castShadow = true;
      preview.receiveShadow = true;
      preview.userData.isImported = true;
      if (view.model) {
        view.scene.remove(view.model);
        disposeModel(view.model);
      }
      view.scene.add(preview);
      view.model = preview;
      const baseName = fileName || "model";
      modelFileRef.current = new File(
        [transformed.buffer],
        baseName.replace(/\\.[^.]+$/, "") + "-transformed.stl",
        { type: "model/stl" }
      );
      setModel({
        name: baseName,
        size: [transformed.size.x, transformed.size.y, transformed.size.z].map((value) => value.toFixed(1)).join(" × ") + " mm",
        vertices: geometry.getAttribute("position")?.count ?? 0
      });
      fitView();
    } catch (error) {
      setNotice("Could not apply model transforms: " + (error instanceof Error ? error.message : "unknown error"));
    }
  };

  useEffect(() => {
    if (!sourceModelRef.current || busy) return;
    rebuildTransformedModel(sourceModelRef.current);
    // Transform controls intentionally regenerate both the viewport mesh and the STL sent to the slicer.
  }, [scaleX, scaleY, scaleZ, rotationX, rotationY, rotationZ, autoOrient, busy]);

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
    return () => {
      target.remove(group);
      group.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.forEach((entry) => entry.dispose());
        }
      });
    };
  }, [supportPaintMarks, model]);

  const importFile = async (file: File) => {
    setBusy(true);
    setNotice("Loading model…");
    try {
      let object: THREE.Object3D;
      const extension = file.name.split(".").pop()?.toLowerCase();
      if (extension === "stl") {
        const geometry = new STLLoader().parse(await file.arrayBuffer());
        geometry.computeVertexNormals();
        object = new THREE.Mesh(
          geometry,
          new THREE.MeshStandardMaterial({ color: "#b8c4d4", metalness: 0.22, roughness: 0.42 })
        );
      } else if (extension === "obj") {
        object = new OBJLoader().parse(await file.text());
        object.traverse((item) => {
          if (item instanceof THREE.Mesh) {
            item.material = new THREE.MeshStandardMaterial({ color: "#b8c4d4", metalness: 0.18, roughness: 0.48 });
          }
        });
      } else {
        setNotice("This build imports STL and OBJ files. Native 3MF project import is not connected yet.");
        return;
      }
      sourceModelRef.current = object;
      setSupportPaintMarks([]);
      setSupportPaintMode("off");
      setScaleUniform(100); setScaleX(100); setScaleY(100); setScaleZ(100);
      setRotationX(0); setRotationY(0); setRotationZ(0); setAutoOrient(false);
      modelFileRef.current = file;
      setModelFileName(file.name);
      if (toolpathRef.current) {
        viewRemoveToolpath();
      }
      setPreviewSummary(null);
      setPreviewLayer(1);
      setColorChanges([]);
      setTab("prepare");
      const transformed = transformObjectToStl(object, {
        scaleX: 1, scaleY: 1, scaleZ: 1,
        rotationX: 0, rotationY: 0, rotationZ: 0, autoOrient: false
      });
      const geometry = new STLLoader().parse(transformed.buffer.slice(0));
      geometry.computeVertexNormals();
      const preview = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({ color: "#b8c4d4", metalness: 0.22, roughness: 0.42 })
      );
      preview.rotation.x = -Math.PI / 2;
      preview.castShadow = true; preview.receiveShadow = true;
      preview.userData.isImported = true;
      if (viewModel()) {
        const view = sceneRef.current!;
        if (view.model) { view.scene.remove(view.model); disposeModel(view.model); }
        view.scene.add(preview); view.model = preview;
      }
      modelFileRef.current = new File([transformed.buffer], file.name.replace(/\\.[^.]+$/, "") + "-transformed.stl", { type: "model/stl" });
      setModel({
        name: file.name,
        size: [transformed.size.x, transformed.size.y, transformed.size.z].map((value) => value.toFixed(1)).join(" × ") + " mm",
        vertices: geometry.getAttribute("position")?.count ?? 0
      });
      setNotice("Model loaded. Transform controls update both the preview and sliced STL.");
      setPanelOpen(false);
      fitView();
    } catch (error) {
      setNotice("Could not read this model: " + (error instanceof Error ? error.message : "unknown error"));
    } finally {
      setBusy(false);
    }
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

  const setModelFileName = (name: string) => setFileName(name);

  const slice = async () => {
    const file = modelFileRef.current;
    const worker = workerRef.current;
    if (!file || !worker || busy) return;
    const needsPancakeEngine = nonplanarMode !== "off" && nonplanarMode !== "slant";
    if (needsPancakeEngine ? !nonplanarEngineReady : !planarEngineReady) {
      setNotice(needsPancakeEngine
        ? "The Pancake non-planar WebAssembly engine has not passed its build and curved-toolpath tests yet."
        : "The standard OrcaSlicer browser engine is not available in this deployment.");
      return;
    }
    if (nonplanarMode === "slant" && collisionCheck !== "warn") {
      setNotice("Native Slant is blocked by default until its full printhead collision verifier is ported. Choose the explicit Warn/experimental-output policy to create a review-only toolpath.");
      return;
    }
    setBusy(true);
    setSliceProgress(0);
    setNotice("Preparing the browser slicing engine…");
    try {
      const buffer = await file.arrayBuffer();
      const settings: SliceSettings = {
        layerHeight, nozzle, infill, wallLoops, topLayers, bottomLayers, infillPattern, supportMode, brimWidth, interlockingPerimeters,
          copies, copySpacing, supportStyle, supportThresholdAngle, supportSpacing, supportPaint: supportPaintMarks, seamPosition, colorChanges, material, nonplanarMode,
        nonplanarWave, waveAmplitude, waveWavelength, wavePattern, waveDirection,
        curvedMaxAngle, curvedTopLayers, curvedTopShells, curvedBottomShells,
        slantAngle, slantDirection, collisionCheck
      };
      worker.postMessage({
        type: "slice",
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
      worker.postMessage({
        type: "slice",
        model: buffer,
        extension: file.name.split(".").pop()?.toLowerCase() || "stl",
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
    if (!planarEngineReady || (nonplanarMode !== "slant" && !nonplanarEngineReady)) {
      setNotice("The required slicing engine is not available for this comparison.");
      return;
    }
    if (nonplanarMode === "slant" && collisionCheck !== "warn") {
      setNotice("Native Slant comparison is blocked by default until its full printhead collision verifier is ported. Choose the explicit Warn/experimental-output policy first.");
      return;
    }
    for (const url of comparisonUrlsRef.current) URL.revokeObjectURL(url);
    comparisonUrlsRef.current = [];
    setComparisonResults([]);
    const selectedSettings: SliceSettings = {
      layerHeight, nozzle, infill, wallLoops, topLayers, bottomLayers, infillPattern, supportMode, brimWidth, interlockingPerimeters,
          copies, copySpacing, supportStyle, supportThresholdAngle, supportSpacing, supportPaint: supportPaintMarks, seamPosition, colorChanges, material, nonplanarMode,
      nonplanarWave, waveAmplitude, waveWavelength, wavePattern, waveDirection,
      curvedMaxAngle, curvedTopLayers, curvedTopShells, curvedBottomShells,
      slantAngle, slantDirection, collisionCheck
    };
    const planarSettings: SliceSettings = { ...selectedSettings, nonplanarMode: "off", nonplanarWave: "off" };
    const stem = file.name.replace(/\.[^.]+$/, "");
    compareQueueRef.current = [
      { label: "Planar baseline", fileName: stem + "-planar.gcode", settings: planarSettings },
      { label: "Selected · " + nonplanarMode.replace(/_/g, " "), fileName: stem + "-nonplanar.gcode", settings: selectedSettings }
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
    sourceModelRef.current = null;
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

  return (
    <div className={panelOpen ? "app-shell panel-open" : "app-shell"}>
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark"><Layers3 size={19} /></div>
          <div><strong>PANCAKE<span>SLICER</span></strong><small>WEB EXPERIMENT</small></div>
        </div>
        <div className="top-center"><span className="status-dot" />{engine}<span className="version">WASM</span></div>
        <div className="top-actions">
          <button
            className="mobile-panel-toggle"
            onClick={() => setPanelOpen((open) => !open)}
            aria-label={panelOpen ? "Close controls" : "Open controls"}
            aria-expanded={panelOpen}
            aria-controls="settings-panel"
          >
            {panelOpen ? <X size={16} /> : <SlidersHorizontal size={16} />}
            <span>{panelOpen ? "Close" : "Controls"}</span>
          </button>
          <button className="icon-btn header-help" title="Help" aria-label="Help"><CircleHelp size={17} /></button>
          <button className="profile" aria-label="PancakeSlicer profile">PS</button>
        </div>
      </header>
      <div className="workspace">
        <aside className="left-rail">
          <button className="rail-btn active" title="Prepare"><Box /></button>
          <button className="rail-btn" title="Preview"><Grid2X2 /></button>
          <div className="rail-spacer" />
          <button className="rail-btn" title="Settings"><Settings2 /></button>
        </aside>
        <main className="viewport-column">
          <div className="view-toolbar">
            <div className="view-tabs">
              <button className={tab === "prepare" ? "selected" : ""} onClick={() => setTab("prepare")}>Prepare</button>
              <button className={tab === "preview" ? "selected" : ""} onClick={() => setTab("preview")}>Preview</button>
            </div>
            <div className="view-tools">
              <button onClick={fitView} title="Fit model"><Maximize2 size={16} /></button>
              <button title="Zoom in" onClick={() => {
                const view = sceneRef.current;
                if (view) { view.camera.position.multiplyScalar(0.85); view.controls.update(); }
              }}><ZoomIn size={16} /></button>
              <button title="Zoom out" onClick={() => {
                const view = sceneRef.current;
                if (view) { view.camera.position.multiplyScalar(1.15); view.controls.update(); }
              }}><ZoomOut size={16} /></button>
              <button title="Reset view" onClick={fitView}><RotateCcw size={16} /></button>
            </div>
          </div>
          <div
            className={supportPaintMode === "off" ? "viewport" : "viewport support-paint-active"}
            ref={mount}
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
              if (file) void importFile(file);
            }}
          >
            <div className="viewport-hint"><MousePointer2 size={13} /> Drag to orbit <span>·</span> Scroll to zoom</div>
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
            {!model && (
              <div className="empty-state">
                <div className="empty-cube"><Box size={38} /></div>
                <h2>Your build plate is empty</h2>
                <p>Import a 3D model to inspect and slice it in the browser.</p>
                <button className="primary-btn" onClick={() => fileInput.current?.click()}>
                  <Upload size={16} /> Import 3D model
                </button>
                <div className="sample-library">
                  <div className="sample-library-heading"><strong>Try a built-in model</strong><span>ORIGINAL PANCAKESLICER SAMPLES</span></div>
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
                </div>
                <span>STL and OBJ supported · sample models are converted to STL in your browser</span>
              </div>
            )}
          </div>
          <div className="bottom-status">
            <span><span className="status-dot" /> Viewport ready</span><span>Perspective</span><span>mm</span><span>WebGL</span>
          </div>
        </main>
        {panelOpen && <button className="panel-backdrop" onClick={() => setPanelOpen(false)} aria-label="Close controls panel" />}
        <aside className="right-panel" id="settings-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">PROJECT</span><h2>Prepare</h2></div>
            <button className="icon-btn mobile-panel-close" onClick={() => setPanelOpen(false)} aria-label="Close controls"><X size={17} /></button>
            <button className="icon-btn desktop-folder-button" aria-label="Project files"><FolderOpen size={17} /></button>
          </div>
          <button className="drop-zone" onClick={() => fileInput.current?.click()}>
            <CloudUpload size={22} /><strong>Import a model</strong><span>Drop an STL or OBJ here, or browse</span>
          </button>
          <div className="section-title"><span>MODEL</span><button className="subtle-btn"><ChevronDown size={14} /></button></div>
          {model ? (
            <div className="model-card">
              <div className="model-icon"><FileCode2 size={18} /></div>
              <div className="model-meta"><strong>{fileName}</strong><span>{model.size}</span><span>{model.vertices.toLocaleString()} vertices</span></div>
              <button className="icon-btn" onClick={removeModel} title="Remove model">×</button>
            </div>
          ) : <div className="no-model">No model imported</div>}
          <div className="section-title settings-title"><span>MODEL TRANSFORM</span><span className="mode-tag">PREPARE</span></div>
          {model && (
            <section className="transform-panel">
              <div className="transform-heading"><strong>Scale model</strong><span>{scaleUniform ? scaleUniform + "%" : "Independent axes"}</span></div>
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
                  <label key={axis}>{axis}<input type="number" min="-180" max="180" step="1" value={value} onChange={(event) => setter(Number(event.target.value) || 0)} /></label>
                ))}
              </div>
              <p className="transform-note">Transforms are baked into the STL. Auto-orient estimates overhang/support area, bed contact, height, and fit on the 220 × 220 mm build plate.</p>
            </section>
          )}
          <div className="section-title settings-title"><span>PLATE SETUP</span><span className="mode-tag">AD5M</span></div>
          <div className="range-field"><div><span>Copies · auto-arranged</span><b>{copies}</b></div>
            <input type="range" min="1" max="9" step="1" value={copies} onChange={(event) => setCopies(Number(event.target.value))} />
          </div>
          <div className="range-field"><div><span>Copy spacing</span><b>{copySpacing} mm</b></div>
            <input type="range" min="2" max="20" step="1" value={copySpacing} onChange={(event) => setCopySpacing(Number(event.target.value))} />
          </div>
          <p className="transform-note">Copies are arranged in a centred grid and checked against the 220 × 220 mm build plate before slicing.</p>
          <div className="section-title settings-title"><span>PRINT SETTINGS</span><button className="subtle-btn"><SlidersHorizontal size={14} /></button></div>
          <label className="field-label">Printer profile
            <select value="ad5m" disabled>
              <option value="ad5m">Flashforge Adventurer 5M · 0.4 mm nozzle</option>
            </select>
          </label>
          <div className="profile-warning">
            <TriangleAlert size={15} />
            <span>Both planar and non-planar slicing use the bundled Adventurer 5M 0.4 mm machine and PLA/PETG presets. The non-planar print-head envelope is uncalibrated, so its collision check is an estimate rather than proof of physical clearance.</span>
          </div>
          <label className="field-label">Material
            <select value={material} onChange={(event) => setMaterial(event.target.value)}>
              <option>PLA</option><option>PETG</option><option disabled>ABS · profile not included</option><option disabled>TPU · profile not included</option>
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
          <div className="range-field"><div><span>Layer height</span><b>{layerHeight.toFixed(2)} mm</b></div>
            <input type="range" min="0.08" max="0.28" step="0.01" value={Math.min(layerHeight, 0.28)} onChange={(event) => setLayerHeight(Number(event.target.value))} />
          </div>
          <div className="range-field"><div><span>Nozzle diameter</span><b>0.4 mm · AD5M profile</b></div>
            <input type="range" min="0.4" max="0.4" step="0.1" value={0.4} disabled />
          </div>
          <div className="range-field"><div><span>Infill density</span><b>{infill}%</b></div>
            <input type="range" min="0" max="100" step="1" value={infill} onChange={(event) => setInfill(Number(event.target.value))} />
          </div>
          <div className="section-title settings-title"><span>STRENGTH & SUPPORTS</span></div>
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
              <option value="gyroid">Gyroid</option><option value="grid">Grid</option><option value="honeycomb">Honeycomb</option><option value="rectilinear">Rectilinear</option>
            </select>
          </label>
          <label className="field-label">Support material
            <select value={supportMode} onChange={(event) => setSupportMode(event.target.value)}>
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
          <div className="section-title settings-title"><span>ADVANCED WALLS</span><span className="mode-tag">EXPERIMENTAL</span></div>
          <label className="brick-toggle">
            <input type="checkbox" checked={interlockingPerimeters} disabled={nonplanarMode !== "off"} onChange={(event) => setInterlockingPerimeters(event.target.checked)} />
            <span><strong>Interlocking Perimeters (Brick Layers)</strong><small>{nonplanarMode === "off" ? "Offsets alternating inner walls by half a layer height." : "Available with flat planar slicing only."}</small></span>
          </label>
          {interlockingPerimeters && (
            <div className="experimental-note brick-note"><TriangleAlert size={15} /><span>Experimental G-code post-processing. Bottom and top layers stay normal; extra Z clearance is added to travel moves on affected layers. Inspect the exported file before printing.</span></div>
          )}
          <div className="section-title settings-title"><span>ADVENTURER 5M MULTI-COLOR</span><Palette size={15} /></div>
          <div className="experimental-note">
            <Palette size={15} />
            <span>The 5M is single-extruder. Each selected layer adds an M25 pause to the same G-code job. Change filament from the printer screen, then resume. Separate runnable “resume” files are intentionally not generated because a new job can reset or home the machine.</span>
          </div>
          <div className="color-change-editor">
            <label>Pause at layer
              <input type="number" min="2" max="10000" value={newColorLayer} onChange={(event) => setNewColorLayer(Math.max(2, Number(event.target.value) || 2))} />
            </label>
            <label>Next color
              <input type="text" maxLength={32} value={newColorName} onChange={(event) => setNewColorName(event.target.value)} />
            </label>
            <button className="color-add-btn" onClick={() => {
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
          <div className="section-title settings-title"><span>NON-PLANAR SLICING</span><span className="mode-tag">PANCAKE</span></div>
          <label className="field-label">Slicing mode
            <select value={nonplanarMode} onChange={(event) => {
              const mode = event.target.value;
              setNonplanarMode(mode);
              if (mode !== "off" && interlockingPerimeters) {
                setInterlockingPerimeters(false);
                setNotice("Brick Layers was turned off because the experimental post-processor currently supports flat planar slicing only.");
              }
              if (mode !== "off" && colorChanges.length) {
                setColorChanges([]);
                setNotice("Layer-based manual color changes were cleared because the AD5M color-pause workflow requires planar slicing.");
              }
              if (mode !== "off" && material !== "PLA" && material !== "PETG") setMaterial("PLA");
            }}>
              <option value="off">Flat layers · standard</option>
              <option value="auto" disabled={!nonplanarEngineReady}>Auto · choose suitable curved mode</option>
              <option value="multiplanar" disabled>Multiplanar · requires rotary axes (not available on AD5M)</option>
              <option value="nonplanar_top" disabled={!nonplanarEngineReady}>Curved tops</option>
              <option value="smooth_morph" disabled={!nonplanarEngineReady}>Smooth morph · domes and lids</option>
              <option value="slant">Slant · native browser port (experimental)</option>
              <option value="conformal_layers" disabled={!nonplanarEngineReady}>Conformal layers · experimental</option>
            </select>
          </label>
          {nonplanarMode !== "off" && (
            <>
              <label className="field-label">Curved surface angle limit
                <div className="range-field"><div><span>Maximum slope the head may follow</span><b>{curvedMaxAngle}°</b></div>
                  <input type="range" min="5" max="45" step="1" value={curvedMaxAngle} onChange={(event) => setCurvedMaxAngle(Number(event.target.value))} />
                </div>
              </label>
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
              <label className="field-label">Non-planar wave overlay
                <select value={nonplanarWave} onChange={(event) => setNonplanarWave(event.target.value)}>
                  <option value="off">Off</option><option value="top">Top shells</option><option value="whole">Whole object</option><option value="infill">Sparse infill</option>
                </select>
              </label>
              {nonplanarWave !== "off" && (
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
                  <option value="block">{nonplanarMode === "slant" ? "Block output · collision verifier not ported" : "Block export on detected collisions"}</option>
                  <option value="warn">Allow experimental output · review only</option>
                </select>
              </label>
            </>
          )}
          <div className={nonplanarMode === "off" ? "nonplanar-warning" : "nonplanar-warning nonplanar-warning-active"}>
            <TriangleAlert size={16} />
            <div>
              <strong>{nonplanarMode === "off" ? "Planar slicing selected" : "Experimental non-planar slicing selected"}</strong>
              <span>{nonplanarMode === "off"
                ? "Flat layers use the standard browser engine. Pancake modes route the job to the separate non-planar WebAssembly engine."
                : nonplanarMode === "slant"
                  ? "Uses a browser-native translation of Pancake's C++ SlantField: the STL is warped into field coordinates, sliced by the existing Orca engine, then G-code Z is inversely mapped. The AD5M head snapshot is UNCALIBRATED and the full Pancake collision-repair verifier is not ported. Output stays blocked unless you explicitly choose Warn; then it is for code review and preview only, not printing."
                  : "Uses Pancake's non-planar WebAssembly engine with the AD5M profile and an upstream head envelope marked UNCALIBRATED. " + (collisionCheck === "block" ? "Export is blocked when the estimate detects a collision. " : "Collision warnings do not stop export. ") + "Neither setting proves physical clearance; verify the real head geometry and inspect G-code before any print."}</span>
            </div>
          </div>
          {tab === "preview" && previewSummary && (
            <div className="preview-summary">
              <strong>Toolpath data</strong>
              <span>{previewSummary.extrusionMoves.toLocaleString()} extrusion · {previewSummary.travelMoves.toLocaleString()} travel</span>
              <span>{previewSummary.zLevels.toLocaleString()} distinct Z levels · {previewSummary.segmentCount.toLocaleString()} total moves</span>
            </div>
          )}

          {busy && (
            <div className="slice-progress">
              <div><span>SLICING</span><b>{sliceProgress}%</b></div>
              <div className="progress-track"><span style={{ width: sliceProgress + "%" }} /></div>
            </div>
          )}
          <button className="slice-btn" onClick={() => void slice()} disabled={!model || busy || ((nonplanarMode === "off" || nonplanarMode === "slant") ? !planarEngineReady : !nonplanarEngineReady)}>
            {busy ? <LoaderCircle size={16} className="spin" /> : <Layers3 size={17} />}
            {busy ? "Slicing…" : "Slice plate"}<span>›</span>
          </button>
          {tab === "preview" && previewSummary && nonplanarMode !== "off" && (
            <button className="compare-btn" onClick={comparePlanarAndSelected} disabled={!model || busy || !planarEngineReady || (nonplanarMode !== "slant" && !nonplanarEngineReady)}>
              <Sparkles size={15} /> Compare planar vs selected mode
            </button>
          )}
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
          <div className="panel-foot"><ShieldCheck size={13} /> Model data is processed in this browser · <a href={import.meta.env.BASE_URL + "wasm/orca/NOTICE.md"} target="_blank" rel="noreferrer">engine notices</a></div>
        </aside>
      </div>
      <div className="toast">
        <span className="toast-icon">{notice.toLowerCase().includes("could not") || notice.toLowerCase().includes("error") ? <TriangleAlert size={15} /> : busy ? <LoaderCircle size={15} className="spin" /> : <ShieldCheck size={15} />}</span>
        {notice}
      </div>
      <input ref={fileInput} type="file" accept=".stl,.obj,model/stl,model/obj" aria-label="Choose an STL or OBJ model" hidden onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void importFile(file);
        event.currentTarget.value = "";
      }} />
    </div>
  );
}
