import { useEffect, useRef, useState } from "react";
import { Box, ChevronDown, CircleHelp, CloudUpload, FileCode2, FolderOpen, Grid2X2, Layers3, LoaderCircle, Maximize2, MousePointer2, RotateCcw, Settings2, ShieldCheck, SlidersHorizontal, Sparkles, TriangleAlert, Upload, ZoomIn, ZoomOut } from "lucide-react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";

type ModelInfo = { name: string; size: string; vertices: number };
export default function App() {
  const mount = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<{scene:THREE.Scene;camera:THREE.PerspectiveCamera;renderer:THREE.WebGLRenderer;controls:OrbitControls;model?:THREE.Object3D}|null>(null);
  const [model,setModel] = useState<ModelInfo|null>(null);
  const [fileName,setFileName] = useState("");
  const [engine,setEngine] = useState("Checking browser worker…");
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("Import an STL or OBJ to begin.");
  const [tab,setTab] = useState<"prepare"|"preview">("prepare");
  const [layerHeight,setLayerHeight] = useState(0.20);
  const [nozzle,setNozzle] = useState(0.4);
  const [infill,setInfill] = useState(15);
  const [material,setMaterial] = useState("PLA");
  const [quality,setQuality] = useState("Standard");
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const worker = new Worker(new URL("./slicer.worker.ts", import.meta.url), {type:"module"});
    worker.onmessage = e => setEngine(e.data.ready ? "Engine ready" : "Engine not yet ported");
    worker.postMessage({type:"status"});
    return () => worker.terminate();
  }, []);

  useEffect(() => {
    if (!mount.current) return;
    const scene = new THREE.Scene(); scene.background = new THREE.Color("#15191f");
    const camera = new THREE.PerspectiveCamera(42, mount.current.clientWidth/mount.current.clientHeight, 0.1, 2000);
    camera.position.set(115,95,125);
    const renderer = new THREE.WebGLRenderer({antialias:true,alpha:false});
    renderer.setPixelRatio(Math.min(window.devicePixelRatio,2));
    renderer.setSize(mount.current.clientWidth,mount.current.clientHeight);
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    mount.current.appendChild(renderer.domElement);
    scene.add(new THREE.HemisphereLight(0xdde8ff,0x343b48,2.1));
    const key = new THREE.DirectionalLight(0xffffff,2.3); key.position.set(80,120,60); key.castShadow=true; scene.add(key);
    const grid = new THREE.GridHelper(220,44,"#424b58","#292f38"); scene.add(grid);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(220,220),new THREE.ShadowMaterial({opacity:.18})); floor.rotation.x=-Math.PI/2; floor.position.y=-.08; floor.receiveShadow=true; scene.add(floor);
    const axes = new THREE.AxesHelper(35); axes.position.set(-110,.1,-110); scene.add(axes);
    const controls = new OrbitControls(camera,renderer.domElement); controls.enableDamping=true; controls.dampingFactor=.07; controls.target.set(0,18,0);
    sceneRef.current={scene,camera,renderer,controls};
    let frame=0; const animate=()=>{frame=requestAnimationFrame(animate);controls.update();renderer.render(scene,camera)}; animate();
    const resize=()=>{if(!mount.current)return;camera.aspect=mount.current.clientWidth/mount.current.clientHeight;camera.updateProjectionMatrix();renderer.setSize(mount.current.clientWidth,mount.current.clientHeight)};
    const observer=new ResizeObserver(resize); observer.observe(mount.current);
    return ()=>{cancelAnimationFrame(frame);observer.disconnect();controls.dispose();renderer.dispose();renderer.domElement.remove();scene.traverse(o=>{if(o instanceof THREE.Mesh){o.geometry.dispose();const m=o.material;if(Array.isArray(m))m.forEach(x=>x.dispose());else m.dispose()}})};
  }, []);

  const fitView=()=>{const s=sceneRef.current;if(!s)return;const box=new THREE.Box3();s.scene.traverse(o=>{if(o.userData.isImported)box.expandByObject(o)});if(box.isEmpty())return;const size=box.getSize(new THREE.Vector3());const center=box.getCenter(new THREE.Vector3());s.controls.target.copy(center);const max=Math.max(size.x,size.y,size.z);s.camera.position.copy(center).add(new THREE.Vector3(max*1.5,max*1.15,max*1.5));s.camera.near=Math.max(.01,max/1000);s.camera.far=max*100;s.camera.updateProjectionMatrix();s.controls.update()};
  const importFile=async(file:File)=>{
    const s=sceneRef.current;if(!s)return;setBusy(true);setNotice("Loading model…");
    try{
      let object:THREE.Object3D;const ext=file.name.split(".").pop()?.toLowerCase();
      if(ext==="stl"){const geometry=new STLLoader().parse(await file.arrayBuffer());geometry.computeVertexNormals();const mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color:"#b8c4d4",metalness:.22,roughness:.42}));mesh.castShadow=true;mesh.receiveShadow=true;object=mesh}
      else if(ext==="obj"){object=new OBJLoader().parse(await file.text());object.traverse(o=>{if(o instanceof THREE.Mesh){o.material=new THREE.MeshStandardMaterial({color:"#b8c4d4",metalness:.18,roughness:.48});o.castShadow=true;o.receiveShadow=true}})}
      else {setNotice("This prototype currently imports STL and OBJ. 3MF and STEP support are planned.");return}
      object.userData.isImported=true;
      if(s.model){s.scene.remove(s.model);s.model.traverse(o=>{if(o instanceof THREE.Mesh){o.geometry.dispose();if(Array.isArray(o.material))o.material.forEach(m=>m.dispose());else o.material.dispose()}})}
      const bounds=new THREE.Box3().setFromObject(object);const center=bounds.getCenter(new THREE.Vector3());object.position.sub(center);const centered=new THREE.Box3().setFromObject(object);object.position.y-=centered.min.y;
      s.scene.add(object);s.model=object;
      const b=new THREE.Box3().setFromObject(object);const size=b.getSize(new THREE.Vector3());let vertices=0;object.traverse(o=>{if(o instanceof THREE.Mesh)vertices+=o.geometry.getAttribute("position")?.count??0});
      setModel({name:file.name,size:[size.x,size.y,size.z].map(v=>v.toFixed(1)).join(" × ")+" mm",vertices});setFileName(file.name);setNotice("Model loaded. Rotate with left-drag, pan with right-drag, zoom with scroll.");fitView();
    }catch(e){setNotice("Could not read this model: "+(e instanceof Error?e.message:"unknown error"))}finally{setBusy(false)}
  };
  const slice=()=>{setNotice("Slicing is not available yet: the native PancakeSlicer engine has not been ported to WebAssembly. This prototype will not create fake G-code.");};
  return <div className="app-shell">
    <header className="topbar"><div className="brand"><div className="brand-mark"><Layers3 size={19}/></div><div><strong>PANCAKE<span>SLICER</span></strong><small>WEB EXPERIMENT</small></div></div><div className="top-center"><span className="status-dot"/>{engine}<span className="version">EARLY BUILD</span></div><div className="top-actions"><button className="icon-btn" title="Help"><CircleHelp size={17}/></button><button className="profile">PS</button></div></header>
    <div className="workspace">
      <aside className="left-rail"><button className="rail-btn active" title="Prepare"><Box/></button><button className="rail-btn" title="Preview"><Grid2X2/></button><div className="rail-spacer"/><button className="rail-btn" title="Settings"><Settings2/></button></aside>
      <main className="viewport-column"><div className="view-toolbar"><div className="view-tabs"><button className={tab==="prepare"?"selected":""} onClick={()=>setTab("prepare")}>Prepare</button><button className={tab==="preview"?"selected":""} onClick={()=>setTab("preview")}>Preview</button></div><div className="view-tools"><button onClick={fitView} title="Fit model"><Maximize2 size={16}/></button><button title="Zoom in" onClick={()=>{const s=sceneRef.current;if(s){s.camera.position.multiplyScalar(.85);s.controls.update()}}}><ZoomIn size={16}/></button><button title="Zoom out" onClick={()=>{const s=sceneRef.current;if(s){s.camera.position.multiplyScalar(1.15);s.controls.update()}}}><ZoomOut size={16}/></button><button title="Reset view" onClick={fitView}><RotateCcw size={16}/></button></div></div>
      <div className="viewport" ref={mount} onDragOver={e=>{e.preventDefault();e.dataTransfer.dropEffect="copy"}} onDrop={e=>{e.preventDefault();const f=e.dataTransfer.files?.[0];if(f)void importFile(f)}}><div className="viewport-hint"><MousePointer2 size={13}/> Drag to orbit <span>·</span> Scroll to zoom</div>{!model&&<div className="empty-state"><div className="empty-cube"><Box size={38}/></div><h2>Your build plate is empty</h2><p>Import a 3D model to inspect it in the browser.</p><button className="primary-btn" onClick={()=>fileInput.current?.click()}><Upload size={16}/> Import 3D model</button><span>STL and OBJ supported in this prototype</span></div>}</div>
      <div className="bottom-status"><span><span className="status-dot"/> Viewport ready</span><span>Perspective</span><span>mm</span><span>WebGL</span></div></main>
      <aside className="right-panel"><div className="panel-heading"><div><span className="eyebrow">PROJECT</span><h2>Prepare</h2></div><button className="icon-btn"><FolderOpen size={17}/></button></div>
      <button className="drop-zone" onClick={()=>fileInput.current?.click()}><CloudUpload size={22}/><strong>Import a model</strong><span>Drop an STL or OBJ here, or browse</span></button>
      <div className="section-title"><span>MODEL</span><button className="subtle-btn"><ChevronDown size={14}/></button></div>
      {model?<div className="model-card"><div className="model-icon"><FileCode2 size={18}/></div><div className="model-meta"><strong>{fileName}</strong><span>{model.size}</span><span>{model.vertices.toLocaleString()} vertices</span></div><button className="icon-btn" onClick={()=>{setModel(null);setFileName("");setNotice("Model removed.")}} title="Remove model">×</button></div>:<div className="no-model">No model imported</div>}
      <div className="section-title settings-title"><span>PRINT SETTINGS</span><button className="subtle-btn"><SlidersHorizontal size={14}/></button></div>
      <label className="field-label">Printer profile<select defaultValue="generic"><option value="generic">Generic FDM · 0.4 mm nozzle</option></select></label>
      <label className="field-label">Material<select value={material} onChange={e=>setMaterial(e.target.value)}><option>PLA</option><option>PETG</option><option>ABS</option><option>TPU</option></select></label>
      <label className="field-label">Quality<select value={quality} onChange={e=>setQuality(e.target.value)}><option>Draft</option><option>Standard</option><option>Fine</option><option>Experimental</option></select></label>
      <div className="range-field"><div><span>Layer height</span><b>{layerHeight.toFixed(2)} mm</b></div><input type="range" min=".08" max=".32" step=".01" value={layerHeight} onChange={e=>setLayerHeight(Number(e.target.value))}/></div>
      <div className="range-field"><div><span>Nozzle diameter</span><b>{nozzle.toFixed(1)} mm</b></div><input type="range" min=".2" max="1.0" step=".1" value={nozzle} onChange={e=>setNozzle(Number(e.target.value))}/></div>
      <div className="range-field"><div><span>Infill density</span><b>{infill}%</b></div><input type="range" min="0" max="100" step="1" value={infill} onChange={e=>setInfill(Number(e.target.value))}/></div>
      <div className="experimental-note"><Sparkles size={15}/><span>Experimental slicing options will appear as the WASM engine is integrated.</span></div>
      <button className="slice-btn" onClick={slice} disabled={!model}><Layers3 size={17}/> Slice plate <span>›</span></button>
      <div className="panel-foot"><ShieldCheck size={13}/> Files stay in this browser session</div>
      </aside>
    </div>
    <div className="toast"><span className="toast-icon">{notice.startsWith("Slicing")||notice.startsWith("This prototype")?<TriangleAlert size={15}/>:busy?<LoaderCircle size={15} className="spin"/>:<ShieldCheck size={15}/>}</span>{notice}</div>
    <input ref={fileInput} type="file" accept=".stl,.obj" hidden onChange={e=>{const f=e.target.files?.[0];if(f)void importFile(f);e.currentTarget.value=""}}/>
  </div>;
}
