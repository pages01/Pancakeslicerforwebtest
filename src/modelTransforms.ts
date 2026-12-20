import * as THREE from "three";
import { STLExporter } from "three/examples/jsm/exporters/STLExporter.js";

export type ModelTransform = {
  scaleX: number; scaleY: number; scaleZ: number;
  rotationX: number; rotationY: number; rotationZ: number;
  autoOrient: boolean;
};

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
    let bestHeight = Number.POSITIVE_INFINITY;
    let bestFootprint = Number.POSITIVE_INFINITY;
    let bestQuaternion = new THREE.Quaternion();
    const angles = [0, 90, 180, 270];
    for (const x of angles) for (const y of angles) for (const z of angles) {
      const candidate = new THREE.Quaternion().setFromEuler(new THREE.Euler(
        THREE.MathUtils.degToRad(x), THREE.MathUtils.degToRad(y), THREE.MathUtils.degToRad(z), "XYZ"
      ));
      const trial = root.clone(true);
      trial.quaternion.premultiply(candidate);
      trial.updateMatrixWorld(true);
      const dimensions = new THREE.Box3().setFromObject(trial).getSize(new THREE.Vector3());
      const footprint = dimensions.x * dimensions.y;
      if (dimensions.z < bestHeight - 0.001 || (Math.abs(dimensions.z - bestHeight) <= 0.001 && footprint < bestFootprint)) {
        bestHeight = dimensions.z; bestFootprint = footprint; bestQuaternion = candidate;
      }
    }
    root.quaternion.premultiply(bestQuaternion);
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
