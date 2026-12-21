import { constants } from 'node:fs';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { RequestError } from './printer.mjs';

const run = promisify(execFile);
const maxModelBytes = 32 * 1024 * 1024;
let occupied = false;

function enginePaths() {
  const binary = process.env.PANCAKE_BIN || '/Applications/PancakeSlicer.app/Contents/Resources/engine/nonplanar_slice_tool';
  const resources = process.env.PANCAKE_RESOURCES || path.join(path.dirname(binary), 'resources');
  return { binary, catalog: path.join(resources, 'catalog') };
}

export async function nativeAvailable() {
  const { binary, catalog } = enginePaths();
  try {
    await Promise.all([access(binary, constants.X_OK), access(path.join(catalog, 'prints.jsonl'))]);
    return true;
  } catch { return false; }
}

function oneOf(value, choices) {
  if (!choices.includes(value)) throw new RequestError(400, 'Unsupported native slicing setting.');
  return value;
}

function between(value, low, high) {
  if (!Number.isFinite(value) || value < low || value > high) throw new RequestError(400, 'A slicing setting is outside the profile limits.');
  return String(value);
}

function nativeOptions(s, snapshot) {
  const mode = oneOf(s.nonplanarMode, ['off', 'auto', 'nonplanar_top', 'smooth_morph', 'conformal_layers', 'slant']);
  const height = between(s.layerHeight, .08, .28);
  const brim = between(s.brimWidth, 0, 10);
  const support = oneOf(s.supportMode, ['off', 'buildplate', 'everywhere']);
  const options = {
    layer_height: height, initial_layer_print_height: height,
    wall_loops: between(s.wallLoops, 1, 6), top_shell_layers: between(s.topLayers, 0, 10),
    bottom_shell_layers: between(s.bottomLayers, 0, 10), sparse_infill_density: between(s.infill, 0, 100) + '%',
    sparse_infill_pattern: oneOf(s.infillPattern, ['rectilinear', 'alignedrectilinear', 'zigzag', 'crosszag', 'lockedzag', 'line', 'grid', 'triangles', 'tri-hexagon', 'cubic', 'adaptivecubic', 'quartercubic', 'supportcubic', 'lightning', 'honeycomb', '3dhoneycomb', 'lateral-honeycomb', 'lateral-lattice', 'crosshatch', 'tpmsd', 'tpmsfk', 'gyroid', 'concentric', 'hilbertcurve', 'archimedeanchords', 'octagramspiral']),
    infill_direction: between(s.infillDirection ?? 45, 0, 180),
    outer_wall_speed: between(s.outerSpeed ?? 200, 20, 300), inner_wall_speed: between(s.innerSpeed ?? 300, 20, 400),
    sparse_infill_speed: between(s.infillSpeed ?? 270, 20, 400), travel_speed: between(s.travelSpeed ?? 500, 20, 500),
    enable_support: support === 'off' ? '0' : '1' , support_on_build_plate_only: support === 'buildplate' ? '1' : '0',
    support_type: oneOf(s.supportStyle, ['normal(auto)', 'tree(auto)']),
    support_threshold_angle: between(s.supportThresholdAngle, 15, 60), support_base_pattern_spacing: between(s.supportSpacing, 1.5, 5),
    seam_position: oneOf(s.seamPosition, ['nearest','aligned','back','random']),
    brim_type: s.brimWidth > 0 ? 'outer_only' : 'no_brim', brim_width: brim,
    nonplanar_mode: mode, nonplanar_head: 'flashforge-ad5m', nonplanar_head_snapshot: snapshot,
    nonplanar_collision_check: oneOf(s.collisionCheck, ['block','warn']),
    nonplanar_top_shells: between(s.curvedTopShells,0,8), nonplanar_bottom_shells: between(s.curvedBottomShells,0,6),
    nonplanar_curved_top_layers: between(s.curvedTopLayers,1,8), nonplanar_curved_max_angle: between(s.curvedMaxAngle,5,45),
    nonplanar_slant_angle: between(s.slantAngle,1,45), nonplanar_slant_direction: between(s.slantDirection,-1,360),
    nonplanar_wave: oneOf(s.nonplanarWave,['off','whole','top','infill']), nonplanar_wave_pattern: oneOf(s.wavePattern,['waves','ripple','crosshatch']),
    nonplanar_wave_amplitude: between(s.waveAmplitude,.1,2), nonplanar_wave_wavelength: between(s.waveWavelength,5,100),
    nonplanar_wave_direction: between(s.waveDirection,0,360), enable_arc_fitting: '0'
  };
  if (s.customTemperature) {
    const nozzle = between(s.nozzleTemp, 150, 265);
    const bed = between(s.bedTemp, 0, 100);
    options.nozzle_temperature_initial_layer = nozzle;
    options.nozzle_temperature = nozzle;
    for (const plate of ['cool', 'eng', 'hot', 'textured', 'supertack']) {
      options[plate + '_plate_temp'] = bed;
      options[plate + '_plate_temp_initial_layer'] = bed;
    }
  }
  if (s.customCooling) {
    const fan = between(s.fanSpeed, 0, 100);
    options.fan_min_speed = fan;
    options.fan_max_speed = fan;
  }
  if (s.customRetraction) {
    options.retraction_length = between(s.retractLength, 0, 3);
    options.retraction_speed = between(s.retractSpeed, 10, 100);
  }
  return Object.entries(options);
}

