import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { resolveSkillSelection } from "../src/agent/skills.js";
// @ts-expect-error Browser ES module is exercised directly by Vitest.
import { skillToken, skillChoices, removeSkillToken, skillMessage } from "../ui/lib/composer-skills.js";
import { CodexHarness } from "../src/agent/codex.js";
import { ControlChannel } from "../src/agent/control.js";
import { ActivityLog } from "../src/agent/activity.js";
const skill={name:"fixture-skill",path:"/skills/SKILL.md",enabled:true,description:"检查代码质量"};
const catalog={data:[{skills:[skill,{...skill,name:"disabled",path:"/disabled/SKILL.md",enabled:false}]}]};
const roots:string[]=[];
afterEach(()=>{ for(const r of roots.splice(0))fs.rmSync(r,{recursive:true,force:true}); });
describe("native skill selections",()=>{
 it("allows absent and empty selections",()=>{expect(resolveSkillSelection(undefined)).toEqual([]);expect(resolveSkillSelection([])).toEqual([])});
 it("uses canonical enabled catalog records",()=>expect(resolveSkillSelection([{...skill,description:"untrusted"}],catalog)).toEqual([{name:skill.name,path:skill.path}]));
 it.each([null,{},"$fixture",[{}],[{...skill,path:"/other/SKILL.md"}],[{...skill,name:"wrong"}],[{...skill,name:"disabled",path:"/disabled/SKILL.md"}],[skill,skill],Array(9).fill(skill),[{...skill,path:"bad\u0000path"}]])("rejects invalid, disabled, duplicate or forged selections: %j",(value)=>expect(()=>resolveSkillSelection(value,catalog)).toThrow());
 it("preserves Windows paths exactly",()=>{const win={...skill,path:"C:\\Users\\test\\.agents\\skills\\fixture\\SKILL.md"};expect(resolveSkillSelection([win],{data:[{skills:[win]}]})[0].path).toBe(win.path)});
 it("shows only real enabled skills and filters by description",()=>{expect(skillChoices(catalog,"检查").map((s:any)=>s.name)).toEqual([skill.name]);expect(skillChoices(catalog,"",[skill])).toEqual([]);expect(skillChoices({data:[{skills:[skill,skill]}]})).toHaveLength(1)});
 it("bounds rendered results without limiting searchable catalog",()=>{const many={data:[{skills:Array.from({length:200},(_,i)=>({...skill,name:"s"+i,path:"/"+i}))}]};expect(skillChoices(many)).toHaveLength(50);expect(skillChoices(many,"s199")[0].name).toBe("s199")});
 it.each(["$","请使用 $fixture","第一行\n$技能"]) ("recognizes cursor skill tokens: %s",(text)=>expect(skillToken(text)).not.toBeNull());
 it.each(["hello$skill","money $10 dollars","$a $b ","plain text"]) ("ignores non-active tokens: %s",(text)=>expect(skillToken(text)).toBeNull());
 it("removes only the token at the caret",()=>{const text="请 $fixture 完成任务";const cursor=text.indexOf(" 完成");const token=skillToken(text,cursor)!;expect(removeSkillToken(text,token)).toBe("请  完成任务")});
 it("keeps skill selection visible in stored message text",()=>expect(skillMessage("inspect",[skill])).toBe("$fixture-skill\n\ninspect"));
 it("maps confirmed skill submission into auditable activity",()=>{const a=new ActivityLog();a.apply("skill/submitted",{...skill,turn:1},1000);expect(a.steps[0]).toMatchObject({kind:"skill",title:"$fixture-skill",summary:skill.path,status:"ok"})});
 it("sends native skill blocks, preserves images and emits binding evidence",async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"boji-skills-"));roots.push(root);
  const h=new CodexHarness({home:root,cwd:root,model:"chosen-model",env:{AMB_BRIDGE_URL:"http://127.0.0.1:1",AMB_BOT_ID:"fixture"},scripts:path.resolve("connector"),runtimeDir:path.resolve("dsh-runtime"),control:new ControlChannel(),permission:"ask",prompt:()=>"Bot persona",requestApproval:async()=>({approved:false}),remote:{command:process.execPath,args:[path.resolve("test/fixtures/codex-app-server.mjs")],cwd:root,environment:()=>process.env}});
  await h.start();try{
   const req=vi.spyOn(h,"request"),events:any[]=[];const session=h.session();
   await session.run([{type:"text",text:"inspect"},{type:"image",mimeType:"image/png",data:"fixture"},{type:"skill",...skill}],{onNotification:(n:any)=>events.push(n)});
   const input:any=(req.mock.calls.find(([method])=>method==="turn/start")![1] as any).input;
   expect(input).toContainEqual({type:"skill",name:skill.name,path:skill.path});expect(input).toContainEqual({type:"image",url:"data:image/png;base64,fixture"});
   expect(events.some(n=>n.params?.event?.type==="skill/submitted")).toBe(true);
   req.mockClear();await expect(session.run([{type:"text",text:"do not run"},{type:"skill",name:skill.name,path:"/forged/SKILL.md"}])).rejects.toThrow("失效");
   expect(req.mock.calls.some(([method])=>method==="turn/start")).toBe(false);
  }finally{await h.close()}
 });
});
