// Simple mascot heads on the articulated rigs in the existing Chinese studio.
import * as THREE from 'three';
import {robotFaceTexture,disposeRobotFaces} from './robot-face.js';
import {botIdentity} from './bot-identity.js';
import {headOutline} from './bot-head-art.js';
const material=color=>new THREE.MeshStandardMaterial({color,roughness:1,metalness:0,flatShading:true,envMapIntensity:0});
const shared={body:new THREE.BoxGeometry(.53,.56,.30),head:new THREE.BoxGeometry(.78,.62,.46),face:new THREE.PlaneGeometry(.78,.62),ear:new THREE.BoxGeometry(.12,.20,.22),upper:new THREE.BoxGeometry(.14,.30,.16),fore:new THREE.BoxGeometry(.13,.28,.14),hand:new THREE.BoxGeometry(.14,.14,.17),thigh:new THREE.BoxGeometry(.18,.36,.20),shin:new THREE.BoxGeometry(.14,.38,.17),boot:new THREE.BoxGeometry(.20,.14,.29),eye:new THREE.BoxGeometry(.12,.11,.02),panel:new THREE.BoxGeometry(.11,.10,.02),antenna:new THREE.BoxGeometry(.035,.22,.035),antennaTip:new THREE.BoxGeometry(.09,.09,.09),cue:new THREE.CylinderGeometry(.013,.025,2.5,8),cueTip:new THREE.CylinderGeometry(.018,.018,.045,8),page:new THREE.BoxGeometry(.23,.018,.32),cover:new THREE.BoxGeometry(.25,.025,.34),cup:new THREE.CylinderGeometry(.075,.06,.14,10)};
const bodyBoxes = new Set([
  shared.body, shared.panel, shared.upper, shared.fore, shared.hand, shared.thigh, shared.shin, shared.boot,
]);
const equipment = {
  paddle: new THREE.CylinderGeometry(.20, .20, .038, 20),
  rim: new THREE.TorusGeometry(.24, .022, 5, 22),
  grip: new THREE.CylinderGeometry(.033, .037, .32, 8),
  crown: new THREE.CylinderGeometry(.32, .24, .14, 12),
  point: new THREE.ConeGeometry(.12, .24, 5),
  gem: new THREE.OctahedronGeometry(.079),
};
const headGeometry=new Map();
function silhouetteGeometry(profile){if(!headGeometry.has(profile)){const shape=new THREE.Shape();headOutline(profile).forEach(([x,y],i)=>shape[i?'lineTo':'moveTo']((x-50)*.01,(50-y)*.01));shape.closePath();const geometry=new THREE.ExtrudeGeometry(shape,{depth:.46,bevelEnabled:false,steps:1});geometry.translate(0,0,-.23);headGeometry.set(profile,geometry);}return headGeometry.get(profile);}
const headFace=new THREE.PlaneGeometry(1,1);
const mesh=(geometry,material,parent,x=0,y=0,z=0,shadow=true)=>{const m=new THREE.Mesh(geometry,material);m.position.set(x,y,z);m.castShadow=shadow;parent.add(m);return m;};
const DOWN=new THREE.Vector3(0,-1,0),X_AXIS=new THREE.Vector3(1,0,0);
const UP = new THREE.Vector3(0, 1, 0);
const smooth = THREE.MathUtils.smoothstep;
const mix = THREE.MathUtils.lerp;

