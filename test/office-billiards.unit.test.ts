import {describe,expect,it} from 'vitest';
// @ts-expect-error Browser-independent JavaScript simulation.
import {BilliardsGame,POOL} from '../ui/lib/office-billiards.js';
const run=(g:any,seconds:number)=>{for(let t=0;t<seconds;t+=.025)g.update(.025,()=>true);};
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
 it('alternates actual shot ownership when two bots share the table',()=>{
  const g=new BilliardsGame();g.setPlayers(['a','b','c']);run(g,45);
  expect(g.mode).toBe('duo');expect(g.players).toEqual(['a','b']);expect(g.shots).toBeGreaterThan(3);
  const log=g.log.map((s:any)=>s.player);for(let i=1;i<log.length;i++)expect(log[i]).not.toBe(log[i-1]);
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
  g.setPlayers(['a']);g.prepare();expect(g.balls[0].pocketed).toBe(false);expect(Number.isFinite(g.balls[0].x)).toBe(true);
 });
 it('does not create non-finite or out-of-bounds live balls during a long match',()=>{
  const g=new BilliardsGame();g.setPlayers(['a','b']);
  for(let i=0;i<6000;i++){g.update(.05,()=>true);for(const b of g.balls)if(!b.pocketed){expect([b.x,b.z,b.vx,b.vz].every(Number.isFinite)).toBe(true);expect(Math.abs(b.x)).toBeLessThan(POOL.halfX+.02);expect(Math.abs(b.z)).toBeLessThan(POOL.halfZ+.02);}}
 });
});
