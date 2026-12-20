/* Browser-native port of PancakeSlicer's SlantField formulas.
 * Warp STL Z into field coordinates, slice with the existing planar engine,
 * then map linear G-code moves back to physical printer Z.
 */
(function (root) {
  "use strict";
  const DEG = Math.PI / 180;
  const EPS = 1e-9;

  function finite(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function parseStl(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 84) throw new Error("The model is too small to be a valid STL.");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint32(80, true);
    const triangles = [];
    if (count > 0 && 84 + count * 50 === bytes.byteLength) {
      for (let face = 0; face < count; face++) {
        const base = 84 + face * 50 + 12, tri = [];
        for (let vertex = 0; vertex < 3; vertex++) {
          const at = base + vertex * 12;
          tri.push([view.getFloat32(at, true), view.getFloat32(at + 4, true), view.getFloat32(at + 8, true)]);
        }
        triangles.push(tri);
      }
    } else {
      const text = new TextDecoder().decode(bytes);
      const pattern = /\bvertex\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/gi;
      const vertices = [];
      for (const match of text.matchAll(pattern)) vertices.push([Number(match[1]), Number(match[2]), Number(match[3])]);
      if (!vertices.length || vertices.length % 3 !== 0) throw new Error("The ASCII STL does not contain complete triangle facets.");
      for (let i = 0; i < vertices.length; i += 3) triangles.push(vertices.slice(i, i + 3));
    }
    if (!triangles.length || triangles.some((tri) => tri.flat().some((v) => !Number.isFinite(v)))) {
      throw new Error("The STL contains invalid or empty triangle data.");
    }
    return triangles;
  }

  function writeBinaryStl(triangles) {
    if (!Array.isArray(triangles) || triangles.length < 1 || triangles.length > 0xffffffff) throw new Error("The warped mesh has an invalid triangle count.");
    const output = new Uint8Array(84 + triangles.length * 50), view = new DataView(output.buffer);
    output.set(new TextEncoder().encode("PancakeSlicer native Slant field coordinates").subarray(0, 80), 0);
    view.setUint32(80, triangles.length, true);
    let offset = 84;
    for (const tri of triangles) {
      const a = tri[0], b = tri[1], c = tri[2];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const length = Math.hypot(nx, ny, nz);
      if (length > EPS) { nx /= length; ny /= length; nz /= length; } else { nx = ny = nz = 0; }
      for (const value of [nx, ny, nz]) { view.setFloat32(offset, value, true); offset += 4; }
      for (const point of tri) for (const value of point) {
        if (!Number.isFinite(value)) throw new Error("The warped mesh contains a non-finite vertex.");
        view.setFloat32(offset, value, true); offset += 4;
      }
      view.setUint16(offset, 0, true); offset += 2;
    }
    return output;
  }

  function footprint(box, margin) {
    const grow = box.nozzle ? 0 : margin;
    return { lo: [box.min[0] - grow, box.min[1] - grow], hi: [box.max[0] + grow, box.max[1] + grow] };
  }

  function headMaxSlope(envelope, phi, gap, reach) {
    const u = [Math.cos(phi), Math.sin(phi)];
    let tanMin = Infinity;
    for (const box of envelope.boxes || []) {
      if (box.infinite_x || box.infinite_y || !Array.isArray(box.min) || !Array.isArray(box.max)) continue;
      const bounds = footprint(box, finite(envelope.lateral_margin, 0.3));
      const lo = bounds.lo, hi = bounds.hi;
      const corners = [lo, hi, [lo[0], hi[1]], [hi[0], lo[1]]];
      let pmin = Infinity, pmax = -Infinity;
      for (const corner of corners) {
        const projection = corner[0] * u[0] + corner[1] * u[1];
        pmin = Math.min(pmin, projection); pmax = Math.max(pmax, projection);
      }
      if (pmax <= 0 || pmin > reach) continue;
      pmax = Math.min(pmax, reach);
      const num = gap + Number(box.min[2]) - (box.nozzle ? 0 : finite(envelope.margin, 0.3));
      const limit = num >= 0 ? num / pmax : pmin > 0 ? num / pmin : -Infinity;
      tanMin = Math.min(tanMin, limit);
    }
    return tanMin === Infinity ? 0.5 * Math.PI : Math.atan(Math.max(0, tanMin));
  }

  function slantBudget(envelope, direction, width, height) {
    if (!envelope || !Array.isArray(envelope.boxes) || !envelope.boxes.length) {
      throw new Error("The printer head envelope is missing; Slant cannot estimate a clearance angle.");
    }
    const tolerance = Math.max(0, finite(envelope.contact_tolerance, 0));
    const rise = direction + Math.PI;
    let tilt = headMaxSlope(envelope, rise, height + tolerance, width);
    const body = { ...envelope, boxes: envelope.boxes.filter((box) => !box.nozzle) };
    if (body.boxes.length) tilt = Math.min(tilt, headMaxSlope(body, rise, tolerance, width));
    let gantry = Infinity;
    for (const box of envelope.boxes) if (box.infinite_x || box.infinite_y) gantry = Math.min(gantry, Number(box.min[2]));
    if (Number.isFinite(gantry)) {
      tilt = Math.min(tilt, Math.atan(Math.max(0, gantry + tolerance - finite(envelope.margin, 0.3)) / width));
    }
    return tilt - 3 * DEG;
  }

  function makeField(shape) {
    const k0 = (shape.start - shape.first) / shape.height;
    const dt = shape.tilt / Math.max(1, shape.morph);
    let low = shape.height - 0.5 * dt * shape.width;
    if (shape.gapHigh > shape.gapLow) low = Math.max(shape.gapLow, Math.min(low, shape.gapHigh - dt * shape.width));
    const sOf = (x, y) => Math.max(0, Math.min(shape.width, shape.uMax - shape.ux * x - shape.uy * y));
    const zOf = (k, s) => {
      if (k <= k0) return shape.first + k * shape.height;
      const j = Math.min(k - k0, shape.morph);
      const z = shape.start + j * (low + dt * s);
      return k - k0 <= shape.morph ? z : z + (k - k0 - shape.morph) * shape.height;
    };
    const phi = (x, y, z) => {
      const s = sOf(x, y);
      let k;
      if (z <= shape.start) k = (z - shape.first) / shape.height;
      else {
        const top = zOf(k0 + shape.morph, s);
        if (z <= top) k = k0 + (z - shape.start) / (low + dt * s);
        else k = k0 + shape.morph + (z - top) / shape.height;
      }
      return shape.first + k * shape.height;
    };
    const zAt = (x, y, level) => zOf((level - shape.first) / shape.height, sOf(x, y));
    const gradient = (x, y, z) => {
      const s = sOf(x, y);
      if (z <= shape.start) return [0, 0, 1];
      const top = zOf(k0 + shape.morph, s);
      if (z <= top) {
        const denominator = low + dt * s;
        const factor = shape.height * (z - shape.start) * dt / (denominator * denominator);
        return [factor * shape.ux, factor * shape.uy, shape.height / denominator];
      }
      return [shape.morph * dt * shape.ux, shape.morph * dt * shape.uy, 1];
    };
    return { shape, lowGap: low, layerDelta: dt, phi, zAt, gradient, zOf, sOf };
  }

  function scoreMesh(triangles, field, height, overhangAngle) {
    let steps = 0, overhang = 0;
    const sinThreshold = Math.cos(overhangAngle * DEG);
    for (const tri of triangles) {
      const a = tri[0], b = tri[1], c = tri[2];
      const e1 = [b[0]-a[0], b[1]-a[1], b[2]-a[2]], e2 = [c[0]-a[0], c[1]-a[1], c[2]-a[2]];
      const normal = [e1[1]*e2[2]-e1[2]*e2[1], e1[2]*e2[0]-e1[0]*e2[2], e1[0]*e2[1]-e1[1]*e2[0]];
      const twiceArea = Math.hypot(...normal);
      if (twiceArea <= EPS) continue;
      const area = twiceArea * 0.5, n = normal.map((v) => v / twiceArea);
      const centre = [(a[0]+b[0]+c[0])/3, (a[1]+b[1]+c[1])/3, (a[2]+b[2]+c[2])/3];
      const grad = field.gradient(...centre), gl = Math.hypot(...grad);
      const g = gl > EPS ? grad.map((v) => v/gl) : [0,0,1];
      const dot = n[0]*g[0] + n[1]*g[1] + n[2]*g[2];
      if (dot < -sinThreshold) {
        if (Math.max(a[2],b[2],c[2]) > field.shape.first + height) overhang += area;
        continue;
      }
      if (dot <= 0) continue;
      const mid = (p,q) => [(p[0]+q[0])/2,(p[1]+q[1])/2,(p[2]+q[2])/2];
      const samples = [a,b,c,mid(a,b),mid(b,c),mid(c,a),centre].map((p) => (field.phi(...p)-field.shape.first)/height);
      const lo = Math.min(samples[0],samples[1],samples[2]), hi = Math.max(samples[0],samples[1],samples[2]);
      let error = 1/12;
      if (hi-lo < 1) { error = 0; for (const v of samples) error += ((v-Math.round(v))**2)/7; }
      steps += area * dot * dot * error * 12;
    }
    return { steps, overhang, total: overhang + 0.5*steps };
  }

  function chooseSlant(triangles, options) {
    const height = finite(options.layerHeight,0.2), first = finite(options.firstLayer,height), nozzle = finite(options.nozzle,0.4);
    const envelope = options.headSnapshot && options.headSnapshot.envelope;
    if (!(height>0 && first>0 && nozzle>0)) throw new Error("Layer height and nozzle diameter must be positive.");
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    for (const tri of triangles) for (const p of tri) {
      minX=Math.min(minX,p[0]); maxX=Math.max(maxX,p[0]);
      minY=Math.min(minY,p[1]); maxY=Math.max(maxY,p[1]);
    }
    if (!triangles.length || ![minX,maxX,minY,maxY].every(Number.isFinite)) throw new Error("The model has no usable triangles.");
    const directions = Number(options.direction)>=0 ? [Number(options.direction)*DEG] : Array.from({length:8},(_,i)=>i*Math.PI/4);
    const asked = Math.max(0,finite(options.angle,15))*DEG;
    const uncalibrated = envelope && envelope.calibrated !== true;
    const conservativeCap = uncalibrated ? 5*DEG : 45*DEG;
    const gapLow=0.2*nozzle,gapHigh=0.8*nozzle,range=Math.max(1e-3,gapHigh-gapLow);
    const candidates=[];
    for (const direction of directions) {
      const ux=Math.cos(direction),uy=Math.sin(direction);
      let lo=Infinity,hi=-Infinity;
      for (const tri of triangles) for (const p of tri) {
        const projection=ux*p[0]+uy*p[1]; lo=Math.min(lo,projection); hi=Math.max(hi,projection);
      }
      const width=Math.max(hi-lo,EPS),budget=slantBudget(envelope,direction,width,height);
      const angle=Math.min(asked>0?asked:budget,budget,conservativeCap);
      if (!(angle>=2*DEG)) continue;
      const tilt=Math.tan(angle),morph=Math.max(1,Math.ceil(tilt*width/range-1e-9));
      const shape={ux,uy,uMax:hi,width,tilt,first,start:Math.max(first,finite(options.startHeight,first)),height,morph,gapLow,gapHigh};
      const field=makeField(shape),score=scoreMesh(triangles,field,height,finite(options.overhangAngle,30));
      candidates.push({shape,field,budget,score});
    }
    if (!candidates.length) throw new Error("The AD5M head-envelope estimate leaves less than the minimum 2° Slant angle. No transformed model was sent to the slicer.");
    candidates.sort((a,b)=>a.score.total-b.score.total || b.shape.tilt-a.shape.tilt);
    const best=candidates[0];
    return {field:best.field,choice:{
      angleDeg:Math.atan(best.shape.tilt)/DEG,
      directionDeg:(Math.atan2(best.shape.uy,best.shape.ux)/DEG+360)%360,
      headBudgetDeg:best.budget/DEG,
      morphLayers:best.shape.morph,
      lowGapMm:best.field.lowGap,
      highGapMm:best.field.lowGap+best.field.layerDelta*best.shape.width,
      uncalibratedHead:!!uncalibrated,
      score:best.score
    }};
  }

  function prepareStl(bytes,offsets,options) {
    const source=parseStl(bytes),shift=offsets||{x:0,y:0,z:0};
    const normalized=source.map((tri)=>tri.map((p)=>[
      p[0]+finite(shift.x,0),p[1]+finite(shift.y,0),p[2]+finite(shift.z,0)
    ]));
    const selected=chooseSlant(normalized,options||{}),field=selected.field;
    const warped=normalized.map((tri)=>tri.map((p)=>[p[0],p[1],field.phi(p[0],p[1],p[2])]));
    const choice=selected.choice;
    return {
      meshBytes:writeBinaryStl(warped),field,choice,
      report:"Native Slant TS port: "+choice.angleDeg.toFixed(1)+"° toward "+choice.directionDeg.toFixed(0)+"°, "+
        choice.morphLayers+" morph layers, local layer gap "+choice.lowGapMm.toFixed(3)+"–"+choice.highGapMm.toFixed(3)+
        " mm. AD5M head model "+(choice.uncalibratedHead?"UNCALIBRATED":"calibrated")+"."
    };
  }

  function formatNumber(value) {
    if (!Number.isFinite(value)) throw new Error("The inverse Slant transform produced a non-finite Z coordinate.");
    const rounded=Math.abs(value)<0.000005?0:value;
    return Number(rounded.toFixed(5)).toString();
  }

  function restoreGcode(source,field) {
    if (!field || typeof field.zAt!=="function" || typeof source!=="string") throw new Error("The Slant inverse transform is missing its field or G-code input.");
    const lines=source.split(/\r?\n/),output=[];
    let absolute=true,millimetres=false,x=0,y=0,z=0,physicalZ=field.zAt(0,0,0),convertedMoves=0;
    for (const original of lines) {
      const semicolon=original.indexOf(";"),code=(semicolon>=0?original.slice(0,semicolon):original).trim(),comment=semicolon>=0?original.slice(semicolon):"";
      if (!code) {output.push(original);continue;}
      const commandMatch=code.match(/^(?:N\d+\s*)?([GMT]\d+(?:\.\d+)?)/i);
      if (!commandMatch) {
        if (/\b[XYZ]\s*[-+]?(?:\d+\.?\d*|\.\d+)/i.test(code)) throw new Error("Slant conversion stopped on an XYZ line with no recognized command.");
        output.push(original);continue;
      }
      const command=commandMatch[1].toUpperCase();
      if(command==="G20")throw new Error("Slant conversion requires millimetre G-code (G21); inch mode was found.");
      if(command==="G21"){millimetres=true;output.push(original);continue;}
      if(command==="G90"){absolute=true;output.push(original);continue;}
      if(command==="G91"){absolute=false;output.push(original);continue;}
      if(command==="G2"||command==="G3"||command==="G5")throw new Error("Slant conversion does not yet support arc or spline motion. Disable arc fitting and slice again.");
      if(/^G5[4-9]$/.test(command)||command==="G53")throw new Error("Slant conversion cannot safely transform machine/work-coordinate override commands.");
      if(command==="G28"){
        const axes=code.slice(commandMatch[0].length).toUpperCase();
        if(!/\b[XYZ]\b/.test(axes))x=y=z=0;
        else {if(/\bX\b/.test(axes))x=0;if(/\bY\b/.test(axes))y=0;if(/\bZ\b/.test(axes))z=0;}
        physicalZ=field.zAt(x,y,z);output.push(original);continue;
      }
      if(command==="G92"){
        if(/\b[XYZ]\s*[-+]?(?:\d+\.?\d*|\.\d+)/i.test(code))throw new Error("Slant conversion cannot safely remap a G92 X/Y/Z coordinate reset.");
        output.push(original);continue;
      }
      if(command!=="G0"&&command!=="G1"){
        if(/^G\d/.test(command)&&/\b[XYZ]\s*[-+]?(?:\d+\.?\d*|\.\d+)/i.test(code))throw new Error("Slant conversion encountered unsupported motion: "+command);
        output.push(original);continue;
      }
      if(!millimetres)throw new Error("Slant conversion expected G21 before motion commands.");
      const args=code.slice(commandMatch[0].length),words=new Map(),pattern=/([XYZ])\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/gi;
      for(const match of args.matchAll(pattern)){
        const axis=match[1].toUpperCase();
        if(words.has(axis))throw new Error("Slant conversion found a duplicate "+axis+" axis word.");
        words.set(axis,Number(match[2]));
      }
      if(!words.size){output.push(original);continue;}
      let nx=x,ny=y,nz=z;
      for(const [axis,value] of words){
        if(!Number.isFinite(value))throw new Error("Slant conversion found an invalid axis value.");
        const next=absolute?value:({X:x,Y:y,Z:z})[axis]+value;
        if(axis==="X")nx=next;else if(axis==="Y")ny=next;else nz=next;
      }
      const nextPhysicalZ=field.zAt(nx,ny,nz);
      if(!Number.isFinite(nextPhysicalZ))throw new Error("Slant conversion could not map a move to printer coordinates.");
      const delta=nextPhysicalZ-physicalZ,needsZ=words.has("Z")||Math.abs(delta)>0.000005;
      let rewritten=args.replace(pattern,(whole,axis)=>axis.toUpperCase()==="Z"&&needsZ?"Z"+formatNumber(absolute?nextPhysicalZ:delta):whole);
      if(needsZ&&!words.has("Z"))rewritten+=" Z"+formatNumber(absolute?nextPhysicalZ:delta);
      output.push(code.slice(0,commandMatch[0].length)+rewritten+comment);
      x=nx;y=ny;z=nz;physicalZ=nextPhysicalZ;convertedMoves++;
    }
    if(!millimetres)throw new Error("Slant conversion did not find G21; output units could not be verified.");
    if(convertedMoves<1)throw new Error("Slant conversion did not find linear XYZ moves to transform.");
    return {
      gcode:"; native_typescript_slant=1\n"+output.join("\n"),
      convertedMoves,
      report:"Inverse Slant mapping applied to "+convertedMoves.toLocaleString()+
        " linear moves. Pancake's full printhead collision-repair verifier is not included in this browser port."
    };
  }

  root.PancakeNativeSlant={parseStl,writeBinaryStl,makeField,chooseSlant,prepareStl,restoreGcode};
})(typeof self!=="undefined"?self:globalThis);
