import { describe,it,expect,afterEach,vi } from 'vitest';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {pathToFileURL} from 'node:url';
import {CodexHarness} from '../src/agent/codex.js';import {ControlChannel} from '../src/agent/control.js';
const roots:string[]=[];afterEach(()=>{for(const r of roots.splice(0))fs.rmSync(r,{recursive:true,force:true});});
function options(root:string){return {home:root,cwd:root,model:'chosen-model',env:{AMB_BRIDGE_URL:'http://127.0.0.1:1',AMB_BOT_ID:'fixture'},scripts:path.resolve('connector'),runtimeDir:path.resolve('dsh-runtime'),control:new ControlChannel(),permission:'ask',prompt:()=> 'Bot persona',requestApproval:async()=>({approved:false}),remote:{command:process.execPath,args:[path.resolve('test/fixtures/codex-app-server.mjs')],cwd:root,environment:()=>process.env}};}
describe('native Codex app-server adapter',()=>{
 it('reports each failed background prompt once, including failures before turn start', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'boji-retry-'));
  roots.push(root);
  const h = new CodexHarness(options(root));
  const task = h.session('task-timeout');
  const events: any[] = [];
  h.client.subscribe((event: any) => events.push(event));
  const ends = () => events.filter(n => n.params.event?.type === 'turn/end');
  const idle = () => events.filter(n => n.params.status === 'idle');
  vi.spyOn(h, 'request').mockImplementation(async (method, params) => {
   if (method === 'thread/start') return {thread: {id: 'native'}};
   if (method === 'hooks/list') return {data: [{command: 'codex-hook.mjs'}]};
   if (method === 'turn/start') {
    const threadId = params.threadId;
    const turn = {id: 'turn', status: 'failed', error: {message: 'connection timed out'}};
    (h as any).notification('turn/started', {threadId, turn: {id: turn.id}});
    (h as any).notification('turn/completed', {threadId, turn});
    return {turn};
   }
   return {};
  });
  await h.client.prompt(task.id, 'check progress');
  await vi.waitFor(() => expect(idle().length).toBeGreaterThan(0));
  expect(ends()).toHaveLength(1);
  expect(idle()).toHaveLength(1);
  expect(ends()[0].params.event.data.reason.error.message).toBe('connection timed out');
  await h.client.prompt('missing-session', 'check progress');
  await vi.waitFor(() => expect(idle()).toHaveLength(2));
  expect(ends()).toHaveLength(2);
  expect(ends()[1].params.event.data.reason.error.message).toContain('Unknown Codex session');
 });
 it('passes the GPU origin to native shells on both start and resume',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-gpu-shell-'));
  roots.push(root);
  const o=options(root);
  const tag='0123456789abcdef0123456789abcdef';
  const h=new CodexHarness({...o,env:{...o.env,LC_BOJI_GPU:tag}});
  await h.start();
  try {
   const s=h.session(), request=vi.spyOn(h,'request');
   await s.run('first');
   await o.control.send('select',{sessionId:s.id,model:'chosen-model',effort:'low'},1000);
   await s.run('resume');
   for(const method of ['thread/start','thread/resume']){
    expect(request).toHaveBeenCalledWith(method,expect.objectContaining({
     config:expect.objectContaining({'shell_environment_policy.set.LC_BOJI_GPU':tag})
    }),60000);
   }
  } finally {await h.close();}
 });
 it('applies Persistent to thread and turn, then restores the previous effort with Fast intact', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'boji-codex-persistent-'));
  roots.push(root);
  const o = options(root);
  const h = new CodexHarness(o);
  await h.start();
  try {
   const s = h.session();
   const request = vi.spyOn(h, 'request');
   const model = 'custom-local/gpt-6.3-astra';
   const events: any[] = [];
   for (const effort of ['max', 'persistent', 'max']) {
    await o.control.send('select', { sessionId: s.id, model, effort, serviceTier: 'priority' }, 1000);
    await s.run(effort, {onNotification: (n: any) => {
     if (n.method === 'session.event') events.push(n.params.event);
    }});
    expect(h.snapshot(s.id).effort).toBe(effort);
   }
   expect(events.filter(e => (e.data.callId ?? e.data.message?.toolCallId) === 'sleep-1')).toMatchObject([
    {type: 'tool/call', data: {name: 'clock.sleep', arguments: '{"duration_ms":900000}'}},
    {type: 'tool/result', data: {message: {toolCallId: 'sleep-1', isError: false}}},
   ]);
   const turns = request.mock.calls.filter(([method]) => method === 'turn/start').map(([, params]) => params);
   expect(new Set(turns.map(v => v.threadId)).size).toBe(1);
   expect(turns.map(v => v.effort)).toEqual(['max', 'persistent', 'max']);
   expect(turns[1]).toMatchObject({ serviceTier: 'priority', collaborationMode: { settings: { reasoning_effort: 'persistent' } } });
   expect(request).toHaveBeenCalledWith('thread/resume', expect.objectContaining({config: expect.objectContaining({model_reasoning_effort:'persistent'})}), 60000);
   for (const unavailable of ['unknown', 'downgrade/gpt-6.3-astra']) {
    await o.control.send('select', { sessionId: s.id, model: unavailable, effort: 'persistent' }, 1000);
    await expect(s.run('must not run')).rejects.toThrow('Persistent');
   }
   expect(request.mock.calls.filter(([method]) => method === 'turn/start')).toHaveLength(3);
  } finally { await h.close(); }
 });
 it('clears Fast on the same native thread while preserving reasoning effort', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'boji-codex-tier-'));
  roots.push(root);
  const o = options(root);
  const h = new CodexHarness(o);
  await h.start();
  try {
   const s = h.session();
   const request = vi.spyOn(h, 'request');
   for (const serviceTier of ['priority', 'default']) {
    await o.control.send('select', { sessionId: s.id, model: 'chosen-model', effort: 'low', serviceTier }, 1000);
    await s.run(serviceTier);
   }
   const [fast, standard] = request.mock.calls.filter(([method]) => method === 'turn/start').map(([, params]) => params);
   expect(fast).toMatchObject({ serviceTier: 'priority', effort: 'low' });
   expect(standard).toMatchObject({ threadId: fast.threadId, serviceTier: 'default', effort: 'low' });
   expect(request).toHaveBeenCalledWith('thread/resume', expect.objectContaining({ threadId: fast.threadId, serviceTier: 'default' }), 60000);
  } finally { await h.close(); }
 });
 it('resumes long-lived threads using metadata without replaying their full history',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-large-resume-'));roots.push(root);const h=new CodexHarness(options(root));await h.start();
  try{const s=h.session('long-chat');await s.run('first');const state=(h as any).sessions.get('long-chat');state.loaded=false;const request=vi.spyOn(h,'request');const resumed=await h.resumeSession(s.id);
   expect(request).toHaveBeenCalledWith('thread/resume',expect.objectContaining({threadId:state.native,excludeTurns:true}),60000);expect((await resumed.run('continue')).sessionId).toBe(s.id);
  }finally{await h.close();}
 });
 it('selects the chosen model, maps tool events, resumes after restart and discovers skills',async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-codex-'));roots.push(root);let o=options(root);let h=new CodexHarness(o);await h.start();try{const s=h.session();const events:any[]=[];await o.control.send('select',{sessionId:s.id,model:'selected-6.1-sol'},1000);const first=await s.run('inspect fixture',{onNotification:(n:any)=>events.push(n)});expect(first.finalResponse).toBe('native:selected-6.1-sol');expect(events.some(n=>n.params?.event?.type==='tool/call')).toBe(true);expect((await h.skills()).data[0].skills[0].name).toBe('fixture-skill');const alias=s.id;await h.close();o=options(root);h=new CodexHarness(o);await h.start();const resumed=await h.resumeSession(alias);const second=await resumed.run('continue');expect(second.sessionId).toBe(alias);expect(second.finalResponse).toBe('native:selected-6.1-sol');}finally{await h.close();}},15000);
 it('reserves a session before asynchronous resume and injects only changed trusted configuration',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-native-race-'));roots.push(root);const o=options(root);let persona='PERSONA_ONE';o.prompt=()=>persona;const h=new CodexHarness(o);await h.start();
  try{const s=h.session(),request=vi.spyOn(h,'request');const first=s.run('first');await expect(s.run('overlap')).rejects.toThrow('正在执行');await first;persona='PERSONA_TWO';await s.run('continue');const injected=request.mock.calls.filter(([method])=>method==='thread/inject_items');expect(injected).toHaveLength(1);expect(JSON.stringify(injected[0][1])).toContain('PERSONA_TWO');await s.run('unchanged');expect(request.mock.calls.filter(([method])=>method==='thread/inject_items')).toHaveLength(1);}finally{await h.close()}
 });
 it('removes only an archived task mapping through native archive/delete, preserving Bot chats',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-native-retain-'));roots.push(root);const h=new CodexHarness(options(root));await h.start();try{const chat=h.session(),task=h.session('task-t_fixture');await chat.run('chat');await task.run('task');const req=vi.spyOn(h,'request');expect(await h.removeTaskSessions('t_fixture')).toBe(true);expect(req.mock.calls.some(([method])=>method==='thread/delete')).toBe(true);const stored=JSON.parse(fs.readFileSync(path.join(root,'codex-sessions.json'),'utf8'));expect(stored.sessions.map((s:any)=>s.alias)).toEqual([chat.id]);await chat.run('still works');}finally{await h.close()}
 });
 it('routes direct controls and clears them on reset',async()=>{const c=new ControlChannel();c.reset();c.attach(async(op,args)=>({op,...args}));expect(c.connected).toBe(true);expect(await c.send('select',{model:'m'},100)).toEqual({op:'select',model:'m'});c.close();expect(c.connected).toBe(false);});
 it('preserves damaged session evidence rather than silently resetting it',()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-codex-'));roots.push(root);fs.writeFileSync(path.join(root,'codex-sessions.json'),'{bad');expect(()=>new CodexHarness(options(root))).toThrow('会话索引损坏');});
});
describe('native Codex pre-tool approvals',()=>{
 it('allows full access and closes restricted operations when approval transport is offline',async()=>{const {reviewNativeTool}=await import(pathToFileURL(path.resolve('connector/codex-hook.mjs')).href);const input={session_id:'fixture',tool_name:'Bash',tool_input:{command:'cat fixture.txt'},cwd:process.cwd()};const env={AMB_PERMISSION_PRESET:'ask',AMB_NATIVE_RUNTIME:path.resolve('dsh-runtime'),AMB_WORKSPACE_ROOT:process.cwd(),AMB_BRIDGE_URL:'http://127.0.0.1:1',AMB_BRIDGE_TOKEN:'test',AMB_BOT_ID:'fixture'};expect((await reviewNativeTool(input,env)).hookSpecificOutput.permissionDecision).toBe('deny');vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({kind:'chat'})})));env.AMB_PERMISSION_PRESET='full';expect((await reviewNativeTool(input,env)).hookSpecificOutput.permissionDecision).toBe('allow');env.AMB_PERMISSION_PRESET='workspace';expect((await reviewNativeTool(input,env)).hookSpecificOutput.permissionDecision).toBe('allow');vi.unstubAllGlobals();});
});

