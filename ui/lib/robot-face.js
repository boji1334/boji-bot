// The same silhouette, shell and two eyes as the SVG portrait, with three eye states.
import * as THREE from 'three';
import {headPixel} from './bot-head-art.js';
const faces=new Map();
export function robotFaceTexture(p){
 if(!faces.has(p.key)){
  const width=96,height=288,pixels=new Uint8Array(width*height*4);
  for(let row=0;row<3;row++)for(let y=0;y<width;y++)for(let x=0;x<width;x++){
   const hex=headPixel((x+.5)/width*100,(y+.5)/width*100,p,row!==0);if(!hex)continue;
   const i=((height-1-(y+row*width))*width+x)*4;
   pixels[i]=parseInt(hex.slice(1,3),16);pixels[i+1]=parseInt(hex.slice(3,5),16);pixels[i+2]=parseInt(hex.slice(5,7),16);pixels[i+3]=255;
  }
  const base=new THREE.DataTexture(pixels,width,height,THREE.RGBAFormat);base.colorSpace=THREE.SRGBColorSpace;base.magFilter=base.minFilter=THREE.LinearFilter;base.generateMipmaps=false;base.needsUpdate=true;faces.set(p.key,base);
 }
 const texture=faces.get(p.key).clone();texture.repeat.y=1/3;texture.offset.y=2/3;texture.needsUpdate=true;return texture;
}
export function disposeRobotFaces(){for(const texture of faces.values())texture.dispose();faces.clear();}
