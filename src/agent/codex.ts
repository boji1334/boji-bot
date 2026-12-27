import { CodexTextStream } from './reply-stream.js';
import { resolveSkillSelection } from './skills.js';
import type { GoalChange } from './goals.js';
import { GOAL_CONTINUATION, GOAL_RECOVERY_DELAYS, permanentModelFailure } from './retry.js';
import { nativeSnapshot, type NativeOperation, type NativeMode } from './native-controls.js';
/** Native Codex app-server adapter. Keeps the existing Bot session/event contract. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import type { ControlChannel } from './control.js';

const HTTP_RETRIES = 2;
// The gateway can report a failed upstream dial inside an HTTP 200 stream.
// Let the native client reconnect the model step without replaying the turn.
const STREAM_RETRIES = 2;
const STREAM_IDLE_MS = 180_000;

/** Terminal events have already been sent to background task subscribers. */
class ReportedTurnError extends Error {}

type Notification = { method: string; params: any };
type ServiceTier = "default" | "priority";
type Session = {
  alias: string; native?: string; cwd: string; model: string; effort?: string; serviceTier?: ServiceTier;
  turn?: string; count: number; permission?: string; loaded?: boolean; seed?: string; instructionHash?: string; rolloutPath?: string;
  goal?: any; resumeGoal?: boolean; goalRecoveryAttempts?: number; goalRecoveryError?: string; requestRetries?: number; retryPolicy?: number;
  mode?: NativeMode; appliedMode?: NativeMode; tokenUsage?: any; appliedModel?: string; appliedEffort?: string;
  requestedEffort?: string; requestedServiceTier?: ServiceTier;
};
type Running = { session: Session; resolve: (v: any) => void; reject: (e: Error) => void; observer?: (n: Notification) => void; events: Array<{type: string; data: any}>; text: string; operation?: NativeOperation; lastUsage?: any; ended?: any; started?: boolean; counted?: boolean; submitting?: boolean; cancelled?: boolean; finishing?: NodeJS.Timeout; nativeTurn?: string; lastEventAt?: number; revision?: number; checking?: boolean };
export interface CodexOptions {
  home: string; cwd: string; model: string; env: Record<string,string>; scripts: string; runtimeDir: string;
  control: ControlChannel; remote?: any; permission: string; prompt: () => string;
  requestApproval: (params: any) => Promise<any>;
  sessionPolicy?: (alias: string) => Promise<any>;
}
export class CodexHarness {
  readonly native = true;
  readonly client: any;
  private textStream = new CodexTextStream((id, update) => this.event(id, 'assistant/stream', update, true));
  private child?: ChildProcessWithoutNullStreams;
  private seq = 0;
  private stderrTail = ''; 
  private pending = new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout}>();
  private sessions = new Map<string,Session>();
  private runs = new Map<string,Running>();
  private parents = new Map<string,string>();
  private activeTurns = new Map<string,string>();
  private nativeUsage = new Map<string,any>();
  private children = new Map<string,{parent:string; active:boolean; activity?:string; text?:string}>();
  private jobs = new Map<string,{thread:string; item:string}>();
  private stoppedSessions = new Set<string>();
  private listeners = new Set<(n:Notification)=>unknown>();
  private starting = new Map<string,Promise<Session>>();
  private closed = false;
  private closing?: Promise<void>;
  private dbFile: string;
  private skillRoots: string[] = [];
  private version: string | null = null;
  private manualGoalCompletions = new Set<string>();
  private goalTimers = new Map<string,NodeJS.Timeout>();
  private settlementTimer?: NodeJS.Timeout;
  constructor(private o: CodexOptions) {
    this.dbFile=path.join(o.home,'codex-sessions.json');
    try { const data=JSON.parse(fs.readFileSync(this.dbFile,'utf8'));for(const [child,parent] of data.parents||[])this.parents.set(child,parent);for(const s of data.sessions||[])this.sessions.set(s.alias,{...s,loaded:false,turn:undefined}); } catch(e:any) { if(e.code!=='ENOENT')throw Error('Codex 会话索引损坏，请检查后恢复；没有自动重建。'); }
    this.client = {
      subscribe: (fn: (n: Notification) => void) => {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
      },
      prompt: async (id: string, input: any) => {
        const messageId = crypto.randomUUID();
        setImmediate(() => {
          void this.run(id, input, undefined, messageId).catch(error => {
            if (error instanceof ReportedTurnError) return;
            this.event(id, 'turn/end', {reason: {kind: 'error', error: {message: String(error?.message || error)}}});
            this.emit({method: 'session.status', params: {sessionId: id, status: 'idle'}});
          });
        });
        return messageId;
      },
      isDescendantOf: (id: string, root: string) => this.root(id) === root,
      aliasFor: (id: string) => this.root(id),
    };
  }
  private persist():void {fs.mkdirSync(this.o.home,{recursive:true,mode:0o700});const temp=this.dbFile+'.tmp-'+crypto.randomUUID();fs.writeFileSync(temp,JSON.stringify({parents:[...this.parents],sessions:[...this.sessions.values()].map(({loaded,turn,...s})=>s)}),{mode:0o600});fs.renameSync(temp,this.dbFile);}
  private alias(id:string):string {return this.sessions.has(id)?id:[...this.sessions.values()].find(s=>s.native===id)?.alias??id;}
  private root(id:string):string {let k=this.alias(id);const seen=new Set<string>();while(this.parents.has(k)&&!seen.has(k)){seen.add(k);k=this.parents.get(k)!;}return k;}
  private emit(n:Notification):void {for(const fn of this.listeners)fn(n);const id=n.method.startsWith('subagent.')?n.params.parentSessionId:n.params.sessionId;this.runs.get(this.root(id))?.observer?.(n);}
  private event(id:string,type:string,data:any,transient=false):void {const n={method:'session.event',params:{sessionId:this.alias(id),event:{type,data,time:Date.now()}}};const r=this.runs.get(this.root(id));if(!transient)r?.events.push({type,data});this.emit(n);}
  private send(v:any):void {if(!this.child||this.closed)throw Error('Codex 执行连接已关闭。');this.child.stdin.write(JSON.stringify(v)+'\n');}
  async request(method:string,params:any={},timeout=30000):Promise<any>{const id=++this.seq;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('Codex 请求超时：'+method+'；本次请求没有自动重放。'));},timeout);timer.unref();this.pending.set(id,{resolve,reject,timer});try{this.send({id,method,params});}catch(e){clearTimeout(timer);this.pending.delete(id);reject(e);}});}
  async start():Promise<void>{
    const {codexLaunch}=await import(pathToFileURL(path.join(this.o.scripts,'codex-runtime.mjs')).href);
    let launch:any;
    if(this.o.remote){launch={command:this.o.remote.command,args:this.o.remote.args,cwd:this.o.remote.cwd,env:this.o.remote.environment()};}
    else {launch=await codexLaunch({home:this.o.home,root:this.o.cwd,bridge:this.o.env.AMB_BRIDGE_URL,botId:this.o.env.AMB_BOT_ID,scripts:this.o.scripts,runtime:this.o.runtimeDir,env:this.o.env,model:this.o.model,permission:this.o.permission});this.skillRoots=launch.skillRoots;}
    this.child=spawn(launch.command,launch.args,{cwd:launch.cwd,env:launch.env,stdio:'pipe',windowsHide:true});this.client.child=this.child;
    this.child.stderr.on('data', chunk => { this.stderrTail = (this.stderrTail + String(chunk)).slice(-6000); });
    const fail=(e:Error)=>{this.textStream.close();for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(e);}this.pending.clear();for(const r of this.runs.values()){clearTimeout(r.finishing);r.reject(e);}this.runs.clear();this.activeTurns.clear();this.jobs.clear();this.o.control.close?.();};
    this.child.once('error',fail);this.child.once('exit',()=>{fail(Error('Codex 执行进程已退出；任务没有自动重放。' + (this.stderrTail ? '\n' + this.stderrTail : '')));this.closed=true;});
    let bytes=0;const reader=createInterface({input:this.child.stdout,crlfDelay:Infinity});reader.on('line',line=>{bytes=Buffer.byteLength(line);if(bytes>16*1024*1024){void this.close();fail(Error('Codex 响应超出大小限制'));return;}try{this.receive(JSON.parse(line));}catch(e){fail(e instanceof Error?e:Error(String(e)));}});
    const init=await this.request('initialize',{clientInfo:{name:'boji-bot',title:'Bot 工作台',version:'0.1.22'},capabilities:{experimentalApi:true,requiredHumanApproval:true}},this.o.remote?360000:60000);
    if(!init.userAgent&&!init.platformFamily)throw Error('设备返回的不是原生 Codex app-server，请更新连接器。');
    this.version=String(init.userAgent||'').match(/(?:codex[^\d]*)?(\d+\.\d+\.\d+)/i)?.[1]??null;
    this.send({method:'initialized'});
    if(this.skillRoots.length)await this.request('skills/extraRoots/set',{extraRoots:this.skillRoots});
    this.o.control.attach((op,args)=>this.control(op,args));
    this.settlementTimer=setInterval(()=>{void this.reconcile();},30_000);this.settlementTimer.unref();
    this.recoverGoals();
  }
  /** One delayed check per goal; never overlap native work or replay user input. */
  recoverGoals():void {
    for(const s of this.sessions.values())if(s.resumeGoal||s.goal?.status==='active')this.scheduleGoal(s,1000);
  }
  private scheduleGoal(s:Session,delay=60_000):void {
    this.goalTimers??=new Map();
    if(this.closed||this.closing||s.goalRecoveryError||(!s.resumeGoal&&s.goal?.status!=='active')||s.alias.startsWith('task-')||s.alias.startsWith('rule-')){clearTimeout(this.goalTimers.get(s.alias));this.goalTimers.delete(s.alias);return;}
    if(this.goalTimers.has(s.alias))return;
    const timer=setTimeout(()=>{this.goalTimers.delete(s.alias);void this.recoverGoal(s);},delay);timer.unref?.();this.goalTimers.set(s.alias,timer);
  }
  private async recoverGoal(s:Session):Promise<void> {
    if(this.closed||this.closing||s.goalRecoveryError||(!s.resumeGoal&&s.goal?.status!=='active'))return;
    if(this.runs.has(s.alias)||(s.native&&this.activeTurns.has(s.native))||this.scopeJobs(s.alias).length||this.scopeChildren(s.alias).length){this.scheduleGoal(s);return;}
    try {
      await this.ensureSession(s);
      if(this.closed||this.closing)return;
      const actual=(await this.request('thread/goal/get',{threadId:s.native})).goal;
      s.goal=actual;
      if(s.resumeGoal&&actual?.status==='paused')await this.goal(s.alias,{action:'resume'},'automatic');
      s.resumeGoal=false;this.persist();
      if(s.goal?.status!=='active')return;
      if(this.runs.has(s.alias)||this.activeTurns.has(s.native!)||this.scopeJobs(s.alias).length||this.scopeChildren(s.alias).length){this.scheduleGoal(s);return;}
      await this.run(s.alias,GOAL_CONTINUATION);
      // Completion notifications schedule the next idle check. Native goal turns
      // may already be running, in which case the next check only observes them.
    }catch(e:any){
      if(this.closed||this.closing||(!s.resumeGoal&&s.goal?.status!=='active'))return;
      await this.goalRecoveryFailed(s,e);
    }
  }
  private async goalRecoveryFailed(s:Session,error:any):Promise<void> {
    // A failed run also rejects its waiter; only its completion event counts it.
    if(s.goalRecoveryError||this.goalTimers?.has(s.alias))return;
    const attempt=s.goalRecoveryAttempts=(s.goalRecoveryAttempts??0)+1,message=String(error?.message||error);
    const contextOverflow=/contextWindowExceeded|context[_ ]length[_ ]exceeded|maximum context length/i.test(JSON.stringify(error)+' '+message);
    if((!contextOverflow&&(permanentModelFailure(error)||permanentModelFailure(message)))||attempt>GOAL_RECOVERY_DELAYS.length){
      s.goalRecoveryError=message;s.resumeGoal=false;
      try{const result=await this.request('thread/goal/set',{threadId:s.native,status:'blocked',origin:'automatic'});s.goal=result.goal;}catch{/* Keep the last native-confirmed status and expose the recovery obstruction separately. */}
      this.persist();this.event(s.alias,'goal/recovery',{blocked:true,error:message,attempts:attempt-1});return;
    }
    this.event(s.alias,'llm/retry',{retryId:'goal-'+s.native,retry:attempt,maxRetries:GOAL_RECOVERY_DELAYS.length,delayMs:GOAL_RECOVERY_DELAYS[attempt-1],failure:{message}});
    this.persist();this.scheduleGoal(s,GOAL_RECOVERY_DELAYS[attempt-1]);
  }
  private receive(m:any):void {
    if(m.method==='boji/nativeContext'){this.skillRoots=Array.isArray(m.params?.skillRoots)?m.params.skillRoots:[];return;}
    if(m.id!==undefined&&!m.method){const p=this.pending.get(m.id);if(!p)return;clearTimeout(p.timer);this.pending.delete(m.id);m.error?p.reject(Object.assign(Error(m.error.message||JSON.stringify(m.error)),{rpcError:true,code:m.error.code,data:m.error.data})):p.resolve(m.result);return;}
    if(m.id!==undefined){void this.serverRequest(m).then(result=>this.send({id:m.id,result}),()=>this.send({id:m.id,error:{code:-32000,message:'用户审批未完成，操作已停止。'}})).catch(()=>{});return;}
    this.notification(m.method,m.params||{});
  }
  private async serverRequest(m:any):Promise<any>{
    const p=m.params||{};
    if(m.method==='mcpServer/elicitation/request'){
      const alias=this.root(p.threadId),meta=p._meta||{};
      if(p.serverName==='boji'&&meta.codex_approval_kind==='mcp_tool_call'){
        // Our fixed MCP server is gated by PreToolUse and validates policy again
        // on every call. Native MCP confirmation is a second layer, not a second
        // user approval. Never reuse this trust for third-party MCP servers.
        if(!this.sessions.has(alias)||(!this.runs.has(alias)&&!this.activeTurns.has(this.sessions.get(alias)?.native||''))||this.stoppedSessions.has(alias))return {action:'decline'};
        const policy=await this.o.sessionPolicy?.(alias),tool=String(meta.tool_name||'');
        const denied=JSON.parse(this.o.env.AMB_BOT_DENY_TOOLS||'[]');
        if(!policy||policy.error||meta.tool_params?.session_id!==alias||!tool||denied.includes(tool)||(policy.deny||[]).includes(tool)||(policy.denyPrefix||[]).some((v:string)=>('mcp__boji__'+tool).startsWith(v)))return {action:'decline'};
        return {action:'accept',content:{}};
      }
      // Unconfigured servers and arbitrary forms/URLs never inherit Bot trust.
      if(p.mode!=='form'||Object.keys(p.requestedSchema?.properties||{}).length)return {action:'cancel'};
      if(this.sessions.get(alias)?.permission==='readonly')return {action:'decline'};
      const reply=await this.o.requestApproval({kind:'approval',botId:this.o.env.AMB_BOT_ID,sessionId:alias,toolName:p.serverName||'mcp',reason:String(p.message||'MCP tool approval').slice(0,6000)});
      return {action:reply?.approved?'accept':'decline',...(reply?.approved?{content:{}}:{})};
    }
    if(/requestApproval$/.test(m.method)){
      const alias = this.root(p.threadId);
      const session = this.sessions.get(alias);
      const permissions = m.method === 'item/permissions/requestApproval';
      const decline = permissions ? { permissions: {}, scope: 'turn' } : { decision: 'decline' };
      if (!session || session.permission === 'readonly' || this.stoppedSessions.has(alias)) return decline;
      const file = m.method === 'item/fileChange/requestApproval';
      if (!permissions && !file && m.method !== 'item/commandExecution/requestApproval') return decline;
      if (session.permission === 'full') {
        const policy = await this.o.sessionPolicy?.(alias);
        if (!policy || policy.error || (policy.sessionId && policy.sessionId !== alias)) return decline;
        if (policy.kind === 'rule' && (policy.mode !== 'act' || policy.permission !== 'danger-full-access')) return decline;
        if (this.stoppedSessions.has(alias) || (!this.runs.has(alias) && !this.activeTurns.has(session.native || ''))) return decline;
        return permissions ? { permissions: p.permissions ?? {}, scope: 'turn' } : { decision: 'accept' };
      }
      const reply=await this.o.requestApproval({kind:'approval',botId:this.o.env.AMB_BOT_ID,sessionId:alias,callId:p.itemId,toolName:file?'apply_patch':'bash',reason:[p.reason,p.command,JSON.stringify(p.changes||{})].filter(Boolean).join('\n')});
      if(permissions)return decline;
      return {decision:reply?.approved?'accept':'decline'};
    }
    if(m.method==='item/tool/requestUserInput'){
      const reply=await this.o.requestApproval({kind:'question',botId:this.o.env.AMB_BOT_ID,sessionId:this.root(p.threadId),questions:p.questions,nativeQuestions:true});
      const answers:Record<string,{answers:string[]}>= {};
      for(const q of p.questions||[]){const a=reply?.answer?.answers?.find((v:any)=>v.id===q.id);answers[q.id]={answers:[...(a?.selected||[]),...(a?.custom?[a.custom]:[])]};}
      return {answers};
    }
    throw Error('Unsupported Codex request: '+m.method);
  }
  private childStarted(parent:string,child:string,activity?:string):void {
    this.parents.set(child,this.alias(parent));this.persist();
    const old=this.children.get(child);
    if(old?.active&&(!activity||old.activity===activity))return;
    this.children.set(child,{parent:this.alias(parent),active:true,activity,text:old?.text});
    this.emit({method:'subagent.started',params:{parentSessionId:this.alias(parent),childSessionId:child}});
  }
  private childFinished(child:string,status='ok',message=''):void {
    const state=this.children.get(child);if(!state?.active)return;state.active=false;
    this.activeTurns.delete(child);
    this.emit({method:'subagent.finished',params:{parentSessionId:state.parent,childSessionId:child,status,lastAssistantMessage:message||state.text||'',stopReason:status}});
    this.maybeFinish(this.root(child));
  }
  private scopeJobs(alias:string):string[] {
    return [...this.jobs].filter(([,j])=>this.root(j.thread)===alias).map(([id])=>id);
  }
  private scopeChildren(alias:string):string[] {
    return [...this.children].filter(([id,c])=>c.active&&this.root(id)===alias).map(([id])=>id);
  }
  private maybeFinish(alias:string):void {
    const r=this.runs.get(alias);if(!r?.ended||(r.submitting&&!r.cancelled))return;
    clearTimeout(r.finishing);
    if(this.activeTurns.has(r.session.native!))return;
    // Native V2 may wake the root immediately after a child result. Coalesce that chain.
    r.finishing=setTimeout(()=>{
      if(this.runs.get(alias)!==r||this.activeTurns.has(r.session.native!))return;
      const ended=r.ended,error=ended.error||(ended.status==='failed'?{message:'Codex 回合失败，未返回错误详情。'}:undefined);
      r.session.turn=undefined;
      this.event(alias,'turn/end',{turn:r.session.count,reason:error?{kind:'error',error}:{kind:ended.status==='interrupted'?'cancelled':'done'}});
      this.runs.delete(alias);this.emit({method:'session.status',params:{sessionId:alias,status:'idle'}});
      if (error) r.reject(new ReportedTurnError(error.message || JSON.stringify(error)));
      else r.resolve({sessionId:alias,finalResponse:r.text||(r.operation?.action==='compact'?'Codex 原生上下文压缩已完成。':''),events:r.events});
      this.persist();
    },200);
  }
  /** A completed reply is independent of background shells/children. Never stop
   * them or replay a prompt to repair a missed terminal notification. */
  async reconcile():Promise<void> {
    await Promise.all([...this.runs].map(async([alias,r])=>{
      if(r.ended){this.maybeFinish(alias);return;}
      if(r.submitting||r.checking||!r.nativeTurn||Date.now()-(r.lastEventAt??Date.now())<90_000)return;
      const revision=r.revision;r.checking=true;
      try{
        const state=await this.request('thread/read',{threadId:r.session.native,includeTurns:false},10_000);
        if(!['idle','notLoaded'].includes(state.thread?.status?.type))return;
        let ended:any,text='';
        try{
          const turns=await this.request('thread/turns/list',{threadId:r.session.native,limit:1,sortDirection:'desc',itemsView:'full'},10_000);
          const turn=turns.data?.[0];
          if(turn?.id===r.nativeTurn&&['completed','failed','interrupted'].includes(turn.status)){
            ended=turn;text=(turn.items||[]).findLast((i:any)=>i.type==='agentMessage'&&i.phase!=='commentary')?.text||'';
          }
        }catch{/* Older local runtimes: use a bounded native journal tail below. */}
        if(!ended&&r.session.rolloutPath){
          let fd:number|undefined;
          try{
            fd=fs.openSync(r.session.rolloutPath,'r');const size=fs.fstatSync(fd).size,bytes=Buffer.alloc(Math.min(size,256*1024));fs.readSync(fd,bytes,0,bytes.length,size-bytes.length);
            const rows=bytes.toString('utf8').split('\n').flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
            const terminal=rows.findLast(row=>row.type==='event_msg'&&['task_started','task_complete','turn_aborted'].includes(row.payload?.type));
            if(terminal?.payload?.turn_id===r.nativeTurn&&terminal.payload.type==='task_complete'){ended={id:r.nativeTurn,status:'completed'};text=String(terminal.payload.last_agent_message||'');}
          }catch{/* Missing/remote journal is not proof of completion. */}finally{if(fd!==undefined)fs.closeSync(fd);}
        }
        if(!ended||this.runs.get(alias)!==r||r.revision!==revision)return;
        // Verify once more after the history read: a native goal may have woken.
        const check=await this.request('thread/read',{threadId:r.session.native,includeTurns:false},10_000);
        if(!['idle','notLoaded'].includes(check.thread?.status?.type)||this.runs.get(alias)!==r||r.revision!==revision)return;
        if(text&&!r.text){r.text=text;this.event(alias,'assistant/message',{turn:r.session.count,step:0,message:{role:'assistant',content:[{type:'text',text}],phase:'final_answer'},final:true});}
        this.notification('turn/completed',{threadId:r.session.native,turn:ended});
      }catch{/* Leave state explicit and retry the read, never the user action. */}finally{r.checking=false;}
    }));
  }
  private notification(method:string,p:any):void{
    if(method==='thread/started'&&p.thread?.parentThreadId)this.childStarted(p.thread.parentThreadId,p.thread.id);
    const id=p.threadId;if(!id)return;
    const alias=this.alias(id),root=this.root(id),r=this.runs.get(root),s=this.sessions.get(alias);let turn=r?.session.count??s?.count??1;
    if(r){r.lastEventAt=Date.now();r.revision=(r.revision??0)+1;}
    if(s&&(method==='thread/goal/updated'||method==='thread/goal/cleared')){
      const previous=s.goal;
      s.goal=method.endsWith('cleared')?null:p.goal;
      const completedInTurn=previous?.status==='active'&&s.goal?.status==='complete'&&alias===root
        &&this.activeTurns.has(id)&&!this.manualGoalCompletions.has(alias)&&!this.scopeJobs(alias).length&&!this.scopeChildren(alias).length;
      this.persist();this.event(id,'goal/updated',{goal:s.goal,...(completedInTurn?{completedInTurn:true}:{})});this.scheduleGoal(s);
    }
    if(method==='turn/started'){if(s&&(!r||(alias===r.session.alias&&!r.counted))){turn=++s.count;if(r)r.counted=true;this.persist();}this.nativeUsage.delete(id);this.activeTurns.set(id,p.turn?.id);if(r&&alias===r.session.alias){r.nativeTurn=p.turn?.id;r.started=true;r.ended=undefined;clearTimeout(r.finishing);}if(s){s.turn=p.turn?.id;s.requestRetries=0;clearTimeout(this.goalTimers?.get(s.alias));this.goalTimers?.delete(s.alias);}this.emit({method:'session.status',params:{sessionId:alias,status:'running'}});this.event(id,'turn/start',{turn});this.event(id,'step/start',{turn,step:0});}
    if(method==='item/started'||method==='item/completed'){
      const i=p.item||{},done=method==='item/completed';
      if(i.type==='contextCompaction')this.event(id,done?'compaction/end':'compaction/start',{itemId:i.id});
      // Native Persistent waits are separate items. Track them as running tools so
      // the idle watchdog can distinguish a planned wait from a stalled request.
      if (i.type === "sleep") {
        if (done) {
          this.event(id, "tool/result", { message: { toolCallId: i.id, isError: false, content: [] } });
        } else {
          this.event(id, "tool/call", {
            callId: i.id, name: "clock.sleep", arguments: JSON.stringify({ duration_ms: i.durationMs }),
          });
        }
      }
      if(i.type==='subAgentActivity'){
        if(i.kind==='started')this.childStarted(id,i.agentThreadId,i.id);
        if(done&&['completed','interrupted'].includes(i.kind))this.childFinished(i.agentThreadId,i.kind==='completed'?'ok':'cancelled');
      }
      if(i.type==='agentMessage'){const tid=p.turnId||this.activeTurns.get(id)||r?.nativeTurn||'';if(done)this.textStream.complete(id,tid,i.id,String(i.text||''),i.phase);else this.textStream.start(id,tid,i.id,i.phase);}
      if(i.type==='commandExecution'){
        if(!done)this.jobs.set(i.id,{thread:id,item:i.id});
        else{this.jobs.delete(i.id);this.maybeFinish(root);}
      }
      if((i.type==='agentMessage'||i.type==='exitedReviewMode')&&done){const text=String(i.text||i.reviewOutput||'');const child=this.children.get(id);if(child&&i.phase!=='commentary')child.text=text;if(r&&alias===r.session.alias&&i.phase!=='commentary')r.text=text;this.event(id,'assistant/message',{turn,step:0,message:{role:'assistant',content:[{type:'text',text}],phase:i.phase,source:{model:s?.model||this.o.model}},usage:r?.lastUsage??this.nativeUsage.get(id),final:i.phase!=='commentary'});}
      if(['commandExecution','fileChange','mcpToolCall','dynamicToolCall','collabAgentToolCall','webSearch'].includes(i.type)){
        const name=i.type==='commandExecution'?'bash':i.type==='fileChange'?'apply_patch':i.type==='mcpToolCall'?i.tool:i.type==='collabAgentToolCall'?i.tool:i.type;
        const args=i.type==='commandExecution'?{command:i.command,workdir:i.cwd}:i.type==='fileChange'?{changes:i.changes}:i.arguments||{prompt:i.prompt};
        if(!done)this.event(id,'tool/call',{callId:i.id,name,arguments:JSON.stringify(args)});
        else this.event(id,'tool/result',{...(i.type==='commandExecution'?{exitCode:i.exitCode,durationMs:i.durationMs}:{}),message:{toolCallId:i.id,isError:['failed','declined'].includes(i.status)||Number(i.exitCode||0)!==0,content:[{type:'text',text:i.type==='commandExecution'?String(i.aggregatedOutput??''):i.aggregatedOutput??JSON.stringify(i.result??i.error??i.changes??i.agentsStates??{})}]}});
        if(i.type==='collabAgentToolCall')for(const child of i.receiverThreadIds||[]){if(!this.parents.has(child))this.childStarted(id,child);const state=i.agentsStates?.[child];if(done&&state&&['completed','errored','shutdown'].includes(state.status))this.childFinished(child,state.status==='completed'?'ok':'error',state.message||'');}
      }
    }
    if(method==='thread/tokenUsage/updated'){if(s){s.tokenUsage=p.tokenUsage;this.persist();}this.nativeUsage.set(id,p.tokenUsage?.last);if(r)r.lastUsage=p.tokenUsage?.last;this.event(id,'request/context',{model:s?.model,contextWindow:p.tokenUsage?.modelContextWindow,tokens:p.tokenUsage?.last?.totalTokens});}
    if(method==='item/mcpToolCall/progress')this.event(id,'codex/progress',{itemId:p.itemId,message:p.message});
    if(method==='item/agentMessage/delta')this.textStream.delta(id,p.turnId||this.activeTurns.get(id)||r?.nativeTurn||'',p.itemId,String(p.delta||''));
    if(method==='item/commandExecution/outputDelta')this.event(id,'tool/output',{itemId:p.itemId,delta:String(p.delta||'')},true);
    if(method==='error'&&p.willRetry){
      const count=s?(s.requestRetries=(s.requestRetries??0)+1):1;
      const reported=/\b(\d+)\/(\d+)\b/.exec(String(p.error?.message??''));
      this.event(id,'llm/retry',{turn,retry:reported?Number(reported[1]):count,maxRetries:reported?Number(reported[2]) : undefined,failure:p.error||{},delayMs:p.retryDelayMs});
    }
    if(method==='turn/completed'){
      // A late completion from an older turn must not end a newly woken turn.
      if(p.turn?.id&&this.activeTurns.get(id)&&p.turn.id!==this.activeTurns.get(id))return;
      this.textStream.finishTurn(id,p.turn?.id||this.activeTurns.get(id)||r?.nativeTurn||'');
      this.activeTurns.delete(id);
      for(const [key,job]of this.jobs)if(job.thread===id)this.jobs.delete(key);
      if(r&&alias===r.session.alias){r.ended=p.turn||{};if(s)s.turn=undefined;this.maybeFinish(root);}
      else {
        if(s)s.turn=undefined;
        this.event(id,'turn/end',{turn,reason:p.turn?.error||p.turn?.status==='failed'?{kind:'error',error:p.turn.error||{message:'Codex 回合失败，未返回错误详情。'}}:{kind:p.turn?.status==='interrupted'?'cancelled':'done'}});
        this.emit({method:'session.status',params:{sessionId:alias,status:'idle'}});
        this.childFinished(id,p.turn?.error||p.turn?.status==='failed'?'error':p.turn?.status==='interrupted'?'cancelled':'ok');
      }
      if(s&&!this.parents.has(id)&&s.goal?.status==='active'){
        if(p.turn?.error||p.turn?.status==='failed'){clearTimeout(this.goalTimers?.get(s.alias));this.goalTimers?.delete(s.alias);void this.goalRecoveryFailed(s,p.turn.error||{message:'Codex 回合失败，未返回错误详情。'});}
        else{s.goalRecoveryAttempts=0;this.scheduleGoal(s);}
      }
    }
    if(method==='thread/closed'){this.activeTurns.delete(id);this.childFinished(id,'cancelled');}
  }

  session(alias='codex-'+crypto.randomUUID()):any{
    if(!this.sessions.has(alias))this.sessions.set(alias,{alias,cwd:this.o.cwd,model:this.o.model,count:0});
    return {id:alias,run:(input:any,opts:any)=>this.run(alias,input,opts?.onNotification),setWorkingDirectory:async(cwd:string)=>{this.sessions.get(alias)!.cwd=cwd;this.persist();},setSeed:(seed:string)=>{this.sessions.get(alias)!.seed=seed;}};
  }
  async resumeSession(alias:string):Promise<any>{const s=this.sessions.get(alias);if(!s?.native)throw Object.assign(Error('No native Codex session mapping'),{code:'CODEX_LEGACY_SESSION'});await this.ensureSession(s);return this.session(alias);}
  private async checkPersistentModel(model: string): Promise<void> {
    const slug = model.split("/").at(-1);
    const { data } = await this.request("model/list", { includeHidden: true });
    const entry = data?.find((row: { model: string }) => row.model === slug);
    if (!entry?.supportedReasoningEfforts?.some((level: { reasoningEffort: string }) => level.reasoningEffort === "persistent"))
      throw new Error(`当前 Codex 未声明 ${slug} 支持 Persistent，请更新 Codex 或关闭 Persistent。`);
  }
  private async ensureSession(s:Session):Promise<Session>{
    const instructionHash=crypto.createHash('sha256').update(this.o.prompt()).update(s.cwd).digest('hex');
    const serviceTier = s.serviceTier ?? "default";
    const settingsChanged = s.appliedModel !== s.model || s.requestedEffort !== (s.effort || "") || s.requestedServiceTier !== serviceTier;
    if(s.loaded&&s.instructionHash===instructionHash&&!settingsChanged&&s.retryPolicy===STREAM_RETRIES)return s;let pending=this.starting.get(s.alias);if(pending)return pending;
    pending=(async()=>{
      if (s.effort === "persistent") await this.checkPersistentModel(s.model);
      const policy=s.alias.startsWith('rule-')?await this.o.sessionPolicy?.(s.alias):undefined;
      if(s.alias.startsWith('rule-')&&policy?.kind!=='rule')throw Error('规则执行策略未加载，任务已停止。');
      let permission = this.o.permission;
      if (policy) {
        if (policy.mode !== 'act' || policy.permission === 'read-only') permission = 'readonly';
        else if (policy.permission === 'workspace-write' && permission === 'full') permission = 'workspace';
        else if (!['danger-full-access', 'workspace-write'].includes(policy.permission)) throw Error('规则权限无效。');
      }
      s.permission=permission;
      const developerInstructions=this.o.prompt()+(s.alias.startsWith('task-')?'\n\n'+(this.o.env.AMB_TASK_RULES||'后台任务完成后调用 task_report，再结束本轮。'):'')+(policy?.section?'\n\n'+policy.section:'')+'\n\n当前 Bot 会话 ID：'+s.alias+'。调用 mcp__boji__ 工具时 session_id 固定填写此 ID。需要交付文件时调用 present。可按需使用最多两个子代理；子代理继承当前任务的工作区和权限，遵守项目 AGENTS.md。';
      const params:any={cwd:s.cwd,model:s.model,modelProvider:'boji',developerInstructions,config:{bypass_hook_trust:true,"features.goals":true,"model_providers.boji.request_max_retries":HTTP_RETRIES,"model_providers.boji.stream_max_retries":STREAM_RETRIES,"model_providers.boji.stream_idle_timeout_ms":STREAM_IDLE_MS,...(s.effort?{model_reasoning_effort:s.effort}:{})},approvalPolicy:permission==='full'?'never':'on-request',sandbox:permission==='full'?'danger-full-access':permission==='readonly'?'read-only':'workspace-write'};
      params.serviceTier = serviceTier;
      // Native shells inherit only core variables. Apply the tag on start and resume.
      const gpuTag = this.o.env.LC_BOJI_GPU;
      if (gpuTag) params.config["shell_environment_policy.set.LC_BOJI_GPU"] = gpuTag;
      const resumed=!!s.native,changed=resumed&&s.instructionHash!==instructionHash;
      if(s.loaded&&(changed||settingsChanged))await this.request('thread/unsubscribe',{threadId:s.native});
      s.loaded = false;
      const result=await this.request(resumed?'thread/resume':'thread/start',resumed?{...params,threadId:s.native,excludeTurns:true}:params,60000);
      s.native=result.thread.id;s.rolloutPath=result.thread.path||s.rolloutPath;
      if ((s.effort === "persistent") !== (result.reasoningEffort === "persistent"))
        throw new Error("Codex 返回的 Persistent 状态与选择不符，本轮已停止。");
      // 0.167 keeps the original developer message on resume. Append the changed,
      // trusted Bot configuration explicitly; never replace or replay user history.
      if(changed)await this.request('thread/inject_items',{threadId:s.native,items:[{type:'message',role:'developer',content:[{type:'input_text',text:'[Bot configuration updated; this supersedes earlier Bot configuration.]\n'+developerInstructions}]}]});
      // Refuse to run in restricted modes if our pre-tool gate was not loaded.
      if(permission!=='full'){
        const hooks=await this.request('hooks/list',{cwds:[s.cwd]});const dump=JSON.stringify(hooks);if(!dump.includes('codex-hook.mjs'))throw Error('Codex 操作审批钩子未加载，任务已停止。');
      }
      // Mode is sticky inside native Codex, including autonomous goal turns. A UI-only
      // flag or the next turn/start is too late when a goal wakes the thread first.
      await this.request('thread/settings/update',{threadId:s.native,collaborationMode:this.collaborationMode(s)});
      s.appliedModel=result.model||s.model;s.appliedEffort=result.reasoningEffort??s.effort;s.requestedEffort=s.effort||'';s.instructionHash=instructionHash;s.loaded=true;
      s.requestedServiceTier = serviceTier;
      s.retryPolicy=STREAM_RETRIES;s.appliedMode=s.mode??'default';this.persist();return s;
    })().finally(()=>this.starting.delete(s.alias));this.starting.set(s.alias,pending);return pending;
  }
  private input(value:any):any[]{return typeof value==='string'?[{type:'text',text:value,text_elements:[]}]:value.map((v:any)=>v.type==='image'?{type:'image',url:'data:'+v.mimeType+';base64,'+v.data}:v.type==='skill'?{type:'skill',name:v.name,path:v.path}:{type:'text',text:v.text||'',text_elements:[]});}
  private async run(alias:string,input:any,observer?:(n:Notification)=>void,messageId?:string,operation?:NativeOperation):Promise<any>{
    const s=this.sessions.get(alias);if(!s)throw Error('Unknown Codex session');if(this.stoppedSessions.has(alias))throw Error('后台任务已停止。');if(this.runs.has(alias))throw Error('Codex 会话正在执行任务。');
    if(operation&&s.goal?.status==='active')throw Error('请先暂停持续目标，再压缩上下文或启动审查。');
    if(operation?.action==='compact'&&!s.native)throw Error('当前还没有原生会话上下文，请先发送一条任务。');
    // Reserve before loading so two concurrent callers cannot start overlapping turns.
    let resolve!:(v:any)=>void,reject!:(e:Error)=>void;const finished=new Promise((a,b)=>{resolve=a;reject=b;});void finished.catch(()=>{});const r:Running={session:s,resolve,reject,observer,events:[],text:'',operation,submitting:true,lastEventAt:Date.now()};this.runs.set(alias,r);
    try{
      const selected = Array.isArray(input) ? input.filter((item:any)=>item.type==='skill') : [];
      const skills = selected.length ? resolveSkillSelection(selected, await this.skills()) : [];
      await this.ensureSession(s);
      if(this.closed)throw Error('Codex execution connection closed');
      if(r.cancelled){r.ended={status:'interrupted'};this.maybeFinish(alias);return await finished;}
      // A resumed goal may start an autonomous turn before AgentHost can follow it.
      // Join only that thread and steer the new input into it; never start a second
      // turn, restart the shared process, or block another Bot/task session.
      const activeTurn=this.activeTurns.get(s.native!);
      if(activeTurn&&operation)throw Error('请等待当前回合结束后再执行审查或压缩。');
      if(!activeTurn)s.count++;r.counted=true;
      if(messageId)this.event(alias,'user/message',{id:messageId});
      const blocks=this.input(input);if(!operation&&s.seed){blocks.unshift({type:'text',text:s.seed,text_elements:[]});s.seed=undefined;}
      const startTurn = () => this.request('turn/start', {
        threadId: s.native, input: blocks, model: s.model, serviceTier: s.serviceTier ?? "default",
        ...(s.effort ? { effort: s.effort } : {}), collaborationMode: this.collaborationMode(s),
      });
      let started:any;
      if(activeTurn){
        r.nativeTurn=activeTurn;r.lastEventAt=Date.now();
        s.turn=activeTurn;
        if(!r.started){r.started=true;this.emit({method:'session.status',params:{sessionId:alias,status:'running'}});this.event(alias,'turn/start',{turn:s.count});this.event(alias,'step/start',{turn:s.count,step:0});}
        try{await this.request('turn/steer',{threadId:s.native,expectedTurnId:activeTurn,input:blocks});}
        catch(e:any){
          // Only an explicit stale-turn rejection proves that input was not accepted.
          // A transport failure is ambiguous: report it without replaying the task.
          if(!e.rpcError||this.activeTurns.has(s.native!)||!/(?:no active turn|turn.*(?:not found|no longer active)|expected.*turn|turn.*mismatch)/i.test(e.message))throw e;
          clearTimeout(r.finishing);r.ended=undefined;r.started=false;s.count++;
          started=await startTurn();
        }
      }
      else if(operation?.action==='review')started=await this.request('review/start',{threadId:s.native,target:operation.target,delivery:'inline'});
      else if(operation?.action==='compact'){await this.request('thread/compact/start',{threadId:s.native});}
      else {s.appliedMode=s.mode??'default';started=await startTurn();}
      r.nativeTurn??=started?.turn?.id;r.submitting=false;this.persist();if(this.runs.get(alias)===r&&started?.turn?.id&&this.activeTurns.get(s.native!)===started.turn.id)s.turn=started.turn.id;this.maybeFinish(alias);for(const skill of skills)this.event(alias,'skill/submitted',{...skill,turn:s.count});return await finished;
    }catch(e){clearTimeout(r.finishing);if(this.runs.get(alias)===r)this.runs.delete(alias);throw e;}
  }
  async removeTaskSessions(taskId:string):Promise<boolean>{
    const name='task-'+taskId,selected=[...this.sessions.values()].filter(s=>s.alias===name||s.alias.startsWith(name+'-'));
    if(selected.some(s=>this.runs.has(s.alias)||this.scopeChildren(s.alias).length||this.scopeJobs(s.alias).length))return false;
    for(const s of selected){
      const descendants=[...this.parents.keys()].filter(id=>this.root(id)===s.alias);
      for(const threadId of [...descendants,s.native].filter(Boolean)){
        await this.request('thread/unsubscribe',{threadId});
        await this.request('thread/archive',{threadId});
        await this.request('thread/delete',{threadId});
        this.parents.delete(threadId!);this.children.delete(threadId!);
      }
      this.sessions.delete(s.alias);this.persist();
    }
    return true;
  }
  async goal(alias:string,change?:GoalChange,origin:'user'|'automatic'='user'):Promise<any>{
    const s=this.sessions.get(alias);
    if(!s)return {goal:null,synced:false};
    if(!change&&!s.loaded)return {goal:s.goal??null,synced:false,...(s.goalRecoveryError?{recovery:{blocked:true,error:s.goalRecoveryError}}:{})};
    if(change){const starting=change.action==='set'||change.action==='resume';if(starting&&s.mode==='plan')throw Error('请先退出计划模式，再启动持续目标。');if(starting&&(this.runs.has(alias)||(s.native&&this.activeTurns.has(s.native))))throw Error('请先暂停持续目标并等待当前回合完成，再设置或继续目标。');if(starting||!s.loaded)await this.ensureSession(s);}
    if(change?.action==='clear'){await this.request('thread/goal/clear',{threadId:s.native,origin});s.goal=null;}
    else if(change){
      const status=({set:'active',pause:'paused',resume:'active',complete:'complete'} as const)[change.action];
      if(change.action==='complete')this.manualGoalCompletions.add(alias);
      try {
        const value=await this.request('thread/goal/set',{threadId:s.native,status,origin,...(change.objective?{objective:change.objective}:{}),...(change.tokenBudget!==undefined?{tokenBudget:change.tokenBudget}:{})});s.goal=value.goal;
      } finally { if(change.action==='complete')this.manualGoalCompletions.delete(alias); }
    }else{s.goal=(await this.request('thread/goal/get',{threadId:s.native})).goal;}
    if(change){s.resumeGoal=false;s.goalRecoveryAttempts=0;s.goalRecoveryError=undefined;}
    this.persist();this.scheduleGoal(s);return {goal:s.goal??null,synced:true,...(s.goalRecoveryError?{recovery:{blocked:true,error:s.goalRecoveryError}}:{})};
  }
  activity():{chatTurns:number;taskTurns:number} {
    const aliases=new Set([...this.runs.keys(),...[...this.activeTurns.keys()].map(id=>this.root(id))]);
    let chatTurns=0,taskTurns=0;for(const alias of aliases){if(alias.startsWith('task-')||alias.startsWith('rule-'))taskTurns++;else chatTurns++;}
    return {chatTurns,taskTurns};
  }
  snapshot(alias?:string):any {const s=alias?this.sessions.get(alias):undefined;return {...nativeSnapshot(s,!!s?.loaded),version:this.version,running:!!s&&(this.runs.has(s.alias)||!!s.native&&this.activeTurns.has(s.native)),autonomous:!!s?.native&&!this.runs.has(s.alias)&&this.activeTurns.has(s.native)};}
  private collaborationMode(s:Session,mode:NativeMode=s.mode??'default'):any {return {mode,settings:{model:s.model,reasoning_effort:s.effort??null,developer_instructions:null}};}
  async setMode(alias:string,mode:NativeMode):Promise<any> {
    const s=this.sessions.get(alias);if(!s)throw Error('Codex 会话尚未就绪。');
    if(this.runs.has(alias)||(s.native&&this.activeTurns.has(s.native))||s.goal?.status==='active')throw Error('请等待本轮完成，并暂停持续目标后再切换模式。');
    if(s.loaded){await this.request('thread/settings/update',{threadId:s.native,collaborationMode:this.collaborationMode(s,mode)});s.appliedMode=mode;}
    s.mode=mode;this.persist();return this.snapshot(alias);
  }
  async runOperation(alias:string,operation:NativeOperation,observer?:(n:Notification)=>void):Promise<any> {return this.run(alias,'',observer,undefined,operation);}
  async mcp(alias?:string,cursor?:string):Promise<any> {
    const s=alias?this.sessions.get(alias):undefined;
    const result=await this.request('mcpServerStatus/list',{limit:50,...(cursor?{cursor}:{}),...(s?.loaded?{threadId:s.native}:{})});
    return {data:(result.data||[]).map((v:any)=>({name:v.name,authStatus:v.authStatus,runtimeStatus:typeof v.runtimeStatus==='string'?v.runtimeStatus:v.runtimeStatus?.type??null,tools:Object.keys(v.tools||{}).length,resources:v.resources?.length??0,resourceTemplates:v.resourceTemplates?.length??0,toolsError:!!v.toolsError})),nextCursor:result.nextCursor??null};
  }
  async skills():Promise<any>{return this.request('skills/list',{cwds:[this.o.cwd],forceReload:true});}
  private async control(op:string,a:any):Promise<any>{
    const alias=this.alias(String(a.sessionId||''));const s=this.sessions.get(alias);
    if(op==='providers')return {};
    if(op==='idle')return {busy:Math.max(this.runs.size,this.activeTurns.size,[...this.sessions.values()].filter(s=>!s.goalRecoveryError&&(s.resumeGoal||s.goal?.status==='active')).length),jobs:this.jobs.size+[...this.children.values()].filter(c=>c.active).length};
    if (op === 'select') {
      if (!s) throw Error('Unknown Codex session');
      s.model = a.model;
      s.effort = a.effort;
      s.serviceTier = a.serviceTier === "priority" ? "priority" : "default";
      return {};
    }
    if(op==='task-quiet'){const jobs=[...this.scopeJobs(alias),...this.scopeChildren(alias)];return {quiet:!this.runs.has(alias)&&!jobs.length,jobs};}
    if(['cancel','task-stop','task-cancel'].includes(op)){
      const cancelling=this.runs.get(alias);if(cancelling)cancelling.cancelled=true;
      if(s?.goal?.status==='active'){
        const recover=a.reason==='idle'||a.reason==='timeout';
        await this.goal(alias,{action:'pause'},'automatic');
        if(recover){s.resumeGoal=true;this.persist();this.scheduleGoal(s,GOAL_RECOVERY_DELAYS[0]);}
      }
      if(op==='task-stop')this.stoppedSessions.add(alias);
      const threads=[s?.native,...[...this.children.keys()].filter(id=>this.root(id)===alias)].filter(Boolean) as string[];
      await Promise.all(threads.map(async threadId=>{
        const turnId=this.activeTurns.get(threadId)||(threadId===s?.native?s.turn:undefined);
        if(turnId)await this.request('turn/interrupt',{threadId,turnId},10000);
      }));
      // Native interrupt/unsubscribe alone leaves unified-exec PTYs alive in 0.167.
      if(this.o.remote?.cancelNative)await this.o.remote.cancelNative(threads);
      else {const {cancelNativeJobs}=await import(pathToFileURL(path.join(this.o.scripts,'codex-command.mjs')).href);await cancelNativeJobs(this.o.home,threads);}
      for(const threadId of threads){await this.request('thread/unsubscribe',{threadId},10000);this.activeTurns.delete(threadId);for(const [key,j] of this.jobs)if(j.thread===threadId)this.jobs.delete(key);this.childFinished(threadId,'cancelled');}
      if(s)s.loaded=false;const r=this.runs.get(alias);if(r){r.ended={status:'interrupted'};this.maybeFinish(alias);}return {};
    }
    if(op==='steer'){if(!s?.native||!s.turn)return {accepted:false};await this.request('turn/steer',{threadId:s.native,expectedTurnId:s.turn,input:this.input(a.images?.length?[{type:'text',text:a.text},...a.images]:a.text)});if(a.messageId)this.event(alias,'user/message',{id:a.messageId});return {accepted:true};}
    throw Error('Unsupported native Codex control: '+op);
  }
  async close():Promise<void>{
    if(this.closing)return this.closing;
    this.closing=(async()=>{
      clearInterval(this.settlementTimer);
      this.textStream.close();
      // A service/device stop must not leave an unseen autonomous goal running.
      for(const timer of this.goalTimers?.values()||[])clearTimeout(timer);this.goalTimers?.clear();
      for(const s of this.sessions.values())if(s.loaded&&s.goal?.status==='active'){try{await this.goal(s.alias,{action:'pause'},'automatic');}catch{/* Still close the process if the device is already offline. */}finally{s.resumeGoal=true;this.persist();}}
      // Background unified-exec shells outlive app-server stdin. Stop them before
      // closing its transport; remote cleanup stays scoped to this Bot binding.
      const threads=[...new Set([...this.sessions.values()].map(s=>s.native).filter(Boolean).concat([...this.children.keys()]))] as string[];
      let cleanupError:unknown;
      try{
        if(threads.length){
          if(this.o.remote?.cancelNative)await this.o.remote.cancelNative(threads);
          else{const {cancelNativeJobs}=await import(pathToFileURL(path.join(this.o.scripts,'codex-command.mjs')).href);await cancelNativeJobs(this.o.home,threads);}
        }
      }catch(e){cleanupError=e;}
      this.closed=true;this.o.control.close?.();
      for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('Codex connection closed'));}this.pending.clear();
      for(const r of this.runs.values()){clearTimeout(r.finishing);r.reject(Error('Codex task interrupted'));}this.runs.clear();
      const child=this.child;
      if(child&&child.exitCode===null&&child.signalCode===null){child.stdin.end();const timer=setTimeout(()=>child.kill('SIGKILL'),3000);timer.unref();await new Promise<void>(resolve=>child.once('exit',()=>resolve()));clearTimeout(timer);}
      if(cleanupError)throw cleanupError;
    })();return this.closing;
  }
}

/** Only exact archived-task aliases are counted; ordinary Bot chats are untouched. */
export function nativeTaskSessions(home:string,taskId:string):Array<{alias:string;rolloutPath?:string}>{
  try{const data=JSON.parse(fs.readFileSync(path.join(home,'codex-sessions.json'),'utf8'));const name='task-'+taskId;return (data.sessions||[]).filter((s:any)=>s.alias===name||s.alias.startsWith(name+'-'));}catch(e:any){if(e.code==='ENOENT')return [];throw e;}
}
export function nativeTaskSessionBytes(home:string,taskId:string):number{
  const root=path.resolve(home,'codex')+path.sep;
  return nativeTaskSessions(home,taskId).reduce((n,s)=>{try{const file=fs.realpathSync(s.rolloutPath!);return file.startsWith(root)&&fs.statSync(file).isFile()?n+fs.statSync(file).size:n;}catch{return n;}},0);
}
