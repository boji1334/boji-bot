// Real App + browser transport faults. No model, production or external jobs.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';
import {App} from '../dist/src/app.js';import {loadConfig} from '../dist/src/config.js';import {BotRuntime} from '../dist/src/core/runtime.js';import {DEFAULT_SETTINGS} from '../dist/src/agent/settings.js';
const {chromium}=await import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE));
const out=path.resolve(process.env.BOJI_RECONNECT_REPORT_DIR||'build/stall-recovery-20261110/browser');fs.mkdirSync(out,{recursive:true});
const ui=path.resolve(process.env.BOJI_RECONNECT_UI_DIR||'build/web-ui');
const data=fs.mkdtempSync(path.join(os.tmpdir(),'boji-reconnect-'));process.env.AMB_CATALOG='off';process.env.AMB_PWSH_AUTO_INSTALL='0';
const report={ok:false,checks:[],errors:[]},check=(n,v=true)=>{assert(v,n);report.checks.push(n);};
let app,browser,page,current,finish,runs=0;const turns=new Map();
try{
 app=new App(loadConfig({dataDir:data,env:{AMB_AGENT:'off',AMB_UI_PORT:'0',AMB_UI_TOKEN:'reconnect-fixture',AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1',AMB_MAGPIE_API_KEY:'fixture',AMB_DEFAULT_MODEL:'gpt-6.1-sol'}}),{printQrToTerminal:false});
 app.store.createBot({id:'default',name:'接续测试',defaultModel:'gpt-6.1-sol',settings:{avatar:'yellow'}});app.workspaces.active('default');
 const conv=app.store.ensureConversation('default','web','console'),steps=[];
 const emit=(id,status='ok',kind='tool')=>{const s={id,kind,title:kind==='compact'?'正在压缩上下文':'bash',status,at:Date.now(),summary:id,output:status==='ok'?'fixture completed':''};steps.push(s);current.onStep(s);};
 const agent={available:true,host:()=>({state:'running',workspace:data,diagnostics:()=>({})}),approvals:{bindSink:()=>()=>{},handleReply:()=>({handled:false}),pending:()=>[]},settings:()=>({...DEFAULT_SETTINGS,memory:{...DEFAULT_SETTINGS.memory,enabled:false}}),memoryPrefix:()=>'',peekSeed:()=>'',takeSeed:()=>'',turnsInProgress:turns,canSteer:id=>turns.has(id),stopTurn:()=>false,runTurn:(_bot,input)=>{runs++;current=input;turns.set(input.conversationId,{since:Date.now(),lastProgress:Date.now(),activity:{steps}});input.observer.onStart();input.observer.onInterim('已开始检查，任务继续运行。');emit('before-disconnect');return new Promise(r=>finish=r).finally(()=>turns.delete(input.conversationId));}};
 app.runtime=new BotRuntime({store:app.store,models:{listModels:async()=>['gpt-6.1-sol'],streamChat:async()=>''},defaultModel:()=> 'gpt-6.1-sol',contextMessages:20,contextChars:20000,agent});await app.start();const origin=new URL(app.web.url).origin;
 browser=await chromium.launch({headless:true,args:['--no-proxy-server','--enable-unsafe-swiftshader','--mute-audio']});const context=await browser.newContext({viewport:{width:1440,height:1000}});
 await context.addInitScript(()=>{
  localStorage.setItem('amb-lang','zh-CN');localStorage.setItem('amb-theme','dark');
  const native=window.fetch.bind(window);window.__transport={mode:'dropPost',posts:0,gets:0};
  window.fetch=async(input,opts)=>{
   const path=new URL(typeof input==='string'?input:input.url,location.href).pathname,state=window.__transport;
   const post=path.endsWith('/chat/stream'),live=path.endsWith('/chat/live');if(post)state.posts++;if(live)state.gets++;
   const res=await native(input,opts);if(!post&&!live)return res;
   const mode=state.mode;
   if(post&&mode==='loseAck'){
    state.mode='';void res.body.cancel();return new Response('',{status:200,headers:res.headers});
   }
   if(live&&mode==='freeze'){
    state.mode='';void res.body.cancel();
    return new Response(new ReadableStream({start(c){opts.signal.addEventListener('abort',()=>c.error(new DOMException('Aborted','AbortError')),{once:true});}}),{status:200,headers:res.headers});
   }
   if((post&&mode==='dropPost')||(live&&mode==='dropLive')){
    state.mode='';const reader=res.body.getReader();let closed=false;
    return new Response(new ReadableStream({async pull(c){if(closed)return;const v=await reader.read();if(v.done){closed=true;c.close();return;}c.enqueue(v.value);if(new TextDecoder().decode(v.value).includes(post?'event: input':'event: snapshot')){closed=true;c.close();void reader.cancel();}}}),{status:200,headers:res.headers});
   }
   return res;
  };
 });
 page=await context.newPage();page.setDefaultTimeout(12000);page.on('pageerror',e=>report.errors.push(e.message));await page.clock.install();
 await page.route('**/amb/static/built/**',r=>r.fulfill({path:path.join(ui,new URL(r.request().url()).pathname.slice('/amb/static/'.length))}));await page.route(origin+'/',r=>r.fulfill({path:path.join(ui,'index.html'),contentType:'text/html'}));
 await context.request.get(origin+'/?token=reconnect-fixture');await page.goto(origin+'/#/chat/default',{waitUntil:'domcontentloaded'});await page.locator('.chat-col.ready').waitFor();
 const ta=page.locator('.composer textarea');await ta.fill('保持原任务并测试显示接续。');await ta.press('Enter');
 const reconnecting=page.locator('[data-turn-state="reconnecting"],.chat-connection');
 await reconnecting.waitFor();check('A broken POST response is shown by the composer as display reconnection, not agent failure',!(await page.locator('.chat-col').innerText()).includes('代理执行失败')&&await reconnecting.locator('.execution-sweep').count()===0);
 await page.waitForFunction(()=>window.__transport.gets>=1);await page.locator('.msg-row.live').getByText('已开始检查，任务继续运行。',{exact:true}).waitFor();
 check('An acknowledged prompt is posted once and recovered by read-only live attachment',runs===1&&await page.evaluate(()=>window.__transport.posts===1));
 check('The reconnect snapshot retains exactly one accepted input and one live reply',await page.locator('.msg-row.user').count()===1&&await page.locator('.msg-row.live').count()===1);
 await reconnecting.waitFor({state:'detached'});
 emit('compress-live','running','compact');await page.locator('[data-turn-state="operation"]').getByText(/正在整理上下文/).waitFor();check('Native compaction remains visible while the original task keeps running',runs===1);
 current.onStep({...steps.at(-1),status:'ok'});
 const before=await page.evaluate(()=>window.__transport.gets);await page.evaluate(()=>{window.__transport.mode='dropLive';window.dispatchEvent(new Event('online'));});
 await page.waitForFunction(n=>window.__transport.gets>=n+2,before);check('Network recovery reconnects immediately and unexpected EOF is retried',runs===1);
 await page.evaluate(()=>{window.__transport.mode='freeze';window.dispatchEvent(new Event('online'));});await page.waitForFunction(n=>window.__transport.gets>=n+3,before);
 emit('during-frozen-socket');await page.clock.fastForward(46_100);
 await page.getByText('during-frozen-socket',{exact:true}).waitFor();check('A half-open socket times out and recovers all missing tool records',runs===1);
 check('Snapshot recovery does not duplicate prior tool rows',await page.locator('.msg-row.live .process-operation').count()<=3);
 await reconnecting.waitFor({state:'detached'});
 await page.evaluate(()=>{window.__transport.mode='freeze';window.dispatchEvent(new Event('online'));});await page.waitForTimeout(100);
 finish({text:'最终检查已完成，原任务没有重复启动。',files:[]});await new Promise(r=>setTimeout(r,200));await page.clock.fastForward(46_100);
 await page.locator('.chat-col').getByText('最终检查已完成，原任务没有重复启动。',{exact:true}).waitFor();
 check('A turn completed while disconnected reloads its canonical saved answer',await page.locator('.msg-row.live').count()===0&&app.store.listMessages(conv.id).filter(m=>m.role==='assistant').length===1);
 check('One prompt still owns one execution after repeated connection failures',runs===1&&await page.evaluate(()=>window.__transport.posts===1));
 check('Successful recovery leaves no persistent reconnect warning or failure card',await reconnecting.count()===0&&await page.locator('.msg-row.error').count()===0);
 await page.evaluate(()=>{window.__transport.mode='loseAck';});await ta.fill('第二条输入：确认回执丢失时先核对记录。');await ta.press('Enter');
 await page.locator('.msg-row.live').waitFor();await page.waitForFunction(()=>window.__transport.gets>=1);await page.locator('.msg-row.live').getByText('已开始检查，任务继续运行。',{exact:true}).waitFor();
 check('A lost input acknowledgement reconciles server history without a resend button',runs===2&&await page.evaluate(()=>window.__transport.posts===2)&&await page.locator('.msg-row.error').count()===0&&await page.locator('.msg-row.user').count()===2);
 finish({text:'第二条输入也已正常完成。',files:[]});await page.locator('.chat-col').getByText('第二条输入也已正常完成。',{exact:true}).waitFor();
 let releaseHistory,heldHistory=0;
 await page.route('**/amb/api/bots/default/chat',async route=>{
  if(route.request().method()!=='GET'||heldHistory)return route.continue();
  heldHistory++;const old=await route.fetch();await new Promise(resolve=>releaseHistory=resolve);await route.fulfill({response:old});
 });
 await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 while(!releaseHistory)await new Promise(r=>setTimeout(r,20));
 await page.evaluate(()=>{window.dispatchEvent(new Event('online'));document.dispatchEvent(new Event('visibilitychange'));});
 await ta.fill('第三条输入：旧快照不得覆盖新结果。');await ta.press('Enter');await page.locator('.msg-row.live').waitFor();
 finish({text:'第三条输入的最新结果。',files:[]});await page.locator('.chat-col').getByText('第三条输入的最新结果。',{exact:true}).waitFor();
 releaseHistory();await page.waitForTimeout(100);
 check('A delayed older history response cannot replace a newer completed answer',await page.locator('.chat-col').getByText('第三条输入的最新结果。',{exact:true}).isVisible()&&await page.locator('.msg-row.live').count()===0&&runs===3);
 check('No browser runtime exceptions',report.errors.length===0);await page.screenshot({path:path.join(out,'recovered.png')});report.ok=true;
}catch(e){report.error=String(e.stack||e);await page?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});process.exitCode=1;}
finally{finish?.({text:'fixture cleanup',files:[]});await browser?.close();await app?.stop();fs.writeFileSync(path.join(out,'browser-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