describe('native approval result and policy regression',()=>{
 it.each(['chat','task','rule'])('runs compound and out-of-workspace commands in full %s sessions without a card',async(kind)=>{
  const {reviewNativeTool}=await import(pathToFileURL(path.resolve('connector/codex-hook.mjs')).href);
  const env={AMB_PERMISSION_PRESET:'full',AMB_NATIVE_RUNTIME:path.resolve('dsh-runtime'),AMB_WORKSPACE_ROOT:process.cwd(),AMB_BRIDGE_URL:'http://fixture',AMB_BOT_ID:'fixture'};
  const policy={kind,mode:'act',permission:'danger-full-access'};
  const fetcher=vi.fn(async()=>({ok:true,json:async()=>policy}));
  vi.stubGlobal('fetch',fetcher);
  try {
    for (const tool_input of [{command:'pwd && echo ok >> journal.md'}, {command:'echo hi',workdir:os.tmpdir()}]) {
      const result=await reviewNativeTool({session_id:'fixture',tool_name:'Bash',tool_input,cwd:process.cwd()},env);
      expect(result.hookSpecificOutput.permissionDecision).toBe('allow');
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledWith('http://fixture/dsh/task-config',expect.anything());
  } finally { vi.unstubAllGlobals(); }
 });
 it('accepts only live full-access operations and routes questions to the user',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-full-rule-'));
  roots.push(root);
  const ask=vi.fn(async()=>({answer:{answers:[{id:'choice',selected:['B']}]}}));
  const alias='rule-live';
  const policy={kind:'rule',sessionId:alias,mode:'act',permission:'danger-full-access'};
  const h=new CodexHarness({...options(root),permission:'full',sessionPolicy:async()=>policy,requestApproval:ask});
  h.session(alias);
  (h as any).sessions.get(alias).permission='full';
  const request=(method:string,params={})=>(h as any).serverRequest({method,params:{threadId:alias,...params}});
  try {
    expect(await request('item/commandExecution/requestApproval')).toEqual({decision:'decline'});
    (h as any).runs.set(alias,{});
    expect(await request('item/commandExecution/requestApproval')).toEqual({decision:'accept'});
    expect(await request('item/fileChange/requestApproval')).toEqual({decision:'accept'});
    const permissions={network:{enabled:true}};
    expect(await request('item/permissions/requestApproval',{permissions})).toEqual({permissions,scope:'turn'});
    policy.mode='observe';
    expect(await request('item/commandExecution/requestApproval')).toEqual({decision:'decline'});
    expect(ask).not.toHaveBeenCalled();
    policy.mode='act';
    expect(await request('item/tool/requestUserInput',{questions:[{id:'choice'}]})).toEqual({answers:{choice:{answers:['B']}}});
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({kind:'question'}));
  } finally { (h as any).runs.clear();await h.close(); }
 });
 it('accepts the real ApprovalCenter allowed-once response before launching the original command',async()=>{
  const {reviewNativeTool}=await import(pathToFileURL(path.resolve('connector/codex-hook.mjs')).href);
  const input={session_id:'native-fixture',tool_name:'Bash',tool_input:{command:'printf approved > fixture.txt'},cwd:process.cwd()};
  const env={AMB_PERMISSION_PRESET:'ask',AMB_NATIVE_RUNTIME:path.resolve('dsh-runtime'),AMB_WORKSPACE_ROOT:process.cwd(),AMB_BRIDGE_URL:'http://fixture',AMB_BRIDGE_TOKEN:'test',AMB_BOT_ID:'fixture'};
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>({ok:true,json:async()=>url.endsWith('/dsh/task-config')?{kind:'chat',sessionId:'alias'}:url.endsWith('/dsh/ask')?{id:'approval'}:{done:true,outcome:'allowed-once'}})));
  try{expect((await reviewNativeTool(input,env)).hookSpecificOutput.permissionDecision).toBe('allow');}finally{vi.unstubAllGlobals()}
 });
 it('enforces run policy and matching Bot session for MCP calls even in full mode',async()=>{
  const {reviewNativeTool}=await import(pathToFileURL(path.resolve('connector/codex-hook.mjs')).href);
  const input={session_id:'native-fixture',tool_name:'mcp__boji__remember',tool_input:{session_id:'different-alias',text:'fixture'},cwd:process.cwd()};
  const env={AMB_PERMISSION_PRESET:'full',AMB_NATIVE_RUNTIME:path.resolve('dsh-runtime'),AMB_WORKSPACE_ROOT:process.cwd(),AMB_BRIDGE_URL:'http://fixture',AMB_BRIDGE_TOKEN:'test',AMB_BOT_ID:'fixture'};
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({kind:'chat',sessionId:'alias'})})));
  try{expect((await reviewNativeTool(input,env)).hookSpecificOutput.permissionDecision).toBe('deny');input.tool_input.session_id='alias';expect((await reviewNativeTool(input,env)).hookSpecificOutput.permissionDecision).toBe('allow');}finally{vi.unstubAllGlobals()}
 });
});


