import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { agentNodeLaunch } from "../src/agent/node-runtime.js";
let dir: string;
beforeEach(() => {dir=fs.mkdtempSync(path.join(os.tmpdir(),"amb-node-runtime-"));});
afterEach(() => {fs.rmSync(dir,{recursive:true,force:true});});
function manifest(name: string,value: unknown) {
 const p=path.join(dir,"node_modules","@deepseek-ai",name,"package.json"); fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,JSON.stringify(value));
}
it("uses pinned Node with exact built DSH entry, profile, patch and scoped environment",()=>{
 manifest("dsh",{version:"1",bin:{dsh:"lib/bin.js"}});manifest("dsh-sdk-client",{version:"1"});
 const env={AMB_BRIDGE_TOKEN:"fixture-bridge",ELECTRON_RUN_AS_NODE:"1"};
 const opts={env,dshHome:path.join(dir,"home"),processCwd:dir,patches:[path.join(dir,"patch.yaml")],initializeTimeoutMs:1000,shutdownTimeoutMs:100};
 const launch=agentNodeLaunch(dir,"/pinned/node",opts);
 expect(launch.command).toBe("/pinned/node");
 expect(launch.args).toEqual([path.join(dir,"node_modules","@deepseek-ai","dsh","lib","bin.js"),"--profile","sdk","--patch",path.join(dir,"patch.yaml")]);
 expect(launch.cwd).toBe(dir);
 expect(launch.environment()).toEqual({...env,DSH_HOME:opts.dshHome});
 launch.environment().AMB_BRIDGE_TOKEN="changed";
 expect(launch.environment().AMB_BRIDGE_TOKEN).toBe("fixture-bridge");
 expect(launch.initializeTimeoutMs).toBe(1000);
});
it("rejects mismatched DSH and SDK releases before launch",()=>{
 manifest("dsh",{version:"1",bin:"lib/bin.js"});manifest("dsh-sdk-client",{version:"2"});
 expect(()=>agentNodeLaunch(dir,"node",{})).toThrow("versions must match");
});
it("rejects packages without a built entry",()=>{
 manifest("dsh",{version:"1"});manifest("dsh-sdk-client",{version:"1"});
 expect(()=>agentNodeLaunch(dir,"node",{})).toThrow("executable is missing");
});
