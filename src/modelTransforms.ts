import * as THREE from "three";
import { STLExporter } from "three/examples/jsm/exporters/STLExporter.js";

export type ModelTransform = {
  scaleX: number; scaleY: number; scaleZ: number;
  rotationX: number; rotationY: number; rotationZ: number;
  autoOrient: boolean;
};

type FaceSample = { a: THREE.Vector3; b: THREE.Vector3; c: THREE.Vector3; normal: THREE.Vector3; area: number };

function sampleFaces(root: THREE.Object3D, maxFaces = 4200): FaceSample[] {
  root.updateMatrixWorld(true);
  let totalFaces = 0;
  root.traverse((object) => {
    if (object instanceof THREE.Mesh) {
      const geometry = object.geometry as THREE.BufferGeometry;
      const positions = geometry.getAttribute("position");
      if (positions) totalFaces += Math.floor((geometry.index?.count ?? positions.count) / 3);
    }
  });
  const stride = Math.max(1, Math.ceil(totalFaces / maxFaces));
  const samples: FaceSample[] = [];
  let faceNumber = 0;
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const geometry = object.geometry as THREE.BufferGeometry;
    const positions = geometry.getAttribute("position");
    const index = geometry.getIndex();
    if (!positions) return;
    const faceCount = Math.floor((index?.count ?? positions.count) / 3);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const edge1 = new THREE.Vector3(), edge2 = new THREE.Vector3();
    for (let face = 0; face < faceCount; face += 1, faceNumber += 1) {
      if (faceNumber % stride !== 0) continue;
      const ia = index ? index.getX(face * 3) : face * 3;
      const ib = index ? index.getX(face * 3 + 1) : face * 3 + 1;
      const ic = index ? index.getX(face * 3 + 2) : face * 3 + 2;
      a.fromBufferAttribute(positions, ia).applyMatrix4(object.matrixWorld);
      b.fromBufferAttribute(positions, ib).applyMatrix4(object.matrixWorld);
      c.fromBufferAttribute(positions, ic).applyMatrix4(object.matrixWorld);
      edge1.subVectors(b, a);
      edge2.subVectors(c, a);
      const cross = edge1.cross(edge2);
      const twiceArea = cross.length();
      if (twiceArea < 1e-8) continue;
      samples.push({
        a: a.clone(), b: b.clone(), c: c.clone(),
        normal: cross.multiplyScalar(1 / twiceArea),
        area: twiceArea / 2
      });
    }
  });
  return samples;
}

function uniqueQuaternions(faces: FaceSample[]): THREE.Quaternion[] {
  const result: THREE.Quaternion[] = [];
  const add = (candidate: THREE.Quaternion) => {
    candidate.normalize();
    if (result.some((item) => Math.abs(item.dot(candidate)) > 0.9995)) return;
    result.push(candidate);
  };
  const quarterTurns = [0, 90, 180, 270];
  for (const x of quarterTurns) for (const y of quarterTurns) for (const z of quarterTurns) {
    add(new THREE.Quaternion().setFromEuler(new THREE.Euler(
      THREE.MathUtils.degToRad(x), THREE.MathUtils.degToRad(y), THREE.MathUtils.degToRad(z), "XYZ"
    )));
  }
  // A broad face placed on the bed is often much more stable than any axis-aligned pose.
  const largest = [...faces].sort((left, right) => right.area - left.area).slice(0, 48);
  const down = new THREE.Vector3(0, 0, -1);
  for (const face of largest) add(new THREE.Quaternion().setFromUnitVectors(face.normal, down));
  return result;
}

function scoreOrientation(faces: FaceSample[], rotation: THREE.Quaternion) {
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  let totalArea = 0;
  let supportArea = 0;
  let minZ = Infinity;
  const rotatedFaces = faces.map((face) => {
    const a = face.a.clone().applyQuaternion(rotation);
    const b = face.b.clone().applyQuaternion(rotation);
    const c = face.c.clone().applyQuaternion(rotation);
    min.min(a); min.min(b); min.min(c); max.max(a); max.max(b); max.max(c);
    const center = a.clone().add(b).add(c).multiplyScalar(1 / 3);
    const normal = face.normal.clone().applyQuaternion(rotation);
    totalArea += face.area;
    if (normal.z < -0.7071) supportArea += face.area;
    minZ = Math.min(minZ, center.z);
    return { center, normal, area: face.area };
  });
  let contactArea = 0;
  for (const face of rotatedFaces) {
    if (face.center.z <= minZ + 0.45 && face.normal.z < -0.90) {
      contactArea += face.area * -face.normal.z;
    }
  }
  const size = max.clone().sub(min);
  const supportFraction = totalArea > 0 ? supportArea / totalArea : 1;
  const bedPenalty = size.x > 220 || size.y > 220 || size.z > 220 ? 500 : 0;
  const stabilityPenalty = contactArea > 0.1 ? 1.5 / Math.sqrt(contactArea) : 4;
  const score = size.z + size.z * supportFraction * 0.65 + stabilityPenalty + bedPenalty;
  return { score, size };
}

export function transformObjectToStl(source: THREE.Object3D, transform: ModelTransform): { buffer: ArrayBuffer; size: THREE.Vector3 } {
  const root = source.clone(true);
  root.scale.set(transform.scaleX, transform.scaleY, transform.scaleZ);
  root.rotation.set(
    THREE.MathUtils.degToRad(transform.rotationX),
    THREE.MathUtils.degToRad(transform.rotationY),
    THREE.MathUtils.degToRad(transform.rotationZ),
    "XYZ"
  );
  root.updateMatrixWorld(true);

  if (transform.autoOrient) {
    const faces = sampleFaces(root);
    const candidates = uniqueQuaternions(faces);
    if (faces.length > 0) {
      let bestScore = Number.POSITIVE_INFINITY;
      let bestQuaternion = new THREE.Quaternion();
      for (const candidate of candidates) {
        const score = scoreOrientation(faces, candidate).score;
        if (score < bestScore) {
          bestScore = score;
          bestQuaternion.copy(candidate);
        }
      }
      root.quaternion.premultiply(bestQuaternion);
    } else {
      // Keep the fallback deterministic for mesh formats without usable triangles.
      root.rotation.set(0, 0, 0);
    }
  }

  root.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(root);
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  root.position.set(-center.x, -center.y, -bounds.min.z);
  root.updateMatrixWorld(true);
  const exported = new STLExporter().parse(root, { binary: true });
  const buffer = exported instanceof DataView
    ? exported.buffer.slice(exported.byteOffset, exported.byteOffset + exported.byteLength) as ArrayBuffer
    : exported as ArrayBuffer;
  return { buffer, size };
}