export function checkMesh(mesh) {
  if (mesh.length < 134 || 84 + 50 * mesh.readUInt32LE(80) !== mesh.length) throw new RequestError(400, 'The native engine needs a binary STL. Import the model again.');
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let face = 84; face < mesh.length; face += 50) {
    for (let v = 0; v < 3; v++) for (let axis = 0; axis < 3; axis++) {
      const n = mesh.readFloatLE(face + 12 + v * 12 + 4 * axis);
      if (!Number.isFinite(n)) throw new RequestError(400, 'The mesh contains an invalid coordinate.');
      min[axis] = Math.min(n, min[axis]); max[axis] = Math.max(n, max[axis]);
    }
  }
  if (max.some((n,i) => n-min[i] > 220.0001 || n <= min[i])) throw new RequestError(400, 'The model must fit inside the 220 mm build volume.');
  return { min, max };
}

export async function handleNativeSlice(req, res) {
  if (occupied) throw new RequestError(409, 'The local slicing engine is running another job.');
  if (req.headers['content-type'] !== 'application/octet-stream') throw new RequestError(415, 'A binary STL is required.');
  occupied = true;
  let folder;
  const abort = new AbortController();
  const stop = () => abort.abort();
  res.once('close', stop);
  try {
    if (!await nativeAvailable()) throw new RequestError(503, 'Install PancakeSlicer on the bridge computer or set PANCAKE_BIN and PANCAKE_RESOURCES.');
    let s;
    try { s = JSON.parse(req.headers['x-slice-settings']); } catch { throw new RequestError(400, 'Invalid slicing settings.'); }
    if (s?.copies !== 1 || s.supportPaint?.length) throw new RequestError(400, 'Local Pancake slicing supports one model without painted supports.');
    const material = oneOf(s.material, ['PLA','PETG']);
    const snapshot = await readFile(new URL('../public/profiles/nonplanar/flashforge-ad5m-snapshot.json',import.meta.url),'utf8');
    const options = nativeOptions(s, JSON.stringify(JSON.parse(snapshot)));
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxModelBytes) throw new RequestError(413, 'The local bridge accepts STL files up to 32 MiB.');
      chunks.push(chunk);
    }
    const mesh = Buffer.concat(chunks);
    const bounds = checkMesh(mesh);
    const positionX = Number(s.positionX ?? 0), positionY = Number(s.positionY ?? 0);
    if (!Number.isFinite(positionX) || !Number.isFinite(positionY) ||
        Math.abs(positionX) + (bounds.max[0] - bounds.min[0]) / 2 > 110.00005 ||
        Math.abs(positionY) + (bounds.max[1] - bounds.min[1]) / 2 > 110.00005) {
      throw new RequestError(400, 'The model position is outside the Adventurer 5M build plate.');
    }
    folder = await mkdtemp(path.join(tmpdir(),'ad5m-slice-'));
    await Promise.all([writeFile(path.join(folder,'part.stl'),mesh),writeFile(path.join(folder,'options.json'),JSON.stringify(options))]);
    const { binary, catalog } = enginePaths();
    const output = path.join(folder,'plate.gcode');
    try {
      await run(binary, ['--catalog',catalog,'--datadir',folder,'--printer','Flashforge Adventurer 5M 0.4 Nozzle','--process','0.20mm Standard',
        '--filament','Generic ' + material,'--center',positionX + ',' + positionY,'--set-file',path.join(folder,'options.json'),'-o',output,path.join(folder,'part.stl')],
        { cwd: folder, signal: abort.signal, timeout: 5 * 60_000, killSignal:'SIGKILL', maxBuffer: 4 * 1024 * 1024 });
    } catch (err) {
      const lines = String(err.stderr || '') + String(err.stdout || '');
      const detail = lines.match(/"detail"\s*:\s*"([^"\n]{1,300})"/)?.[1];
      throw new RequestError(422, detail || 'PancakeSlicer could not finish this model. Check its size, selected mode and head clearance.');
    }
    if ((await stat(output)).size > 96 * 1024 * 1024) throw new RequestError(413,'G-code exceeds the local preview limit. Reduce the model size or increase layer height.');
    const gcode = await readFile(output,'utf8');
    if (!/^;\s*pancakeslicer_build\s*=/m.test(gcode) || !/^;LAYER_CHANGE/m.test(gcode)) throw new RequestError(422,'The engine returned an incomplete PancakeSlicer file.');
    const hits = gcode.match(/^; nonplanar_hits\s*=\s*(\d+)/m)?.[1];
    if (s.nonplanarMode !== 'off' && s.collisionCheck === 'block' && (!hits || Number(hits) > 0)) throw new RequestError(422,'The engine could not clear this toolpath under the selected head-clearance policy.');
    const surfaces = gcode.match(/^; nonplanar_curved_surfaces\s*=\s*([0-9/]+)/m)?.[1];
    const report = ['Local PancakeSlicer', surfaces && 'curved surfaces ' + surfaces, hits && 'reported hits ' + hits].filter(Boolean).join(' | ');
    res.writeHead(200, { 'Content-Type':'application/octet-stream', 'Cache-Control':'no-store', 'X-Slice-Report':report });
    res.end(gcode);
  } finally {
    res.off('close', stop);
    occupied = false;
    if (folder) await rm(folder,{recursive:true,force:true});
  }
}
