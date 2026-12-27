import {describe,expect,it} from 'vitest';
// @ts-expect-error Browser-independent JavaScript simulation.
import {BilliardsGame,POOL} from '../ui/lib/office-billiards.js';
const run=(g:any,seconds:number)=>{for(let t=0;t<seconds;t+=.025)g.update(.025,()=>true);};
const seeded = (seed: number) => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
describe('lightweight casual billiards',()=>{
 it('creates a full sixteen-ball rack with non-overlapping positions',()=>{
  const g=new BilliardsGame();expect(g.balls).toHaveLength(16);
  for(let i=0;i<16;i++)for(let j=i+1;j<16;j++)expect(Math.hypot(g.balls[i].x-g.balls[j].x,g.balls[i].z-g.balls[j].z)).toBeGreaterThan(POOL.radius*2);
 });
 it('plays multiple real shots alone and transfers motion into object balls',()=>{
  const g=new BilliardsGame();g.setPlayers(['boji']);run(g,2.5);
  expect(g.shots).toBe(1);expect(g.balls[0].vx).toBeGreaterThan(0);
  let transferred=false;for(let i=0;i<80;i++){g.update(.025,()=>true);transferred ||= g.balls.some((b:any)=>b.id&&Math.hypot(b.vx,b.vz)>.01);}expect(transferred).toBe(true);
  run(g,28);expect(g.shots).toBeGreaterThan(2);expect(g.log.every((s:any)=>s.player==='boji'&&s.mode==='solo')).toBe(true);
 });
 it('keeps a legal pot, passes on a miss or scratch and varies every break',()=>{
  const g=new BilliardsGame(seeded(1));g.setPlayers(['a','b','c']);run(g,45);
  expect(g.mode).toBe('duo');expect(g.players).toEqual(['a','b']);expect(g.shots).toBeGreaterThan(3);
  expect(new Set(g.log.map((s:any)=>s.player)).size).toBe(2);
  expect(g.log.some((s:any)=>s.potted && !s.foul)).toBe(true);
  for(let i=1;i<g.log.length;i++) {
   const prev=g.log[i-1];
   expect(g.log[i].player===prev.player).toBe(prev.potted && !prev.foul);
  }
  const breaks = [1, 201, 1137].map(seed => {
   const match = new BilliardsGame(seeded(seed));
   match.setPlayers(['a']);
   match.prepare();
   return match.plan.dz;
  });
  expect(new Set(breaks).size).toBe(3);
 });
 it('plays a safety without moving the cue ball by hand, and preserves a scratch across refresh',()=>{
  const g=new BilliardsGame(seeded(11));
  g.breakPending=false;
  g.setPlayers(['a','b']);
  for(const b of g.balls)if(b.id>1)b.pocketed=true;
  Object.assign(g.balls[0],{x:2.1,z:0});
  Object.assign(g.balls[1],{x:2.36,z:0});
  g.prepare();
  expect(g.plan.kind).toBe('safety');
  expect(g.balls[0]).toMatchObject({x:2.1,z:0});
  g.strike();
  Object.assign(g.balls[0],{x:2.46,z:1.15,vx:.3,vz:.4});
  run(g,.65);
  expect(g.ballInHand).toBe(true);
  const next=new BilliardsGame(seeded(23));
  expect(next.restore(g.snapshot())).toBe(true);
  next.setPlayers(['a','b']);
  run(next,1);
  expect(next.activeId).toBe('b');
  expect(next.balls[0].pocketed).toBe(false);
 });
 it('does not shoot until the active bot reaches and faces its aiming position',()=>{
  const g=new BilliardsGame();g.setPlayers(['a']);for(let i=0;i<400;i++)g.update(.025,()=>false);
  expect(g.shots).toBe(0);expect(g.phase).toBe('walk');run(g,3);expect(g.shots).toBe(1);
 });
 it('keeps aiming positions outside the table footprint and inside the room',()=>{
  const g=new BilliardsGame();g.setPlayers(['a','b']);
  for(let i=0;i<4000;i++){
   g.update(.025,()=>true);if(!g.plan)continue;
   const p=g.plan;expect(p.reach).toBeLessThanOrEqual(2.7);expect(Math.abs(p.x-POOL.x)>POOL.bodyHalfX+.38||Math.abs(p.z-POOL.z)>POOL.bodyHalfZ+.38).toBe(true);
   expect(p.x).toBeGreaterThan(-14.2);expect(p.x).toBeLessThan(14.2);expect(p.z).toBeGreaterThan(-9.2);expect(p.z).toBeLessThan(9.2);
  }
 });
 it('lets the remaining bot keep playing when a partner returns to work',()=>{
  const g=new BilliardsGame();g.setPlayers(['a','b']);run(g,10);const before=g.shots;
  g.setPlayers(['b']);run(g,25);expect(g.mode).toBe('solo');expect(g.shots).toBeGreaterThan(before);expect(g.log.at(-1).player).toBe('b');
  g.setPlayers([]);run(g,10);const end=g.shots;run(g,10);expect(g.shots).toBe(end);
 });
 it('restores moving balls and shot count without reracking on refresh',()=>{
  const g=new BilliardsGame();g.setPlayers(['a','b']);run(g,3);
  expect(g.phase).toBe('rolling');const saved=JSON.parse(JSON.stringify(g.snapshot())),next=new BilliardsGame();
  expect(next.restore(saved)).toBe(true);expect(next.balls.map((b:any)=>({x:b.x,z:b.z,vx:b.vx,vz:b.vz}))).toEqual(g.balls.map((b:any)=>({x:b.x,z:b.z,vx:b.vx,vz:b.vz})));
  expect(next.shots).toBe(g.shots);expect(next.activeId).toBe(g.activeId);next.setPlayers(['a','b']);next.update(.1,()=>true);expect(next.shots).toBe(saved.shots);
 });
 it('rejects malformed saved games before mutating the live table',()=>{
  const g=new BilliardsGame(),before=JSON.stringify(g.snapshot());
  for(const value of [null,{}, {...g.snapshot(),balls:[]},{...g.snapshot(),shots:-1},{...g.snapshot(),balls:g.balls.map((b:any)=>({...b,x:Infinity}))}]){expect(g.restore(value)).toBe(false);expect(JSON.stringify(g.snapshot())).toBe(before);}
 });
 it('freezes the entire match at dt=0, including rolling balls and turn timers',()=>{
  const g=new BilliardsGame();g.setPlayers(['a']);run(g,3);const before=JSON.stringify(g);
  for(let i=0;i<50;i++)g.update(0,()=>true);expect(JSON.stringify(g)).toBe(before);
 });
 it('models cushion bounces, friction, pockets and cue-ball replacement',()=>{
  const g=new BilliardsGame();for(const b of g.balls)if(b.id)b.pocketed=true;
  const b=g.balls[0];Object.assign(b,{x:2.39,z:.3,vx:2,vz:0});g.stepBalls(.1);expect(b.vx).toBeLessThan(0);
  for(let i=0;i<100;i++)g.stepBalls(.1);expect(Math.hypot(b.vx,b.vz)).toBeLessThan(.01);
  Object.assign(b,{x:2.46,z:1.15,vx:.5,vz:.3});g.stepBalls(.02);expect(b.pocketed).toBe(true);
  const last = g.balls[1];
  Object.assign(last, { pocketed: false, x: .4, z: .7 });
  g.setPlayers(['a']);g.prepare();expect(g.balls[0].pocketed).toBe(false);expect(Number.isFinite(g.balls[0].x)).toBe(true);
  expect(g.plan.target).toBe(last.id);
 });
 it('pockets every object ball before reracking, including at the mobile frame rate',()=>{
  for (const dt of [1/24, 1/15, .08]) {
   const g=new BilliardsGame(seeded(7));g.setPlayers(['a','b']);
   let cleared = 0;
   // Safety shots take time, especially when both pocket lines are blocked.
   for(let t=0;t<360 && cleared<2;t+=dt){
    const prior=g.phase;
    g.update(dt);
    if(g.phase==='cleared'&&prior!=='cleared'){
     expect(g.balls.filter((b:any)=>b.id&&b.pocketed)).toHaveLength(15);
     cleared++;
    }
    if(prior==='cleared'&&g.phase==='waiting'){
     expect(g.balls.every((b:any)=>!b.pocketed)).toBe(true);
     expect(g.breakPending).toBe(true);
    }
   }
   expect(cleared).toBe(2);
  }
 });
 it('clears a legacy game with the last ball near the corner rail',()=>{
  const g=new BilliardsGame(),saved=g.snapshot();
  delete saved.breakPending;
  saved.shots=17;
  saved.balls.slice(2).forEach((b:any)=>{b.pocketed=true;b.sink=1;});
  Object.assign(saved.balls[0],{x:1.43,z:-.201});
  Object.assign(saved.balls[1],{x:-2.35584,z:1.01733});
  expect(g.restore(saved)).toBe(true);
  g.setPlayers(['a']);
  for(let i=0;i<4000&&g.phase!=='cleared';i++)g.update(.05);
  expect(g.phase).toBe('cleared');
  expect(g.balls[1].pocketed).toBe(true);
 });
 it('does not create non-finite or out-of-bounds live balls during a long match',()=>{
  const g=new BilliardsGame();g.setPlayers(['a','b']);
  for(let i=0;i<6000;i++){g.update(.05,()=>true);for(const b of g.balls)if(!b.pocketed){expect([b.x,b.z,b.vx,b.vz].every(Number.isFinite)).toBe(true);expect(Math.abs(b.x)).toBeLessThan(POOL.halfX+.02);expect(Math.abs(b.z)).toBeLessThan(POOL.halfZ+.02);}}
 });
});
