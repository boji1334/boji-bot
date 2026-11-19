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
});
