// Casual pool: any object ball scores. A legal pot keeps the turn.
// Coordinates are local to the felt. Activity/matchmaking never calls the bot API.
export const POOL = Object.freeze({ x: -8.9, z: 5.6, halfX: 2.5, halfZ: 1.2, radius: .065, bodyHalfX: 2.8, bodyHalfZ: 1.5, height: 1.18 });
const COLORS = [0xf7f4e7,0xe4b54c,0x326ca6,0xb54437,0x67477a,0xd47e35,0x3f7d61,0x8b3b33,0x282b2a,0xe4b54c,0x326ca6,0xb54437,0x67477a,0xd47e35,0x3f7d61,0x8b3b33];
const hypot = Math.hypot;
const POCKETS=[[-POOL.halfX,-POOL.halfZ],[0,-POOL.halfZ],[POOL.halfX,-POOL.halfZ],[-POOL.halfX,POOL.halfZ],[0,POOL.halfZ],[POOL.halfX,POOL.halfZ]];
const POCKET_RADIUS = .17;
const DIAMETER = POOL.radius * 2;
const FRICTION = .72;
const BALL_STEP = 1 / 120;
const CUE_OFFSETS = [.12, .24, .42, .72];
const inside = (x, z) => Math.abs(x) <= POOL.halfX - POOL.radius && Math.abs(z) <= POOL.halfZ - POOL.radius;
const pocketAim = POCKETS.map(([x, z]) => [x - Math.sign(x) * .085, z - Math.sign(z) * .085]);

function clearPath(balls, x, z, endX, endZ, target) {
  const dx = endX - x, dz = endZ - z;
  const lengthSquared = dx * dx + dz * dz;
  return !balls.some(b => {
    if (!b.id || b === target || b.pocketed) return false;
    const along = lengthSquared ? Math.max(0, Math.min(1, ((b.x - x) * dx + (b.z - z) * dz) / lengthSquared)) : 0;
    return (b.x - x - dx * along) ** 2 + (b.z - z - dz * along) ** 2 < (DIAMETER + .004) ** 2;
  });
}

function shotFrom(x, z, dx, dz) {
  const side = dx ? ((dx > 0 ? -3.6 : 3.6) - x) / -dx : Infinity;
  const end = dz ? ((dz > 0 ? -2.35 : 2.35) - z) / -dz : Infinity;
  const reach = Math.min(side, end);
  return reach <= 2.7 ? { dx, dz, reach } : null;
}

function potShot(balls, placeCue, random) {
  const cue = balls[0];
  let best = null;
  for (const b of balls) {
    if (!b.id || b.pocketed) continue;
    for (const [px, pz] of pocketAim) {
      const distance = hypot(px - b.x, pz - b.z);
      if (distance < 1e-6 || !clearPath(balls, b.x, b.z, px, pz, b)) continue;
      const nx = (px - b.x) / distance, nz = (pz - b.z) / distance;
      // The cue ball must reach this point to send the object ball down the pocket line.
      const gx = b.x - nx * DIAMETER, gz = b.z - nz * DIAMETER;
      if (!inside(gx, gz)) continue;
      for (const offset of placeCue ? CUE_OFFSETS : [0]) {
        const x = placeCue ? gx - nx * offset : cue.x;
        const z = placeCue ? gz - nz * offset : cue.z;
        if (!inside(x, z) || (placeCue && POCKETS.some(([a, c]) => hypot(x - a, z - c) < POCKET_RADIUS))) continue;
        const travel = hypot(gx - x, gz - z);
        if (travel < .04 || hypot(b.x - x, b.z - z) < DIAMETER) continue;
        const dx = (gx - x) / travel, dz = (gz - z) / travel;
        const cut = dx * nx + dz * nz;
        if (cut < .59) continue;
        const aim = shotFrom(x, z, dx, dz);
        if (!aim || !clearPath(balls, x, z, gx, gz, b)) continue;
        const objectSpeed = Math.sqrt(2 * FRICTION * (distance + .24));
        const speed = Math.sqrt((objectSpeed / (.97 * cut)) ** 2 + 2 * FRICTION * travel);
        const score = distance + travel * .65 + (1 - cut) * 5 + aim.reach * .1 + random() * 1.45;
        if (!best || score < best.score) best = { ...aim, x, z, target: b.id, speed, score };
      }
    }
  }
  return best;
}

