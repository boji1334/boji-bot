/*! Adapted from Charonyuu/grokbot-office, MIT. See LICENSE and UPSTREAM.json. */
// Original Boji adaptation: a warm Chinese studio, with functional break stations.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { studioClockReading } from '../../lib/office-clock.js';
import { chooseRestSpot, roomRoute } from '../../lib/office-life.js';
import { createStudioSurfaces } from '../../lib/office-surfaces.js';
import { BilliardsGame, POOL } from '../../lib/office-billiards.js';
import { RacketGame } from '../../lib/office-rally.js';

export const W = 30, D = 20, H = 7.5;
const WALL_H = H - 0.5;
export const LANE_X = 5; // free column between the desks and the lounge
const LIFT = 34; // how far a floor rises when the building is cut open below it

const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...o });
const M = {
  walnut: mat(0x563423),
  upholstery: mat(0x194643),
  acoustic: mat(0x778f83),
  court: mat(0x367667),
  table: mat(0x365f87),
  pingBall: mat(0xffa032, { emissive: 0xff8a16, emissiveIntensity: .46 }),
  feather: mat(0xfbfdfb, { emissive: 0xe8f5fb, emissiveIntensity: .21 }),
  line: mat(0xfff9e3),
  divider: mat(0x8ad9de, { transparent: true, opacity: .14, depthWrite: false, side: THREE.DoubleSide }),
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
  for (const key of ['top', 'desk', 'wood', 'counter', 'walnut']) M[key].map = surfaces.wood;
  for (const key of ['sofa', 'leather', 'rug', 'upholstery', 'acoustic', 'poolfelt', 'poolrail']) M[key].map = surfaces.fiber;
  M.wood.roughness = .87; M.desk.roughness = .82;
  M.sofa.roughness = 1; M.leather.roughness = .95;
}

