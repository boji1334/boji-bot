// Tiny deterministic material maps. No downloaded PBR packs or per-frame canvases.
import * as THREE from 'three';

function texture(canvas) {
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;
  return map;
}
function canvas(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return c;
}
export function createStudioSurfaces() {
  const grain = canvas(512, 256), gc = grain.getContext('2d');
  const pixels = gc.createImageData(512, 256);
  let seed = 713;
  for (let y = 0; y < 256; y++) for (let x = 0; x < 512; x++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const curl = Math.sin(x * Math.PI / 256) * 2.2 + Math.sin(x * Math.PI / 128) * .7;
    const vein = Math.sin(y * Math.PI / 8 + curl) * 3.3 + Math.sin(y * Math.PI / 2 + curl * 1.5) * 1.8;
    const value = 235 + vein + ((seed >>> 27) - 16) * .13;
    const p = (y * 512 + x) * 4;
    pixels.data[p] = value; pixels.data[p + 1] = value - 2; pixels.data[p + 2] = value - 5; pixels.data[p + 3] = 255;
  }
  gc.putImageData(pixels, 0, 0);
  const cloth = canvas(64, 64), fc = cloth.getContext('2d');
  const fibers = fc.createImageData(64, 64);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const value = 239 + ((x % 3 === 0) ? -7 : 1) + ((y % 3 === 0) ? -5 : 2);
    const p = (y * 64 + x) * 4;
    fibers.data[p] = fibers.data[p + 1] = fibers.data[p + 2] = value; fibers.data[p + 3] = 255;
  }
  fc.putImageData(fibers, 0, 0);
  const shade = canvas(64, 64), sc = shade.getContext('2d');
  const gradient = sc.createRadialGradient(32, 32, 3, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(32,27,20,.55)'); gradient.addColorStop(.48, 'rgba(32,27,20,.25)'); gradient.addColorStop(1, 'rgba(32,27,20,0)');
  sc.fillStyle = gradient; sc.fillRect(0, 0, 64, 64);
  // One shared, static screen map. Work feedback comes from its existing material.
  const screenCanvas = canvas(256, 160), sx = screenCanvas.getContext('2d');
  sx.fillStyle='#142621';sx.fillRect(0,0,256,160);
  sx.fillStyle='#263c33';sx.fillRect(0,0,256,19);sx.fillRect(0,19,40,141);
  for(let i=0;i<3;i++){sx.fillStyle=['#a9bfa6','#b7a579','#719c8d'][i];sx.fillRect(11+i*12,7,5,5);}
  for(let row=0;row<11;row++){
    sx.fillStyle='#425d50';sx.fillRect(11,30+row*10,16+(row%3)*4,3);
    for(let part=0;part<3;part++){sx.fillStyle=['#94b9a0','#c1b58f','#6d9b94'][(row+part)%3];sx.fillRect(52+part*54+(row%3)*4,30+row*10,24+((row*7+part*11)%22),3);}
  }
  sx.fillStyle='#bdd6bf';sx.fillRect(88,142,2,7);
  const wood = texture(grain), fiber = texture(cloth), contact = texture(shade), screen = texture(screenCanvas);
  screen.wrapS=screen.wrapT=THREE.ClampToEdgeWrapping;
  const contactMaterial = new THREE.MeshBasicMaterial({ map: contact, transparent: true, opacity: .31, depthWrite: false, toneMapped: false });
  return { wood, fiber, screen, contactMaterial, dispose() { wood.dispose(); fiber.dispose(); screen.dispose(); contact.dispose(); contactMaterial.dispose(); } };
}