// With no clean pot, play from the actual lie. Prefer opening a cluster to
// risking a scratch. A blocked stance can still kick off a nearby cushion.
function safetyShot(balls, random) {
  const { x, z } = balls[0];
  let best;
  for (const b of balls) {
    if (!b.id || b.pocketed) continue;
    const distance = hypot(b.x - x, b.z - z);
    if (distance < 1e-6) continue;
    const aim = shotFrom(x, z, (b.x - x) / distance, (b.z - z) / distance);
    if (!aim || !clearPath(balls, x, z, b.x, b.z, b)) continue;
    const score = distance + random() * .6;
    const speed = Math.sqrt(2 * FRICTION * (distance + .64 + random() * 1.75));
    if (!best || score < best.score) best = { ...aim, x, z, score, speed, target: b.id };
  }
  if (best) return best;
  const dx = (random() - .5) * .73;
  const dz = (z > 0 ? -1 : 1) * Math.sqrt(1 - dx * dx);
  return { ...shotFrom(x, z, dx, dz), x, z, target: null, speed: 2.52 };
}

// A deliberate cluster-opening shot when even ball in hand gives no pocket line.
function openTable(balls) {
  for (const b of balls) {
    if (!b.id || b.pocketed) continue;
    for (let angle = 0; angle < Math.PI * 2; angle += Math.PI / 8) {
      const dx = Math.cos(angle), dz = Math.sin(angle);
      for (const distance of [.32, .20, .145]) {
        const x = b.x - dx * distance, z = b.z - dz * distance;
        if (!inside(x, z) || !clearPath(balls, x, z, b.x - dx * DIAMETER, b.z - dz * DIAMETER, b)) continue;
        if (POCKETS.some(([px, pz]) => hypot(x - px, z - pz) < POCKET_RADIUS)) continue;
        const aim = shotFrom(x, z, dx, dz);
        if (aim) return { ...aim, x, z, target: b.id, speed: 2.5 };
      }
    }
  }
  return null;
}

