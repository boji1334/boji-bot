import {afterEach,describe,it,expect} from 'vitest';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import http from 'node:http';import {once} from 'node:events';
import {GoalActions,attachGoalActions} from '../src/web/goal-actions.js';
const cleanup:Array<()=>Promise<void>>=[];afterEach(async()=>{for(const fn of cleanup.splice(0))await fn();});
async function fixture(){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'boji-goal-actions-')),writes:any[]=[],state:any={running:true,signature:'workspace:1',threadId:'existing-thread',status:'paused',fail:false,wrongResult:false};
 const goal=()=>({signature:state.signature,supported:true,synced:true,goal:{threadId:state.threadId,status:state.status,objective:'preserve the original experiment',tokenBudget:null}});
 const server=http.createServer(async(req,res)=>{
  if(req.headers['x-amb-token']!=='fixture-token'){res.writeHead(401).end('{}');return;}
  res.setHeader('content-type','application/json');
  if(req.method==='GET'){res.end(JSON.stringify(req.url?.endsWith('native')?{running:state.running}:goal()));return;}
  let text='';for await(const c of req)text+=c;const body=JSON.parse(text);
  if(state.fail){res.writeHead(500).end(JSON.stringify({error:'specific failure'}));return;}
  if(state.running&&body.action==='resume'){res.writeHead(500).end(JSON.stringify({error:'请先暂停持续目标并等待当前回合完成，再设置或继续目标。'}));return;}
  writes.push(body);state.status=state.wrongResult?'paused':body.action==='resume'?'active':body.action==='pause'?'paused':body.action==='complete'?'complete':state.status;
  res.end(JSON.stringify(goal()));
 });server.listen(0,'127.0.0.1');await once(server,'listening');const upstream=`http://127.0.0.1:${(server.address() as any).port}`,opts={directory,upstream,token:'fixture-token',allowedOrigin:'http://app.example'};
 const worker=new GoalActions(opts);cleanup.push(async()=>{worker.close();await new Promise<void>(r=>server.close(()=>r()));fs.rmSync(directory,{recursive:true,force:true});});return {worker,opts,state,writes,directory};
}
describe('durable goal continuation',()=>{
 it('accepts resume during a reply without restarting work or changing native state early',async()=>{
  const f=await fixture(),result=await f.worker.change('bot',{action:'resume',signature:f.state.signature});
  expect(result.goal.status).toBe('paused');expect(result.pending.state).toBe('queued');expect(f.writes).toEqual([]);expect(f.worker.jobs.size).toBe(1);
 });
 it('survives a worker restart and resumes the same goal exactly once after the reply ends',async()=>{
  const f=await fixture();await f.worker.change('bot',{action:'resume',signature:f.state.signature});f.worker.close();
  const restored=new GoalActions(f.opts);f.state.running=false;await Promise.all([restored.tick(),restored.tick()]);await restored.tick();
  expect(f.writes).toEqual([{action:'resume',signature:'workspace:1'}]);expect(f.state.threadId).toBe('existing-thread');expect(restored.jobs.size).toBe(0);expect(JSON.parse(fs.readFileSync(path.join(f.directory,'goal-actions.json'),'utf8'))).toEqual([]);restored.close();
 });
 it('deduplicates repeated resume clicks while waiting',async()=>{
  const f=await fixture(),body={action:'resume',signature:f.state.signature};const [a,b]=await Promise.all([f.worker.change('bot',body),f.worker.change('bot',body)]);
  expect(a.pending.id).toBe(b.pending.id);expect(f.writes).toEqual([]);
 });
 it('preserves an explicitly selected budget until the existing turn finishes',async()=>{
  const f=await fixture();await f.worker.change('bot',{action:'resume',signature:f.state.signature,tokenBudget:1000});f.state.running=false;await f.worker.tick();
  expect(f.writes).toEqual([{action:'resume',signature:'workspace:1',tokenBudget:1000}]);
 });
 it('rejects invalid queued budgets before creating an intent',async()=>{
  const f=await fixture();await expect(f.worker.change('bot',{action:'resume',signature:f.state.signature,tokenBudget:-1})).rejects.toMatchObject({status:400});expect(f.worker.jobs.size).toBe(0);
 });
 it('explicit pause cancels queued continuation and prevents later wakeup',async()=>{
  const f=await fixture();await f.worker.change('bot',{action:'resume',signature:f.state.signature});await f.worker.change('bot',{action:'pause',signature:f.state.signature});f.state.running=false;await f.worker.tick();
  expect(f.writes.map(x=>x.action)).toEqual(['pause']);expect(f.state.status).toBe('paused');expect(f.worker.jobs.size).toBe(0);
 });
 it('does not apply a queued action to a changed workspace or replacement native goal',async()=>{
  const f=await fixture();await f.worker.change('bot',{action:'resume',signature:f.state.signature});f.state.threadId='replacement-thread';f.state.running=false;await f.worker.tick();
  expect(f.writes).toEqual([]);expect(f.worker.jobs.get('bot')).toMatchObject({state:'failed',error:expect.stringContaining('已改变')});
 });
 it('does not replay resume when another controller already restored the goal',async()=>{
  const f=await fixture();await f.worker.change('bot',{action:'resume',signature:f.state.signature});f.state.status='active';await f.worker.tick();expect(f.writes).toEqual([]);expect(f.worker.jobs.size).toBe(0);
 });
 it('surfaces real errors and never fabricates an active goal',async()=>{
  const f=await fixture();f.state.running=false;f.state.fail=true;await expect(f.worker.change('bot',{action:'resume',signature:f.state.signature})).rejects.toThrow('specific failure');expect(f.state.status).toBe('paused');
  f.state.fail=false;f.state.wrongResult=true;await expect(f.worker.change('bot',{action:'resume',signature:f.state.signature})).rejects.toThrow('目标尚未恢复');
 });
 it('forwards an idle resume immediately and keeps a current active goal idempotent',async()=>{
  const f=await fixture();f.state.running=false;expect((await f.worker.change('bot',{action:'resume',signature:f.state.signature})).goal.status).toBe('active');
  await f.worker.change('bot',{action:'resume',signature:f.state.signature});expect(f.writes).toHaveLength(1);
 });
 it('requires login and trusted origin while supporting credential-free CORS preflight',async()=>{
  const f=await fixture(),server=http.createServer((_q,r)=>r.end('existing')),service=attachGoalActions(server,f.opts);server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
   const url=`http://127.0.0.1:${(server.address() as any).port}/amb/api/goal-actions/bot`;
   expect((await fetch(url)).status).toBe(401);
   expect((await fetch(url,{method:'PUT',headers:{cookie:'amb_token=fixture-token','content-type':'application/json'},body:'{}'})).status).toBe(403);
   const pre=await fetch(url,{method:'OPTIONS',headers:{origin:'http://app.example'}});expect(pre.status).toBe(204);expect(pre.headers.get('access-control-allow-methods')).toContain('PUT');
   const res=await fetch(url,{method:'PUT',headers:{origin:'http://app.example',cookie:'amb_token=fixture-token','content-type':'application/json'},body:JSON.stringify({action:'resume',signature:f.state.signature})});expect(res.status).toBe(202);expect((await res.json() as any).pending.state).toBe('queued');
  }finally{service.close();await new Promise<void>(r=>server.close(()=>r()));}
 });
});
