/* OrcaWasm lays out objects on a corner-origin plate. Only the generated
 * model block uses that frame; purge and park macros already use AD5M XY. */
(function (root) {
  "use strict";
  const number = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)';
  const axisWord = new RegExp('([XYZEF])(' + number + ')', 'gi');
  const format = value => String(Number(value.toFixed(6)));
  const start = '; AD5M_MODEL_BEGIN', end = '; AD5M_MODEL_END';
  function bounds(x, y, z) {
    if (![x,y,z].every(Number.isFinite) || Math.abs(x) > 110.0001 || Math.abs(y) > 110.0001 || z < -0.0001 || z > 220.0001) {
      throw new Error('A generated move leaves the Adventurer 5M build volume at X' + x + ' Y' + y + ' Z' + z + '.');
    }
  }

  function mapToolpath(source, field, layerHeight) {
    const output = [];
    let x=0, y=0, z=0, physicalZ=0, relativeE=false, absolute=true, section=0, varying=0;
    for (const line of source.split(/\r?\n/)) {
      if (line === start || line === end) {
        if (section !== (line === start ? 0 : 1)) throw new Error('Unexpected machine macro boundaries.');
        section++;
        output.push(line);
        continue;
      }
      const pos=line.indexOf(';'), code=(pos<0?line:line.slice(0,pos)).trim(), comment=pos<0?'':line.slice(pos);
      if (!code) { output.push(line); continue; }
      const [command, ...args] = code.split(/\s+/);
      if (command === 'G90') absolute=true;
      if (command === 'G91') absolute=false;
      if (command === 'M83') relativeE=true;
      if (command === 'M82') relativeE=false;
      if (/^G(?:20|2|3|5|53|5[4-9])$/.test(command) || (command === 'G92' && /[XYZ]/.test(args.join('')))) {
        throw new Error('The AD5M coordinate mapper cannot verify ' + code);
      }
      if (command !== 'G0' && command !== 'G1') { output.push(line);continue; }
      const words = {};
      for (const match of args.join(' ').matchAll(axisWord)) words[match[1].toUpperCase()] = Number(match[2]);
      if (!('X' in words || 'Y' in words || 'Z' in words)) { output.push(line);continue; }
      if (!absolute) throw new Error('AD5M model remapping needs absolute XYZ moves.');
      const inModel = section === 1;
      const cx = 'X' in words ? words.X - (inModel ? 110 : 0) : x;
      const cy = 'Y' in words ? words.Y - (inModel ? 110 : 0) : y;
      const cz = 'Z' in words ? words.Z : z;
      if (!inModel || !field) {
        const pz = 'Z' in words ? cz : physicalZ;
        bounds(cx, cy, pz);
        output.push(inModel ? code.replace(axisWord,(s,k,v)=>k.toUpperCase()==='X'||k.toUpperCase()==='Y'?k+format(Number(v)-110):s) + (comment?' '+comment:'') : line);
        physicalZ=pz;
      } else {
        if (!relativeE) throw new Error('Native non-planar mapping requires relative extrusion (M83).');
        if (args.some(token=>!new RegExp('^[XYZEF]'+number+'$','i').test(token))) throw new Error('Unsupported non-planar motion parameters: '+code);
        const dx=cx-x, dy=cy-y, dz=cz-z;
        const extrusion = words.E || 0;
        const deposited = extrusion>0 && Math.hypot(dx,dy)>0;
        // Split depositing paths and travel paths to follow curvature between
        // endpoints. Cumulative rounding preserves split retractions exactly.
        const steps = Math.max(1,Math.ceil(Math.hypot(dx,dy)/2));
        let sumE=0, emittedE=0;
        for(let i=1;i<=steps;i++) {
          const t=i/steps, mid=(i-0.5)/steps;
          const px=x+dx*t, py=y+dy*t, pz=field.zAt(px,py,z+dz*t);
          bounds(px,py,pz);
          const parts=[command];
          if ('X' in words) parts.push('X'+format(px));
          if ('Y' in words) parts.push('Y'+format(py));
          if ('Z' in words || Math.abs(pz-physicalZ)>0.0000005) parts.push('Z'+format(pz));
          if ('E' in words) {
            const mx=x+dx*mid, my=y+dy*mid, level=z+dz*mid;
            const thickness = deposited ? (field.zAt(mx,my,level)-field.zAt(mx,my,level-layerHeight))/layerHeight : 1;
            if (!Number.isFinite(thickness) || thickness<=0) throw new Error('Invalid non-planar layer gap.');
            sumE+=extrusion*thickness/steps;
            const rounded=Number(format(sumE));
            parts.push('E'+format(rounded-emittedE));
            emittedE=rounded;
          }
          if ('F' in words && i===1) parts.push('F'+format(words.F));
          if (comment && i===steps) parts.push(comment);
          output.push(parts.join(' '));
          if (deposited && Math.abs(pz-physicalZ)>0.00005) varying++;
          physicalZ=pz;
        }
      }
      x=cx; y=cy; z=cz;
    }
    if (section!==2) throw new Error('Cannot locate the machine start and end boundaries in the engine output.');
    if (field && !varying) throw new Error('This model produced no variable-height extrusion. Try a taller model.');
    return output.join('\n');
  }
  root.Ad5mToolpath = { mapToolpath };
})(typeof self !== 'undefined' ? self : globalThis);
