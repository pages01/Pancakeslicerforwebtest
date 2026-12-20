import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";

// Three.js' loader fetches the Draco wrapper as classic-script text, embeds it
// into a worker, and loads the matching WASM binary. Importing the wrapper as
// an ES module is not supported by its UMD build.
let loader: DRACOLoader | undefined;

function getLoader(): DRACOLoader {
  if (!loader) {
    loader = new DRACOLoader().setWorkerLimit(2);
  }
  return loader;
}

/** Decode a triangular Draco mesh into non-indexed XYZ triangle positions. */
export async function parseDrc(bufferBytes: ArrayBuffer): Promise<Float32Array> {
  const geometry = await new Promise<import("three").BufferGeometry>((resolve, reject) => {
    // parse() is the public DRACOLoader API and decodes positions with its
    // default POSITION attribute mapping.
    getLoader().parse(bufferBytes.slice(0), resolve, reject);
  });

  try {
    const position = geometry.getAttribute("position");
    if (!position || position.itemSize < 3 || position.count < 3) {
      throw new Error("The Draco sample does not contain valid vertex positions.");
    }

    const index = geometry.getIndex();
    const elementCount = index ? index.count : position.count;
    if (elementCount === 0 || elementCount % 3 !== 0) {
      throw new Error("The Draco sample does not contain a valid triangle index buffer.");
    }

    const triangles = new Float32Array(elementCount * 3);
    for (let element = 0; element < elementCount; element++) {
      const vertex = index ? index.getX(element) : element;
      const offset = element * 3;
      triangles[offset] = position.getX(vertex);
      triangles[offset + 1] = position.getY(vertex);
      triangles[offset + 2] = position.getZ(vertex);
    }
    return triangles;
  } finally {
    geometry.dispose();
  }
}

/** Convert decoded triangles to a binary STL file for the browser slicer worker. */
export function encodeBinaryStl(vertices: Float32Array): ArrayBuffer {
  if (!vertices.length || vertices.length % 9 !== 0) {
    throw new Error("The sample mesh has an invalid triangle buffer.");
  }
  const triangleCount = vertices.length / 9;
  const output = new ArrayBuffer(84 + triangleCount * 50);
  const view = new DataView(output);
  const header = new TextEncoder().encode("PancakeSlicer built-in sample");
  new Uint8Array(output, 0, header.length).set(header);
  view.setUint32(80, triangleCount, true);

  for (let triangle = 0; triangle < triangleCount; triangle++) {
    const source = triangle * 9;
    const ax = vertices[source], ay = vertices[source + 1], az = vertices[source + 2];
    const bx = vertices[source + 3], by = vertices[source + 4], bz = vertices[source + 5];
    const cx = vertices[source + 6], cy = vertices[source + 7], cz = vertices[source + 8];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length; ny /= length; nz /= length;

    const target = 84 + triangle * 50;
    view.setFloat32(target, nx, true);
    view.setFloat32(target + 4, ny, true);
    view.setFloat32(target + 8, nz, true);
    for (let vertex = 0; vertex < 9; vertex++) {
      view.setFloat32(target + 12 + vertex * 4, vertices[source + vertex], true);
    }
    view.setUint16(target + 48, 0, true);
  }
  return output;
}
