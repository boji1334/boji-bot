import {afterEach,describe,expect,it,vi} from 'vitest';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {CodexHarness} from '../src/agent/codex.js';import {ControlChannel} from '../src/agent/control.js';
import {GOAL_CONTINUATION,GOAL_RECOVERY_DELAYS,permanentModelFailure} from '../src/agent/retry.js';
import {App} from '../src/app.js';import {AgentHost} from '../src/agent/host.js';
import {AgentManager} from '../src/agent/manager.js';
const roots:string[]=[],harnesses:any[]=[];
afterEach(()=>{for(const h of harnesses.splice(0))for(const t of h.goalTimers.values())clearTimeout(t);vi.useRealTimers();vi.restoreAllMocks();for(const p of roots.splice(0))fs.rmSync(p,{recursive:true,force:true});});
function setup(){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'boji-goal-recovery-'));roots.push(home);
 const h:any=new CodexHarness({home,cwd:home,model:'fixture',env:{},scripts:path.resolve('connector'),runtimeDir:'dsh-runtime',control:new ControlChannel(),permission:'full',prompt:()=>'',requestApproval:async()=>({approved:false})});harnesses.push(h);
 h.session('chat');const s=h.sessions.get('chat');s.native='native';s.goal={status:'active',objective:'finish existing work',tokenBudget:null};s.loaded=true;
 vi.spyOn(h,'ensureSession').mockResolvedValue(s);
 const rpc=vi.spyOn(h,'request').mockImplementation(async(...args:unknown[])=>{const [method,p]=args as [string,any];return method==='thread/goal/set'?{goal:{...s.goal,status:p.status}}:{goal:s.goal};});
 const run=vi.spyOn(h,'run').mockResolvedValue({});return {h,s,rpc,run,home};
}
describe('persistent goal recovery',()=>{
 it('treats a disconnected device as an automatic suspension rather than a user stop',async()=>{
  const stop=vi.fn(),stopBot=vi.fn(),offline=vi.fn();await App.prototype.quiesceWorkspace.call({store:{listConversations:()=>[{id:'conv'}]},runtime:{stop},agent:{stopBot,approvals:{pendingAll:()=>[]}},tasks:{onDeviceOffline:offline}} as any,'bot','offline');
  expect(stop).not.toHaveBeenCalled();expect(offline).toHaveBeenCalledWith('bot');expect(stopBot).toHaveBeenCalledWith('bot');
 });
 it('honors explicit workspace changes and resumes only goals that still need recovery',async()=>{
  const stop=vi.fn(),stopBot=vi.fn();await App.prototype.quiesceWorkspace.call({store:{listConversations:()=>[{id:'conv'}]},runtime:{stop},agent:{stopBot,approvals:{pendingAll:()=>[]}}} as any,'bot');expect(stop).toHaveBeenCalledWith('conv');
  const prewarm=vi.fn(),online=vi.fn(),context:any={agent:{available:true,host:()=>({goalNeedsRecovery:()=>true}),prewarm},workspaces:{active:()=>({device:{kind:'connector',online:true}})},store:{getBot:()=>({defaultModel:'fixture'}),getConversation:()=>null},config:{llm:{}},routeModel:(_id:string,m:string)=>m,tasks:{onDeviceOnline:online}};
  await App.prototype.resumeWorkspace.call(context,'bot');expect(prewarm).toHaveBeenCalledWith('bot','fixture');expect(online).toHaveBeenCalledTimes(1);
  context.agent.host=()=>({goalNeedsRecovery:()=>false});prewarm.mockClear();await App.prototype.resumeWorkspace.call(context,'bot');expect(prewarm).not.toHaveBeenCalled();
 });
 it('keeps native automatic compaction within the same active goal and turn',()=>{
  const {h,s}=setup(),events:any[]=[];h.client.subscribe((n:any)=>events.push(n));h.notification('turn/started',{threadId:'native',turn:{id:'turn'}});
  for(const method of ['item/started','item/completed'])h.notification(method,{threadId:'native',item:{type:'contextCompaction',id:'compact-1'}});
  expect(events.filter(n=>n.params?.event?.type?.startsWith('compaction/')).map(n=>n.params.event.type)).toEqual(['compaction/start','compaction/end']);
  expect(s.goal.status).toBe('active');expect(h.activeTurns.get('native')).toBe('turn');expect(events.some(n=>n.params?.event?.type==='turn/end')).toBe(false);
 });
 it('does not mistake a long compaction for an idle turn, and restores the idle watchdog afterward',async()=>{
  vi.useFakeTimers();const manager:any=Object.create(AgentManager.prototype);manager.o={idleTimeoutMs:1000};manager.turnsInProgress=new Map();manager.approvals={pendingChat:()=>[],cancel:()=>{}};const halt=vi.spyOn(manager,'halt').mockImplementation(()=>{});
  let observer:any,resolve!:(v:any)=>void;const work=new Promise(r=>resolve=r),tracked=manager.track('fixture',{conversationId:'conv',text:'existing goal',model:'fixture'},(input:any)=>{observer=input.observer;observer.onStart();observer.onEvent('compaction/start',{itemId:'c'});return work;});
  await vi.advanceTimersByTimeAsync(20*60_000);expect(halt).not.toHaveBeenCalled();observer.onEvent('compaction/end',{itemId:'c'});await vi.advanceTimersByTimeAsync(1500);expect(halt).toHaveBeenCalled();resolve({text:'finished'});await tracked;
 });
 it('prewarms every pending goal after app restart instead of only the first bot',async()=>{
  const prewarm=vi.fn(),bots=['first','ongoing','paused'].map(id=>({id,defaultModel:'fixture'}));
  await App.prototype.prewarmAgent.call({opts:{},agent:{available:true,prewarm,host:(id:string)=>({goalNeedsRecovery:()=>id==='ongoing'})},store:{listBots:()=>bots},customProviders:{modelKind:()=> 'text'},config:{llm:{}},routeModel:(_id:string,m:string)=>m} as any);
  expect(prewarm.mock.calls.map(c=>c[0])).toEqual(process.env.AMB_AGENT_PREWARM==='0'?['ongoing']:['first','ongoing']);
 });
 it('recognizes automatic pause markers while respecting explicit pauses and recovery obstructions',()=>{
  const {home}=setup(),read=(session:any)=>{fs.writeFileSync(path.join(home,'codex-sessions.json'),JSON.stringify({sessions:[{alias:'chat',...session}]}));return AgentHost.prototype.goalNeedsRecovery.call({engine:'codex',home,o:{store:{getAgentSession:()=> 'chat'}}} as any,'conv');};
  expect(read({goal:{status:'active'}})).toBe(true);expect(read({goal:{status:'paused'},resumeGoal:true})).toBe(true);expect(read({goal:{status:'paused'}})).toBe(false);expect(read({goal:{status:'active'},goalRecoveryError:'blocked'})).toBe(false);
 });
 it('retries transient failures and recognizes actual prerequisites',()=>{
  expect(GOAL_RECOVERY_DELAYS).toHaveLength(5);for(const e of ['upstream 503','ECONNRESET','request timeout','HTTP 429 rate limit'])expect(permanentModelFailure(e)).toBe(false);
  for(const e of ['unauthorized','HTTP 401','insufficient_quota','usageLimitExceeded','contextWindowExceeded'])expect(permanentModelFailure(e)).toBe(true);
 });
 it('resumes the same idle goal without replaying the original request',async()=>{
  vi.useFakeTimers();const {h,s,run}=setup();h.recoverGoals();await vi.advanceTimersByTimeAsync(1000);
  expect(run).toHaveBeenCalledExactlyOnceWith(s.alias,GOAL_CONTINUATION);expect(s.goal.status).toBe('active');
 });
 it('read-only goal polling never postpones the scheduled recovery',async()=>{
  vi.useFakeTimers();const {h,run}=setup();h.recoverGoals();await vi.advanceTimersByTimeAsync(500);await h.goal('chat');await vi.advanceTimersByTimeAsync(500);expect(run).toHaveBeenCalledTimes(1);
 });
 it.each(['native','job','child','run'])('does not overlap an existing %s',async(kind)=>{
  vi.useFakeTimers();const {h,run}=setup();if(kind==='native')h.activeTurns.set('native','turn');if(kind==='job')h.jobs.set('job',{thread:'native'});if(kind==='child'){h.parents.set('child','chat');h.children.set('child',{active:true,parent:'chat'});}if(kind==='run')h.runs.set('chat',{});
  h.recoverGoals();await vi.advanceTimersByTimeAsync(61000);expect(run).not.toHaveBeenCalled();
 });
 it.each(['paused','blocked','complete','budgetLimited','usageLimited'])('leaves %s goals stopped',async(status)=>{
  vi.useFakeTimers();const {h,s,run}=setup();s.goal.status=status;h.recoverGoals();await vi.advanceTimersByTimeAsync(600000);expect(run).not.toHaveBeenCalled();
 });
 it('explicit user pause cancels pending continuation',async()=>{
  vi.useFakeTimers();const {h,run}=setup();h.recoverGoals();await h.goal('chat',{action:'pause'});await vi.advanceTimersByTimeAsync(61000);expect(run).not.toHaveBeenCalled();
 });
 it('restores an automatic service pause but never overrides a native blocked goal',async()=>{
  const {h,s,rpc,run}=setup();s.goal.status='paused';s.resumeGoal=true;await h.recoverGoal(s);
  expect(rpc).toHaveBeenCalledWith('thread/goal/set',{threadId:'native',status:'active',origin:'automatic'});expect(run).toHaveBeenCalledTimes(1);
  s.goal.status='blocked';s.resumeGoal=true;run.mockClear();await h.recoverGoal(s);expect(run).not.toHaveBeenCalled();
 });
 it('keeps pending active goals out of idle process recycling',async()=>{const {h}=setup();expect((await h.control('idle',{})).busy).toBe(1);});
 it('lets native context recovery continue instead of immediately blocking a long goal',async()=>{
  const {h,s,rpc}=setup();await h.goalRecoveryFailed(s,{message:'maximum context length exceeded',codexErrorInfo:'contextWindowExceeded'});
  expect(s.goal.status).toBe('active');expect(s.goalRecoveryError).toBeUndefined();expect(h.goalTimers.size).toBe(1);expect(rpc).not.toHaveBeenCalledWith('thread/goal/set',expect.objectContaining({status:'blocked'}));
 });
 it('persists automatic service-pause intent without treating it as a user pause',async()=>{
  const {h,s,home}=setup();h.o.remote={cancelNative:async()=>{}};await h.close();
  const cached=JSON.parse(fs.readFileSync(path.join(home,'codex-sessions.json'),'utf8')).sessions.find((x:any)=>x.alias==='chat');
  expect(cached.goal.status).toBe('paused');expect(cached.resumeGoal).toBe(true);expect(cached.native).toBe(s.native);
  const other=setup();await other.h.goal('chat',{action:'pause'});other.h.o.remote={cancelNative:async()=>{}};await other.h.close();
  expect(JSON.parse(fs.readFileSync(path.join(other.home,'codex-sessions.json'),'utf8')).sessions[0].resumeGoal).toBe(false);
 });
 it('forwards native request retry events without ending the active turn',()=>{
  const {h,s}=setup(),events:any[]=[];h.client.subscribe((n:any)=>events.push(n));h.notification('turn/started',{threadId:'native',turn:{id:'turn'}});
  for(let i=0;i<5;i++)h.notification('error',{threadId:'native',willRetry:true,error:{message:'connection lost'}});
  const retries=events.filter(n=>n.params?.event?.type==='llm/retry');expect(retries.map(n=>n.params.event.data.retry)).toEqual([1,2,3,4,5]);expect(retries.every(n=>n.params.event.data.maxRetries===undefined && n.params.event.data.delayMs===undefined)).toBe(true);expect(h.activeTurns.has(s.native)).toBe(true);expect(events.some(n=>n.params?.status==='idle')).toBe(false);
 });
 it('does not report a failed native turn as successful when error details are missing',()=>{
  const {h}=setup(),events:any[]=[];h.client.subscribe((n:any)=>events.push(n));h.notification('turn/completed',{threadId:'native',turn:{id:'turn',status:'failed'}});
  expect(events.find(n=>n.params?.event?.type==='turn/end').params.event.data.reason.kind).toBe('error');
 });
 it('exhausts five recovery attempts before surfacing an obstruction without claiming completion',async()=>{
  const {h,s}=setup();for(let i=0;i<6;i++){for(const t of h.goalTimers.values())clearTimeout(t);h.goalTimers.clear();await h.goalRecoveryFailed(s,{message:'connection unavailable'});}
  expect(s.goalRecoveryAttempts).toBe(6);expect(s.goalRecoveryError).toContain('connection unavailable');expect(s.goal.status).toBe('blocked');expect(h.goalTimers.size).toBe(0);
 });
 it('preserves the last native-confirmed goal when the recovery error cannot be synchronized',async()=>{
  const {h,s,rpc}=setup();rpc.mockRejectedValue(Error('device offline'));await h.goalRecoveryFailed(s,{message:'HTTP 401'});expect(s.goal.status).toBe('active');expect((await h.goal('chat').catch(()=>null))).toBe(null);s.loaded=false;expect((await h.goal('chat')).recovery.blocked).toBe(true);
 });
});
