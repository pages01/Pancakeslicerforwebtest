import dracoWasmUrl from "three/examples/jsm/libs/draco/draco_decoder.wasm?url";

interface DracoStatus { ok(): boolean; error_msg(): string }
interface DracoFloat32Array { size(): number; GetValue(index: number): number }
interface DracoInt32Array { GetValue(index: number): number }
interface DracoMesh { num_faces(): number }
interface DracoDecoder {
  GetEncodedGeometryType(buffer: unknown): number;
  DecodeBufferToMesh(buffer: unknown, mesh: DracoMesh): DracoStatus;
  GetAttributeId(mesh: DracoMesh, type: number): number;
  GetAttribute(mesh: DracoMesh, id: number): unknown;
  GetAttributeFloatForAllPoints(mesh: DracoMesh, attribute: unknown, out: DracoFloat32Array): boolean;
  GetFaceFromMesh(mesh: DracoMesh, index: number, out: DracoInt32Array): boolean;
}
interface DracoModule {
  TRIANGULAR_MESH: number;
  POSITION: number;
  DecoderBuffer: new () => { Init(data: Int8Array, length: number): void };
  Decoder: new () => DracoDecoder;
  Mesh: new () => DracoMesh;
  DracoFloat32Array: new () => DracoFloat32Array;
  DracoInt32Array: new () => DracoInt32Array;
  destroy(value: unknown): void;
}
type DracoFactory = (config: { wasmBinary: ArrayBuffer }) => Promise<unknown>;

let modulePromise: Promise<DracoModule> | undefined;

async function loadDraco(): Promise<DracoModule> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const [{ default: factory }, response] = await Promise.all([
        import("three/examples/jsm/libs/draco/draco_wasm_wrapper.js") as Promise<{ default: DracoFactory }>,
        fetch(dracoWasmUrl)
      ]);
      if (!response.ok) throw new Error(`Could not load the Draco decoder (${response.status}).`);
      const module = await factory({ wasmBinary: await response.arrayBuffer() });
      return module as DracoModule;
    })().catch((error) => {
      modulePromise = undefined;
      throw error;
    });
  }
  return modulePromise;
}

/** Decode one triangular Draco mesh into non-indexed XYZ triangle positions. */
export async function parseDrc(bufferBytes: ArrayBuffer): Promise<Float32Array> {
  const draco = await loadDraco();
  const buffer = new draco.DecoderBuffer();
  const decoder = new draco.Decoder();
  const mesh = new draco.Mesh();
  const positions = new draco.DracoFloat32Array();
  const face = new draco.DracoInt32Array();

  try {
    buffer.Init(new Int8Array(bufferBytes), bufferBytes.byteLength);
    if (decoder.GetEncodedGeometryType(buffer) !== draco.TRIANGULAR_MESH) {
      throw new Error("The built-in sample is not a triangular Draco mesh.");
    }
    const status = decoder.DecodeBufferToMesh(buffer, mesh);
    if (!status.ok()) throw new Error(status.error_msg() || "The Draco sample could not be decoded.");
    const positionId = decoder.GetAttributeId(mesh, draco.POSITION);
    if (positionId < 0) throw new Error("The sample mesh does not contain vertex positions.");
    const attribute = decoder.GetAttribute(mesh, positionId);
    if (!decoder.GetAttributeFloatForAllPoints(mesh, attribute, positions)) {
      throw new Error("The sample mesh vertex data could not be read.");
    }
    const faceCount = mesh.num_faces();
    if (!faceCount) throw new Error("The sample mesh does not contain triangles.");

    const points = new Float32Array(positions.size());
    for (let index = 0; index < points.length; index++) points[index] = positions.GetValue(index);
    const triangles = new Float32Array(faceCount * 9);
    for (let index = 0, offset = 0; index < faceCount; index++) {
      if (!decoder.GetFaceFromMesh(mesh, index, face)) throw new Error("A sample triangle could not be decoded.");
      for (let vertex = 0; vertex < 3; vertex++) {
        const point = face.GetValue(vertex) * 3;
        triangles[offset++] = points[point];
        triangles[offset++] = points[point + 1];
        triangles[offset++] = points[point + 2];
      }
    }
    return triangles;
  } finally {
    draco.destroy(face);
    draco.destroy(positions);
    draco.destroy(mesh);
    draco.destroy(decoder);
    draco.destroy(buffer);
  }
}

/** Convert decoded triangles to a binary STL file for the existing browser slicer worker. */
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
