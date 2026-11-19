import {beforeAll,afterAll,describe,it,expect,vi} from "vitest";
import fs from "node:fs";import os from "node:os";import path from "node:path";
import {App} from "../src/app.js";import {loadConfig} from "../src/config.js";
let app:App,origin:string,root:string;const skill={name:"test-skill",path:"/fixture/SKILL.md",enabled:true};
const nativeSkills=vi.fn(async()=>({data:[{skills:[skill]}]}));const received:any[]=[];let handle:any,host:any,available:any;
beforeAll(async()=>{
 root=fs.mkdtempSync(path.join(os.tmpdir(),"boji-skill-api-"));
 app=new App(loadConfig({dataDir:root,env:{AMB_UI_PORT:"0",AMB_UI_TOKEN:"skills-test",AMB_AGENT:"off",AMB_MAGPIE_BASE_URL:"http://127.0.0.1:9/v1",AMB_MAGPIE_API_KEY:"fixture",AMB_DEFAULT_MODEL:"gpt-5-fixture"}}));
 await app.start();origin=new URL(app.web!.url).origin;
 available=vi.spyOn(app.agent,"available","get").mockReturnValue(true);
 host=vi.spyOn(app.agent,"host").mockReturnValue({engine:"codex",skills:nativeSkills} as any);
 handle=vi.spyOn(app.runtime,"handle").mockImplementation(async(ev,out)=>{received.push(ev);await out.apply({type:"text",text:"fixture accepted"})});
});
afterAll(async()=>{handle?.mockRestore();host?.mockRestore();available?.mockRestore();await app?.stop();if(root)fs.rmSync(root,{recursive:true,force:true})});
async function req(p:string,body?:any){const r=await fetch(origin+"/amb/api"+p,{method:body?"POST":"GET",headers:{"x-amb-token":"skills-test",...(body?{"content-type":"application/json"}:{})},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json() as any}}
const send=(extra:any={})=>req("/bots/default/chat",{text:"inspect fixture",skills:[skill],skillWorkspace:app.workspaces.signature("default"),...extra});
describe("web skill admission",()=>{
 it("returns skills and server-observed workspace scope together",async()=>{const r=await req("/bots/default/skills");expect(r.status).toBe(200);expect(r.data.signature).toBe(app.workspaces.signature("default"));expect(r.data.workspace).toMatchObject({name:expect.any(String),deviceName:expect.any(String)})});
 it("carries canonical skill inputs and signature into the real message pipeline",async()=>{const r=await send();expect(r.status).toBe(200);expect(received.at(-1)).toMatchObject({skills:[{name:skill.name,path:skill.path}],workspaceSignature:app.workspaces.signature("default")});expect(received.at(-1).parts[0].text).toBe("$test-skill\n\ninspect fixture")});
 it("preserves plain chat without any skill fields",async()=>{expect((await req("/bots/default/chat",{text:"plain"})).status).toBe(200);expect(received.at(-1).skills).toBeUndefined()});
 it.each([null,"bad",[{}],Array(9).fill(skill)])("rejects malformed selection before invoking runtime: %j",async(skills)=>{const n=received.length;expect((await send({skills})).status).toBe(400);expect(received).toHaveLength(n)});
 it("rejects forged paths and disabled entries",async()=>{const n=received.length;expect((await send({skills:[{...skill,path:"/arbitrary/secret.txt"}]})).status).toBe(400);nativeSkills.mockResolvedValueOnce({data:[{skills:[{...skill,enabled:false}]}]});expect((await send()).status).toBe(400);expect(received).toHaveLength(n)});
 it("rejects another workspace before loading skills",async()=>{nativeSkills.mockClear();expect((await send({skillWorkspace:"other"})).status).toBe(409);expect(nativeSkills).not.toHaveBeenCalled()});
 it("rejects a switch during discovery without sending a task",async()=>{const n=received.length;nativeSkills.mockImplementationOnce(async()=>{app.store.db.prepare("UPDATE bot_workspaces SET revision=revision+1 WHERE id=?").run(app.workspaces.active("default").id);return {data:[{skills:[skill]}]}});expect([400,409]).toContain((await send()).status);expect(received).toHaveLength(n)});
 it("keeps skill inputs away from slash commands",async()=>expect((await send({text:"/reset"})).status).toBe(400));
 it("requires a native engine instead of silently dropping skills",async()=>{host.mockReturnValueOnce({engine:"dsh"});const n=received.length;expect((await send()).status).toBe(400);expect(received).toHaveLength(n)});
});
