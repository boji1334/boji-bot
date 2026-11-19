import { describe,it,expect,afterEach,vi } from 'vitest';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {pathToFileURL} from 'node:url';
import {CodexHarness} from '../src/agent/codex.js';import {ControlChannel} from '../src/agent/control.js';
const roots:string[]=[];afterEach(()=>{for(const r of roots.splice(0))fs.rmSync(r,{recursive:true,force:true});});
function options(root:string){return {home:root,cwd:root,model:'chosen-model',env:{AMB_BRIDGE_URL:'http://127.0.0.1:1',AMB_BOT_ID:'fixture'},scripts:path.resolve('connector'),runtimeDir:path.resolve('dsh-runtime'),control:new ControlChannel(),permission:'ask',prompt:()=> 'Bot persona',requestApproval:async()=>({approved:false}),remote:{command:process.execPath,args:[path.resolve('test/fixtures/codex-app-server.mjs')],cwd:root,environment:()=>process.env}};}
describe('native Codex app-server adapter',()=>{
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
