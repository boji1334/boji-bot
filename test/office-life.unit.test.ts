import {describe,expect,it} from 'vitest';
// @ts-expect-error Three.js is used only by the browser rig and this geometry check.
import {Vector3} from 'three';
// @ts-expect-error Browser-independent JavaScript helper.
import {BREAK_ACTIVITIES,chooseRestSpot,breakDuration,billiardsCooldown,roomRoute,roomPathClear} from '../ui/lib/office-life.js';
// @ts-expect-error Browser character rig has no TypeScript declaration.
import {OfficeCharacter} from '../ui/lib/office-character-3d.js';

describe('purposeful Chinese studio breaks',()=>{
 it('cycles every bot through all eight real activities without random selection',()=>{
   const spots=BREAK_ACTIVITIES.flatMap((activity:string)=>Array.from({length:4},()=>({activity,taken:null as string|null})));
   const seen=new Set<string>();let current=-1;
   for(let i=0;i<18;i++){const next=chooseRestSpot(spots,'boji',current);if(current>=0)spots[current].taken=null;spots[next].taken='boji';seen.add(spots[next].activity);current=next;}
   expect([...seen].sort()).toEqual([...BREAK_ACTIVITIES].sort());
 });
 it('does not double-book occupied furniture and gives a full roster room to rotate',()=>{
   const spots=BREAK_ACTIVITIES.flatMap((activity:string)=>Array.from({length:({browse:3,read:5,tea:5,nap:3,billiards:2,relax:6,pingpong:2,badminton:2} as Record<string,number>)[activity]},()=>({activity,taken:null as string|null})));
   const ids=Array.from({length:20},(_,i)=>`bot-${i}`), visits=ids.map(()=>new Set<string>());
   ids.forEach(id=>{const n=chooseRestSpot(spots,id);expect(n).toBeGreaterThanOrEqual(0);spots[n].taken=id;});
   for(let round=0;round<80;round++)ids.forEach((id,k)=>{const old=spots.findIndex((s:{taken:string|null})=>s.taken===id),next=chooseRestSpot(spots,id,old);expect(!spots[next].taken||spots[next].taken===id).toBe(true);spots[old].taken=null;spots[next].taken=id;visits[k].add(spots[next].activity);});
   visits.forEach(v=>expect(v.size).toBe(BREAK_ACTIVITIES.length));
 });
 it('leaves the pool when a break expires even when the next sofa is occupied',()=>{
   const spots=[{activity:'billiards',taken:'boji'},{activity:'relax',taken:'other'},{activity:'read',taken:null}];
   expect(chooseRestSpot(spots,'boji',0,undefined,['billiards'])).toBe(2);
 });
 it('honors a personal pool cooldown for normal rotation and explicit invitations',()=>{
   const spots=BREAK_ACTIVITIES.map((activity:string)=>({activity,taken:activity==='nap'?'boji':null}));
   for(const preferred of [undefined,'billiards'])expect(spots[chooseRestSpot(spots,'boji',3,preferred,['billiards'])].activity).toBe('relax');
   expect(spots[chooseRestSpot(spots,'boji',3)].activity).toBe('billiards');
 });
 it('bounds pool visits and leaves several minutes for other activities',()=>{
   for(let i=0;i<256;i++){const id='bot-'+i;expect(breakDuration(id,'billiards')).toBeGreaterThanOrEqual(40);expect(breakDuration(id,'billiards')).toBeLessThanOrEqual(47);expect(billiardsCooldown(id)).toBeGreaterThanOrEqual(240);expect(billiardsCooldown(id)).toBeLessThanOrEqual(300);}
 });
 it('waits rather than stealing a busy seat; offline bots prefer the daybed',()=>{
  const spots=[{activity:'browse',taken:'a'},{activity:'read',taken:'b'},{activity:'nap',taken:null}];
  expect(chooseRestSpot(spots,'a',0)).toBe(0);expect(chooseRestSpot(spots,'offline',-1,'nap')).toBe(2);
  for(const a of BREAK_ACTIVITIES)expect(breakDuration('boji',a)).toBeGreaterThanOrEqual(12);
 });
});
describe('furniture-aware routes',()=>{
 it('takes a clear direct path and retains clearance around smoothed corners',()=>{
   expect(roomRoute({x:-5,z:0},{x:5,z:0},[])).toEqual([{x:5,z:0}]);
   const obstacles=[{minX:-2,maxX:2,minZ:-2,maxZ:2}],from={x:-5,z:0},points=roomRoute(from,{x:5,z:0},obstacles);
   expect(points.length).toBeLessThanOrEqual(4);let previous=from;
   for(const next of points){expect(roomPathClear(previous,next,obstacles)).toBe(true);previous=next;}
 });
 it('invalidates the cached room grid when furniture is added',()=>{
   const obstacles:any[]=[];roomRoute({x:-5,z:0},{x:5,z:0},obstacles);
   obstacles.push({minX:-1,maxX:1,minZ:-15,maxZ:15});
   expect(roomRoute({x:-5,z:0},{x:5,z:0},obstacles)).toEqual([]);
 });
 it('goes around a desk, not across it, including diagonal corners',()=>{
   const obstacle={minX:-2,maxX:2,minZ:-2,maxZ:2},start={x:-5,z:0},end={x:5,z:0};
   const points=roomRoute(start,end,[obstacle]);expect(points.length).toBeGreaterThan(2);
   let previous=start;for(const p of points){for(let s=0;s<=100;s++){const x=previous.x+(p.x-previous.x)*s/100,z=previous.z+(p.z-previous.z)*s/100;expect(x>-2.37&&x<2.37&&z>-2.37&&z<2.37).toBe(false);}previous=p;}
   expect(previous.x).toBeCloseTo(end.x);expect(previous.z).toBeCloseTo(end.z);
 });
 it('returns no route rather than walking through an impassable wall',()=>{
   expect(roomRoute({x:-5,z:0},{x:5,z:0},[{minX:-1,maxX:1,minZ:-15,maxZ:15}])).toEqual([]);
 });
});
describe('articulated upstream pixel robot',()=>{
 const agent={id:'boji',color:'#4f8271',avatar:{portrait:true,material:{color:'#d8ae8d'}}};
 it('uses the original screen-face pixels in a white block rig',()=>{
   const c=new OfficeCharacter(agent);expect(c.root.userData.form).toBe('simple-mascot');expect(c.head.children[0].geometry.type).toBe('ExtrudeGeometry');expect(c.faceMap.image).toMatchObject({width:96,height:288});expect(c.eyes).toHaveLength(2);expect(c.eyes.every((eye:any)=>!eye.visible)).toBe(true);c.dispose();
 });
 it('supports a book, cup, a pool cue, seated sleep and grounded knees',()=>{
   const c=new OfficeCharacter(agent);
   c.update('idle',false,true,1,false,{activity:'read',seatHeight:.67});expect(c.book.visible).toBe(true);expect(c.knees[0].rotation.x).toBeGreaterThan(1);expect(c.rig.position.y).toBeCloseTo(-.24);
   c.update('idle',false,true,1,false,{activity:'tea',seatHeight:.67});expect(c.book.visible).toBe(false);expect(c.cup.visible).toBe(true);
   c.update('idle',false,false,1,false,{activity:'billiards',billiards:{aiming:true,reach:2.15,stroke:0}});expect(c.cue.visible).toBe(true);expect(c.rig.rotation.x).toBeGreaterThan(.1);expect(c.elbows[0].rotation.x).toBeLessThan(-1);
   c.update('offline',false,true,1,false,{activity:'nap'});expect(c.eyes[0].scale.y).toBeLessThan(.2);expect(c.cup.visible).toBe(false);c.dispose();
 });
 it('places both wrists on the keyboard with feet on the floor',()=>{
   const c=new OfficeCharacter(agent);c.update('working',false,true,1,false,{activity:'work',seatHeight:.67,keyboard:{height:1.28,reach:.55}});c.root.updateMatrixWorld(true);
   for(const hand of c.hands){const p=hand.getWorldPosition(new Vector3());expect(p.y).toBeCloseTo(1.28,1);expect(p.z).toBeCloseTo(.55,1);}
   for(const knee of c.knees){const shoe=knee.children.at(-1),bottom=shoe.getWorldPosition(new Vector3()).y-.075;expect(bottom).toBeGreaterThan(-.015);expect(bottom).toBeLessThan(.05);}
   c.dispose();
 });
 it('raises the cup to the mouth for a sip while keeping it upright',()=>{
   const c=new OfficeCharacter(agent),heights:number[]=[];
   for(let frame=0;frame<700;frame++){c.update('idle',false,true,frame/60,true,{dt:1/60,activity:'tea',seatHeight:.73});c.root.updateMatrixWorld(true);heights.push(c.cup.getWorldPosition(new Vector3()).y);const axis=new Vector3(0,1,0).transformDirection(c.cup.matrixWorld);expect(axis.y).toBeGreaterThan(.999);}
   expect(Math.max(...heights.slice(100))-Math.min(...heights.slice(100))).toBeGreaterThan(.45);c.dispose();
 });
});
