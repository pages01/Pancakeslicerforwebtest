import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const context = {};
context.self = context;
context.TextEncoder = TextEncoder;
context.TextDecoder = TextDecoder;
context.Uint8Array = Uint8Array;
context.DataView = DataView;
vm.runInNewContext(readFileSync(new URL("../public/nonplanar-slant.js", import.meta.url), "utf8"), context);
const slant = context.PancakeNativeSlant;
assert.ok(slant, "native Slant module is exposed to the worker");

function cubeStl() {
  const vertices=[[0,0,0],[20,0,0],[20,20,0],[0,20,0],[0,0,20],[20,0,20],[20,20,20],[0,20,20]];
  const faces=[[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
  const output=new Uint8Array(84+faces.length*50),view=new DataView(output.buffer);
  view.setUint32(80,faces.length,true);
  let offset=84;
  for(const face of faces){
    offset+=12;
    for(const index of face)for(const value of vertices[index]){view.setFloat32(offset,value,true);offset+=4;}
    offset+=2;
  }
  return output;
}

const envelope={calibrated:true,boxes:[{min:[-1,-1,100],max:[1,1,110],nozzle:false}],margin:0,lateral_margin:0,contact_tolerance:0};
const prepared=slant.prepareStl(cubeStl(),{x:-10,y:-10,z:0},{
  layerHeight:0.2,firstLayer:0.2,nozzle:0.4,angle:10,direction:0,headSnapshot:{envelope}
});
assert.equal(prepared.meshBytes.byteLength,84+12*50);
assert.ok(prepared.choice.angleDeg>9.9&&prepared.choice.angleDeg<=10.01);
assert.ok(prepared.choice.morphLayers>=1);

const field=prepared.field;
for(const [x,y,z] of [[-5,-5,4],[0,0,8],[5,5,12],[-8,3,19]]){
  const level=field.phi(x,y,z),restored=field.zAt(x,y,level);
  assert.ok(Math.abs(restored-z)<1e-7,"phi/zAt round trip at "+x+","+y+","+z);
}

const source=["G21","G90","G28","G1 X5 Y5 Z2 F1200","G1 X10 Y5 E1 F600","G91","G1 X1 Y0 Z0.2 E1","G90","G92 E0",""].join("\n");
const restored=slant.restoreGcode(source,field);
assert.match(restored.gcode,/^; native_typescript_slant=1/m);
assert.equal(restored.convertedMoves,3);
assert.match(restored.gcode,/G1 X10 Y5 E1 F600 Z[-\d.]+/);
assert.ok(restored.report.includes("collision-repair verifier"));
assert.throws(()=>slant.restoreGcode("G21\nG90\nG2 X10 Y10 I5 J0\n",field),/arc or spline/);
assert.throws(()=>slant.restoreGcode("G20\nG1 X1 Y1 Z1\n",field),/millimetre/);
assert.throws(()=>slant.restoreGcode("G21\nG92 X0\n",field),/coordinate reset/);

console.log("Native Slant tests passed: STL warp, C++ field round-trip, G-code remapping, and unsafe-command refusal.");