describe('native background report transport',()=>{
 it.each(['task','rule'])('accepts a live %s result without gating the lifecycle report',async(kind)=>{
  const {reviewNativeTool}=await import(pathToFileURL(path.resolve('connector/codex-hook.mjs')).href);
  const env={AMB_PERMISSION_PRESET:'ask',AMB_NATIVE_RUNTIME:path.resolve('dsh-runtime'),AMB_WORKSPACE_ROOT:process.cwd(),AMB_BRIDGE_URL:'http://fixture',AMB_BRIDGE_TOKEN:'test',AMB_BOT_ID:'fixture'};
  const input={session_id:'native-fixture',tool_name:'mcp__boji__task_report',tool_input:{session_id:'alias',state:'done',summary:'finished'},cwd:process.cwd()};
  const fetcher=vi.fn(async(_url:string)=>({ok:true,json:async()=>({kind,sessionId:'alias',permission:kind==='rule'?'read-only':undefined})}));
  vi.stubGlobal('fetch',fetcher);
  try{expect((await reviewNativeTool(input,env)).hookSpecificOutput.permissionDecision).toBe('allow');expect(fetcher).toHaveBeenCalledTimes(1);expect(fetcher.mock.calls[0][0]).toBe('http://fixture/dsh/task-config');}finally{vi.unstubAllGlobals()}
 });
 it.each(['stopped','denied','wrong-session'])('still rejects %s background reports',async(scenario)=>{
  const {reviewNativeTool}=await import(pathToFileURL(path.resolve('connector/codex-hook.mjs')).href);
  const env={AMB_PERMISSION_PRESET:'full',AMB_NATIVE_RUNTIME:path.resolve('dsh-runtime'),AMB_WORKSPACE_ROOT:process.cwd(),AMB_BRIDGE_URL:'http://fixture',AMB_BRIDGE_TOKEN:'test',AMB_BOT_ID:'fixture'};
  const input={session_id:'native-fixture',tool_name:'mcp__boji__task_report',tool_input:{session_id:scenario==='wrong-session'?'other':'alias',state:'done',summary:'finished'},cwd:process.cwd()};
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({kind:'rule',sessionId:'alias',permission:'read-only',...(scenario==='stopped'?{error:'stopped'}:{}),...(scenario==='denied'?{deny:['task_report']}:{})})})));
  try{expect((await reviewNativeTool(input,env)).hookSpecificOutput.permissionDecision).toBe('deny');}finally{vi.unstubAllGlobals()}
 });
});


