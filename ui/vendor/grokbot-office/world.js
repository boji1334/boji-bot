/*! Adapted from Charonyuu/grokbot-office, MIT. See LICENSE and UPSTREAM.json. */
// Original Boji adaptation: a warm Chinese studio, with functional break stations.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { studioClockReading } from '../../lib/office-clock.js';
import { chooseRestSpot, roomRoute } from '../../lib/office-life.js';
import { createStudioSurfaces } from '../../lib/office-surfaces.js';
import { BilliardsGame, POOL } from '../../lib/office-billiards.js';

export const W = 30, D = 20, H = 7.5;
const WALL_H = H - 0.5;
export const LANE_X = 5; // free column between the desks and the lounge
const LIFT = 34; // how far a floor rises when the building is cut open below it

const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...o });
const M = {
  top: mat(0xf6f6f3, { roughness: 0.95 }),
  edge: mat(0xd9d9d6),
  wall: mat(0xfafaf9, { roughness: 0.95 }),
  frame: mat(0x1c1c1e, { roughness: 0.45, metalness: 0.3 }),
  band: mat(0x2b3038, { roughness: 0.15, metalness: 0.4 }),
  glass: new THREE.MeshStandardMaterial({ color: 0xeef3f6, roughness: 0.05, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }),
  desk: mat(0xf1eadb, { roughness: 0.6 }),
  stool: mat(0xffffff, { roughness: 0.5 }),
  laptop: mat(0xc6c7cb, { roughness: 0.35, metalness: 0.6 }),
  sofa: mat(0xf3f2ee, { roughness: 0.9 }),
  leather: mat(0x2a2a2d, { roughness: 0.45 }),
  pot: mat(0xfbfbfb, { roughness: 0.45 }),
  trunk: mat(0x6b5a48),
  leaves: [mat(0x86b36f), mat(0x6a9a5a), mat(0x9cc483)],
  counter: mat(0xefe8d7, { roughness: 0.6 }),
  lift: mat(0x8d8d90, { roughness: 0.5 }),
  rug: mat(0xd7dcd8, { roughness: 1 }),
  books: [mat(0x718594), mat(0xb8aa91), mat(0x97a995), mat(0xd7cdbd)],
  wood: mat(0x71523a),
  jade: mat(0x728476),
  poolfelt: mat(0x416d61, {roughness:1}),
  poolrail: mat(0x2d4b40, {roughness:.95}),
  poolpocket: mat(0x111713, {roughness:1}),
  brass: mat(0xb59a64, {metalness:.35, roughness:.55}),
  paper: mat(0xf2e6cb, {emissive:0xe1bc7a, emissiveIntensity:.10}),
  light: mat(0xeee4ca, { emissive: 0xd9bd88, emissiveIntensity: 0.28, roughness: 0.7 }),
};

let surfaces;
function prepareSurfaces() {
  if (surfaces) return;
  surfaces = createStudioSurfaces();
  for (const key of ['top', 'desk', 'wood', 'counter']) M[key].map = surfaces.wood;
  for (const key of ['sofa', 'leather', 'rug', 'poolfelt', 'poolrail']) M[key].map = surfaces.fiber;
  M.wood.roughness = .87; M.desk.roughness = .82;
  M.sofa.roughness = 1; M.leather.roughness = .95;
}

function shade(m) {
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function box(w, h, d, material, x, y, z, r = 0) {
  const geo = r > 0 ? new RoundedBoxGeometry(w, h, d, 2, r) : new THREE.BoxGeometry(w, h, d);
  // Reuse the same tiny maps, with physical-scale UVs instead of toy-size grain.
  if (material.map && (material === M.wood || material === M.desk || material === M.counter)) {
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * Math.max(w, d) / 3, uv.getY(i) * Math.max(h, d) / 2);
  }
  const m = shade(new THREE.Mesh(geo, material));
  m.position.set(x, y, z);
  return m;
}

function cyl(rt, rb, h, material, x, y, z, seg = 20) {
  const m = shade(new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), material));
  m.position.set(x, y, z);
  return m;
}

function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function windowWall(len) {
  const g = new THREE.Group();
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(len, WALL_H), M.glass);
  glass.position.y = WALL_H / 2;
  g.add(glass);
  g.add(box(len, 0.14, 0.2, M.frame, 0, 0.07, 0));
  g.add(box(len, 0.14, 0.2, M.frame, 0, WALL_H - 0.07, 0));
  g.add(box(len, 0.08, 0.08, M.frame, 0, 1.2, 0.25));
  const n = Math.round(len / 3);
  for (let i = 0; i <= n; i++) g.add(box(0.12, WALL_H, 0.2, M.frame, -len / 2 + (i * len) / n, WALL_H / 2, 0));
  return g;
}

