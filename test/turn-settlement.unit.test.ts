import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import { CodexHarness } from '../src/agent/codex.js';
import { ControlChannel } from '../src/agent/control.js';
import { LiveTurns, visibleChatMessages } from '../src/web/live.js';
import { ActivityLog } from '../src/agent/activity.js';
// @ts-expect-error Browser module.
import { workProgress } from '../ui/lib/work-progress.js';
// @ts-expect-error Browser module.
import { mergeChatItems } from '../ui/lib/chat-timeline.js';
const roots:string[]=[];
afterEach(()=>{vi.restoreAllMocks();for(const p of roots.splice(0))fs.rmSync(p,{recursive:true,force:true});});
async function fixture(){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'boji-settle-'));roots.push(home);
 const h=new CodexHarness({home,cwd:home,model:'fixture-model',permission:'full',control:new ControlChannel(),prompt:()=>'',env:{},scripts:path.resolve('connector'),runtimeDir:path.resolve('dsh-runtime'),requestApproval:async()=>({approved:false}),remote:{command:process.execPath,args:[path.resolve('test/fixtures/codex-concurrent.mjs')],cwd:home,environment:()=>process.env,cancelNative:async()=>{}}});
 await h.start();const s=h.session('chat');return {h,s,raw:h as any};
}
async function started(raw:any){await vi.waitFor(()=>expect(raw.runs.get('chat')?.nativeTurn).toBeTruthy());}
describe('authoritative native turn settlement',()=>{
 it('delivers the final reply while a background shell and child remain independently active',async()=>{
  const {h,s,raw}=await fixture();try{
   const run=s.run('real final answer');await started(raw);const native=h.snapshot('chat').threadId;
   raw.jobs.set('old-shell',{thread:native,item:'old-shell'});raw.parents.set('child','chat');raw.children.set('child',{parent:'chat',active:true});raw.activeTurns.set('child','child-turn');
   expect((await run).finalResponse).toBe('real final answer');expect(h.snapshot('chat').running).toBe(false);expect(raw.children.get('child').active).toBe(true);expect(raw.activeTurns.get('child')).toBe('child-turn');expect(raw.jobs.has('old-shell')).toBe(false);
   expect((await s.run('next input')).finalResponse).toBe('next input');
  }finally{await h.close();}
 });
 it('recovers a missed terminal notification by reading the same idle native turn without replay',async()=>{
  const {h,s,raw}=await fixture();try{
   const run=s.run('persisted final');await started(raw);await h.request('fixture/dropCompletion',{threadId:h.snapshot('chat').threadId});await new Promise(r=>setTimeout(r,650));raw.runs.get('chat').lastEventAt=Date.now()-120000;
   const spy=vi.spyOn(h,'request');await h.reconcile();expect((await run).finalResponse).toBe('persisted final');expect(spy.mock.calls.some(([m])=>['turn/start','turn/steer','turn/interrupt'].includes(m))).toBe(false);expect(h.snapshot('chat').running).toBe(false);
  }finally{await h.close();}
 });
 it('keeps a truly active native turn and ignores an old completion with a different identity',async()=>{
  const {h,s,raw}=await fixture();try{
   const run=s.run('still active');await started(raw);const r=raw.runs.get('chat');r.lastEventAt=Date.now()-120000;
   raw.notification('turn/completed',{threadId:h.snapshot('chat').threadId,turn:{id:'old-turn',status:'completed'}});r.lastEventAt=Date.now()-120000;
   await h.reconcile();expect(h.snapshot('chat').running).toBe(true);expect((await run).finalResponse).toBe('still active');
  }finally{await h.close();}
 });
 it('does not turn a failed native turn into success just because it stopped',async()=>{
  const {h,s,raw}=await fixture();try{
   const run=s.run('failure');const rejected=expect(run).rejects.toThrow('actual failure');await started(raw);raw.notification('turn/completed',{threadId:h.snapshot('chat').threadId,turn:{id:raw.runs.get('chat').nativeTurn,status:'failed',error:{message:'actual failure'}}});await rejected;
  }finally{await h.close();}
 });
});
describe('factual progress and report visibility',()=>{
 it('keeps an independent delivered report visible without duplicating active users/final replies',()=>{
  const turns=new LiveTurns(),t=turns.start('conv','bot','latest input',10);t.text='active answer';t.messageId=13;
  const messages=[{id:10,role:'assistant',content:'old'},{id:11,role:'user',content:'latest input'},{id:12,role:'assistant',content:'background report'},{id:13,role:'assistant',content:'active answer'},{id:14,role:'user',content:'independent task input'}].map(m=>({...m,conversationId:'conv',createdAt:t.startedAt+1}));
  t.markUserStored(11);
  const history = visibleChatMessages(messages as any, [t]).map(m => ({ ...m, mid: m.id, at: m.createdAt }));
  expect(history.map(m => m.id)).toEqual([10, 11, 12, 14]);
  const echo = { id: 'echo', role: 'user', turn: t.id, text: t.userText };
  const reply = { id: 'live', role: 'assistant', turn: t.id, text: t.text, at: t.startedAt + 2 };
  expect(mergeChatItems(history, [echo, reply], [t]).map((m: any) => m.id)).toEqual([10, 11, 12, 14, 'live']);
 });
 it('uses tool output as evidence with a bounded update frequency and last-update timestamp',()=>{
  vi.useFakeTimers();try{
   const changed:any[]=[];const a=new ActivityLog(s=>changed.push(s));a.apply('tool/call',{callId:'cmd',name:'bash'},1000);
   a.apply('codex/progress',{itemId:'cmd',delta:'epoch 12/200\n'},6000);a.apply('codex/progress',{itemId:'cmd',delta:'epoch 13/200\n'},6100);
   expect(changed).toHaveLength(2);expect(a.steps[0].output).toBe('epoch 12/200\n');vi.advanceTimersByTime(200);
   expect(changed).toHaveLength(3);expect(a.steps[0].output).toContain('epoch 13/200');a.apply('codex/progress',{itemId:'cmd',delta:'epoch 14/200\n'},11000);expect(a.steps[0].updatedAt).toBe(11000);
   const p=workProgress(a.steps,500,15000);expect(p.stepMs).toBe(14000);expect(p.output).toBe('epoch 14/200');expect(p.stale).toBe(false);
   expect(workProgress(a.steps,500,150000).stale).toBe(true);
  }finally{vi.useRealTimers();}
 });
 it('a new tool timer is independent of an hours-long reply timer',()=>{const p=workProgress([{id:'new',kind:'tool',title:'bash',status:'running',at:999000}],1,1000000);expect(p.stepMs).toBe(1000);expect(p.silentFor).toBe(1000);});
});