function shade(m) {
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function box(w, h, d, material, x, y, z, r = 0) {
  // Tiny bevels on chair spokes and laptop keys are subpixel at room scale.
  const geo = r >= .025 ? new RoundedBoxGeometry(w, h, d, 1, r) : new THREE.BoxGeometry(w, h, d);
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

// A small two-card scoreboard by the far post. Only redraw after a point.
function scoreStand(parent, table, width, game, textures) {
  const stand = new THREE.Group();
  stand.position.set(0, 0, (table ? 1 : -1) * (width / 2 + .45));
  stand.rotation.y = table ? 2.46 : .25;
  parent.add(stand);
  const h = table ? 1.91 : 2.18;
  stand.add(cyl(.055, .064, h, M.frame, 0, h / 2, 0, 8));
  stand.add(box(.54, .085, .35, M.walnut, 0, .05, 0));
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 144;
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  textures.push(texture);
  const panel = new THREE.Group();
  panel.position.y = h;
  panel.rotation.x = -.38;
  stand.add(panel);
  panel.add(box(1.49, .72, .095, M.frame, 0, 0, 0, .032));
  const face = new THREE.Mesh(new THREE.PlaneGeometry(1.42, .64), new THREE.MeshBasicMaterial({ map: texture }));
  face.position.z = .05;
  panel.add(face);
  let left, right, server;
  return () => {
    const live = game.phase !== 'waiting';
    const nextServer = live ? game.server : 0;
    if (server === nextServer && left === game.score[-1] && right === game.score[1]) return;
    server = nextServer;
    left = game.score[-1];
    right = game.score[1];
    ctx.fillStyle = '#151b20';
    ctx.fillRect(0, 0, 320, 144);
    ctx.font = 'bold 103px Arial, sans-serif';
    ctx.textAlign = 'center';
    for (const side of [-1, 1]) {
      const cx = 160 + (table ? -side : side) * 80;
      ctx.fillStyle = '#263539';
      ctx.fillRect(cx - 76, 4, 152, 136);
      ctx.fillStyle = '#fff8e5';
      ctx.fillText(live ? game.score[side] : '–', cx, 105, 138);
      if (live && side === game.server) {
        ctx.fillStyle = '#ffb555';
        ctx.fillRect(cx - 27, 119, 54, 9);
      }
    }
    texture.needsUpdate = true;
  };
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
  const clock = g.userData.clock = { second: null, time: '', date: '', updates: 0, update: undefined };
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
    this.chairMeshes = [];
    this.courts = [];
    this.elevator();
    this.library();
    if (number === 1) {
      const columns = count > 8 ? 4 : 2;
      const rows = Math.max(4, Math.ceil(count / columns));
      for (let i = 0; i < columns * rows; i++) {
        const x = columns === 4 ? -10.85 + (i % columns) * 3.85 : -9 + (i % columns) * 7;
        this.workstation(x, -7.65 + Math.floor(i / columns) * (rows === 5 ? 3.6 : 4.15), columns === 4 ? 3.05 : 4.25);
      }
      this.buildChairs();
      this.privateOffice();
      this.meetingRoom();
    } else {
      this.acousticWall();
      this.lounge();
      this.poolTable();
      this.racketCourt('badminton', -6.95, -5.26, 12.35, 6.6);
      this.racketCourt('pingpong', -1.42, 5.46, 5, 2.65);
      this.ballScreen();
      this.sleepPods();
    }
    this.studioDetails();
    this.spawn = new THREE.Vector3(2.9, 0, 8.6);
    bake(this.inner);bake(this.facade);this.facade.traverse(o=>{o.userData.team=team;});
  }
  block(x,z,w,d){this.obstacles.push({minX:x-w/2,maxX:x+w/2,minZ:z-d/2,maxZ:z+d/2});}
  spot(activity,x,y,z,face,ax=x,az=z){this.rest.push({activity,pos:new THREE.Vector3(x,y,z),approach:new THREE.Vector3(ax,0,az),face,taken:null});}
  contact(x,z,w,d) {
    const m=new THREE.Mesh(new THREE.PlaneGeometry(w,d),surfaces.contactMaterial);
    m.rotation.x=-Math.PI/2;m.position.set(x,.034,z);m.renderOrder=1;this.inner.add(m);
  }
  calligraphy() {
    // Mounted on the left wall, in the gap between the clock and the back corner.
    const mount=new THREE.Group();mount.position.set(-14.78,4.05,-7.55);mount.rotation.y=Math.PI/2;
    mount.add(box(2.56,4.90,.09,M.wood,0,0,-.075,.035));
    mount.add(box(2.41,4.75,.025,M.sofa,0,0,-.018,.015));
    const material=new THREE.MeshStandardMaterial({color:0xffffff,roughness:1,metalness:0});
    const picture=new THREE.Mesh(new THREE.PlaneGeometry(2.18,4.24),material);
    picture.position.z=.006;mount.add(picture);this.inner.add(mount);
    this.artwork={ready:false,placement:'left-wall-clock-right',source:'geometric-print',width:2.18,height:4.24,frame:mount,material};
    const texture=new THREE.TextureLoader().load('/amb/static/assets/office/boji-office-print.svg',()=>{
      if(this.disposed){texture.dispose();return;}
      // Rasterize the public vector print at its intrinsic aspect ratio.
      const canvas=document.createElement('canvas');canvas.width=384;canvas.height=746;
      canvas.getContext('2d').drawImage(texture.image,0,0,canvas.width,canvas.height);texture.image=canvas;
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
    const lane = seatZ + 1.35;
    const chair={x,z:seatZ,slide:.22,swivel:.10,targetSlide:.22,targetSwivel:.10};
    this.seats.push({pos:new THREE.Vector3(x,.67,seatZ),face:Math.PI,lane,display,chair,keyboard:{height:1.28,reach:.55},approach:new THREE.Vector3(x+1.0,0,seatZ+.70)});this.lanes.push(lane);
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
  elevator() {
    const z = 3.94;
    const lift = new THREE.Group();
    lift.position.set(-13.56, 0, z);
    lift.rotation.y = Math.PI / 2;
    this.inner.add(lift);
    this.lift = {
      lobby: new THREE.Vector3(-12.93, 0, z),
      cabin: new THREE.Vector3(-14.18, 0, z),
      doors: [],
      slide: 0,
      bounds: new THREE.Box3(new THREE.Vector3(-14.83, 0, z - 1.8), new THREE.Vector3(-13.46, 4, z + 1.8)),
    };
    this.block(-14.21, z, 1.36, 3.66);
    lift.add(box(3.6, 4, .1, M.upholstery, 0, 2, -1.21));
    lift.add(box(3.6, .06, 1.35, M.brass, 0, .03, -.58));
    lift.add(box(3.62, .85, 1.36, M.walnut, 0, 3.58, -.59));
    lift.add(box(1.81, .08, 1.12, M.light, 0, 3.13, -.6));
    for (const side of [-1, 1]) {
      lift.add(box(.9, 3.18, .16, M.walnut, side * 1.35, 1.59, .01));
      lift.add(box(.09, 3.18, 1.31, M.wood, side * 1.76, 1.59, -.58));
      lift.add(box(.047, 3.14, .055, M.brass, side * .93, 1.57, .10));
      for (let n = 0; n < 5; n++) lift.add(box(.041, 3.1, .04, M.wood, side * (1.06 + n * .15), 1.58, .1));
      const door = new THREE.Group();
      door.position.set(side * .45, 0, -.105);
      door.add(box(.892, 3.15, .068, M.lift, 0, 1.59, 0));
      door.add(box(.048, 3.1, .04, M.brass, -side * .41, 1.58, .05));
      door.add(box(.74, .76, .028, M.acoustic, 0, 2.27, .054));
      bake(door);
      door.traverse(o => { o.userData.keep = true; });
      lift.add(door);
      this.lift.doors.push(door);
    }
    lift.add(box(.34, .78, .068, M.frame, 1.34, 1.49, .14));
    lift.add(box(.16, .16, .052, M.light, 1.34, 1.5, .18));
    lift.add(box(1.83, .05, .035, M.brass, 0, 3.17, .11));
    // Keep the floor indicator geometric so repeated floor navigation does not
    // allocate a new canvas texture for every elevator instance.
    lift.add(box(1.82, .74, .04, M.frame, 0, 3.58, .09, .025));
    lift.add(box(1.70, .62, .018, M.upholstery, 0, 3.58, .115, .012));
    const stroke = (w, h, x, y, rotation = 0) => {
      const part = box(w, h, .032, M.light, x, y, .14, .008);
      part.rotation.z = rotation;
      lift.add(part);
    };
    const segment = (x, y, active) => {
      if (active) stroke(.18, .055, x, y);
    };
    const digit = (x, value) => {
      const segments = {
        1: [false, true, true, false, false, false, false],
        2: [true, true, false, true, true, false, true],
        F: [true, false, false, false, true, true, true],
      }[value];
      const [top, upperRight, lowerRight, bottom, lowerLeft, upperLeft, middle] = segments;
      segment(x, 3.79, top);
      segment(x + .10, 3.67, upperRight);
      segment(x + .10, 3.49, lowerRight);
      segment(x, 3.37, bottom);
      segment(x - .10, 3.49, lowerLeft);
      segment(x - .10, 3.67, upperLeft);
      segment(x, 3.58, middle);
    };
    const arrowX = -.58;
    stroke(.055, .28, arrowX, 3.58);
    stroke(.055, .22, arrowX - .08, 3.72, this.number === 1 ? -.72 : .72);
    stroke(.055, .22, arrowX + .08, 3.72, this.number === 1 ? .72 : -.72);
    digit(-.05, this.number === 1 ? 2 : 1);
    digit(.37, 'F');
  }
  updateLift(open, dt) {
    const lift = this.lift;
    const travel = THREE.MathUtils.clamp(lift.slide + (open ? 1 : -1) * dt * 2.6, 0, 1);
    if (travel === lift.slide) return;
    lift.slide = travel;
    const offset = .45 + .9 * THREE.MathUtils.smoothstep(travel, 0, 1);
    lift.doors[0].position.x = -offset;
    lift.doors[1].position.x = offset;
  }
  library() {
    const g = new THREE.Group();
    this.inner.add(g);
    // Leave the section of wall immediately next to the clock for the lift.
    const shelfX = this.number === 1 ? -14.22 : 2.43;
    if (this.number === 1) {
      g.scale.z = .78;
      g.position.z = 7.86 - 6.1 * g.scale.z;
    }
    g.add(box(.17, 3.7, 4.6, M.wood, shelfX - .4, 1.85, 6.1));
    this.block(shelfX, g.position.z + 6.1 * g.scale.z, .9, 4.7 * g.scale.z);
    for (const z of [3.78, 8.42]) g.add(box(.85, 3.7, .1, M.wood, shelfX, 1.85, z));
    for (let row = 0; row < 4; row++) {
      const y = .18 + row * 1.13;
      g.add(box(.85, .08, 4.6, M.wood, shelfX, y, 6.1));
      if (row === 3) continue;
      for (let i = 0; i < 10; i++) {
        const h = .48 + (i * 7 + row * 3) % 5 * .07;
        g.add(box(.48, h, .21, M.books[(i + row) % 4], shelfX + .1, y + .07 + h / 2, 4.02 + i * .43));
      }
    }
    this.contact(shelfX, g.position.z + 6.1 * g.scale.z, 1.6, 5.1 * g.scale.z);
    if (this.number === 1) return;
    for (const z of [4.6, 6.2, 7.8]) this.spot('browse', 3.59, 0, z, -Math.PI / 2, 4.45, z);
    g.add(box(6, .18, 1, M.wood, 10.3, .46, 2.44, .04));
    g.add(box(5.7, .11, .83, M.sofa, 10.3, .61, 2.44, .04));
    g.add(box(6, .55, .15, M.wood, 10.3, .88, 2.97, .03));
    for (const x of [8.1, 12.5]) for (const z of [2.09, 2.79]) g.add(box(.13, .42, .13, M.wood, x, .22, z));
    this.block(10.3, 2.49, 6.2, 1.2);
    this.contact(10.3, 2.49, 6.5, 1.7);
    for (const x of [8.4, 10.3, 12.2]) this.spot('read', x, .7, 2.31, Math.PI, x, 1.14);
    for (const x of [6.55, 14]) this.spot('read', x, 0, 2.39, Math.PI, x, 1.09);
    for (const x of [6.37, 14.14]) {
      g.add(cyl(.33, .37, .1, M.walnut, x, .06, 3.54));
      g.add(cyl(.034, .05, 2.08, M.wood, x, 1.13, 3.54));
      g.add(cyl(.34, .47, .61, M.light, x, 2.24, 3.54));
      this.block(x, 3.54, .74, .74);
    }
  }
  acousticWall() {
    // The two rooms share just one doorway. Leave the upper glazing clear
    // so the playing surfaces stay visible from the cutaway camera.
    const g = this.inner, x = 1.78, opening = 1.32;
    const door = { x, opening, panels: [], slide: 0 };
    this.quietDoor = door;
    g.add(box(.24, .16, D, M.walnut, x, WALL_H - .08, 0));
    g.add(box(.25, .1, D, M.wood, x, 3.56, 0));
    g.add(box(.14, WALL_H - 3.6, opening * 2, M.divider, x, (WALL_H + 3.6) / 2, 0));
    for (const side of [-1, 1]) {
      const span = D / 2 - opening, z = side * (opening + span / 2);
      this.block(x, z, .32, span);
      g.add(box(.32, .96, span, M.acoustic, x, .48, z));
      g.add(box(.35, .07, span, M.wood, x, .98, z));
      g.add(box(.17, WALL_H - 1, span, M.divider, x, (WALL_H + 1) / 2, z));
      for (const dz of [opening, 3.6, 6.25, 9.94])
        g.add(box(.23, WALL_H, .105, M.walnut, x, WALL_H / 2, side * dz));
      g.add(box(.29, 3.54, 6.34, M.acoustic, x, 1.78, side * 6.8));
      for (let i = 0; i < 24; i++)
        g.add(box(.34, 3.38, .08, M.wood, x, 1.77, side * (3.77 + i * .26)));
      const leaf = new THREE.Group();
      leaf.position.set(x + .2, 0, side * opening / 2);
      leaf.add(box(.08, 3.47, opening, M.glass, 0, 1.75, 0));
      for (const y of [.08, 1.15, 3.45]) leaf.add(box(.1, .065, opening, M.walnut, 0, y, 0));
      leaf.add(box(.1, 3.5, .05, M.walnut, 0, 1.75, -side * opening / 2));
      leaf.add(box(.15, .79, .06, M.brass, 0, 1.46, -side * .51));
      bake(leaf);
      leaf.traverse(o => { o.userData.keep = true; });
      door.panels.push(leaf);
      g.add(leaf);
    }
    g.add(box(.45, .1, 2.83, M.walnut, x, 3.5, 0));
    g.add(box(.05, .07, .56, M.light, x + .24, 3.51, 0));
    g.add(box(12.85, .009, 19.7, M.rug, 8.36, .011, 0));
    g.add(plant(-13.75, 8.65, 1.3), plant(-.12, -8.57, 1.06));
    g.add(box(8.28, .012, 4.36, M.rug, 10.58, .022, -6.65, .04));
    g.add(box(6.52, .012, 3.67, M.rug, 10.33, .022, 1.4, .04));
    this.block(-13.75, 8.65, 1.05, 1.05);
    this.block(-.12, -8.57, 1.05, 1.05);
  }
  updateDoor(chars, dt) {
    const door = this.quietDoor;
    const near = chars.some(c => c.model && c.level === 1 && c.state !== 'unknown' &&
      Math.abs(c.pos.x - door.x - .2) < 1.69 && Math.abs(c.pos.z) < door.opening + .48);
    const slide = THREE.MathUtils.damp(door.slide, near ? 1 : 0, 10, dt);
    if (Math.abs(slide - door.slide) < .00001) return;
    door.slide = slide;
    door.panels[0].position.z = -door.opening * (.5 + slide);
    door.panels[1].position.z = door.opening * (.5 + slide);
  }
  inkLandscape() {
    const canvas = document.createElement('canvas');
    canvas.width = 768;
    canvas.height = 384;
    const ctx = canvas.getContext('2d'), random = rng(173);
    ctx.fillStyle = '#f7eacc';
    ctx.fillRect(0, 0, 768, 384);
    ctx.fillStyle = '#c96349';
    ctx.beginPath();
    ctx.arc(493, 86, 33, 0, Math.PI * 2);
    ctx.fill();
    // Three ink washes fade into the paper at the waterline.
    for (const [layer, ink] of ['#94a49b', '#57736f', '#24403e'].entries()) {
      const water = 247 + layer * 55;
      const fade = ctx.createLinearGradient(0, water - 120, 0, water);
      fade.addColorStop(0, ink);
      fade.addColorStop(1, '#ece3ca');
      ctx.fillStyle = fade;
      ctx.beginPath();
      ctx.moveTo(0, water);
      for (let x = 0; x <= 768; x += 2) {
        const ridge = 112 + 52 * Math.sin(x * .011 + layer) + 31 * Math.sin(x * .031 - layer)
          + 10 * Math.sin(x * .109) + random() * 9;
        const valley = Math.min(1, Math.abs(x - 431 + layer * 50) / (125 + 63 * layer));
        ctx.lineTo(x, water - ridge * valley);
      }
      ctx.lineTo(768, water);
      ctx.fill();
    }
    ctx.strokeStyle = '#313934';
    ctx.lineWidth = 3;
    for (const [x, y] of [[291, 104], [323, 87], [346, 118]]) {
      ctx.beginPath();
      ctx.moveTo(x - 13, y - 4);
      ctx.quadraticCurveTo(x - 6, y - 6, x, y);
      ctx.quadraticCurveTo(x + 5, y - 8, x + 13, y - 9);
      ctx.stroke();
    }
    ctx.fillStyle = '#a64133';
    ctx.fillRect(705, 42, 19, 25);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    this.textures.push(map);
    const painting = new THREE.Mesh(new THREE.PlaneGeometry(4.78, 2.39), mat(0xffffff, { map }));
    painting.position.set(9.45, 3.48, -9.36);
    return painting;
  }
  studyWall() {
    const g = this.inner;
    g.add(box(10.38, 5.25, .23, M.walnut, 9.43, 2.63, -9.74));
    g.add(box(5.6, 4.13, .12, M.desk, 9.45, 3.05, -9.55));
    g.add(box(5.1, 2.71, .09, M.walnut, 9.45, 3.48, -9.46));
    g.add(box(4.95, 2.56, .04, M.brass, 9.45, 3.48, -9.4));
    g.add(this.inkLandscape());
    for (const x of [5.55, 13.35]) {
      for (const dx of [-1.11, 1.11]) g.add(box(.11, 5.25, .91, M.walnut, x + dx, 2.63, -9.35));
      for (let row = 0; row < 4; row++) {
        const y = 1.17 + row * 1.02;
        g.add(box(2.21, .09, .92, M.wood, x, y, -9.31));
        g.add(box(1.96, .045, .05, M.light, x, y + .92, -9.09));
        for (let i = 0; i < 7; i++) {
          const dx = (row % 2 ? -.87 : -.18) + i * .18;
          const h = .55 + (row + i) % 3 * .09;
          g.add(box(.16, h, .5, M.books[(i + row) % 4], x + dx, y + .05 + h / 2, -9.16));
          g.add(box(.093, .17, .02, M.paper, x + dx, y + h - .1, -8.9));
        }
        for (let i = 0; i < 3; i++)
          g.add(box(.63, .09, .48, M.books[(row + i) % 4], x + (row % 2 ? .66 : -.66), y + .1 + i * .1, -9.18));
      }
    }
    g.add(box(10.36, 1.1, .96, M.walnut, 9.45, .57, -9.29));
    for (let i = 0; i < 10; i++) {
      const x = 4.81 + i * 1.03;
      g.add(box(.99, .86, .07, M.wood, x, .59, -8.79, .02));
      g.add(box(.28, .036, .07, M.brass, x, .82, -8.72));
    }
    g.add(box(10.45, .12, 1.06, M.walnut, 9.45, 5.25, -9.32));
    for (const x of [7.48, 11.42]) {
      g.add(cyl(.2, .23, .09, M.walnut, x, 1.18, -9.07));
      g.add(cyl(.22, .22, .58, M.light, x, 1.51, -9.07));
      g.add(cyl(.225, .225, .06, M.walnut, x, 1.82, -9.07));
    }
    g.add(plant(13.71, -7.52, 1.07), plant(5.18, -7.48, .84));
  }
  ownerChair(x, z) {
    const chair = this.ergonomicChair();
    chair.position.set(x, 0, z);
    chair.add(box(1.24, .19, 1.04, M.upholstery, 0, .57, -.08, .095));
    chair.add(box(1.37, 1.76, .22, M.walnut, 0, 1.36, -.6, .1));
    chair.add(box(1.27, 1.64, .22, M.upholstery, 0, 1.38, -.49, .1));
    chair.add(box(1.08, .34, .2, M.upholstery, 0, 2.01, -.4, .1));
    for (const dx of [-.61, .61]) {
      chair.add(box(.09, 1.29, .05, M.brass, dx, 1.38, -.39, .02));
      chair.add(box(.11, .54, .12, M.walnut, dx, .79, .16));
      chair.add(box(.18, .12, .93, M.walnut, dx, 1.03, -.03, .055));
      chair.add(box(.17, .055, .73, M.upholstery, dx, 1.1, -.03, .025));
    }
    this.inner.add(chair);
    this.contact(x, z, 2, 1.8);
  }
  privateOffice() {
    const g = this.inner;
    const partition = (x, z, width, side = false) => {
      const panel = new THREE.Group();
      panel.position.set(x, 0, z);
      if (side) panel.rotation.y = Math.PI / 2;
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(width, 3.16), M.divider);
      glass.position.y = 1.63;
      panel.add(glass);
      for (const y of [.08, 3.22]) panel.add(box(width, .055, .085, M.walnut, 0, y, 0));
      for (const y of [1.25, 1.38]) panel.add(box(width, .026, .018, M.line, 0, y, 0));
      for (let i = 0; i <= 3; i++) panel.add(box(.046, 3.22, .06, M.walnut, (i / 3 - .5) * width, 1.61, 0));
      g.add(panel);
    };
    partition(4.15, -5.5, 8.8, true);
    partition(14.72, -5.5, 8.8, true);
    partition(10.43, -1.1, 8.58);
    g.add(box(.06, .78, .09, M.brass, 6.36, 1.54, -1.02));
    g.add(box(1.96, .055, .085, M.walnut, 5.14, 3.22, -1.1));
    g.add(box(8.35, .025, 6.35, M.rug, 9.45, .025, -5.48, .05));
    this.studyWall();
    const x = 9.35, z = -4.62;
    this.ownerSeat = new THREE.Vector3(x, .67, z - 1.11);
    this.ownerChair(x, this.ownerSeat.z);
    this.ownerApproach = new THREE.Vector3(6.04, 0, -6.1);
    // The only gap in the study glazing is between x=4.15 and x=6.14.
    this.block(4.15, -5.5, .1, 8.8);
    this.block(10.43, -1.1, 8.58, .1);
    this.block(9.43, -9.32, 10.45, 1.12);
    this.block(x, z, 5.3, 1.74);
    this.block(x, this.ownerSeat.z, 1.38, 1.28);
    this.block(5.18, -7.48, .79, .79);
    this.block(13.71, -7.52, .98, .98);
    g.add(box(5.3, .15, 1.74, M.walnut, x, 1.14, z, .07));
    g.add(box(4.7, .72, .10, M.wood, x, .77, z + .67));
    g.add(box(4.65, .035, .02, M.brass, x, 1, z + .73));
    for (const dx of [-2.22, 2.22]) g.add(box(.54, 1.06, 1.54, M.wood, x + dx, .53, z, .035));
    g.add(box(2.4, .018, 1.3, M.leather, x, 1.227, z));
    g.add(box(.84, .05, .28, M.laptop, x, 1.26, z - .5, .024));
    g.add(box(.09, .46, .1, M.frame, x - .63, 1.45, z + .1));
    g.add(box(1.48, .85, .077, M.frame, x - .63, 1.85, z + .1, .05));
    g.add(box(1.38, .75, .028, M.table, x - .63, 1.85, z + .05));
    for (let i = 0; i < 3; i++) g.add(box(.61, .065, .5, M.books[i], x + 1.54, 1.26 + i * .07, z));
    g.add(cyl(.19, .22, .05, M.brass, x - 2, 1.245, z));
    g.add(cyl(.027, .027, .75, M.brass, x - 2, 1.62, z));
    g.add(cyl(.26, .36, .45, M.paper, x - 2, 2.1, z));
    // Brush pot, inkstone, open rice paper and seal beside the keyboard.
    g.add(cyl(.14, .14, .34, M.jade, x + 2.04, 1.39, z - .48));
    for (let i = 0; i < 4; i++) {
      const brush = new THREE.Group();
      brush.position.set(x + 2.04, 1.38, z - .48);
      brush.rotation.z = (i - 1.5) * .22;
      brush.add(cyl(.018, .024, .64, M.walnut, 0, .32, 0, 8));
      brush.add(cyl(.006, .048, .22, M.leather, 0, .75, 0, 8));
      g.add(brush);
    }
    g.add(box(1.06, .014, .56, M.paper, x + .73, 1.25, z + .21));
    g.add(cyl(.16, .16, .055, M.frame, x + .85, 1.27, z - .34));
    g.add(box(.095, .16, .095, M.trunk, x + 1.39, 1.31, z - .44));
    for (let i = 0; i < 8; i++) g.add(box(.04, .012, .28 + (i % 3) * .05, M.leather, x + .4 + i * .09, 1.26, z + .21));
    for (let i = 0; i < 24; i++) g.add(box(.05, .46, .05, M.walnut, x - 1.83 + i * .16, .67, z + .73));
    g.add(cyl(.1, .085, .16, M.stool, x - 1.08, 1.32, z - .43));
    g.add(cyl(.083, .083, .014, M.trunk, x - 1.08, 1.397, z - .43));
    this.contact(x, z, 6, 2.5);
  }
  meetingRoom() {
    const g = this.inner;
    g.add(box(9.2, .02, 6.3, M.rug, 8.6, .02, 4.72, .08));
    g.add(box(6.6, .14, 2.14, M.desk, 8.6, 1.15, 4.72, .07));
    for (const x of [6.3, 10.9]) g.add(box(.22, 1.1, 1.7, M.wood, x, .55, 4.72));
    g.add(box(3.95, .02, .22, M.frame, 8.6, 1.23, 4.72));
    this.contact(8.6, 4.72, 7.6, 3.6);
    for (const x of [6.47, 8.6, 10.73]) {
      for (const side of [-1, 1]) {
        const chair = this.ergonomicChair();
        chair.position.set(x, 0, 4.72 + side * 1.53);
        chair.rotation.y = side > 0 ? Math.PI : 0;
        g.add(chair);
        g.add(box(.5, .025, .62, M.stool, x, 1.24, 4.72 + side * .6));
        g.add(box(.03, .03, .45, M.frame, x + .3, 1.25, 4.72 + side * .6));
      }
    }
    // A rolling project board at the end of the shared table.
    const board = new THREE.Group();
    board.rotation.y = Math.PI / 2;
    board.position.set(3.4, 0, 4.7);
    this.block(3.4, 4.7, 1.1, 4.2);
    this.block(8.6, 4.72, 6.65, 4.23);
    this.block(3.45, 8.55, .86, .86);
    this.block(-12.8, -8.8, .86, .86);
    this.boardView = new THREE.Vector3(4.62, 0, 4.7);
    board.add(box(4.2, 2.36, .1, M.frame, 0, 2.4, 0, .05));
    board.add(box(4.04, 2.2, .04, M.stool, 0, 2.4, .065));
    for (const x of [-1.62, 1.62]) {
      board.add(box(.08, 1.3, .08, M.frame, x, .65, 0));
      board.add(box(.13, .09, 1.1, M.frame, x, .08, 0));
    }
    for (let i = 0; i < 3; i++) {
      const x = (i - 1) * 1.25;
      board.add(box(.95, .09, .03, M.wood, x, 3.13, .1));
      for (let j = 0; j < 3 - i; j++) board.add(box(.8, .3, .025, M.books[i], x, 2.72 - j * .46, .1));
    }
    g.add(board, plant(3.45, 8.55, .89), plant(-12.8, -8.8, .88));
  }
  sleepPods() {
    for (const x of [3.48, 6.07]) {
      const g = this.inner;
      g.add(box(2.3, .44, 3.16, M.wood, x, .24, -7.7, .13));
      g.add(box(2.08, .25, 2.98, M.sofa, x, .57, -7.7, .12));
      g.add(box(1.6, .24, .64, M.jade, x, .81, -8.66, .12));
      g.add(box(2.22, 2.54, .18, M.wood, x, 1.53, -9.16, .08));
      for (const dx of [-1.06, 1.06]) g.add(box(.16, 2.55, 2.95, M.wood, x + dx, 1.55, -7.75, .07));
      g.add(box(2.3, .18, 2.17, M.counter, x, 2.86, -8.14, .08));
      g.add(box(1.88, .07, .07, M.light, x, 2.73, -7.09));
      g.add(box(1.9, .07, 1.33, M.jade, x, .73, -6.94, .03));
      for (const dx of [-1.04, 1.04]) {
        g.add(box(.21, 2.36, .18, M.desk, x + dx, 1.6, -6.3, .08));
        g.add(box(.041, 1.88, .07, M.light, x + dx * .88, 1.68, -6.4, .018));
      }
      for (let i = 0; i < 5; i++) g.add(box(1.74, .05, .032, M.sofa, x, .77, -6.49 - i * .12));
      g.add(box(1.88, .064, .19, M.sofa, x, .78, -7.42, .03));
      this.block(x, -7.72, 2.3, 3.16);
      this.spot('nap', x, .78, -6.85, 0, x, -5.46);
      this.contact(x, -7.6, 2.55, 3.6);
    }
  }
  ballScreen() {
    // Both entrances face the cross aisle. The cue and racket swings run in separate bays.
    const x = -4.12, z = 5.48, span = 8.34;
    this.block(x, z, .18, span);
    const g = this.inner;
    g.add(box(.1, .49, span, M.upholstery, x, .29, z));
    g.add(box(.085, 1.02, span, M.divider, x, 1.05, z));
    for (const y of [.08, .56, 1.57]) g.add(box(.12, .06, span, M.wood, x, y, z));
    for (let i = -2; i <= 2; i++) {
      const post = z + i * span / 4;
      g.add(box(.09, 1.6, .09, M.walnut, x, .8, post));
      g.add(box(.13, .08, .13, M.brass, x, 1.62, post));
      g.add(box(.37, .08, .26, M.frame, x, .05, post));
    }
    for (let i = -27; i <= 27; i++) g.add(box(.012, .98, .013, M.jade, x, 1.06, z + i * .15));
    for (let i = 1; i <= 6; i++) g.add(box(.012, .013, span, M.jade, x, .56 + i * .144, z));
  }
  racketCourt(activity, centerX, centerZ, length, width) {
    const g = new THREE.Group(), table = activity === 'pingpong';
    const game = new RacketGame(activity);
    const x = 0, z = 0;
    g.position.set(centerX, 0, centerZ);
    if (table) g.rotation.y = -Math.PI / 2;
    this.inner.add(g);
    const y = table ? 1.19 : .035;
    const depth = table ? .12 : .028;
    g.add(box(length, depth, width, table ? M.table : M.court, x, y - depth / 2, z));
    if (table) {
      for (const dx of [-1.92, 1.92]) for (const dz of [-.98, .98]) {
        g.add(box(.09, 1.10, .09, M.frame, x + dx, .57, z + dz));
        g.add(cyl(.11, .11, .08, M.leather, x + dx, .07, z + dz));
      }
      this.block(centerX, centerZ, width, length);
      this.contact(centerX, centerZ, width + .7, length + .7);
    }
    const net = table ? .42 : 1.77;
    for (const side of [-1, 1]) {
      for (const inset of table ? [.05] : [.16, .57]) {
        g.add(box(length - inset * 2, .012, .042, M.line, x, y + .01, z + side * (width / 2 - inset)));
      }
      for (const inset of table ? [.05] : [.16, .9, 3.95]) {
        g.add(box(.042, .012, width - .12, M.line, x + side * (length / 2 - inset), y + .01, z));
      }
      g.add(cyl(.04, .055, net, M.frame, x, y + net / 2, z + side * width / 2, 8));
      const pos = new THREE.Vector3(side * game.home, 0, 0).applyEuler(g.rotation).add(g.position);
      this.spot(activity, pos.x, 0, pos.z, g.rotation.y - side * Math.PI / 2);
      this.rest.at(-1).side = side;
    }
    g.add(box(length - .18, .008, .033, M.line, x, y + .012, z));
    g.add(box(.04, .055, width + .12, M.line, x, y + net, z));
    const height = table ? .36 : .85;
    for (let i = 1; i <= 5; i++) g.add(box(.014, .014, width, M.frame, x, y + net - i * height / 5, z));
    for (let i = 1; i < 30; i++) g.add(box(.014, height, .014, M.frame, x, y + net - height / 2, z + width * (i / 30 - .5)));
    if (!table) this.block(centerX, centerZ, .1, width);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(table ? .096 : .115, 10, 8), table ? M.pingBall : M.line);
    ball.castShadow = true;
    if (!table) {
      ball.add(cyl(.184, .073, .29, M.feather, 0, .20, 0, 12));
      ball.add(cyl(.115, .11, .045, M.jade, 0, .065, 0, 12));
    }
    ball.traverse(o => { o.userData.keep = true; });
    ball.visible = false;
    g.add(ball);
    const drawScore = scoreStand(g, table, width, game, this.textures);
    if (table) this.block(centerX - width / 2 - .45, centerZ, .45, 1.12);
    else this.block(centerX, centerZ - width / 2 - .45, 1.4, .42);
    drawScore();
    this.courts.push({ activity, ball, table, game, drawScore });
  }
  lounge(){
    const g=this.inner;
    // Tea table, Yixing-style pot and porcelain cups; no espresso bar.
    g.add(box(6,.92,.86,M.wood,10.4,.46,-9.1,.045));g.add(box(6.1,.09,.96,M.desk,10.4,.96,-9.1,.025));this.block(10.4,-9.1,6.1,.95);
    g.add(cyl(1.27,1.27,.12,M.wood,10.4,1.04,-6.8,28));g.add(cyl(.15,.27,.99,M.wood,10.4,.50,-6.8,10));this.block(10.4,-6.8,2.54,2.54);
    g.add(box(1.1,.04,.70,M.brass,10.4,1.13,-6.8,.025));g.add(cyl(.22,.25,.26,M.trunk,10.4,1.28,-6.85,14));g.add(cyl(.24,.24,.035,M.trunk,10.4,1.43,-6.85,14));
    const spout=cyl(.05,.09,.30,M.trunk,10.64,1.32,-6.85,8);spout.rotation.z=-.8;g.add(spout);
    for(const x of [9.98,10.84])g.add(cyl(.10,.07,.13,M.stool,x,1.24,-6.5,12));
    for(const [x,z,face] of [[8.25,-6.8,Math.PI/2],[12.55,-6.8,-Math.PI/2],[10.4,-4.65,Math.PI],[9.03,-5.18,Math.PI-.7]]){
      const c=new THREE.Group();c.position.set(x,0,z);c.rotation.y=face;c.add(box(.88,.13,.8,M.wood,0,.57,0,.04));c.add(box(.80,.08,.73,M.jade,0,.67,0,.04));c.add(box(.91,.19,.12,M.wood,0,1.19,-.37,.045));for(const dx of [-.35,.35])c.add(box(.065,.58,.065,M.wood,dx,.91,-.34));for(const dx of [-.35,.35])for(const dz of [-.3,.3])c.add(box(.065,.58,.065,M.wood,dx,.29,dz));g.add(c);
      if (x === 9.03) {
        this.ownerTea = {pos:new THREE.Vector3(x,.73,z), face, approach:new THREE.Vector3(8.42,0,-4.18)};
        this.block(x, z, .8, .8);
      } else this.spot('tea', x, .73, z, face, x === 8.25 ? 8.04 : x, z + 1.0);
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

    // Window-side tea service and reading seats share the quiet room.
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
    const g = this.inner;
    this.decorations = ['elevator', 'bookshelf', 'lattice-windows', 'geometric-print', 'natural-materials',
      ...(this.number === 1 ? ['glass-office', 'ink-landscape', 'study-bookcases', 'high-back-chair', 'project-board', 'meeting-table', 'ergonomic-chairs'] :
        ['reading-bench', 'paper-shade-lamp', 'tea-service', 'daybed', 'acoustic-wall', 'sliding-door', 'ball-screen', 'billiards-table', 'sleep-pods', 'pingpong', 'badminton'])];
    // Staggered, narrow plank joints. Grain is a single shared 512x256 map.
    for(let row=0;row<18;row++){
      const z=-9.6+row*1.1;
      g.add(box(29.65,.003,.012,M.counter,0,.005,z));
      for(let x=-13+(row%3)*2.1;x<15;x+=6.3)g.add(box(.012,.003,1.1,M.counter,x,.005,z+.55));
    }
    if (this.number === 1) {
      for (const x of [-9, -1.3]) g.add(box(7.34, .012, 16.64, M.rug, x, .012, -.36, .06));
    } else {
      g.add(box(7.1, .012, 4.6, M.rug, 9.8, .016, 6.9, .10));
    }
    // Two tiny animated bamboo crowns; no new lights, textures or physics engine.
    for(const [x,z] of [this.number === 1 ? [7.46, -2.53] : [14.12, -8.75], [14.05, 7.8]]){
      g.add(cyl(.36,.28,.68,M.pot,x,.34,z,12));this.block(x,z,.8,.8);
      const crown=new THREE.Group();crown.position.set(x,.68,z);
      for(let i=0;i<3;i++){const stem=cyl(.035,.045,2.7+i*.2,M.jade,(i-1)*.16,1.35,0,6);crown.add(stem);for(let j=0;j<2;j++){const leaf=new THREE.Mesh(new THREE.SphereGeometry(1,6,4),M.leaves[(i+j)%3]);leaf.scale.set(.48,.055,.14);leaf.position.set((j?1:-1)*.29,1.6+i*.35+j*.3,0);leaf.rotation.z=(j?1:-1)*.35;crown.add(leaf);}}
      bake(crown);crown.traverse(o=>{if(o.isMesh){o.userData.keep=true;o.castShadow=false;}});g.add(crown);this.motion.push(crown);
    }
    // Reserve unobstructed standing rest points for a full twenty-person floor.
    if (this.number === 2) {
      for (const x of [4.82, 5.93]) this.spot('relax', x, 0, 8.7, Math.PI, x, 7.5);
      for (const x of [3.42, 5.61]) this.spot('relax', x, 0, -3.7, 0, x, -2.56);
    }
  }
  update(dt,t,active){if(active)for(let i=0;i<this.motion.length;i++)this.motion[i].rotation.z=Math.sin(t*.65+i*2)*.012;this.updateChairs(dt,active);if(active && this.billiards)this.updatePoolMeshes();}
  updateClock(now){return this.screen.userData.clock.update(now);}
  setClosed(closed){this.inner.visible=!closed;this.facade.visible=closed;}
  initialBreak(poolCooldown) {
    for (const activity of ['badminton', 'pingpong', 'billiards', 'nap', 'read', 'tea']) {
      if (activity === 'billiards' && poolCooldown > 0) continue;
      const capacity = ['nap', 'read', 'tea'].includes(activity) ? 1 : 2;
      if (this.rest.filter(s => s.activity === activity && s.taken).length < capacity) return activity;
    }
  }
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
    this.disposed=true;this.poolBalls?.dispose();this.chairMeshes.forEach(m=>m.dispose());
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
