// Browser-only renderer. Chinese studio geometry retains the MIT
// Grokbot Office; application state, identity rigs and lifecycle are owned here.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { Floor, W, D, setWorldTheme, disposeWorldMaterials } from "../vendor/grokbot-office/world.js";
import { OfficeCharacter, disposeCharacterGeometry } from "./office-character-3d.js";
import { breakDuration, billiardsCooldown } from "./office-life.js";
import { POOL } from "./office-billiards.js";

const CAPACITY = 20, PIXEL_LIMIT = 2_000_000;
const stateOf = a => a.pending > 0 ? "waiting" : a.status;
const modeOf = s => ({ working: "work", waiting: "ask", offline: "sleep" })[s] || s;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const hash = id => [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);

export function createOfficeScene(canvas, hooks = {}) { return new Office3D(canvas, hooks); }
class Office3D {
  constructor(canvas, hooks) {
    this.cv = canvas; this.hooks = hooks; this.chars = {}; this.agents = []; this.floorIndex = 0; this.selected = null; this.savedPoolGames = { ...(hooks.initialBilliards || {}) };
    this.dead = false; this.active = false; this.visible = !document.hidden; this.t = 0; this.dirty = false; this.lastDraw = 0; this.badWindows = 0;
    this.metrics = { frames: 0, drawMs: 0, averageMs: 0, targetFps: 0, drawCalls: 0, triangles: 0, clockUpdates: 0, quality: "balanced" };
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "low-power" });
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.scene = new THREE.Scene(); this.camera = new THREE.OrthographicCamera(-24, 24, 16, -16, .1, 180);
    this.labels = new CSS2DRenderer(); this.labels.domElement.className = "office-labels"; canvas.parentNode.append(this.labels.domElement);
    this.hemisphere = new THREE.HemisphereLight(0xffffff, 0xb6b8b5, 2.0); this.scene.add(this.hemisphere);
    this.sun = new THREE.DirectionalLight(0xfff5e9, 2.1); this.sun.position.set(-8, 26, 13);
    this.sun.castShadow = true; this.sun.shadow.mapSize.set(1024, 1024); this.sun.shadow.bias = -.0004; this.sun.shadow.normalBias = .035;
    Object.assign(this.sun.shadow.camera, { left: -22, right: 22, top: 21, bottom: -21, near: 1, far: 70 });
    this.scene.add(this.sun, this.sun.target);
    const pmrem = new THREE.PMREMGenerator(this.renderer), room = new RoomEnvironment();
    this.environment = pmrem.fromScene(room, .04); this.scene.environment = this.environment.texture; this.scene.environmentIntensity = .26;
    room.dispose(); pmrem.dispose();
    this.controls = new OrbitControls(this.camera, canvas); this.controls.enableDamping = true; this.controls.dampingFactor = .13;
    this.controls.screenSpacePanning = true; this.controls.minZoom = .55; this.controls.maxZoom = 3;
    this.controls.minPolarAngle = .5; this.controls.maxPolarAngle = 1.3;
    this.controlChange = () => this.invalidate(); this.controls.addEventListener("change", this.controlChange);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(.70, .76, 40), new THREE.MeshBasicMaterial({ color: 0x688d98, transparent: true, opacity: .8, depthWrite: false }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.visible = false; this.scene.add(this.ring);
    this._theme = new MutationObserver(() => { this.setTheme(); this.hooks.onPreferenceChange?.(); });
    this._theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-motion"] });
    this.pointerDown = e => { this.cameraMotion=null; this.down = { x: e.clientX, y: e.clientY }; };
    this.pointerUp = e => { if (this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) < 6) this.pick(e.clientX, e.clientY); this.down = null; };
    this.pointerMove = e => {
      if (this.down || performance.now() - (this.lastHover || 0) < 60) return;
      this.lastHover = performance.now(); const id = this.pick(e.clientX, e.clientY, false);
      if (id !== this.hover) { this.hover = id; this.invalidate(); }
    };
    this.pointerLeave = () => { if (this.hover) { this.hover = null; this.invalidate(); } };
    this.pointerCancel = () => { this.down=null; };
    this.doubleClick = e => { const id=this.pick(e.clientX,e.clientY,false);if(id){this.hooks.onSelect?.({type:'agent',id});this.focus(id);}else this.fit(); };
    this.keyDown = e => {
      if(e.altKey||e.ctrlKey||e.metaKey)return;
      if(['+','=','-','_','Home','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key))e.preventDefault();else return;
      this.cameraMotion=null;
      if(e.key==='Home')this.fit();
      else if(e.key==='Escape')this.hooks.onSelect?.(null);
      else if(['+','=','-','_'].includes(e.key))this.zoomAt(e.key==='+'||e.key==='='?1:-1);
      else{const horizontal=e.key==='ArrowLeft'||e.key==='ArrowRight',axis=new THREE.Vector3().setFromMatrixColumn(this.camera.matrix,horizontal?0:1),direction=e.key==='ArrowLeft'||e.key==='ArrowDown'?-1:1;axis.multiplyScalar(direction*1.2/this.camera.zoom);this.controls.target.add(axis);this.camera.position.add(axis);this.controls.update();this.invalidate();}
    };
    this.contextLost = e => { e.preventDefault(); this.setActive(false); this.hooks.onError?.(); };
    canvas.addEventListener("pointerdown", this.pointerDown); canvas.addEventListener("pointerup", this.pointerUp); canvas.addEventListener("pointermove", this.pointerMove); canvas.addEventListener("pointerleave", this.pointerLeave); canvas.addEventListener("webglcontextlost", this.contextLost);
    canvas.addEventListener('pointercancel',this.pointerCancel);canvas.addEventListener('dblclick',this.doubleClick);canvas.addEventListener('keydown',this.keyDown);
    this.setTheme(); this.resize(true);
  }
  setTheme() {
    if (this.dead) return;
    const dark = document.documentElement.dataset.theme === "dark"; this.dark = dark; setWorldTheme(dark);
    this.scene.background = new THREE.Color(dark ? 0x252b29 : 0xefeee7);
    this.hemisphere.intensity = dark ? 1.15 : 1.50; this.sun.intensity = dark ? 1.95 : 2.45; this.invalidate();
  }
  _makeFloor(index) {
    for (const c of Object.values(this.chars)) if (c.model) {
      if (c.state !== "unknown") c.restore = { mode: c.mode, home: c.home.seat, x: c.x, y: c.y, spot: c.restIndex >= 0 ? [c.restIndex, 0] : null, breakRemaining: c.wander, poolCooldown: c.poolCooldown || 0 };
      c.model.dispose(); c.label?.element.remove(); c.model = c.label = c.seat = null;
    }
    if (this.floor) { this.savedPoolGames[this.floorIndex]=this.floor.billiards.snapshot(); this.floor.group.removeFromParent(); this.floor.dispose(); }
    this.floorIndex = index;
    const list = this.agents.slice(index * CAPACITY, (index + 1) * CAPACITY);
    this.floor = new Floor(this.hooks.title || "BOJI STUDIO", index + 1, list.length, () => this.invalidate()); this.scene.add(this.floor.group);
    this.floor.billiards.restore(this.savedPoolGames[index]);
    list.forEach((a, i) => {
      const c = this.chars[a.id]; c.seat = this.floor.seats[i]; c.home = { seat: [index, i] }; c.model = new OfficeCharacter(a); c.modelPose=null;this.floor.inner.add(c.model.root);
      const button = document.createElement("button"); button.type = "button"; button.className = "office-agent-label"; button.dataset.botId = a.id;
      const dot = document.createElement("i"), name = document.createElement("span"), request = document.createElement("b"); name.textContent = a.name; request.textContent = "!";
      button.append(dot, name, request); button.addEventListener("click", e => { e.stopPropagation(); this.hooks.onSelect?.({ type: "agent", id: a.id }); });
      button.addEventListener('dblclick',e=>{e.stopPropagation();this.hooks.onSelect?.({type:'agent',id:a.id});this.focus(a.id);});
      c.label = new CSS2DObject(button); c.label.center.set(.5,1); c.label.position.y = 2.42; c.model.root.add(c.label);
      c.restIndex = -1; c.spot = null; c.approach = null; c.poolPlanKey=null;
      this._plan(c, true);
    });
    this.hooks.onFloorChange?.(index, Math.max(1, Math.ceil(this.agents.length / CAPACITY))); this.fit(false);
  }
  setData(data) {
    const agents = data.agents || [], signature = agents.map(a => a.id + ":" + (a.avatar?.key || a.color)).join("|");
    const changed = signature !== this.signature; this.signature = signature; this.agents = agents;
    const ids = new Set(agents.map(a => a.id));
    for (const [id, c] of Object.entries(this.chars)) if (!ids.has(id)) { c.model?.dispose(); c.label?.element.remove(); delete this.chars[id]; }
    agents.forEach((a, index) => {
      let c = this.chars[a.id];
      if (!c) c = this.chars[a.id] = { id: a.id, a, index, state: stateOf(a), mode: modeOf(stateOf(a)), pos: V(0, 0, 0), path: [], wander: 15 + hash(a.id) % 12, poolCooldown: this.hooks.initialPositions?.[a.id]?.poolCooldown || 0, restore: this.hooks.initialPositions?.[a.id] };
      const previous = c.state; c.a = a; c.index = index; c.state = stateOf(a); c.mode = modeOf(c.state); c.hand = c.state === "waiting";
      if (c.state !== "unknown") c.lastKnownMode = c.mode;
      if (!changed && c.model && previous !== c.state) this._plan(c, previous === "unknown");
      if (c.model) { c.model.agent = a; c.label.element.querySelector("span").textContent = a.name; }
    });
    if (changed || !this.floor) this._makeFloor(Math.min(this.floorIndex, Math.max(0, Math.ceil(agents.length / CAPACITY) - 1)));
    this.invalidate();
  }
  _plan(c, instant = false) {
    if (!c.seat) return;
    const previousActivity=c.activity, exit=c.approach, resting=!['working','waiting'].includes(c.state);
    if(!resting){this.floor.releaseRest(c.id);c.restIndex=-1;}
    else {
      if(c.state==='offline'&&this.floor.rest[c.restIndex]?.activity!=='nap'){this.floor.releaseRest(c.id);c.restIndex=-1;}
      if(c.restIndex<0||this.floor.rest[c.restIndex]?.taken!==c.id)c.restIndex=this.floor.claimRest(c.id,c.state==='offline'?'nap':c.preferredActivity,c.poolCooldown>0?['billiards']:[]);
    }
    c.preferredActivity=undefined;c.poolPlanKey=null;
    c.spot=resting?this.floor.rest[c.restIndex]:null;
    c.target=resting?c.spot.pos.clone():c.state==='waiting'?V(c.seat.pos.x,0,c.seat.lane):c.seat.pos.clone();
    c.approach=resting?c.spot.approach:c.state==='waiting'?c.target:c.seat.approach;
    c.activity=resting?c.spot.activity:'work';c.face=resting?c.spot.face:c.state==='waiting'?.7:c.seat.face;
    c.seat.display.material.emissive.set(c.state==='working'?c.a.color:0x000000);c.seat.display.material.emissiveIntensity=.30;
    const saved=c.restore,canRestore=saved&&saved.mode===c.mode&&saved.home?.[0]===this.floorIndex&&saved.home?.[1]===c.index%CAPACITY;
    if(canRestore){
      if(resting&&saved.spot&&this.floor.rest[saved.spot[0]]&&(!this.floor.rest[saved.spot[0]].taken||this.floor.rest[saved.spot[0]].taken===c.id)&&!(c.poolCooldown>0&&this.floor.rest[saved.spot[0]].activity==='billiards')&&(c.state!=='offline'||this.floor.rest[saved.spot[0]].activity==='nap')){
        this.floor.releaseRest(c.id);c.restIndex=saved.spot[0];c.spot=this.floor.rest[c.restIndex];c.spot.taken=c.id;c.target.copy(c.spot.pos);c.approach=c.spot.approach;c.face=c.spot.face;c.activity=c.spot.activity;
      }
      c.pos.set(saved.x-20,0,saved.y-16);c.path=Math.hypot(c.pos.x-c.target.x,c.pos.z-c.target.z)<.05?[]:this.floor.route(c.pos,c.target,c.approach);c.restore=null;
    }else if(instant||!this.active){c.pos.set(c.target.x,0,c.target.z);c.path=[];}
    else c.path=this.floor.route(c.pos,c.target,c.approach,exit);
    c.departure=!instant&&c.model.sit>.05?.65:0;c.rotation=instant?c.face:c.rotation??c.face;c.speed=0;
    if(previousActivity==='billiards'&&c.activity!=='billiards')c.poolCooldown=billiardsCooldown(c.id);
    c.wander=canRestore&&saved.spot?.[0]===c.restIndex&&Number.isFinite(saved.breakRemaining)?Math.max(0,Math.min(breakDuration(c.id,c.activity),saved.breakRemaining)):breakDuration(c.id,c.activity);this._place(c,false,0);
  }
  _place(c,moving,dt=0){
    c.x=c.pos.x+20;c.y=c.pos.z+16;c.model.root.position.set(c.pos.x,0,c.pos.z);c.model.root.rotation.y=c.rotation;
    const aligned=Math.abs(Math.atan2(Math.sin(c.face-c.rotation),Math.cos(c.face-c.rotation)))<.10;
    const seated=!c.path.length&&!c.departure&&aligned&&c.target.y>.2&&Math.hypot(c.pos.x-c.target.x,c.pos.z-c.target.z)<.12;c.pose=moving?'walk':seated?'sit':'stand';
    const poseKey=[c.state,moving,seated,c.path.length||c.departure?'':c.activity].join(':');
    // Clock-only redraws keep an existing pose, including a cup held mid-sip.
    if(this.active||c.modelPose!==poseKey)c.model.update(c.state,moving,seated,this.t,this.active,{dt,activity:c.path.length||c.departure?null:c.activity,seatHeight:c.target.y,gait:Math.min(1,(c.speed||0)/1.5),keyboard:c.seat.keyboard,walkPhase:(c.walkDistance||0)*Math.PI*2/1.25,billiards:c.activity==='billiards'&&c.state==='idle'?this.floor.billiards.poseFor(c.id):null});
    c.modelPose=poseKey;
    c.seat.chair.targetSlide=c.state==='working'&&!c.departure&&(seated||Math.hypot(c.pos.x-c.seat.pos.x,c.pos.z-c.seat.pos.z)<.85)?0:.22;
    c.seat.chair.targetSwivel=c.seat.chair.targetSlide===0?0:(c.index%2?-.10:.10);
    if(c.state==='working')c.seat.display.material.emissiveIntensity=.30+(this.active?Math.sin(this.t*.8+c.index)*.025:0);
    const element=c.label.element;if(element.dataset.state!==c.state)element.dataset.state=c.state;element.dataset.activity=moving?'walk':c.activity;
    const description=this.hooks.describeAgent?.(c.a);if(description&&element.getAttribute('aria-label')!==description)element.setAttribute('aria-label',description);
    if(element.getAttribute('aria-pressed')!==String(this.selected===c.id))element.setAttribute('aria-pressed',String(this.selected===c.id));element.querySelector('b').hidden=!c.hand;
    c.label.visible=c.state==='working'||c.state==='waiting'||this.selected===c.id||this.hover===c.id;
  }
  _nextBreak(c,preferred){
    const i=this.floor.moveRest(c.id,preferred,c.poolCooldown>0||c.activity==='billiards'?['billiards']:[]);c.wander=5;
    if(i<0||i===c.restIndex)return false;
    c.restIndex=i;this._plan(c);return true;
  }
  invitePool(){
    const available=this.floor?.rest.filter(s=>s.activity==='billiards'&&!s.taken).length||0;if(!available)return 0;
    const candidates=Object.values(this.chars).filter(c=>c.model&&c.state==='idle'&&c.activity!=='billiards'&&!(c.poolCooldown>0));
    let count=0;for(const c of candidates){if(this._nextBreak(c,'billiards')&&c.activity==='billiards')count++;if(count>=Math.min(2,available))break;}
    if(count)this.invalidate();return count;
  }
  _syncBilliards(dt){
    const game=this.floor.billiards;
    const players=Object.values(this.chars).filter(c=>c.model&&c.state==='idle'&&c.activity==='billiards');
    game.setPlayers(players.map(c=>c.id));
    game.update(dt,(id,plan)=>{
      const c=this.chars[id];
      return !!c&&!c.path.length&&!c.departure&&Math.hypot(c.pos.x-plan.x,c.pos.z-plan.z)<.10&&Math.abs(Math.atan2(Math.sin(c.rotation-plan.face),Math.cos(c.rotation-plan.face)))<.12;
    });
    if(!game.plan)return;
    for(const c of players){
      const active=c.id===game.activeId,key=game.plan.key+':'+(active?'shoot':'watch');
      if(c.poolPlanKey===key)continue;c.poolPlanKey=key;
      const x=active?game.plan.x:POOL.x+(game.plan.x<POOL.x?3.85:-3.85),z=active?game.plan.z:POOL.z+1.30;
      c.target.set(x,0,z);c.approach=c.target.clone();c.face=active?game.plan.face:Math.atan2(POOL.x-x,POOL.z-z);
      c.path=this.floor.route(c.pos,c.target);c.departure=c.model.sit>.05?.5:0;
    }
  }
  _update(dt){
    if(!this.floor)return;
    // Pool visits include walking/aiming time, so repeated shot paths never extend a break.
    if(this.active&&dt)for(const c of Object.values(this.chars)){
      if(!c.model)continue;
      c.poolCooldown=Math.max(0,(c.poolCooldown||0)-dt);
      if(c.state==='idle'&&(c.activity==='billiards'||(!c.path.length&&!c.departure))&&(c.wander-=dt)<=0)this._nextBreak(c);
    }
    this._syncBilliards(dt);
    for(const c of Object.values(this.chars)){
      if(!c.model)continue;
      const hold=c.departure>0;if(hold)c.departure=Math.max(0,c.departure-dt);
      const moving=c.path.length>0&&!hold;
      let face=c.face;
      if(moving&&dt){
        const delta=c.path[0].clone().sub(c.pos);delta.y=0;const distance=delta.length(),remaining=c.path.reduce((n,p,i)=>n+p.distanceTo(i?c.path[i-1]:c.pos),0);
        if(distance>.02)face=Math.atan2(delta.x,delta.z);
        const turn=Math.abs(Math.atan2(Math.sin(face-c.rotation),Math.cos(face-c.rotation))),speed=Math.min(2.3,.20+remaining*2.1)*(1-THREE.MathUtils.smoothstep(turn,.4,2.5)*.80);
        c.speed=THREE.MathUtils.damp(c.speed||0,speed,5,dt);const step=Math.min(remaining,c.speed*dt);
        c.walkDistance=(c.walkDistance||0)+Math.min(distance,step);
        if(distance<=step)c.pos.copy(c.path.shift());else c.pos.addScaledVector(delta,step/distance);
      }
      else c.speed=0;
      if(this.active&&dt){const angle=Math.atan2(Math.sin(face-c.rotation),Math.cos(face-c.rotation));c.rotation+=angle*(1-Math.exp(-9*dt));}
      else if(!this.active&&!c.path.length)c.rotation=c.face;
      this._place(c,moving,dt);
    }
    this.floor.update(dt,this.t,this.active);
    const c=this.chars[this.selected];this.ring.visible=!!c?.model;if(c?.model)this.ring.position.set(c.pos.x,.025,c.pos.z);
  }
  setFloor(index) { if (index !== this.floorIndex && index >= 0 && index < Math.ceil(this.agents.length / CAPACITY)) { this.persist(); this._makeFloor(index); this.invalidate(); } }
  select(hit) {
    this.selected = hit?.id || null;
    const c = this.chars[this.selected]; if (c && Math.floor(c.index / CAPACITY) !== this.floorIndex) this.setFloor(Math.floor(c.index / CAPACITY));
    this.invalidate();
  }
  pick(clientX, clientY, select = true) {
    const rect = this.cv.getBoundingClientRect(), mouse = new THREE.Vector2((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1);
    const ray = new THREE.Raycaster(); ray.setFromCamera(mouse, this.camera);
    const targets = Object.values(this.chars).filter(c => c.model).map(c => c.model.root), hit = ray.intersectObjects(targets, true)[0];
    if (hit && select) this.hooks.onSelect?.({ type: "agent", id: hit.object.userData.botId });
    return hit?.object.userData.botId || null;
  }
  fit(overview = true) {
    this.cameraMotion=null;
    this._frameCamera(!overview && this.cv.clientWidth < 600); this.resize(false); this.invalidate();
  }
  _frameCamera(close) {
    const focus = Object.values(this.chars).find(c => c.model && c.state === "working") || Object.values(this.chars).find(c => c.model);
    this.controls.target.copy(close && focus ? focus.pos : V(0, 1, 0));
    this.camera.position.copy(this.controls.target).add(V(27, 24, 32)); this.camera.zoom = close ? 1.7 : 1;
    this.camera.lookAt(this.controls.target); this.controls.update(); this.camera.updateProjectionMatrix();
    if(!close){
      this.camera.updateMatrixWorld(true);
      const points=[[-W/2-.4,0,-D/2-.4],[W/2+.4,0,-D/2-.4],[-W/2-.4,0,D/2+.4],[W/2+.4,0,D/2+.4],[-W/2,7,-D/2],[-W/2,7,D/2],[W/2,7,-D/2]].map(p=>V(...p).applyMatrix4(this.camera.matrixWorldInverse));
      const bounds=new THREE.Box3().setFromPoints(points),center=bounds.getCenter(V(0,0,0)),size=bounds.getSize(V(0,0,0));
      const shift=V(1,0,0).applyQuaternion(this.camera.quaternion).multiplyScalar(center.x).addScaledVector(V(0,1,0).applyQuaternion(this.camera.quaternion),center.y);
      this.controls.target.add(shift);this.camera.position.add(shift);
      this.camera.zoom=THREE.MathUtils.clamp(Math.min((this.camera.right-this.camera.left)/size.x,(this.camera.top-this.camera.bottom)/size.y)*.91,.55,3);this.camera.updateProjectionMatrix();this.controls.update();
    }
  }
  focus(id){
    const c=this.chars[id];if(!c?.model)return;
    const target=c.pos.clone().add(V(0,.85,0)),zoom=Math.max(this.camera.zoom,1.9);
    if(!this.active){const shift=target.clone().sub(this.controls.target);this.camera.position.add(shift);this.controls.target.copy(target);this.camera.zoom=zoom;this.camera.updateProjectionMatrix();this.controls.update();}
    else this.cameraMotion={from:this.controls.target.clone(),to:target,position:this.camera.position.clone(),zoom:this.camera.zoom,toZoom:zoom,elapsed:0};
    this.invalidate();
  }
  zoomAt(direction) { this.cameraMotion=null;this.camera.zoom = THREE.MathUtils.clamp(this.camera.zoom * (direction > 0 ? 1.18 : 1 / 1.18), .55, 3); this.camera.updateProjectionMatrix(); this.invalidate(); }
  resize(refit) {
    if (this.dead) return;
    const width = Math.max(1, this.cv.clientWidth), height = Math.max(1, this.cv.clientHeight), aspect = width / height;
    const half = Math.max(13.5, 23 / aspect);
    Object.assign(this.camera, { left: -half * aspect, right: half * aspect, top: half, bottom: -half }); this.camera.updateProjectionMatrix();
    const dpr = Math.min(devicePixelRatio || 1, this.metrics.quality === "lite" ? 1 : 1.5, Math.sqrt(PIXEL_LIMIT / (width * height)));
    this.renderer.setPixelRatio(dpr); this.renderer.setSize(width, height, false); this.labels.setSize(width, height);
    if (refit) this._frameCamera(width < 600); this.invalidate();
  }
  setActive(active) {
    if (this.dead || this.active === !!active) return;
    this.active = !!active; this.metrics.targetFps = this.active ? 24 : 0;
    if (!this.active) {this.cameraMotion=null;this.persist();} this.lastTime = performance.now(); this.invalidate();
  }
  setVisible(visible) {
    if (this.dead || this.visible === !!visible) return;
    this.visible = !!visible;
    if (!this.visible) { clearTimeout(this.timer); cancelAnimationFrame(this.raf); this.timer = this.raf = 0; }
    else { this.updateClock(Date.now()); this.invalidate(); }
  }
  updateClock(now = Date.now()) {
    if (this.dead || !this.visible || !this.floor) return;
    if (this.floor.updateClock(now)) { this.metrics.clockUpdates++; this.invalidate(); }
  }
  invalidate() {
    if (this.dead) return;
    this.dirty = true; this._schedule();
  }
  _schedule() {
    if (this.dead || !this.visible || this.timer || this.raf || this.drawing) return;
    const fps = this.metrics.quality === "lite" ? 15 : (Object.values(this.chars).some(c => c.model && c.state === "working") || ["rolling","stroke"].includes(this.floor?.billiards.phase)) ? 24 : 15;
    this.metrics.targetFps = this.active ? fps : 0;
    const delay = Math.max(0, 1000 / fps - (performance.now() - this.lastDraw));
    this.timer = setTimeout(() => { this.timer = 0; this.raf = requestAnimationFrame(now => { this.raf = 0; this._draw(now); }); }, delay);
  }
  _draw(now) {
    if (this.dead || !this.visible) return;
    this.drawing = true; this.dirty = false;
    const start = performance.now(), dt = this.active ? Math.min(.12, Math.max(0, now - (this.lastTime || now)) / 1000) : 0;
    this.lastTime = now; this.lastDraw = now; this.t += dt;
    if(this.cameraMotion){const m=this.cameraMotion;m.elapsed+=dt;const k=THREE.MathUtils.smoothstep(m.elapsed,0,.45);this.controls.target.lerpVectors(m.from,m.to,k);this.camera.position.copy(m.position).addScaledVector(m.to.clone().sub(m.from),k);this.camera.zoom=THREE.MathUtils.lerp(m.zoom,m.toZoom,k);this.camera.updateProjectionMatrix();if(k===1)this.cameraMotion=null;}
    this._update(dt); this.controls.update(); this.renderer.render(this.scene, this.camera); this.labels.render(this.scene, this.camera);
    const ms = performance.now() - start, m = this.metrics; m.frames++; m.drawMs += ms; m.averageMs = m.frames < 4 ? ms : m.averageMs * .9 + ms * .1;
    m.drawCalls = this.renderer.info.render.calls; m.triangles = this.renderer.info.render.triangles;
    if (m.frames > 45 && m.averageMs > 18 && m.quality !== "lite") {
      m.quality = "lite"; this.renderer.shadowMap.enabled = this.sun.castShadow = false; this.scene.traverse(o => { if (o.material) for (const mat of [].concat(o.material)) mat.needsUpdate = true; }); this.resize(false);
    }
    if (this.active && now - (this.lastSave || 0) > 10000) { this.persist(); this.lastSave = now; }
    this.drawing = false; if (this.active || this.dirty) this._schedule();
  }
  persist() {
    if (this.dead) return;
    const rows = Object.values(this.chars).filter(c => c.home && c.state !== "unknown").map(c => ({ id: c.id, mode: c.mode, home: c.home.seat, x: c.x, y: c.y, spot: c.restIndex >= 0 ? [c.restIndex, 0] : null, until: 0, breakRemaining: c.wander, poolCooldown: c.poolCooldown || 0 }));
    // Keep checkpoints for other floors when a large roster is paged.
    const all = { ...(this.hooks.initialPositions || {}), ...Object.fromEntries(rows.map(c => [c.id, c])) };
    if(this.floor)this.savedPoolGames[this.floorIndex]=this.floor.billiards.snapshot();
    this.hooks.onPersist?.(Object.values(all).filter(c => this.chars[c.id]), this.savedPoolGames);
  }
  destroy() {
    if (this.dead) return;
    this.persist(); this.dead = true; clearTimeout(this.timer); cancelAnimationFrame(this.raf); this._theme.disconnect();
    this.controls.removeEventListener("change", this.controlChange); this.controls.dispose();
    this.cv.removeEventListener("pointerdown", this.pointerDown); this.cv.removeEventListener("pointerup", this.pointerUp); this.cv.removeEventListener("pointermove", this.pointerMove); this.cv.removeEventListener("pointerleave", this.pointerLeave); this.cv.removeEventListener("webglcontextlost", this.contextLost);
    this.cv.removeEventListener('pointercancel',this.pointerCancel);this.cv.removeEventListener('dblclick',this.doubleClick);this.cv.removeEventListener('keydown',this.keyDown);
    for (const c of Object.values(this.chars)) { c.model?.dispose(); c.label?.element.remove(); }
    this.floor?.dispose(); this.ring.geometry.dispose(); this.ring.material.dispose(); this.environment.dispose();
    disposeWorldMaterials(); disposeCharacterGeometry(); this.renderer.dispose(); this.renderer.forceContextLoss(); this.labels.domElement.remove(); this.hooks.onDestroy?.();
  }
}
