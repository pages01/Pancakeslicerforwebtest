/* Radial height field with planar entry and exit. The slope ramps up as the
 * print grows, and returns to zero at the top to preserve both end faces. */
(function (root) {
  "use strict";
  function makeField(radius, height, layer, angle) {
    if (![radius, height, layer, angle].every(Number.isFinite) || radius <= 0 ||
        height < 4 * layer || layer <= 0 || angle < 1 || angle > 5) {
      throw new Error("Conical slicing needs a 1–5° angle and a model at least four layers tall.");
    }
    // Limit the rate of change in local layer thickness to ±25%.
    const ramp = (height - layer) / 2;
    const slope = Math.min(Math.tan(angle * Math.PI / 180), 0.25 * ramp / radius);
    function displacement(x, y) { return slope * Math.min(radius, Math.hypot(x, y)); }
    function zAt(x, y, level) {
      const weight = Math.max(0, Math.min(level - layer, height - level)) / ramp;
      return level + weight * displacement(x, y);
    }
    function phi(x, y, z) {
      if (z <= layer || z >= height) return z;
      const gain = displacement(x, y) / ramp;
      const midpoint = layer + ramp;
      return z <= midpoint + gain * ramp
        ? layer + (z - layer) / (1 + gain)
        : height - (height - z) / (1 - gain);
    }
    return { zAt, phi, angle: Math.atan(slope) * 180 / Math.PI };
  }

  function warpMesh(triangles, field) {
    // Bisect long shared edges identically from both adjoining triangles.
    // A large planar source face otherwise turns into one flat chord.
    const output = [];
    const stack = [];
    const length2 = (a, b) => (a[0]-b[0])**2 + (a[1]-b[1])**2 + (a[2]-b[2])**2;
    for (const original of triangles) {
      stack.push(original);
      while (stack.length) {
        const tri = stack.pop();
        const lengths = [length2(tri[0],tri[1]), length2(tri[1],tri[2]), length2(tri[2],tri[0])];
        const longest = Math.max(...lengths);
        if (longest <= 4) {
          output.push(tri.map(([x,y,z]) => [x,y,field.phi(x,y,z)]));
          if (output.length > 500000) throw new Error("Conical mesh exceeds the browser subdivision budget. Simplify the mesh or reduce its scale.");
          continue;
        }
        const i = lengths.indexOf(longest), a = tri[i], b = tri[(i+1)%3], c = tri[(i+2)%3];
        const mid = a.map((v,j) => (v+b[j])/2);
        stack.push([a,mid,c],[mid,b,c]);
      }
    }
    return output;
  }
  function prepareStl(bytes, offsets, options) {
    const mesh = root.PancakeNativeSlant;
    const normalized = mesh.parseStl(bytes);
    let radius = 0, height = 0;
    for (const tri of normalized) for (const p of tri) {
      p[0] += offsets.x; p[1] += offsets.y; p[2] += offsets.z;
      radius = Math.max(radius, Math.hypot(p[0],p[1])); height = Math.max(height, p[2]);
    }
    const field = makeField(radius, height, options.layerHeight, options.angle);
    return { meshBytes: mesh.writeBinaryStl(warpMesh(normalized, field)), field,
      report: 'Conical layers, peak slope ' + field.angle.toFixed(2) + '°. Planar base and top. The AD5M printhead clearance has not been calibrated.' };
  }
  root.Ad5mConical = { makeField, prepareStl };
})(typeof self !== 'undefined' ? self : globalThis);
