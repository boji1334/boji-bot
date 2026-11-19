import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {spawnSync,execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {desktopRuntime} from './desktop-runtime.mjs';
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const arg=(key,fallback)=>{const i=process.argv.indexOf('--'+key);return i<0?fallback:process.argv[i+1];};
if(!process.versions.electron){
 const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'boji-agent-win-'));
 let child;
 try {
  child=spawnSync(arg('app',desktopRuntime()),[fileURLToPath(import.meta.url),...process.argv.slice(2)],{cwd:ROOT,env:{...process.env,ELECTRON_RUN_AS_NODE:'1',AMB_AGENT_SMOKE_DIR:fixture},stdio:'inherit',windowsHide:true,timeout:180000});
  if(child.error)console.error(child.error.message);
 } finally {
  if(path.dirname(path.resolve(fixture))!==path.resolve(os.tmpdir()) || !path.basename(fixture).startsWith('boji-agent-win-')) throw new Error('Unexpected fixture path');
  fs.rmSync(fixture,{recursive:true,force:true,maxRetries:3,retryDelay:100});
 }
 process.exit(child.status??1);
}
const resources=process.resourcesPath;
const packaged=fs.existsSync(path.join(resources,'app.asar','package.json'));
const appRoot=packaged?path.join(resources,'app.asar'):ROOT;
const runtime=arg('runtime',path.join(packaged?resources:path.join(ROOT,'build'),'dsh','dsh.asar'));
const node=path.join(path.dirname(runtime),'node',process.platform==='win32'?'node.exe':'node');
assert.ok(fs.existsSync(node),'Bundled agent Node is missing; run npm run bundle:dsh');
process.env.AMB_DSH_NODE=node;
const dir=process.env.AMB_AGENT_SMOKE_DIR||fs.mkdtempSync(path.join(os.tmpdir(),'boji-agent-win-'));
process.env.AMB_CATALOG='off';process.env.AMB_LANG='zh-CN';process.env.AMB_PWSH_HOME=path.join(dir,'pwsh');process.env.AMB_PWSH_AUTO_INSTALL='0';
process.env.AMB_DSH_CACHE=path.join(dir,'runtime-cache');
process.env.AMB_DSH_RUNTIME=path.resolve(runtime);
const {App}=await import(pathToFileURL(path.join(appRoot,'dist/src/app.js')).href);const {loadConfig}=await import(pathToFileURL(path.join(appRoot,'dist/src/config.js')).href);const {normalizeSettings}=await import(pathToFileURL(path.join(appRoot,'dist/src/agent/settings.js')).href);
const requests=[];const tools=[];
const server=http.createServer(async(req,res)=>{
 try {
 const json=(value)=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value));
 if(req.url.endsWith('/models'))return json({data:[{id:'mock-agent'}]});
 let raw='';for await(const c of req)raw+=c;const b=raw?JSON.parse(raw):{};
 assert.equal(req.url,'/v1/chat/completions');assert.equal(req.headers.authorization,'Bearer fixture-agent-key');
 const msgs=b.messages||[];requests.push({model:b.model,path:req.url});
 const lastUser=msgs.findLastIndex(m=>m.role==='user');const prompt=String(msgs[lastUser]?.content);
 const results=msgs.slice(lastUser+1).filter(m=>m.role==='tool');
 const read=/AUDIT_READ/.test(prompt)&&!results.length;
 const shell=/AUDIT_SHELL/.test(prompt)&&!results.length;
 const shellTool=(b.tools||[]).map(t=>t.function?.name).find(name=>['pwsh','powershell','bash'].includes(name));
 if(shell)assert.ok(shellTool,'No platform shell tool registered');
 let text='fixture agent ready';
 if(results.length) { const content=typeof results[0].content==='string'?results[0].content:JSON.stringify(results[0].content);tools.push(content);text=content.includes('fixture-file-content-20261106')?'fixture file read confirmed':'fixture file read failed: '+content; }
 const delta=shell?{role:'assistant',tool_calls:[{index:0,id:'call_audit_shell',type:'function',function:{name:shellTool,arguments:JSON.stringify({description:'Read the isolated fixture with the shell',command:process.platform==='win32'?'Get-Content -LiteralPath fixture.txt':'cat fixture.txt',timeoutMs:10000})}}]}:read?{role:'assistant',tool_calls:[{index:0,id:'call_audit_read',type:'function',function:{name:'read',arguments:JSON.stringify({file_path:'fixture.txt'})}}]}:{role:'assistant',content:text};
 if(!b.stream)return json({choices:[{message:delta,finish_reason:(read||shell)?'tool_calls':'stop'}]});
 res.writeHead(200,{'content-type':'text/event-stream'});
 const send=o=>res.write('data: '+JSON.stringify({id:'fixture-chat',object:'chat.completion.chunk',model:b.model,...o})+'\n\n');
 send({choices:[{index:0,delta}]});send({choices:[{index:0,delta:{},finish_reason:(read||shell)?'tool_calls':'stop'}]});send({choices:[],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}});res.end('data: [DONE]\n\n');
 }catch(e){res.writeHead(500,{'content-type':'application/json'}).end(JSON.stringify({error:{message:e.message}}));}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const app=new App(loadConfig({dataDir:dir,env:{AMB_MAGPIE_BASE_URL:'http://127.0.0.1:'+server.address().port+'/v1',AMB_MAGPIE_API_KEY:'fixture-agent-key',AMB_UI_PORT:'0',AMB_WEIXIN_API_BASE:'http://127.0.0.1:9',AMB_DEFAULT_MODEL:'mock-agent'}}),{noWeb:true,printQrToTerminal:false});
