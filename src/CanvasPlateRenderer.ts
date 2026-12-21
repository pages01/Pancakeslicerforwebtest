import * as THREE from "three";

// Orthographic-looking projection through the same perspective camera and
// controls as WebGL. This keeps the build plate usable on GPU-limited browsers.
export class CanvasPlateRenderer {
  readonly domElement = document.createElement("canvas");
  private readonly ctx: CanvasRenderingContext2D;
  private ratio = 1;

  constructor() {
    const ctx = this.domElement.getContext("2d", {alpha:false});
    if (!ctx) throw new Error("Canvas drawing is unavailable.");
    this.ctx = ctx;
  }
  setPixelRatio(ratio: number) { this.ratio = ratio; }
  setSize(width: number, height: number) {
    this.domElement.width = Math.max(1, Math.round(width * this.ratio));
    this.domElement.height = Math.max(1, Math.round(height * this.ratio));
    this.domElement.style.width = width + "px";
    this.domElement.style.height = height + "px";
  }
  dispose() { this.domElement.width = this.domElement.height = 1; }

  render(scene: THREE.Scene, camera: THREE.Camera) {
    const ctx = this.ctx, w = this.domElement.width, h = this.domElement.height;
    ctx.fillStyle = "#252627";
    ctx.fillRect(0,0,w,h);
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    const view = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    scene.traverseVisible(object => {
      if (!(object instanceof THREE.Mesh || object instanceof THREE.LineSegments)) return;
      const mesh = object instanceof THREE.Mesh;
      const material = Array.isArray(object.material) ? object.material[0] : object.material;
      if (material instanceof THREE.ShadowMaterial) return;
      const geometry: THREE.BufferGeometry = object.geometry;
      const position = geometry.getAttribute("position");
      if (!position) return;
      const m = new THREE.Matrix4().multiplyMatrices(view, object.matrixWorld).elements;
      const projected = new Float32Array(position.count * 3);
      for (let i = 0; i < position.count; i++) {
        const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
        const divisor = m[3]*x + m[7]*y + m[11]*z + m[15];
        projected[3*i] = w/2 * (1 + (m[0]*x+m[4]*y+m[8]*z+m[12])/divisor);
        projected[3*i+1] = h/2 * (1 - (m[1]*x+m[5]*y+m[9]*z+m[13])/divisor);
        projected[3*i+2] = (m[2]*x+m[6]*y+m[10]*z+m[14])/divisor;
      }
      const index = geometry.index;
      const count = index?.count ?? position.count;
      const offset = (i: number) => 3*(index ? index.getX(i) : i);
      if (!mesh) {
        ctx.beginPath();
        ctx.lineWidth = (object instanceof THREE.GridHelper ? .65 : .95)*this.ratio;
        ctx.strokeStyle = object instanceof THREE.GridHelper ? "#686c69" : material.color?.getStyle() || "#8aab98";
        ctx.globalAlpha = material.opacity ?? 1;
        const step = 2 * Math.max(1,Math.ceil(count/150000));
        for (let i=0;i+1<count;i+=step) {
          const a=offset(i), b=offset(i+1);
          ctx.moveTo(projected[a],projected[a+1]);ctx.lineTo(projected[b],projected[b+1]);
        }
        ctx.stroke();ctx.globalAlpha=1;
        return;
      }
      const faces: number[] = [];
      const step = 3 * Math.max(1,Math.ceil(count/300000));
      for (let i=0;i+2<count;i+=step) {
        const a=offset(i),b=offset(i+1),c=offset(i+2);
        const area=(projected[b]-projected[a])*(projected[c+1]-projected[a+1])-(projected[b+1]-projected[a+1])*(projected[c]-projected[a]);
        if (area < 0) faces.push(i);
      }
      const depth = (i:number) => projected[offset(i)+2]+projected[offset(i+1)+2]+projected[offset(i+2)+2];
      faces.sort((a,b)=>depth(b)-depth(a));
      const light = new THREE.Vector3(-.55,.84,.3).normalize();
      const shading = new THREE.Matrix3().getNormalMatrix(object.matrixWorld);
      const normals = geometry.getAttribute("normal");
      const n = new THREE.Vector3(), base: THREE.Color = material.color || new THREE.Color("#dfad45");
      const shades = Array.from({length:32},(_,i) => base.clone().multiplyScalar(.42 + i/22).getStyle());
      ctx.lineWidth=.6*this.ratio;ctx.lineJoin="round";
      for(const i of faces) {
        const a=offset(i),b=offset(i+1),c=offset(i+2);
        const cosine = normals ? n.fromBufferAttribute(normals,a/3).applyNormalMatrix(shading).dot(light) : .5;
        const color = shades[Math.max(0,Math.min(31,Math.round(12+19*cosine)))];
        ctx.fillStyle=color;ctx.strokeStyle=color;
        ctx.beginPath();ctx.moveTo(projected[a],projected[a+1]);ctx.lineTo(projected[b],projected[b+1]);ctx.lineTo(projected[c],projected[c+1]);ctx.closePath();
        ctx.fill();ctx.stroke();
      }
    });
  }
}