function plant(x, z, s = 1) {
  const g = new THREE.Group();
  const r = rng(Math.round(x * 97 + z * 31));
  g.add(cyl(0.42, 0.34, 0.85, M.pot, 0, 0.425, 0));
  g.add(cyl(0.05, 0.07, 1.4, M.trunk, 0, 1.4, 0, 8));
  const leafGeo = new THREE.SphereGeometry(1, 12, 9);
  for (let i = 0; i < 11; i++) {
    const a = r() * Math.PI * 2, d = 0.15 + r() * 0.5;
    const leaf = shade(new THREE.Mesh(leafGeo, M.leaves[i % 3]));
    leaf.scale.setScalar(0.3 + r() * 0.25);
    leaf.position.set(Math.cos(a) * d, 2.1 + r() * 0.8, Math.sin(a) * d);
    g.add(leaf);
  }
  g.position.set(x, 0, z);
  g.scale.setScalar(s);
  return g;
}

function teamScreen(team, number) {
  const c = document.createElement('canvas');
  c.width = 768; c.height = 384;
  const x = c.getContext('2d');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const g = new THREE.Group();
  g.add(box(6.7, 3.5, 0.12, M.frame, 0, 0, -0.08));
  const face = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 3.2), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
  g.add(face);
  g.userData.tex = tex;
  const clock = g.userData.clock = { second: null, time: '', date: '', updates: 0 };
  clock.update = now => {
    const reading = studioClockReading(now);
    if (clock.second === reading.second) return false;
    Object.assign(clock, reading); clock.updates++;
    x.fillStyle = '#18232d'; x.fillRect(0, 0, 768, 384);
    x.fillStyle = '#9daeba'; x.font = '500 25px system-ui, sans-serif';
    x.fillText('BOJI STUDIO', 48, 64);
    x.textAlign = 'right'; x.fillText('UTC+08:00', 720, 64); x.textAlign = 'left';
    x.fillStyle = '#f0f5f3'; x.font = '500 116px ui-monospace, Consolas, monospace';
    x.fillText(reading.time, 48, 224, 672);
    x.fillStyle = '#526975'; x.fillRect(48, 265, 672, 2);
    x.fillStyle = '#a5b4be'; x.font = '400 29px system-ui, sans-serif';
    x.fillText(reading.date, 48, 325, 672);
    tex.needsUpdate = true;
    return true;
  };
  clock.update(Date.now());
  return g;
}

// Melt every static mesh under `root` into one mesh per material, so a floor
// costs about fifteen draw calls instead of hundreds. Meshes marked keep stay.
function bake(root) {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const buckets = new Map();
  const melted = [];
  root.traverse((o) => {
    if (!o.isMesh || o.userData.keep || Array.isArray(o.material)) return;
    let g = o.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
    if (g.index) g = g.toNonIndexed();
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
    if (!buckets.has(o.material)) buckets.set(o.material, { geos: [], cast: o.castShadow, receive: o.receiveShadow });
    buckets.get(o.material).geos.push(g);
    melted.push(o);
  });
  for (const o of melted) {
    o.removeFromParent();
    o.geometry.dispose();
  }
  for (const [material, b] of buckets) {
    const m = new THREE.Mesh(mergeGeometries(b.geos), material);
    m.castShadow = b.cast;
    m.receiveShadow = b.receive;
    root.add(m);
    for (const g of b.geos) g.dispose();
  }
}

// A floor seen from outside: white shell with one dark ribbon window.
function facade() {
  const g = new THREE.Group();
  const t = 0.3;
  g.add(box(W + 0.6, WALL_H, t, M.wall, 0, WALL_H / 2, D / 2 + 0.15));
  g.add(box(W + 0.6, WALL_H, t, M.wall, 0, WALL_H / 2, -D / 2 - 0.15));
  g.add(box(t, WALL_H, D + 0.6, M.wall, W / 2 + 0.15, WALL_H / 2, 0));
  g.add(box(t, WALL_H, D + 0.6, M.wall, -W / 2 - 0.15, WALL_H / 2, 0));
  g.add(box(W + 0.4, WALL_H, D + 0.4, M.wall, 0, WALL_H / 2, 0));
  const bh = 2.4, by = 3.7;
  g.add(box(W + 0.7, bh, 0.1, M.band, 0, by, D / 2 + 0.32));
  g.add(box(0.1, bh, D + 0.7, M.band, W / 2 + 0.32, by, 0));
  for (let x = -W / 2 + 3; x < W / 2; x += 3) g.add(box(0.14, bh, 0.06, M.wall, x, by, D / 2 + 0.39));
  for (let z = -D / 2 + 2.5; z < D / 2; z += 2.5) g.add(box(0.06, bh, 0.14, M.wall, W / 2 + 0.39, by, z));
  return g;
}

