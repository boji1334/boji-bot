import {beforeAll,afterAll,describe,it,expect,vi} from "vitest";
import fs from "node:fs";import os from "node:os";import path from "node:path";
import {App} from "../src/app.js";import {loadConfig} from "../src/config.js";
let app:App,origin:string,root:string,hostSpy:any;
const nativeControl=vi.fn(async()=>({mode:"plan"}));
const goal=vi.fn(async()=>({goal:null,synced:false}));
const host:any={engine:"codex",nativeStatus:vi.fn(()=>({supported:true,engine:"codex",threadId:"native-test",mode:"default"})),nativeControl,goal,status:()=>({activeTurns:0})};
beforeAll(async()=>{
 root=fs.mkdtempSync(path.join(os.tmpdir(),"boji-native-api-"));
 app=new App(loadConfig({dataDir:root,env:{AMB_UI_PORT:"0",AMB_UI_TOKEN:"native-test",AMB_AGENT:"off",AMB_MAGPIE_BASE_URL:"http://127.0.0.1:9/v1",AMB_MAGPIE_API_KEY:"fixture",AMB_DEFAULT_MODEL:"gpt-5-fixture"}}));await app.start();origin=new URL(app.web!.url).origin;
 hostSpy=vi.spyOn(app.agent,"host").mockReturnValue(host);
});
afterAll(async()=>{hostSpy?.mockRestore();await app?.stop();if(root&&path.resolve(root).startsWith(path.join(os.tmpdir(),"boji-native-api-")))fs.rmSync(root,{recursive:true,force:true});});
async function req(p:string,body?:any,method?:string){const r=await fetch(origin+"/amb/api/bots/default/"+p,{method:method||(body?"POST":"GET"),headers:{"x-amb-token":"native-test",...(body?{"content-type":"application/json"}:{})},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json() as any};}
const sig=()=>app.workspaces.signature("default");
describe("native API admission",()=>{
 it("returns a read-only snapshot with execution workspace",async()=>{const n=nativeControl.mock.calls.length;const r=await req("native");expect(r.status).toBe(200);expect(r.data).toMatchObject({signature:sig(),supported:true,threadId:"native-test",workspace:{root:expect.any(String)},selectedModel:"gpt-5-fixture"});expect(nativeControl.mock.calls.length).toBe(n);});
 it.each([{action:"mode",mode:"plan"},{action:"mcp"}])("requires exact workspace signature %j",async v=>{const n=nativeControl.mock.calls.length;expect((await req("native",{...v,signature:"wrong"})).status).toBe(409);expect(nativeControl.mock.calls.length).toBe(n);});
 it.each([{action:"execute",command:"bad"},{action:"mode",mode:"full"},{action:"mcp",cursor:9}])("rejects unsupported control %j",async v=>{const n=nativeControl.mock.calls.length;expect((await req("native",{...v,signature:sig()})).status).toBe(400);expect(nativeControl.mock.calls.length).toBe(n);});
 it("passes mode via the fixed host method",async()=>{const r=await req("native",{action:"mode",mode:"plan",signature:sig()});expect(r.status).toBe(200);expect(nativeControl).toHaveBeenLastCalledWith(expect.any(String),"gpt-5-fixture","mode","plan");});
 it("blocks mode changes during a native turn",async()=>{const status=host.status;host.status=()=>({activeTurns:1});try{expect((await req("native",{action:"mode",mode:"plan",signature:sig()})).status).toBe(409);}finally{host.status=status;}});
 it("passes opaque MCP pagination without accepting arbitrary RPC",async()=>{expect((await req("native",{action:"mcp",cursor:"opaque",signature:sig()})).status).toBe(200);expect(nativeControl).toHaveBeenLastCalledWith(expect.any(String),"gpt-5-fixture","mcp","opaque");});
 it("rejects non-native engines explicitly",async()=>{host.engine="dsh";try{expect((await req("native",{action:"mode",mode:"plan",signature:sig()})).status).toBe(409);expect((await req("goal",{action:"set",objective:"x",signature:sig()},"PUT")).status).toBe(409);}finally{host.engine="codex";}});
 it("keeps GET goal read-only and validates explicit mutations",async()=>{expect((await req("goal")).status).toBe(200);expect(goal).toHaveBeenLastCalledWith(expect.any(String),"gpt-5-fixture");const n=goal.mock.calls.length;expect((await req("goal",{action:"set",objective:"x",signature:"wrong"},"PUT")).status).toBe(409);expect((await req("goal",{action:"set",objective:"x",tokenBudget:-1,signature:sig()},"PUT")).status).toBe(400);expect(goal.mock.calls.length).toBe(n);expect((await req("goal",{action:"set",objective:"x",signature:sig()},"PUT")).status).toBe(200);expect(goal).toHaveBeenLastCalledWith(expect.any(String),"gpt-5-fixture",{action:"set",objective:"x"});});

 it("shows and saves the automatic /new notice on the web chat that receives the handoff", async () => {
   const conv = app.store.ensureConversation("default", "web", "console").id;
   const manager = app.agent as any;
   const complete = vi.spyOn(manager.o, "complete").mockResolvedValue('{"action":"switch","handoff":"已交付第一阶段的数据表。"}');
   const available = vi.spyOn(app.agent, "available", "get").mockReturnValue(true);
   const previous = host.nativeStatus;
   host.state = "running";
   host.nativeStatus = () => ({
     threadId: "thread-original", sessionId: "session-original", mode: "default", running: false,
     tokenUsage: { modelContextWindow: 475_000, last: { totalTokens: 304_000 } },
   });
   manager.hosts.set("default", host);
   app.store.setAgentSession(conv, "default", "session-original");
   const run = vi.spyOn(app.agent, "runTurn").mockImplementation(async (_id, input) => {
     if (!app.store.getAgentSession(conv)) app.store.setAgentSession(conv, "default", "session-fresh");
     input.observer?.onStart?.();
     return { sessionId: app.store.getAgentSession(conv)!, text: "已交付。", files: [], usage: { tokens: 304_000, window: 475_000, maxTokens: 32_000 } };
   });
   try {
     expect((await req("chat", { text: "交付统计表" })).status).toBe(200);
     await vi.waitFor(() => expect(manager.codexSegments.get(conv)?.handoff).toContain("第一阶段"));
     const next = await fetch(origin+"/amb/api/bots/default/chat/stream", {
       method: "POST", headers: { "x-amb-token": "native-test", "content-type": "application/json", "x-amb-lang": "zh-CN" },
       body: JSON.stringify({ text: "整理会议纪要" }),
     });
     expect(next.status).toBe(200);
     const wire = await next.text();
     expect(wire).toContain('event: interim\ndata: {"text":"已自动开启新上下文（/new）');
     expect(run.mock.calls[1][1].text).toContain("已交付第一阶段的数据表。");
     const history = await req("chat");
     expect(history.data.messages.at(-1).interim).toEqual([expect.stringContaining("已自动开启新上下文（/new）")]);
     expect(app.store.listSegments(conv)).toMatchObject([{ reason: "automatic", sessionId: "session-original" }]);
     expect(app.store.getAgentSession(conv)).toBe("session-fresh");
     expect(app.agent.peekSeed(conv)).toBe("");
   } finally {
     manager.hosts.delete("default");
     host.nativeStatus = previous;
     delete host.state;
     run.mockRestore();
     complete.mockRestore();
     available.mockRestore();
   }
 });
});