// String the oval once, sharing the small line buffer across all rackets.
const strings = [];
for (let i = -4; i <= 4; i++) {
  const u = i * .05, v = Math.sqrt(.24 ** 2 - u ** 2);
  strings.push(u, -v, 0, u, v, 0, -v, u, 0, v, u, 0);
}
equipment.strings = new THREE.BufferGeometry();
equipment.strings.setAttribute('position', new THREE.Float32BufferAttribute(strings, 3));
export class OfficeCharacter{
 rackets = {};
 constructor(agent){
  this.id=agent.id;this.agent=agent;this.identity=agent.avatar?.identity||botIdentity('blue');const p=this.identity;
  this.root=new THREE.Group();this.rig=new THREE.Group();this.root.add(this.rig);this.sit=0;this.turn=0;
  Object.assign(this.root.userData,{identityKey:p.key,design:p.design,animal:'robot',form:'simple-mascot',profile:p.profile});
  this.ownedMaterials=[material(p.shell),material('#e3e8ef'),material('#ffffff'),material('#c9d1dc'),material('#e3e8ef'),material(p.trim),material(p.eye),material('#ffffff'),material('#373c45')];
  const[shell,shade,white,dark,shoe,accent,eye,paper,wood]=this.ownedMaterials;
  const body=mesh(shared.body,shell,this.rig,0,1.17);body.scale.x=p.profile==='squircle'?1.08:p.profile==='bean'?.92:1;mesh(shared.panel,accent,this.rig,0,1.19,.161);
  this.head=new THREE.Group();this.head.position.set(0,1.77,0);this.rig.add(this.head);this.head.userData.design=p.design;this.head.userData.animal='robot';this.head.userData.profile=p.profile;mesh(silhouetteGeometry(p.profile),shell,this.head);
  this.faceMap=robotFaceTexture(p);const faceMaterial=new THREE.MeshBasicMaterial({map:this.faceMap,toneMapped:false,transparent:true,alphaTest:.5,depthWrite:false});this.ownedMaterials.push(faceMaterial);mesh(headFace,faceMaterial,this.head,0,0,.232,false);
  this.eyes=[];for(const side of [-1,1]){const e=mesh(shared.eye,eye,this.head,side*.13,0,.24,false);e.visible=false;this.eyes.push(e);}
  this.ears=[];this.tail=new THREE.Group();this.rig.add(this.tail);
  this.arms=[];this.elbows=[];this.hands=[];
  for(const side of [-1,1]){const a=new THREE.Group();a.position.set(side*.34,1.43,0);this.rig.add(a);mesh(shared.upper,shade,a,0,-.15);const e=new THREE.Group();e.position.y=-.30;a.add(e);mesh(shared.fore,white,e,0,-.14);this.hands.push(mesh(shared.hand,shade,e,0,-.32,.01));this.arms.push(a);this.elbows.push(e);}
  this.legs=[];this.knees=[];
  for(const side of [-1,1]){const hip=new THREE.Group();hip.position.set(side*.17,.91,0);this.rig.add(hip);mesh(shared.thigh,shell,hip,0,-.19);const knee=new THREE.Group();knee.position.y=-.38;hip.add(knee);mesh(shared.shin,shade,knee,0,-.215);mesh(shared.boot,shoe,knee,0,-.43,.07);this.legs.push(hip);this.knees.push(knee);}
  this.book=new THREE.Group();for(const side of [-1,1]){const leaf=new THREE.Group();leaf.rotation.z=side*.12;leaf.position.x=side*.12;mesh(shared.cover,accent,leaf,0,0,0,false);mesh(shared.page,paper,leaf,0,.024,0,false);this.book.add(leaf);}this.rig.add(this.book);this.book.visible=false;
  this.cup=mesh(shared.cup,paper,this.elbows[1],0,-.31,.05,false);this.cup.visible=false;this.cue=new THREE.Group();mesh(shared.cue,wood,this.cue).rotation.x=Math.PI/2;mesh(shared.cueTip,accent,this.cue,0,0,1.27,false).rotation.x=Math.PI/2;this.rig.add(this.cue);this.cue.visible=false;this.cue.position.set(.53,1.25,.05);this.cue.rotation.x=Math.PI/2;
  if (agent.isBoss) {
    const gold = material('#ffbd37');
    this.ownedMaterials.push(gold);
    this.head.scale.setScalar(1.24);
    this.root.userData.form = 'crowned-host';
    mesh(equipment.crown, gold, this.head, 0, .401, 0);
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3;
      mesh(equipment.point, gold, this.head, .22 * Math.sin(a), .53, .22 * Math.cos(a));
    }
    mesh(equipment.gem, accent, this.head, 0, .408, .28);
    body.material = material('#226663');
    this.ownedMaterials.push(body.material);
  }
  this.phase=[...agent.id].reduce((n,c)=>n+c.charCodeAt(0),0)%29;this.ik={direction:new THREE.Vector3(),bend:new THREE.Vector3(),elbow:new THREE.Vector3(),fore:new THREE.Vector3(),shoulderQ:new THREE.Quaternion(),elbowQ:new THREE.Quaternion(),inverse:new THREE.Quaternion()};this.root.traverse(o=>{if(o.isMesh)o.userData.botId=agent.id;});
 }
  bodyParts() {
    const parts = [];
    this.rig.traverse(part => {
      if (!bodyBoxes.has(part.geometry)) return;
      const {width, height, depth} = part.geometry.parameters;
      parts.push({part, scale:new THREE.Vector3(width, height, depth)});
    });
    return parts;
  }
  racket(activity) {
    if (this.bat) this.bat.visible = false;
    if (!['pingpong', 'badminton'].includes(activity)) return;
    if (!this.rackets[activity]) {
      const table = activity === 'pingpong';
      const bat = new THREE.Group();
      const paint = material(table ? '#d82d2d' : '#086359');
      this.ownedMaterials.push(paint);
      const grip = mesh(equipment.grip, this.ownedMaterials[8], bat, 0, table ? .05 : .25);
      if (!table) grip.scale.y = 2.2;
      const face = mesh(table ? equipment.paddle : equipment.rim, paint, bat, 0, table ? .34 : .8);
      if (table) {
        face.rotation.x = Math.PI / 2;
        const rubber = mesh(equipment.paddle, this.ownedMaterials[8], face, 0, -.021, 0, false);
        rubber.scale.y = .17;
      } else {
        face.scale.y = 1.22;
        const thread = new THREE.LineBasicMaterial({ color: 0xe6ece3, transparent: true, opacity: .62 });
        this.ownedMaterials.push(thread);
        face.add(new THREE.LineSegments(equipment.strings, thread));
      }
      bat.traverse(o => { if (o.isMesh) o.userData.botId = this.id; });
      this.hands[1].add(bat);
      this.rackets[activity] = bat;
    }
    this.bat = this.rackets[activity];
    this.bat.visible = true;
  }
  reachHand(i,x,y,z,dt,motion){
    const a=this.arms[i],e=this.elbows[i],k=this.ik;
    k.direction.set(x-a.position.x,y-a.position.y,z);const distance=THREE.MathUtils.clamp(k.direction.length(),.025,.619);k.direction.normalize();
    const along=(.30**2-.32**2+distance**2)/(2*distance),height=Math.sqrt(Math.max(0,.30**2-along**2));
    k.bend.copy(DOWN).addScaledVector(k.direction,-DOWN.dot(k.direction));
    if(k.bend.lengthSq()<.00001)k.bend.set(0,0,1);k.bend.normalize();
    k.elbow.copy(k.direction).multiplyScalar(along).addScaledVector(k.bend,height);
    k.shoulderQ.setFromUnitVectors(DOWN,k.fore.copy(k.elbow).normalize());
    k.fore.copy(k.direction).multiplyScalar(distance).sub(k.elbow).normalize().applyQuaternion(k.inverse.copy(k.shoulderQ).invert());
    k.elbowQ.setFromUnitVectors(DOWN,k.fore);
    const blend=motion?1-Math.exp(-14*dt):1;a.quaternion.slerp(k.shoulderQ,blend);e.quaternion.slerp(k.elbowQ,blend);
  }
  playRacket(table, player) {
    const hit = player?.hit;
    const time = player?.swingTime ?? 0;
    const smash = hit?.kind === 'smash';
    const overhead = !table && hit?.y > 2.3;
    const low = !table && hit?.y < 1.5 && hit.kind !== 'serve';
    const fore = hit?.backhand ? -1 : 1;
    const load = hit ? smooth(time, -.43, -.16) : 0;
    const recover = smooth(time, .09, .39);
    const power = load * (1 - recover);
    const back = load * (1 - smooth(time, -.16, 0));
    const follow = smooth(time, 0, smash ? .088 : .14) * (1 - recover);
    const jump = smash && overhead ? .44 * (1 - smooth(Math.abs(time), 0, .28)) : 0;
    const stride = player?.step || 0;
    const crouch = .045 + .065 * Math.abs(stride) + (smash ? .12 : .06) * back + (low ? .16 * power : 0);
    const celebrate = player?.celebrate || 0;
    this.rig.position.y = jump - crouch + celebrate * .09;
    this.rig.rotation.set(.11 * back + (smash ? .23 : .10) * follow, fore * (.45 * back - .55 * follow), -.09 * stride);
    this.head.rotation.set(-.18 * jump + .15 * follow, THREE.MathUtils.clamp((player?.look || 0) * .19, -.4, .4), 0);
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      this.legs[i].rotation.set(-.22 - crouch + side * (.46 * stride + (low ? .5 * power : .34 * jump)), 0, side * (.19 + .24 * Math.abs(stride)));
      this.knees[i].rotation.x = .30 + crouch * 1.4 + jump * (i ? .95 : .36);
    }
    if (hit?.kind === 'serve' && time < -.22) {
      const release = smooth(time, -.69, -.22);
      this.reachHand(0, -.05 - .51 * release, (table ? 1.52 : 1.37) + .18 * Math.sin(release * Math.PI), .53, 0, false);
    } else {
      this.arms[0].rotation.set(-.82 - back - 1.55 * celebrate, 0, -.32 - .48 * power);
      this.elbows[0].rotation.x = -.57 - .45 * celebrate;
    }

    // Solve backwards from the face centre. At t=0 both the bat and the
    // ball use the same contact point, even at opposite ends of the court.
    const x = mix(.55, hit?.grip ?? .55, power) + fore * ((overhead ? .42 : .32) * back - .42 * follow);
    const y = mix(table ? 1.62 : 1.89, hit?.y ?? 1.8, power) - this.rig.position.y +
      (overhead ? .04 : smash ? .18 : -.20) * back + (smash ? -1.03 : hit?.kind === 'chop' ? -.32 : .29) * follow;
    const z = mix(.49, hit?.reach ?? .49, power) - (overhead ? .78 : .49) * back + .08 * follow;
    const axis = this.ik.bend.set(x - .34, y - 1.38, z - .11).normalize();
    const length = table ? .34 : .8;
    this.bat.quaternion.setFromUnitVectors(UP, axis);
    this.reachHand(1, x - axis.x * length, y - axis.y * length, z - axis.z * length, 0, false);
    this.ik.inverse.copy(this.arms[1].quaternion).multiply(this.elbows[1].quaternion).invert();
    this.bat.quaternion.premultiply(this.ik.inverse);
  }
  update(state,moving,seated,t,motion,pose={}){
    const dt=pose.dt??1/24,activity=state==='offline'?'nap':pose.activity;
    const desired=seated?1:0;this.sit=motion?THREE.MathUtils.damp(this.sit,desired,7,dt):desired;
    const gait=pose.gait??(moving?1:0),s=motion?Math.sin(pose.walkPhase??(t*6.4+this.phase)):0,slow=motion?Math.sin(t*1.3+this.phase):0;
    this.rig.position.y=this.sit*((pose.seatHeight||.67)-.91)+(motion&&!moving?slow*.006:moving&&motion?Math.abs(s)*.018*gait:0);
    const poolAim=activity==='billiards'&&!moving&&pose.billiards?.aiming;
    const lean=poolAim?.18:this.sit*(activity==='nap'?.085:state==='working'?.035:0);
    this.rig.rotation.x=motion?THREE.MathUtils.damp(this.rig.rotation.x,lean,7,dt):lean;
    this.head.rotation.set(poolAim?.24:activity==='read'&&!moving?.15:activity==='nap'&&!moving?.16:0,motion&&!moving?Math.sin(t*.60+this.phase)*.11:0,activity==='nap'&&!moving?-.13:0);
    if(this.tail)this.tail.rotation.y=motion&&activity!=='nap'?Math.sin(t*1.05+this.phase)*.20:0;
    this.ears?.forEach((ear,i)=>{ear.rotation.z=(i?-1:1)*(this.identity.animal==='rabbit'?.12:.14)+(motion&&activity!=='nap'?Math.pow(Math.max(0,Math.sin(t*.65+this.phase+i*2)),12)*.11:0);});
    const sitting=this.sit;
    this.rig.rotation.y = this.rig.rotation.z = 0;
    this.legs.forEach((leg,i)=>{leg.rotation.z=0;leg.rotation.x=-1.16*sitting+(moving?s*.40*(i?-1:1)*gait:0)*(1-sitting);this.knees[i].rotation.x=1.16*sitting+(moving?Math.max(0,s*(i?1:-1))*.28*gait:0)*(1-sitting);});
    this.arms.forEach((arm,i)=>{let x=moving?s*.22*(i?1:-1)*gait:.04,z=i?-.07:.07,elbow=-.08;
      if(seated&&state==='working'){x=-.9+(motion?Math.sin(t*3.1+this.phase+i*1.8)*.018:0);elbow=-1.25;}
      else if(!moving&&activity==='read'){x=-.65;elbow=-1.12;z=i?-.28:.28;}
      else if(!moving&&activity==='browse'&&i===1){x=-1.2;elbow=-.25;z=-.2+(motion?slow*.06:0);}
      else if(!moving&&activity==='tea'&&i===1){x=-.58;elbow=-1.5+(motion?Math.sin(t*.42+this.phase)*.25:0);}
      else if(poolAim){x=i?-.73:-.62;elbow=i?-1.0:-1.08;z=i?-.18:.32;x+=i?(pose.billiards.stroke||0)*.5:0;}
      else if(!moving&&activity==='nap'){x=-.2;elbow=-.72;}
      if(state==='waiting'&&!moving&&i===1){z=-2.4;x=motion?Math.sin(t*1.5+this.phase)*.055:0;elbow=-.25;}
      const contact=!moving&&((seated&&state==='working')||activity==='read'||(activity==='tea'&&i===1));
      if(!contact){arm.rotation.set(motion?THREE.MathUtils.damp(arm.rotation.x,x,12,dt):x,0,motion?THREE.MathUtils.damp(arm.rotation.z,z,12,dt):z);this.elbows[i].rotation.set(motion?THREE.MathUtils.damp(this.elbows[i].rotation.x,elbow,12,dt):elbow,0,0);}
    });
    this.racket(moving ? null : activity);
    if (this.bat?.visible) this.playRacket(activity === 'pingpong', pose.racket);
    const typing=motion&&(t*.18+this.phase*.17)%1<.77;
    if(!moving&&seated&&state==='working'){
      const lean=this.rig.rotation.x,k=pose.keyboard||{height:1.28,reach:.55};
      for(let i=0;i<2;i++){
        const tap=typing?Math.sin(t*10+this.phase+i*2.1)*.006:0,y=k.height-this.rig.position.y+tap,z=k.reach;
        this.reachHand(i,(i?1:-1)*.21,Math.cos(lean)*y+Math.sin(lean)*z,-Math.sin(lean)*y+Math.cos(lean)*z,dt,motion);
      }
      this.head.rotation.x=typing?.055:.015;this.head.rotation.y=typing?slow*.015:slow*.06;
    }else if(!moving&&activity==='read')for(let i=0;i<2;i++)this.reachHand(i,(i?1:-1)*.22,1.20,.46,dt,motion);
    else if(!moving&&activity==='tea'){
      const cycle=motion?(t*.105+this.phase*.13)%1:0;
      const sip=THREE.MathUtils.smoothstep(cycle,.30,.43)*(1-THREE.MathUtils.smoothstep(cycle,.62,.77));
      this.reachHand(1,.22-sip*.08,1.08+sip*.52,.40-sip*.035,dt,motion);
      this.cup.quaternion.copy(this.arms[1].quaternion).multiply(this.elbows[1].quaternion).invert().multiply(this.ik.inverse.setFromAxisAngle(X_AXIS,-this.rig.rotation.x));
      this.head.rotation.x=-sip*.045;
    }
    this.book.visible=activity==='read'&&!moving&&state!=='offline';this.book.position.set(0,1.20,.46);this.book.rotation.x=.22;
    this.cup.visible=activity==='tea'&&!moving&&state!=='offline';
    this.cue.visible=activity==='billiards'&&!moving&&state==='idle';
    if(poolAim){
      const tilt = this.rig.rotation.x;
      const height = 1.245 - this.rig.position.y;
      const cueZ = (pose.billiards.reach || 2.15) - 1.2925 - .065 + (pose.billiards.stroke || 0);
      const y = height * Math.cos(tilt) + cueZ * Math.sin(tilt);
      const z = cueZ * Math.cos(tilt) - height * Math.sin(tilt);
      const blend = motion && pose.billiards.phase === 'aim' ? 1 - Math.exp(-16 * dt) : 1;
      this.cue.position.set(mix(this.cue.position.x, 0, blend), mix(this.cue.position.y, y, blend), mix(this.cue.position.z, z, blend));
      this.cue.rotation.set(motion?THREE.MathUtils.damp(this.cue.rotation.x,-tilt,10,dt):-tilt,0,0);
    }else{this.cue.position.set(motion?THREE.MathUtils.damp(this.cue.position.x,.53,10,dt):.53,motion?THREE.MathUtils.damp(this.cue.position.y,1.25,10,dt):1.25,motion?THREE.MathUtils.damp(this.cue.position.z,.05,10,dt):.05);this.cue.rotation.set(motion?THREE.MathUtils.damp(this.cue.rotation.x,Math.PI/2,10,dt):Math.PI/2,0,.08);}
    const blink=activity==='nap'&&!moving?.15:motion&&(t+this.phase)%4.8<.18?.12:1;for(const eye of this.eyes)eye.scale.y=.11*blink;this.faceMap.offset.y=(activity==='nap'&&!moving?0:blink<.5?1:2)/3;
  }
  dispose(){this.root.removeFromParent();this.ownedMaterials.forEach(m=>m.dispose());this.faceMap.dispose();}
}
export function disposeCharacterGeometry(){for(const g of [...Object.values(shared), ...Object.values(equipment)])g.dispose();for(const g of headGeometry.values())g.dispose();headGeometry.clear();headFace.dispose();disposeRobotFaces();}