export class Floor {
  constructor(team, number, count = 20, onInvalidate = () => {}) {
    prepareSurfaces(); this.onInvalidate=onInvalidate;
    this.team=team; this.number=number; this.textures=[]; this.obstacles=[]; this.motion=[];
    this.group=new THREE.Group(); this.inner=new THREE.Group(); this.facade=facade(); this.facade.visible=false; this.group.add(this.inner,this.facade);
    const g=this.inner;
    const slabGeometry=new THREE.BoxGeometry(W+.8,.4,D+.8);
    const floorUv=slabGeometry.attributes.uv;
    for(let i=0;i<floorUv.count;i++)floorUv.setXY(i,floorUv.getX(i)*5,floorUv.getY(i)*7);
    this.slab=new THREE.Mesh(slabGeometry,[M.edge,M.edge,M.top,M.edge,M.edge,M.edge]);this.slab.position.y=-.2;this.slab.receiveShadow=true;this.slab.userData.team=team;this.group.add(this.slab);
    g.add(box(.25,WALL_H,D,M.wall,-15,WALL_H/2,0));
    // Quiet timber-framed glazing, with continuous rectangular joinery.
    g.add(box(30,.9,.18,M.wall,0,.45,-10));g.add(box(30,.10,.22,M.wood,0,.08,-9.9));
    const win=windowWall(W);win.position.z=-10;g.add(win);
    g.add(box(30,.055,.055,M.wood,0,5.25,-9.84));
    this.calligraphy();
    this.screen=teamScreen(team,number);this.screen.position.set(-14.8,3.9,-1.5);this.screen.rotation.y=Math.PI/2;g.add(this.screen);
    this.seats=[];this.lanes=[];this.rest=[];
    const compact=count>8, columns=compact?4:2, rows=Math.ceil(Math.max(8,count)/columns);
    for(let i=0;i<Math.max(8,count);i++){
      const x=compact?-11+(i%columns)*3.4:-8.8+(i%columns)*6.0;
      const z=compact?-7.6+Math.floor(i/columns)*3.1:-7.1+Math.floor(i/columns)*3.6;
      this.workstation(x,z,compact?2.65:3.75);
    }
    this.buildChairs();
    this.library();this.lounge();this.poolTable();this.studioDetails();this.spawn=new THREE.Vector3(2.9,0,8.6);
    bake(this.inner);bake(this.facade);this.facade.traverse(o=>{o.userData.team=team;});
  }
  block(x,z,w,d){this.obstacles.push({minX:x-w/2,maxX:x+w/2,minZ:z-d/2,maxZ:z+d/2});}
  spot(activity,x,y,z,face,ax=x,az=z){this.rest.push({activity,pos:new THREE.Vector3(x,y,z),approach:new THREE.Vector3(ax,0,az),face,taken:null});}
  contact(x,z,w,d) {
    const m=new THREE.Mesh(new THREE.PlaneGeometry(w,d),surfaces.contactMaterial);
    m.rotation.x=-Math.PI/2;m.position.set(x,.034,z);m.renderOrder=1;this.inner.add(m);
  }
  calligraphy() {
    // The user's original work, photographically restored, not generated lettering.
    // Mounted on the left wall, in the gap between the clock and the back corner.
    const mount=new THREE.Group();mount.position.set(-14.78,4.05,-7.55);mount.rotation.y=Math.PI/2;
    mount.add(box(2.56,4.90,.09,M.wood,0,0,-.075,.035));
    mount.add(box(2.41,4.75,.025,M.sofa,0,0,-.018,.015));
    const material=new THREE.MeshStandardMaterial({color:0xffffff,roughness:1,metalness:0});
    const picture=new THREE.Mesh(new THREE.PlaneGeometry(2.10,4.24),material);
    picture.position.z=.006;mount.add(picture);this.inner.add(mount);
    this.artwork={ready:false,placement:'left-wall-clock-right',source:'user-restored-calligraphy',width:2.10,height:4.24,frame:mount,material};
    const texture=new THREE.TextureLoader().load('/amb/static/assets/office/boji-office-print.svg',()=>{
      if(this.disposed){texture.dispose();return;}
      // Bound GPU storage; the original photo stays at its delivered resolution on disk.
      const canvas=document.createElement('canvas');canvas.width=512;canvas.height=1024;
      canvas.getContext('2d').drawImage(texture.image,0,0,512,1024);texture.image=canvas;
      texture.needsUpdate=true;this.artwork.ready=true;this.onInvalidate();
    },undefined,()=>{if(!this.disposed){this.artwork.error=true;this.onInvalidate();}});
    texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=4;material.map=texture;this.textures.push(texture);
  }
  workstation(x,z,width){
    const g=this.inner;
    g.add(box(width,.095,1.35,M.desk,x,1.15,z,.035));
    // Thin powder-coated open frames, a real apron and room for knees.
    for(const dx of [-1,1]){
      const legX=x+dx*(width/2-.24);
      for(const dz of [-.46,.46])g.add(box(.085,1.08,.085,M.frame,legX,.54,z+dz,.014));
      g.add(box(.09,.06,1.02,M.frame,legX,.12,z,.015));
    }
    g.add(box(width-.45,.11,.08,M.wood,x,.98,z-.50));this.block(x,z,width,1.35);this.contact(x,z+.25,width+.55,2.25);
    g.add(box(1.42,.012,.83,M.leather,x,1.207,z+.10,.035));
    g.add(box(.88,.035,.62,M.laptop,x,1.24,z+.18,.025));
    for(let row=0;row<4;row++)g.add(box(.63,.006,.018,M.frame,x,1.261,z+.03+row*.07));
    g.add(box(.22,.004,.12,M.leather,x,1.262,z+.39,.012));
    const hinge=new THREE.Group();hinge.position.set(x,1.26,z-.1);hinge.rotation.x=.16;
    hinge.add(box(.88,.58,.035,M.laptop,0,.29,0,.025));
    const display=new THREE.Mesh(new THREE.PlaneGeometry(.78,.47),new THREE.MeshStandardMaterial({color:0x596c5c,map:surfaces.screen,emissiveMap:surfaces.screen,roughness:.85,emissive:0x000000}));display.position.set(0,.29,.025);display.userData.keep=true;hinge.add(display);g.add(hinge);
    g.add(box(.35,.025,.3,M.books[this.seats.length%4],x-.93,1.24,z+.17,.015));
    g.add(box(.29,.008,.25,M.stool,x-.93,1.257,z+.17));
    // A small grounded task lamp, not a suspended plastic ornament.
    if(this.seats.length%2===0){
      g.add(cyl(.13,.13,.025,M.frame,x+width/2-.29,1.218,z-.25,12));
      g.add(box(.035,.50,.035,M.frame,x+width/2-.29,1.48,z-.25));
      g.add(box(.40,.045,.18,M.frame,x+width/2-.43,1.73,z-.25,.015));
      g.add(box(.31,.012,.12,M.light,x+width/2-.43,1.703,z-.25));
    }
    const seatZ=z+.97;this.block(x,seatZ+.12,1.0,1.20);
    const chair={x,z:seatZ,slide:.22,swivel:.10,targetSlide:.22,targetSwivel:.10};
    this.seats.push({pos:new THREE.Vector3(x,.67,seatZ),face:Math.PI,lane:seatZ+1.55,display,chair,keyboard:{height:1.28,reach:.55},approach:new THREE.Vector3(x+1.0,0,seatZ+.70)});this.lanes.push(seatZ+1.55);
  }
  ergonomicChair(){
    const g=new THREE.Group();
    g.add(cyl(.055,.075,.40,M.frame,0,.3,0,8));
    for(let i=0;i<5;i++){
      const a=i*Math.PI*2/5,spoke=box(.045,.045,.48,M.frame,Math.sin(a)*.23,.13,Math.cos(a)*.23,.012);spoke.rotation.y=a;g.add(spoke);
      const wheel=cyl(.065,.065,.08,M.leather,Math.sin(a)*.46,.07,Math.cos(a)*.46,8);wheel.rotation.z=Math.PI/2;g.add(wheel);
    }
    g.add(box(.85,.13,.78,M.leather,0,.58,0,.065));
    // Continuous upholstered mesh back with lumbar support, instead of ladder slats.
    const back=new THREE.Group();back.position.set(0,1.08,-.37);back.rotation.x=.09;
    back.add(box(.74,.77,.085,M.frame,0,0,0,.06));back.add(box(.66,.67,.025,M.leather,0,0,.053,.055));
    back.add(box(.56,.15,.085,M.leather,0,-.20,.08,.055));g.add(back);
    g.add(box(.48,.16,.13,M.leather,0,1.57,-.43,.06));
    for(const dx of [-.48,.48]){g.add(box(.045,.37,.045,M.frame,dx,.76,0));g.add(box(.12,.06,.45,M.leather,dx,.98,.03,.025));}
    return g;
  }
  buildChairs(){
    // One chair prototype, two instanced material batches for the whole floor.
    // Pulling a chair out does not add a separate draw call for every wheel.
    const prototype=this.ergonomicChair();bake(prototype);this.chairTransform=new THREE.Object3D();
    this.chairMeshes=prototype.children.filter(o=>o.isMesh).map(o=>{
      const mesh=new THREE.InstancedMesh(o.geometry,o.material,this.seats.length);
      mesh.userData.keep=true;mesh.castShadow=mesh.receiveShadow=true;mesh.frustumCulled=false;this.inner.add(mesh);return mesh;
    });
    this.updateChairs(0,false);
  }
  updateChairs(dt,active){
    let dirty=false;
    for(const [i,seat]of this.seats.entries()){
      const c=seat.chair;if(!active&&c.drawn&&c.lastTargetSlide===c.targetSlide&&c.lastTargetSwivel===c.targetSwivel)continue;
      const slide=active?THREE.MathUtils.damp(c.slide,c.targetSlide,8,dt):c.targetSlide,swivel=active?THREE.MathUtils.damp(c.swivel,c.targetSwivel,8,dt):c.targetSwivel;
      c.lastTargetSlide=c.targetSlide;c.lastTargetSwivel=c.targetSwivel;
      if(c.drawn&&Math.abs(slide-c.slide)<.00001&&Math.abs(swivel-c.swivel)<.00001)continue;
      c.slide=slide;c.swivel=swivel;c.drawn=true;dirty=true;
      const t=this.chairTransform;t.position.set(c.x,0,c.z+slide);t.rotation.set(0,Math.PI+swivel,0);t.updateMatrix();
      for(const mesh of this.chairMeshes)mesh.setMatrixAt(i,t.matrix);
    }
    if(dirty)for(const mesh of this.chairMeshes)mesh.instanceMatrix.needsUpdate=true;
  }
  library(){
    const g=this.inner;
    // Reachable bookshelf, plus a real reading bench rather than a decorative prop.
    g.add(box(.17,3.7,4.6,M.wood,-14.62,1.85,6.1));this.block(-14.23,6.1,.9,4.7);
    for(const z of [3.78,8.42])g.add(box(.85,3.7,.1,M.wood,-14.22,1.85,z));
    for(let row=0;row<4;row++){const y=.18+row*1.13;g.add(box(.85,.08,4.6,M.wood,-14.22,y,6.1));if(row===3)continue;for(let i=0;i<10;i++){const h=.48+(i*7+row*3)%5*.07;g.add(box(.48,h,.21,M.books[(i+row)%4],-14.12,y+.07+h/2,4.02+i*.43));}}
    this.contact(-14.12,6.1,1.6,5.1);
    for(const z of [4.6,6.2,7.8])this.spot('browse',-12.85,0,z,-Math.PI/2,-12, z);
    g.add(box(6,.18,1.0,M.wood,-7.4,.46,8.45,.04));g.add(box(5.7,.11,.83,M.sofa,-7.4,.61,8.45,.04));g.add(box(6,.55,.15,M.wood,-7.4,.88,8.98,.03));
    for(const x of [-9.6,-5.2])for(const z of [8.1,8.8])g.add(box(.13,.42,.13,M.wood,x,.22,z));this.block(-7.4,8.5,6.2,1.2);this.contact(-7.4,8.5,6.5,1.7);
    for(const x of [-9.3,-7.4,-5.5])this.spot('read',x,.70,8.32,Math.PI,x,7.15);
    for(const x of [-11.25,-2.7])this.spot('read',x,0,8.4,Math.PI,x,7.1);
  }
  lounge(){
    const g=this.inner;
    // Tea table, Yixing-style pot and porcelain cups; no espresso bar.
    g.add(box(6,.92,.86,M.wood,10.4,.46,-9.1,.045));g.add(box(6.1,.09,.96,M.desk,10.4,.96,-9.1,.025));this.block(10.4,-9.1,6.1,.95);
    g.add(cyl(1.27,1.27,.12,M.wood,10.4,1.04,-6.8,28));g.add(cyl(.15,.27,.99,M.wood,10.4,.50,-6.8,10));this.block(10.4,-6.8,2.54,2.54);
    g.add(box(1.1,.04,.70,M.brass,10.4,1.13,-6.8,.025));g.add(cyl(.22,.25,.26,M.trunk,10.4,1.28,-6.85,14));g.add(cyl(.24,.24,.035,M.trunk,10.4,1.43,-6.85,14));
    const spout=cyl(.05,.09,.30,M.trunk,10.64,1.32,-6.85,8);spout.rotation.z=-.8;g.add(spout);
    for(const x of [9.98,10.84])g.add(cyl(.10,.07,.13,M.stool,x,1.24,-6.5,12));
    for(const [x,z,face] of [[8.25,-6.8,Math.PI/2],[12.55,-6.8,-Math.PI/2],[10.4,-4.65,Math.PI]]){
      const c=new THREE.Group();c.position.set(x,0,z);c.rotation.y=face;c.add(box(.88,.13,.8,M.wood,0,.57,0,.04));c.add(box(.80,.08,.73,M.jade,0,.67,0,.04));c.add(box(.91,.19,.12,M.wood,0,1.19,-.37,.045));for(const dx of [-.35,.35])c.add(box(.065,.58,.065,M.wood,dx,.91,-.34));for(const dx of [-.35,.35])for(const dz of [-.3,.3])c.add(box(.065,.58,.065,M.wood,dx,.29,dz));g.add(c);this.spot('tea',x,.73,z,face,x, z+1.0);
    }
    for(const x of [8.0,12.8])this.spot('tea',x,0,-8.0,Math.PI,x,-7.4);
    // Cabinet doors, recessed plinth and a small linen-shade lamp on its top.
    for(const x of [8.43,10.4,12.37]){
      g.add(box(1.85,.68,.035,M.desk,x,.50,-8.65,.018));
      g.add(box(.24,.025,.045,M.frame,x,.66,-8.62,.01));
    }
    g.add(cyl(.20,.23,.045,M.wood,12.5,1.03,-9.10,16));
    g.add(cyl(.035,.045,.65,M.frame,12.5,1.36,-9.10,8));
    g.add(cyl(.36,.43,.60,M.paper,12.5,1.72,-9.10,28));
    g.add(cyl(.36,.36,.025,M.stool,12.5,2.03,-9.10,28));
    this.contact(10.4,-6.8,3.35,3.35);

    // Lounge now faces inward from the front edge, leaving the middle for pool.
    const sx=9.8,sz=8.05;
    g.add(box(5.5,.16,1.8,M.wood,sx,.26,sz,.045));
    g.add(box(5.5,.69,.15,M.wood,sx,.80,sz+.83,.035));
    for(const x of [8.05,9.8,11.55]){
      g.add(box(1.72,.28,1.65,M.sofa,x,.49,sz,.115));
      const cushion=box(1.67,.63,.25,M.sofa,x,.93,sz+.60,.10);cushion.rotation.x=.12;g.add(cushion);
    }
    for(const x of [7.55,12.05]){const pillow=box(.45,.36,.68,M.jade,x,.82,sz-.10,.14);pillow.rotation.z=x<9?-.14:.14;g.add(pillow);}
    this.contact(sx,sz,6.3,2.6);
    for(const x of [7.05,12.55]){g.add(box(.18,.73,1.85,M.wood,x,.72,sz,.045));g.add(box(.20,.13,1.85,M.wood,x,1.12,sz,.04));}
    for(const x of [7.5,12.1])for(const z of [sz-.6,sz+.6])g.add(box(.18,.24,.18,M.wood,x,.12,z));
    this.block(sx,sz,5.7,1.9);
    for(const x of [8.1,9.8,11.5])this.spot('nap',x,.69,sz-.25,Math.PI,x,6.4);
    g.add(box(2.1,.1,.85,M.wood,9.8,.61,5.55,.08));
    for(const x of [8.95,10.65])g.add(box(.1,.58,.65,M.wood,x,.29,5.55));
    this.block(9.8,5.55,2.1,.85);this.contact(9.8,5.55,3,1.4);
    for(const x of [6.9,12.9]){
      const z=5.65;
      g.add(box(1.14,.12,1.0,M.wood,x,.55,z,.06));g.add(box(1.03,.16,.91,M.jade,x,.68,z,.07));g.add(box(1.14,.45,.12,M.wood,x,.94,z-.47,.03));
      for(const dx of [-.45,.45])for(const dz of [-.36,.36])g.add(box(.075,.50,.075,M.wood,x+dx,.25,z+dz));
      for(const dx of [-.45,.45])g.add(box(.07,.55,.07,M.wood,x+dx,.75,z-.43));
      this.block(x,z,1.14,1.0);this.spot('relax',x,.79,z,0,x,z+1.05);
    }
  }
  poolTable(){
    const g=this.inner,cx=POOL.x,cz=POOL.z;
    this.billiards=new BilliardsGame();this.poolTransform=new THREE.Object3D();
    // Open space on all sides, well away from either corner and the desk aisles.
    g.add(box(5.58,.34,2.96,M.wood,cx,.91,cz,.08));
    g.add(box(5.08,.08,2.48,M.frame,cx,1.11,cz,.035));
    g.add(box(5,.035,2.4,M.poolfelt,cx,POOL.height-.0175,cz,.025));
    for(const dx of [-2.10,2.10])for(const dz of [-.9,.9]){
      g.add(cyl(.22,.17,.78,M.wood,cx+dx,.42,cz+dz,10));g.add(cyl(.20,.20,.06,M.frame,cx+dx,.04,cz+dz,10));
    }
    for(const dz of [-1.35,1.35]){
      g.add(box(5.58,.13,.30,M.wood,cx,1.22,cz+dz,.055));
      for(const dx of [-1.28,1.28])g.add(box(2.24,.085,.10,M.poolrail,cx+dx,1.225,cz+Math.sign(dz)*1.205,.025));
    }
    for(const dx of [-2.65,2.65]){
      g.add(box(.30,.13,2.65,M.wood,cx+dx,1.22,cz,.055));
      g.add(box(.10,.085,2.05,M.poolrail,cx+Math.sign(dx)*2.505,1.225,cz,.025));
    }
    for(const [x,z]of [[-2.5,-1.2],[0,-1.2],[2.5,-1.2],[-2.5,1.2],[0,1.2],[2.5,1.2]])g.add(cyl(.17,.14,.025,M.poolpocket,cx+x,1.292,cz+z,16));
    // Small rail sights, two spare cues on the lower rail and a real open undercarriage.
    for(const x of [-1.82,-1.2,-.6,.6,1.2,1.82])for(const dz of [-1.36,1.36])g.add(cyl(.025,.025,.008,M.stool,cx+x,1.291,cz+dz,6));
    g.add(box(4.25,.10,.10,M.wood,cx,.35,cz));
    for(const z of [-.14,.14]){const cue=cyl(.021,.032,2.35,M.desk,cx,.67,cz+z,8);cue.rotation.z=Math.PI/2;g.add(cue);}
    this.block(cx,cz,5.6,3.0);this.contact(cx,cz,6.4,3.8);
    this.spot('billiards',cx-3.85,0,cz,Math.PI/2,cx-3.85,cz+2.3);
    this.spot('billiards',cx+3.85,0,cz,-Math.PI/2,cx+3.85,cz+2.3);
    this.poolBalls=new THREE.InstancedMesh(new THREE.SphereGeometry(POOL.radius,12,8),new THREE.MeshStandardMaterial({color:0xffffff,roughness:.28,metalness:.02}),16);
    this.poolBalls.userData.keep=true;this.poolBalls.castShadow=true;this.poolBalls.frustumCulled=false;g.add(this.poolBalls);
    this.billiards.balls.forEach((b,i)=>this.poolBalls.setColorAt(i,new THREE.Color(b.color)));
    this.updatePoolMeshes();
  }
  updatePoolMeshes(){
    if (this.poolRevision === this.billiards.ballRevision) return;
    this.poolRevision = this.billiards.ballRevision;
    const t=this.poolTransform;
    for(const b of this.billiards.balls){
      t.position.set(POOL.x+b.x,POOL.height+POOL.radius-b.sink*.30,POOL.z+b.z);
      t.rotation.set(b.spinX,0,b.spinZ);t.scale.setScalar(b.pocketed?Math.max(.001,1-b.sink):1);t.updateMatrix();this.poolBalls.setMatrixAt(b.id,t.matrix);
    }
    this.poolBalls.instanceMatrix.needsUpdate=true;
  }
  studioDetails(){
    const g=this.inner;this.decorations=['bookshelf','reading-bench','paper-shade-lamp','tea-service','daybed','billiards-table','ergonomic-chairs','lattice-windows','user-calligraphy','natural-materials'];
    // Staggered, narrow plank joints. Grain is a single shared 512x256 map.
    for(let row=0;row<18;row++){
      const z=-9.6+row*1.1;
      g.add(box(29.65,.003,.012,M.counter,0,.005,z));
      for(let x=-13+(row%3)*2.1;x<15;x+=6.3)g.add(box(.012,.003,1.1,M.counter,x,.005,z+.55));
    }
    for(const z of [-5.0,2.2])g.add(box(13,.009,5.95,M.rug,-6.1,.012,z,.08));
    g.add(box(7.1,.012,4.6,M.rug,9.8,.016,6.9,.10));
    // Two tiny animated bamboo crowns; no new lights, textures or physics engine.
    for(const [x,z] of [[5.65,-8.75],[14.05,7.8]]){
      g.add(cyl(.36,.28,.68,M.pot,x,.34,z,12));this.block(x,z,.8,.8);
      const crown=new THREE.Group();crown.position.set(x,.68,z);
      for(let i=0;i<3;i++){const stem=cyl(.035,.045,2.7+i*.2,M.jade,(i-1)*.16,1.35,0,6);crown.add(stem);for(let j=0;j<2;j++){const leaf=new THREE.Mesh(new THREE.SphereGeometry(1,6,4),M.leaves[(i+j)%3]);leaf.scale.set(.48,.055,.14);leaf.position.set((j?1:-1)*.29,1.6+i*.35+j*.3,0);leaf.rotation.z=(j?1:-1)*.35;crown.add(leaf);}}
      bake(crown);crown.traverse(o=>{if(o.isMesh){o.userData.keep=true;o.castShadow=false;}});g.add(crown);this.motion.push(crown);
    }
    // Reserve unobstructed standing rest points for a full twenty-person floor.
    for(const x of [3.8,5.0,1.8,.4])this.spot('relax',x,0,8.7,0,x,7.5);
  }
  update(dt,t,active){if(active)for(let i=0;i<this.motion.length;i++)this.motion[i].rotation.z=Math.sin(t*.65+i*2)*.012;this.updateChairs(dt,active);if(active)this.updatePoolMeshes();}
  updateClock(now){return this.screen.userData.clock.update(now);}
  setClosed(closed){this.inner.visible=!closed;this.facade.visible=closed;}
  claimRest(id,preferred,excluded){const i=chooseRestSpot(this.rest,id,-1,preferred,excluded);if(i>=0)this.rest[i].taken=id;return i;}
  moveRest(id,preferred,excluded){const old=this.rest.findIndex(s=>s.taken===id),i=chooseRestSpot(this.rest,id,old,preferred,excluded);if(i>=0&&i!==old){this.releaseRest(id);this.rest[i].taken=id;}return i;}
  releaseRest(id){for(const r of this.rest)if(r.taken===id)r.taken=null;}
  route(from,to,approach,exit){
    const points=[],start=exit||from,end=approach||to;
    if(exit&&from.distanceTo(exit)>.05)points.push(new THREE.Vector3(exit.x,0,exit.z));
    const path=roomRoute(start,end,this.obstacles);
    if(!path.length&&Math.hypot(start.x-end.x,start.z-end.z)>.05)return [];
    points.push(...path.map(p=>new THREE.Vector3(p.x,0,p.z)));
    if(Math.hypot(end.x-to.x,end.z-to.z)>.05)points.push(new THREE.Vector3(to.x,0,to.z));
    return points;
  }
  dispose(){
    this.disposed=true;this.poolBalls.dispose();this.chairMeshes.forEach(m=>m.dispose());
    const shared=new Set([...Object.values(M).flat(),surfaces?.contactMaterial]),geos=new Set(),mats=new Set();this.group.traverse(o=>{if(o.geometry)geos.add(o.geometry);for(const m of [].concat(o.material||[]))if(!shared.has(m))mats.add(m);});geos.forEach(g=>g.dispose());mats.forEach(m=>m.dispose());this.screen.userData.tex.dispose();this.textures.forEach(t=>t.dispose());
  }
}

