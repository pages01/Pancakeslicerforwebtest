import * as THREE from 'three';

/** A closed, printable Z-up sample with a recessed interior and a 1.8 mm wall. */
export function makeFlutedVase() {
  const sectors = 144, rings = 28;
  const positions: number[] = [];
  const point = (i: number, j: number, inner: boolean) => {
    const t = j / rings;
    const z = 58 * t;
    const a = 2 * Math.PI * (i % sectors) / sectors;
    const wave = 0.5 + 0.5 * Math.cos(16 * (a - t * 0.47));
    const radius = 18 + 6.6 * Math.sin(Math.PI * t * 0.95) + 3.5 * t + 2.7 * wave - (inner ? 1.8 : 0);
    return [radius * Math.cos(a), radius * Math.sin(a), inner ? 2 + z * 56 / 58 : z];
  };
  const quad = (a: number[], b: number[], c: number[], d: number[]) => positions.push(...a, ...b, ...c, ...a, ...c, ...d);
  for (let i = 0; i < sectors; i++) {
    for (let j = 0; j < rings; j++) {
      quad(point(i,j,false), point(i+1,j,false), point(i+1,j+1,false), point(i,j+1,false));
      quad(point(i,j,true), point(i,j+1,true), point(i+1,j+1,true), point(i+1,j,true));
    }
    quad(point(i,rings,false), point(i+1,rings,false), point(i+1,rings,true), point(i,rings,true));
    positions.push(0,0,0, ...point(i+1,0,false), ...point(i,0,false));
    positions.push(0,0,2, ...point(i,0,true), ...point(i+1,0,true));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions,3));
  geometry.computeVertexNormals();
  return new THREE.Mesh(geometry);
}