export class BilliardsGame {
  constructor(random = Math.random) {
    this.random = random;
    this.players=[];this.activeId=null;this.turn=0;this.shots=0;this.log=[];this.plan=null;
    this.phase='waiting';this.elapsed=0;this.key=0;this.pockets=0;this.ballTime=0;this.ballRevision=0;this.rack();
  }
  get mode(){return this.players.length>1?'duo':this.players.length?'solo':'empty';}
  snapshot(){
    const {shots,turn,pockets,activeId,phase}=this;
    return {version:1,shots,turn,pockets,activeId,phase,breakPending:this.breakPending,
      contacted:this.contacted,rail:this.rail,madeBall:this.madeBall,ballInHand:this.ballInHand,
      balls:this.balls.map(({x,z,vx,vz,spinX,spinZ,pocketed,sink})=>({x,z,vx,vz,spinX,spinZ,pocketed,sink}))};
  }
  restore(saved){
    if(saved?.version!==1||!Array.isArray(saved.balls)||saved.balls.length!==16||!['shots','turn','pockets'].every(k=>Number.isSafeInteger(saved[k])&&saved[k]>=0&&saved[k]<=1e9))return false;
    const limits={x:3,z:2,vx:10,vz:10,spinX:1e7,spinZ:1e7,sink:1};
    if(saved.balls.some(b=>!b||!Object.entries(limits).every(([k,max])=>Number.isFinite(b[k])&&Math.abs(b[k])<=max)||typeof b.pocketed!=='boolean'||b.sink<0))return false;
    this.breakPending = saved.phase !== 'rolling' && saved.breakPending !== false
      && this.balls.every((b, i) => b.x === saved.balls[i].x && b.z === saved.balls[i].z && !saved.balls[i].pocketed);
    this.balls.forEach((b,i)=>{for(const k of [...Object.keys(limits),'pocketed'])b[k]=saved.balls[i][k];});
    for(const k of ['shots','turn','pockets'])this[k]=saved[k];
    this.activeId=typeof saved.activeId==='string'&&saved.activeId.length<=256?saved.activeId:null;
    for (const key of ['contacted', 'rail', 'madeBall', 'ballInHand']) this[key] = saved[key] === true;
    this.phase=['rolling', 'between'].includes(saved.phase) ? saved.phase : 'waiting';
    this.plan=null;this.elapsed=0;this.ballTime=0;
    this.ballRevision++;
    return true;
  }
  rack(){
    this.breakPending = true;
    this.contacted = this.rail = this.madeBall = this.ballInHand = false;
    this.ballRevision++;
    this.balls=[{id:0,x:-1.45,z:0}];let id=1;
    const pitch=POOL.radius*2+.009;
    for(let row=0;row<5;row++)for(let n=0;n<=row;n++)this.balls.push({id:id++,x:.74+row*pitch*.88,z:(n-row/2)*pitch});
    this.balls.forEach(b=>Object.assign(b,{vx:0,vz:0,spinX:0,spinZ:0,pocketed:false,sink:0,color:COLORS[b.id]}));
  }
  setPlayers(ids){
    const next=[...new Set(ids)].slice(0,2);
    if(next.join('\0')===this.players.join('\0'))return;
    const previous=this.activeId;this.players=next;
    if(!next.includes(previous)&&!['rolling','cleared','between'].includes(this.phase)){
      this.activeId=next[0]||null;this.plan=null;this.phase='waiting';this.elapsed=0;
    }
    if(!this.activeId&&next.length)this.activeId=next[0];
  }
  prepare(){
    if(!this.players.length)return;
    if(!this.players.includes(this.activeId))this.activeId=this.players[this.turn%this.players.length];
    const cue=this.balls[0];
    if (this.balls.every(b => !b.id || b.pocketed)) {
      this.phase = 'cleared';
      this.elapsed = 0;
      return;
    }
    let aim, kind;
    if (this.breakPending && this.balls.every(b => !b.pocketed)) {
      const dz = (this.random() - .5) * .052;
      aim = { ...shotFrom(cue.x, cue.z, Math.sqrt(1 - dz * dz), dz),
        x: cue.x, z: cue.z, target: 1, speed: 4.35 + this.random() * .86 };
      kind = 'break';
    } else {
      const place = cue.pocketed || this.ballInHand;
      aim = potShot(this.balls, place, this.random);
      kind = aim ? 'pot' : 'safety';
      if (!aim && place) aim = openTable(this.balls);
      if (!aim) aim = safetyShot(this.balls, this.random);
      if (kind === 'pot') aim.speed *= 1 + this.random() * .13;
    }
    if (cue.pocketed || cue.x !== aim.x || cue.z !== aim.z) {
      Object.assign(cue, { x: aim.x, z: aim.z, vx: 0, vz: 0, pocketed: false, sink: 0 });
      this.ballRevision++;
    }
    const x=POOL.x+cue.x-aim.dx*aim.reach,z=POOL.z+cue.z-aim.dz*aim.reach;
    const aimTime = kind === 'break' ? 1.65 + this.random() * .18 : .92 + this.random() * .72;
    this.plan={key:++this.key,player:this.activeId,x,z,face:Math.atan2(aim.dx,aim.dz),dx:aim.dx,dz:aim.dz,
      reach:aim.reach,target:aim.target,speed:aim.speed,kind,aimTime};
    this.phase='walk';this.elapsed=0;
  }
  poseFor(id){
    const follow=this.phase==='rolling'&&this.elapsed<.32;
    const aiming=this.activeId===id&&(this.phase==='aim'||this.phase==='stroke'||follow);
    const p=this.phase==='stroke'?Math.min(1,this.elapsed/.5):0;
    const backstroke=p<.6?-Math.sin(p/.6*Math.PI/2)*.16:-.16*(1-(p-.6)/.4);
    const power = Math.min(1.6, (this.plan?.speed ?? 2.5) / 2.5);
    let stroke = 0;
    if (aiming && this.phase === 'aim') stroke = -.08 * Math.sin(2 * Math.PI * this.elapsed / this.plan.aimTime) ** 2;
    if (aiming && this.phase === 'stroke') stroke = backstroke * power;
    if (aiming && follow) stroke = Math.sin(this.elapsed / .32 * Math.PI / 2) * .075 * power;
    return {aiming, stroke, phase:this.phase, reach:this.plan?.reach || 2.15};
  }
  strike(){
    if(!this.plan)return;
    const b=this.balls[0],speed=this.plan.speed;
    this.contacted = this.rail = this.madeBall = this.ballInHand = false;
    this.breakPending = false;
    b.vx=this.plan.dx*speed;b.vz=this.plan.dz*speed;
    this.shots++;this.log.push({shot:this.shots,player:this.activeId,mode:this.mode,kind:this.plan.kind});if(this.log.length>24)this.log.shift();
    this.phase='rolling';this.elapsed=0;this.ballTime=0;
  }
  update(dt, ready = (_player, _plan) => true){
    // Paused/reduced-motion scenes keep the match and every ball exactly still.
    if(!(dt>0))return;
    dt=Math.min(dt,.12);
    if(this.phase==='waiting'){this.prepare();return;}
    if(this.phase==='walk'){if(ready(this.activeId,this.plan)){this.phase='aim';this.elapsed=0;}return;}
    this.elapsed+=dt;
    if(this.phase==='aim'&&this.elapsed>=this.plan.aimTime){this.phase='stroke';this.elapsed=0;}
    else if(this.phase==='stroke'&&this.elapsed>=.5)this.strike();
    else if(this.phase==='rolling'){
      this.ballTime += dt;
      const steps = Math.floor((this.ballTime + 1e-9) / BALL_STEP);
      this.ballTime -= steps * BALL_STEP;
      this.stepBalls(steps * BALL_STEP);
      if(this.elapsed>.5&&this.balls.every(b=>b.pocketed||hypot(b.vx,b.vz)<.018)){
        this.ballInHand = this.balls[0].pocketed || !this.contacted || (!this.madeBall && !this.rail);
        const last = this.log.at(-1);
        if (last) Object.assign(last, { foul: this.ballInHand, potted: this.madeBall });
        this.phase='between';this.elapsed=0;
      }
    }else if(this.phase==='between'&&this.elapsed>=.76){
      const old=this.players.indexOf(this.activeId);
      const keep = this.madeBall && !this.ballInHand && old >= 0 && this.balls.some(b => b.id && !b.pocketed);
      if (!keep) {
        this.turn++;
        this.activeId = this.players.length ? this.players[(old + 1) % this.players.length] : null;
      }
      this.plan=null;this.phase='waiting';this.elapsed=0;
    }else if(this.phase==='cleared'&&this.elapsed>=1.6){
      this.rack();
      this.phase='waiting';this.elapsed=0;
    }
  }
  stepBalls(dt){
    if (!(dt > 0)) return;
    this.ballRevision++;
    const r=POOL.radius,hx=POOL.halfX,hz=POOL.halfZ;
    for(let left=Math.min(dt,.125);left>1e-7;){
      const h=Math.min(left,BALL_STEP);left-=h;
      for(const b of this.balls){
        if(b.pocketed){b.sink=Math.min(1,b.sink+h*3.5);continue;}
        b.x+=b.vx*h;b.z+=b.vz*h;b.spinX+=b.vz*h/r;b.spinZ-=b.vx*h/r;
        if(POCKETS.some(([x,z])=>(b.x-x)**2+(b.z-z)**2<POCKET_RADIUS**2)){
          if (b.id) this.madeBall = true;
          b.pocketed=true;b.vx=b.vz=0;this.pockets++;continue;
        }
        if (this.contacted && (Math.abs(b.x) > hx-r || Math.abs(b.z) > hz-r)) this.rail = true;
        if(Math.abs(b.x)>hx-r){b.x=Math.sign(b.x)*(hx-r);b.vx=-b.vx*.86;}
        if(Math.abs(b.z)>hz-r){b.z=Math.sign(b.z)*(hz-r);b.vz=-b.vz*.86;}
        const speed=hypot(b.vx,b.vz),loss=FRICTION*h;
        if (speed > loss) {
          const scale = 1 - loss / speed;
          b.vx *= scale;
          b.vz *= scale;
        } else {
          b.vx = b.vz = 0;
        }
      }
      for(let i=0;i<this.balls.length;i++)for(let j=i+1;j<this.balls.length;j++){
        const a=this.balls[i],b=this.balls[j];if(a.pocketed||b.pocketed)continue;
        const dx=b.x-a.x,dz=b.z-a.z,d=hypot(dx,dz);if(d>=r*2||d<1e-7)continue;
        const nx=dx/d,nz=dz/d,overlap=(r*2-d)/2+.00001;
        a.x-=nx*overlap;a.z-=nz*overlap;b.x+=nx*overlap;b.z+=nz*overlap;
        const relative=(b.vx-a.vx)*nx+(b.vz-a.vz)*nz;
        if(relative<0){
          if (!a.id) this.contacted = true;
          const impulse=-relative*.97;a.vx-=impulse*nx;a.vz-=impulse*nz;b.vx+=impulse*nx;b.vz+=impulse*nz;
        }
      }
    }
  }
}