export class Building {
  constructor(scene) {
    this.root = new THREE.Group();
    scene.add(this.root);
    this.floors = new Map();
    this.order = [];
    this.key = '';
  }

  setTeams(teams) {
    const key = teams.join('\u0001');
    if (key === this.key) return false;
    this.key = key;
    for (const f of this.floors.values()) {
      f.group.removeFromParent();
      f.dispose();
    }
    this.floors.clear();
    this.order = teams.slice();
    teams.forEach((team, i) => {
      const f = new Floor(team, teams.length - i);
      f.group.position.y = (f.number - 1) * H;
      this.root.add(f.group);
      this.floors.set(team, f);
    });
    return true;
  }

  floor(team) {
    return this.floors.get(team);
  }

  get count() {
    return this.order.length;
  }

  // Cut the building open: floors above the focused one lift away, the higher ones first.
  showUpTo(team) {
    const top = team && this.floors.has(team) ? this.floors.get(team).number : Infinity;
    for (const f of this.floors.values()) {
      const away = f.number > top;
      if (away !== f.away) f.delay = away ? (this.count - f.number) * 0.07 : f.number * 0.06;
      f.away = away;
      if (!away) f.group.visible = true;
      // floors under the one you look at close up; opening is instant (covered by the
      // floors still above), closing waits until the floors above have come back down
      const closed = f.number < Math.min(top, this.count);
      if (!closed) f.setClosed(false);
      f.closeIn = closed ? 0.75 : -1;
    }
  }