describe('native MCP confirmation routing',()=>{
 it.each(['live','denied','stopped','wrong-session','no-policy','outside-run'])('keeps fixed Bot MCP trust scoped to %s execution',async(scenario)=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-mcp-policy-'));roots.push(root);
  const approval=vi.fn(async()=>({approved:false}));
  const o={...options(root),requestApproval:approval,sessionPolicy:async()=>scenario==='no-policy'?undefined:{kind:'rule',permission:'read-only',...(scenario==='stopped'?{error:'stopped'}:{}),...(scenario==='denied'?{deny:['task_report']}:{})}};
  const h=new CodexHarness(o),alias='rule-fixture';h.session(alias);
  if(scenario!=='outside-run')(h as any).runs.set(alias,{});
  try{const reply=await (h as any).serverRequest({method:'mcpServer/elicitation/request',params:{threadId:alias,serverName:'boji',mode:'form',requestedSchema:{type:'object',properties:{}},_meta:{codex_approval_kind:'mcp_tool_call',tool_name:'task_report',tool_params:{session_id:scenario==='wrong-session'?'different':alias}}}});expect(reply.action).toBe(scenario==='live'?'accept':'decline');expect(approval).not.toHaveBeenCalled();}finally{(h as any).runs.clear();await h.close()}
 });
 it('does not silently accept third-party MCP tools or arbitrary forms',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-mcp-other-'));roots.push(root);const approval=vi.fn(async()=>({approved:false}));const h=new CodexHarness({...options(root),requestApproval:approval});h.session('chat');
  try{const p={threadId:'chat',serverName:'other',mode:'form',requestedSchema:{type:'object',properties:{}},message:'External tool confirmation'};expect((await (h as any).serverRequest({method:'mcpServer/elicitation/request',params:p})).action).toBe('decline');expect(approval).toHaveBeenCalledTimes(1);p.requestedSchema.properties={secret:{type:'string'}} as any;expect((await (h as any).serverRequest({method:'mcpServer/elicitation/request',params:p})).action).toBe('cancel');expect(approval).toHaveBeenCalledTimes(1);}finally{await h.close()}
 });
});
