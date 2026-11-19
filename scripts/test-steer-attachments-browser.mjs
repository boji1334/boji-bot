/** Real UI, upload, SSE, runtime steering and durable file references; no inference. */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';
import {App} from '../dist/src/app.js';import {loadConfig} from '../dist/src/config.js';import {BotRuntime} from '../dist/src/core/runtime.js';import {DEFAULT_SETTINGS} from '../dist/src/agent/settings.js';
const {chromium}=await import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE));
const out=path.resolve(process.env.BOJI_STEER_REPORT_DIR||'build/steer-attachments-20261109/browser');fs.mkdirSync(out,{recursive:true});
process.env.AMB_CATALOG='off';process.env.AMB_PWSH_AUTO_INSTALL='0';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-steer-files-')),report={ok:false,checks:[],errors:[],paidModelRequests:0},check=(s,v)=>{assert(v,s);report.checks.push(s);};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfOQAAAAASUVORK5CYII=','base64'),md=Buffer.from('# GPU guide\nGPU_CONTENT_RECEIVED\n'+('fixture details\n'.repeat(1700)));
let app,browser,current,finish,runs=0,loads=0;const steers=[],turns=new Map();
try{
 app=new App(loadConfig({dataDir:root,env:{AMB_AGENT:'off',AMB_UI_PORT:'0',AMB_UI_TOKEN:'steer-files-fixture',AMB_DEFAULT_MODEL:'gpt-6.1-sol',AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1',AMB_MAGPIE_API_KEY:'fixture'}}),{printQrToTerminal:false});
 app.store.createBot({id:'default',name:'附件追加测试',defaultModel:'gpt-6.1-sol',settings:{avatar:'yellow'}});app.workspaces.active('default');
 const fake={available:true,workspaces:app.workspaces,host:()=>({state:'running',workspace:app.workspaces.directory(app.workspaces.active('default')),diagnostics:()=>({})}),approvals:{bindSink:()=>()=>{},handleReply:()=>({handled:false}),pending:()=>[]},settings:()=>DEFAULT_SETTINGS,memoryPrefix:()=>'',takeSeed:()=>'',turnsInProgress:turns,canSteer:id=>turns.has(id),steer:async(_b,_c,msg)=>{steers.push(msg);current.observer.onInterim('附件补充已进入同一任务 '+steers.length);return true;},stopTurn:()=>false,runTurn:(_b,input)=>{runs++;current=input;turns.set(input.conversationId,{since:Date.now(),lastProgress:Date.now(),activity:{steps:[]}});input.observer.onStart();input.observer.onInterim('继续原任务，不需要停止。');return new Promise(r=>finish=r).finally(()=>turns.delete(input.conversationId));}};
 app.runtime=new BotRuntime({store:app.store,agent:fake,models:{listModels:async()=>['gpt-6.1-sol'],streamChat:async()=>{throw Error('Unexpected model request');}},defaultModel:()=> 'gpt-6.1-sol',contextMessages:20,contextChars:20000});await app.start();const origin=new URL(app.web.url).origin;
 browser=await chromium.launch({headless:true,args:['--no-proxy-server','--enable-unsafe-swiftshader']});const context=await browser.newContext({viewport:{width:1500,height:1050}});await context.addInitScript(()=>{localStorage.setItem('amb-lang','zh-CN');localStorage.setItem('amb-theme','light');});
 const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>report.errors.push(e.message));
 await page.route('**/amb/static/built/**',r=>r.fulfill({path:path.resolve('build/web-ui/'+new URL(r.request().url()).pathname.slice('/amb/static/'.length))}));await page.route(origin+'/',r=>r.fulfill({path:path.resolve('build/web-ui/index.html'),contentType:'text/html'}));
 await page.request.post(origin+'/__amb/login',{form:{token:'steer-files-fixture'},maxRedirects:0});await page.goto(origin+'/#/chat/default');
 const ta=page.locator('.composer textarea');await ta.fill('开始持续任务');await page.getByRole('button',{name:'发送',exact:true}).click();await page.getByText('继续原任务，不需要停止。',{exact:true}).waitFor();
 const pick=files=>page.locator('input[type=file]').setInputFiles(files),send=()=>page.getByRole('button',{name:'补充给正在进行的回复',exact:true});
 await pick([{name:'队友GPU指南.md',mimeType:'text/markdown',buffer:md},{name:'GPU截图.png',mimeType:'image/png',buffer:png}]);await ta.fill('使用新GPU，按附件继续原任务');
 check('Busy task exposes a separate append button for files and keeps Stop available',await send().count()===1&&await page.locator('.send.stop').count()===1);
 await page.route('**/chat/uploads',r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture upload failure'})}));await send().click();await page.getByText('fixture upload failure',{exact:true}).waitFor();
 check('Failed busy upload retains the full text and both local files without steering',await ta.inputValue()==='使用新GPU，按附件继续原任务'&&await page.locator('.composer-attachment').count()===2&&steers.length===0);await page.unroute('**/chat/uploads');
 await page.route('**/chat/stream',r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture send failure'})}));await send().click();await page.getByText('fixture send failure',{exact:true}).waitFor();
 check('Failed message submission also retains files and draft after upload',await ta.inputValue()==='使用新GPU，按附件继续原任务'&&await page.locator('.composer-attachment').count()===2&&steers.length===0);await page.unroute('**/chat/stream');
 await send().click();await page.waitForFunction(()=>!document.querySelector('.composer-attachment')&&document.querySelectorAll('.msg-row.user .msg-files a').length===2);
 check('The running agent receives the actual Markdown content and image bytes',steers.length===1&&steers[0].text.includes('GPU_CONTENT_RECEIVED')&&steers[0].text.includes('fixture details')&&steers[0].images?.[0]?.data===png.toString('base64'));
 check('Steering does not start another agent turn or stop the original',runs===1&&turns.size===1&&await page.locator('.send.stop').count()===1);
 await pick({name:'补充.txt',mimeType:'text/plain',buffer:Buffer.from('FILE_ONLY_CONTENT_RECEIVED')});await ta.fill('');await send().click();await page.waitForFunction(()=>!document.querySelector('.composer-attachment')&&document.querySelectorAll('.msg-row.user .msg-files a').length===3);
 check('Attachment-only input enters the same running task',steers.length===2&&steers[1].text.includes('FILE_ONLY_CONTENT_RECEIVED')&&runs===1);
 await page.reload({waitUntil:'domcontentloaded'});await page.locator('.msg-row.user .msg-files a').nth(2).waitFor();
 check('Refresh preserves all three input attachments without duplication',await page.locator('.msg-row.user .msg-files a').count()===3&&await page.locator('.msg-row.live').count()===1);
 const href=await page.locator('.msg-row.user .file-card').filter({hasText:'队友GPU指南.md'}).getAttribute('href'),dl=await page.request.get(origin+href);
 check('Input file download returns the original full Markdown bytes',dl.status()===200&&(await dl.body()).equals(md));
 await page.screenshot({path:path.join(out,'live-files-light.png')});await page.setViewportSize({width:390,height:844});await pick({name:'mobile.md',mimeType:'text/markdown',buffer:Buffer.from('mobile draft')});
 check('Phone can append an attachment without text or horizontal overflow',await send().isVisible()&&await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.getByRole('button',{name:'移除 mobile.md',exact:true}).click();
 finish({text:'已继续原任务并读取两次附件补充。',sessionId:'fixture',files:[],usage:{tokens:1,window:10,maxTokens:1}});finish=null;
 await page.getByText('已继续原任务并读取两次附件补充。',{exact:true}).waitFor();await page.locator('.send.stop').waitFor({state:'detached'});await page.reload({waitUntil:'domcontentloaded'});await page.locator('.msg-row.user .msg-files a').nth(2).waitFor();
 const saved=app.store.listMessages('default:web:console'),last=saved.at(-1),users=saved.filter(m=>m.role==='user');
 check('Completed history keeps both file boundaries and canonical file paths',last.interruptions?.length===2&&last.interruptions.every(m=>m.messageId&&m.userFiles?.length)&&users.length===3&&users.flatMap(m=>m.files||[]).length===3&&await page.locator('.msg-row.user .msg-files a').count()===3);
 check('Both attachment inputs remain before the final response after reload',await page.locator('.chat-col>.msg-row').evaluateAll(rows=>rows.at(-1).textContent.includes('已继续原任务并读取两次附件补充。')&&rows.filter(r=>r.classList.contains('user')&&r.querySelector('.msg-files')).length===2));
 check('No duplicate executor or browser runtime error',runs===1&&steers.length===2&&report.errors.length===0);report.ok=true;
}catch(e){report.error=String(e.stack||e);process.exitCode=1;}
finally{finish?.({text:'cleanup',files:[]});await browser?.close();await app?.stop();fs.writeFileSync(path.join(out,'browser-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
