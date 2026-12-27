import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { nativeOperation, nativeMode, cachedNativeSession } from "../src/agent/native-controls.js";
import { CodexHarness } from "../src/agent/codex.js";
import { ControlChannel } from "../src/agent/control.js";
// @ts-ignore frontend pure module
import { commandChoices, composerAction, clearCommandDraft } from "../ui/lib/composer-commands.js";
const roots: string[]=[];
afterEach(()=>{for(const root of roots.splice(0)){if(!path.resolve(root).startsWith(path.join(os.tmpdir(),"boji-native-")))throw Error("Unexpected temp path");fs.rmSync(root,{recursive:true,force:true});}});
function fixture(){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),"boji-native-"));roots.push(home);
 const h=new CodexHarness({home,cwd:home,model:"fixture-model",env:{},scripts:"connector",runtimeDir:"dsh-runtime",control:new ControlChannel(),permission:"full",prompt:()=>"fixture",requestApproval:async()=>({approved:false})});
 const s=h.session("alias");const rpc=vi.spyOn(h,"request").mockImplementation(async(method:string)=>(method==="thread/start"||method==="thread/resume")?{thread:{id:"native-fixture"}}:method==="turn/start"||method==="review/start"?{turn:{id:"turn-fixture"}}:{});
 return {h,s,rpc,home,notify:(method:string,params:any)=>(h as any).notification(method,{threadId:"native-fixture",...params})};
}
describe("native slash command admission",()=>{
 it("has one real command catalog and searchable exact actions",()=>{const choices=commandChoices((s:string)=>s);expect(choices.length).toBeGreaterThanOrEqual(17);expect(new Set(choices.map((x:string[])=>x[0])).size).toBe(choices.length);for(const [cmd,key] of choices)expect(composerAction(cmd)).toBe(key.split('.').at(-1));expect(composerAction('/effort')).toBe('reasoning');expect(composerAction('/unknown')).toBeNull();});
 it("keeps ordinary task drafts when opening a control",()=>{expect(clearCommandDraft('finish the project')).toBe('finish the project');expect(clearCommandDraft('/path/to/file')).toBe('/path/to/file');expect(clearCommandDraft('/goal new objective')).toBe('');expect(clearCommandDraft('/g')).toBe('');});
 it.each(['please /review my code','/compact later','/reviewing','/plan'])('does not reinterpret ordinary text %s',v=>expect(nativeOperation(v)).toBeUndefined());
 it('validates native operations',()=>{expect(nativeOperation('/compact')).toEqual({action:'compact'});expect(nativeOperation('/review')).toEqual({action:'review',target:{type:'uncommittedChanges'}});expect(nativeOperation('/review branch master')?.action).toBe('review');expect(nativeOperation('/review commit deadbeef')).toEqual({action:'review',target:{type:'commit',sha:'deadbeef'}});expect(nativeOperation('/review custom focus on tests')).toEqual({action:'review',target:{type:'custom',instructions:'focus on tests'}});});
 it.each(['/review branch --option','/review branch a;rm','/review commit badsha','/review nope','/review custom '+'x'.repeat(10001)])('rejects malformed operation %s',v=>expect(()=>nativeOperation(v)).toThrow());
 it.each([null,'auto','full',{},'PLAN'])('rejects malformed mode %s',v=>expect(()=>nativeMode(v)).toThrow());
 it('reads snapshot without loading or model requests',()=>{const {h,rpc,home}=fixture();expect(h.snapshot('alias')).toMatchObject({threadId:null,loaded:false,mode:'default',tokenUsage:null});expect(cachedNativeSession(home,'absent')).toBeNull();expect(rpc).not.toHaveBeenCalled();});
 it('persists mode without a model request and applies built-in native instructions',async()=>{
  const {h,s,rpc,home,notify}=fixture();await h.setMode(s.id,'plan');expect(rpc).not.toHaveBeenCalled();expect(cachedNativeSession(home,s.id).mode).toBe('plan');
  const run=s.run('prepare a plan');await vi.waitFor(()=>expect(rpc).toHaveBeenCalledWith('turn/start',expect.objectContaining({collaborationMode:{mode:'plan',settings:{model:'fixture-model',reasoning_effort:null,developer_instructions:null}}})));
  notify('turn/started',{turn:{id:'turn-fixture'}});await expect(h.setMode(s.id,'default')).rejects.toThrow();notify('turn/completed',{turn:{id:'turn-fixture',status:'completed'}});await run;
 });
 it('updates loaded native mode before autonomous goals and keeps rejected changes local',async()=>{
  const {h,s,rpc,notify}=fixture();await h.setMode(s.id,'plan');const run=s.run('plan only');
  await vi.waitFor(()=>expect(rpc).toHaveBeenCalledWith('turn/start',expect.anything()));notify('turn/started',{turn:{id:'t1'}});notify('turn/completed',{turn:{id:'t1',status:'completed'}});await run;rpc.mockClear();
  await h.setMode(s.id,'default');expect(rpc).toHaveBeenCalledWith('thread/settings/update',{threadId:'native-fixture',collaborationMode:{mode:'default',settings:{model:'fixture-model',reasoning_effort:null,developer_instructions:null}}});
  expect(rpc.mock.calls.some(([m])=>m==='turn/start')).toBe(false);expect(h.snapshot(s.id)).toMatchObject({mode:'default',appliedMode:'default'});
  rpc.mockRejectedValueOnce(Error('native rejected mode'));await expect(h.setMode(s.id,'plan')).rejects.toThrow('native rejected mode');expect(h.snapshot(s.id)).toMatchObject({mode:'default',appliedMode:'default'});
 });
 it('resumes with a newly selected model before native review',async()=>{
  const {h,s,rpc,notify}=fixture();const run=s.run('first task');await vi.waitFor(()=>expect(rpc).toHaveBeenCalledWith('turn/start',expect.anything()));notify('turn/started',{turn:{id:'t1'}});notify('turn/completed',{turn:{id:'t1',status:'completed'}});await run;
  await (h as any).control('select',{sessionId:s.id,model:'selected-model',effort:'high'});
  const review=h.runOperation(s.id,{action:'review',target:{type:'uncommittedChanges'}});await vi.waitFor(()=>expect(rpc).toHaveBeenCalledWith('review/start',expect.anything()));
  expect(rpc).toHaveBeenCalledWith('thread/resume',expect.objectContaining({model:'selected-model',config:expect.objectContaining({model_reasoning_effort:'high','model_providers.boji.request_max_retries':2,'model_providers.boji.stream_max_retries':2,'model_providers.boji.stream_idle_timeout_ms':180_000})}),60000);
  expect(rpc.mock.calls.some(([method])=>method==='thread/inject_items')).toBe(false);
  notify('turn/started',{turn:{id:'t2'}});notify('turn/completed',{turn:{id:'t2',status:'completed'}});await review;
 });
 it('routes review through review/start and returns exitedReviewMode output',async()=>{
  const {h,s,rpc,notify}=fixture();const run=h.runOperation(s.id,{action:'review',target:{type:'uncommittedChanges'}});
  await vi.waitFor(()=>expect(rpc).toHaveBeenCalledWith('review/start',{threadId:'native-fixture',delivery:'inline',target:{type:'uncommittedChanges'}}));
  expect(rpc.mock.calls.some(([m])=>m==='turn/start')).toBe(false);notify('turn/started',{turn:{id:'turn-fixture'}});notify('item/completed',{item:{id:'i',type:'exitedReviewMode',reviewOutput:'No findings.'}});notify('turn/completed',{turn:{id:'turn-fixture',status:'completed'}});expect((await run).finalResponse).toBe('No findings.');
 });
 it('uses native compaction and waits for actual completion',async()=>{
  const {h,s,rpc,notify}=fixture();(h as any).sessions.get(s.id).native='native-fixture';
  const run=h.runOperation(s.id,{action:'compact'});await vi.waitFor(()=>expect(rpc).toHaveBeenCalledWith('thread/compact/start',{threadId:'native-fixture'}));notify('turn/started',{turn:{id:'compact-turn'}});notify('turn/completed',{turn:{id:'compact-turn',status:'completed'}});expect((await run).finalResponse).toContain('压缩已完成');
 });
 it('rejects compact without previous native context',async()=>{const {h,s,rpc}=fixture();await expect(h.runOperation(s.id,{action:'compact'})).rejects.toThrow('没有原生会话');expect(rpc).not.toHaveBeenCalled();});
 it('persists native-reported usage and only returns summary MCP fields',async()=>{
  const {h,s,rpc,notify,home}=fixture();const state=(h as any).sessions.get(s.id);state.native='native-fixture';state.loaded=true;
  const tokenUsage={last:{inputTokens:10,outputTokens:5,totalTokens:15},total:{inputTokens:20,outputTokens:10,totalTokens:30},modelContextWindow:1000};notify('thread/tokenUsage/updated',{tokenUsage});expect(h.snapshot(s.id).tokenUsage).toEqual(tokenUsage);expect(cachedNativeSession(home,s.id).tokenUsage).toEqual(tokenUsage);
  rpc.mockResolvedValueOnce({data:[{name:'fixture',authStatus:'unsupported',runtimeStatus:{type:'connected'},tools:{one:{secret:'private'}},resources:[],resourceTemplates:[],toolsError:'private'}],nextCursor:'opaque'});expect(await h.mcp(s.id)).toEqual({data:[{name:'fixture',authStatus:'unsupported',runtimeStatus:'connected',tools:1,resources:0,resourceTemplates:0,toolsError:true}],nextCursor:'opaque'});
 });
});