  update(dt) {
    for (const f of this.floors.values()) {
      f.lift ??= 0;
      if (f.closeIn >= 0) { f.closeIn -= dt; if (f.closeIn < 0) f.setClosed(true); }
      if (f.delay > 0) { f.delay -= dt; continue; }
      const target = f.away ? LIFT : 0;
      f.lift += (target - f.lift) * (1 - Math.exp(-dt * 5.5));
      if (Math.abs(target - f.lift) < 0.01) f.lift = target;
      f.group.position.y = (f.number - 1) * H + f.lift;
      f.group.visible = !(f.away && f.lift > LIFT - 0.5);
    }
  }

  // Jump straight to the cut, no lift animation.
  snap() {
    for (const f of this.floors.values()) {
      f.delay = 0;
      f.lift = f.away ? LIFT : 0;
      if (f.closeIn >= 0) { f.closeIn = -1; f.setClosed(true); }
    }
    this.update(0);
  }

  slabs() {
    return [...this.floors.values()].filter((f) => !f.away && f.group.visible).flatMap((f) => (f.inner.visible ? [f.slab] : [f.slab, ...f.facade.children]));
  }
}

// Materials are shared by the baked static meshes, so a theme update does not rebuild geometry.
export function setWorldTheme(dark) {
  const colors=dark?{top:0xbdb5a6,edge:0x80796e,wall:0xd6d4ca,frame:0x383d3c,band:0x3c403e,desk:0xb5a18a,stool:0xe3e0d4,sofa:0xd8d7cc,leather:0x3d4644,pot:0xa7b1a6,counter:0xada38f,lift:0x625e55,wood:0x796349,jade:0x7d8a78,rug:0xa1a69a}
    :{top:0xe5dfd0,edge:0xb4ad9d,wall:0xf4f1e8,frame:0x424743,band:0x424743,desk:0xceba9b,stool:0xf3f1e9,sofa:0xeae7de,leather:0x48514b,pot:0xc3cbbf,counter:0xc8bfa9,lift:0x958d7b,wood:0x86694a,jade:0x8c9b85,rug:0xc4c8b8};
  for(const [key,color] of Object.entries(colors))M[key].color.set(color);
}

export function disposeWorldMaterials() {
  for (const material of Object.values(M).flat()) { material.dispose(); material.map=null; }
  if(surfaces){surfaces.dispose();surfaces=null;}
}