app.store.createBot({id:'default',name:'Windows audit fixture',defaultModel:'mock-agent'});app.store.updateBot('default',{settings:normalizeSettings({permission:'full',computerUse:{enabled:false}})});
try{
 await app.start();assert.equal(app.agent.available,true);
 const host=app.agent.host('default');const harness=await host.ensure('mock-agent');assert.equal(harness.client.child.spawnfile,node);
 fs.writeFileSync(path.join(host.workspace,'fixture.txt'),'fixture-file-content-20261106');
 const conv=app.store.ensureConversation('default','web','audit');
 const first=await host.runTurn({conversationId:conv.id,model:'mock-agent',text:'AUDIT_HELLO',signal:AbortSignal.timeout(60000)});assert.equal(first.text,'fixture agent ready');
 const second=await host.runTurn({conversationId:conv.id,model:'mock-agent',text:'AUDIT_READ fixture.txt',signal:AbortSignal.timeout(60000)});assert.equal(second.text,'fixture file read confirmed');
 assert.equal(tools.length,1);assert.equal(first.sessionId,second.sessionId);
 const shellTurn=await host.runTurn({conversationId:conv.id,model:'mock-agent',text:'AUDIT_SHELL fixture.txt',signal:AbortSignal.timeout(60000)});assert.equal(shellTurn.text,'fixture file read confirmed');assert.equal(tools.length,2);
 await host.restart();
 const third=await host.runTurn({conversationId:conv.id,model:'mock-agent',text:'AUDIT_RESUME',signal:AbortSignal.timeout(60000)});
 assert.equal(third.sessionId,first.sessionId);assert.equal(third.text,'fixture agent ready');
 const report={ok:true,checkedAt:new Date().toISOString(),packaged,agentNode:node,agentNodeVersion:execFileSync(node,['-p','process.version'],{encoding:'utf8',windowsHide:true}).trim(),platform:process.platform,electron:process.versions.electron,asarRuntime:process.env.AMB_DSH_RUNTIME.endsWith('.asar'),checks:['real Windows DSH process starts from packaged asar','scripted model chat completes over local authenticated bridge','real read tool reads a file inside the isolated workspace','real shell tool reads only the isolated fixture file','second turn keeps the same DSH conversation','conversation resumes after the agent process restarts'],modelRequests:requests,paidRequests:0,desktopUiControlled:false};
 const reportPath=arg('report',undefined);if(reportPath)fs.writeFileSync(path.resolve(reportPath),JSON.stringify(report,null,2)+'\n');console.log('AGENT_SMOKE '+JSON.stringify(report));
}finally{await app.stop();server.closeAllConnections();await new Promise(r=>server.close(r));if(!process.env.AMB_AGENT_SMOKE_DIR){try{fs.rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});}catch(error){console.warn('Fixture cleanup deferred: '+error.code);}}}
