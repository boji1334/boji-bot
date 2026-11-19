// Isolated conversation fixture: no real bots, model requests or live task writes.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';
import {App} from '../dist/src/app.js';import {loadConfig} from '../dist/src/config.js';import {compactChat,compactLive} from '../deploy/chat-fast-transport.mjs';
const {chromium}=await import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE));
const out=process.env.BOJI_STARTUP_REPORT_DIR||'build/startup-speed-20261117/startup-browser';fs.mkdirSync(out,{recursive:true});
const report={ok:false,checks:[],errors:[],writes:[],details:0,historyReads:0,bootstrapReads:0},check=(name,value=true)=>{assert(value,name);report.checks.push(name);};
let app,browser,page,hold=false;const waiting=[];
const live={id:'fixture-original-turn',startedAt:Date.now(),userText:'latest request from 14:40',text:'latest live progress',interim:['phase one verified'],steps:Array.from({length:100},(_,id)=>({id:'call'+id,kind:'tool',title:'bash',summary:'inspection '+id,status:'ok',at:Date.now()-5000+id,input:'echo original-command-'+id,output:'FULL ORIGINAL RESULT '+id+' '+('detail '.repeat(2000)),updatedAt:Date.now()-3000+id,ms:20})),interruptions:[],files:[],prompts:[],stopping:false};
try{
 process.env.AMB_CATALOG='off';process.env.AMB_PWSH_AUTO_INSTALL='0';
 app=new App(loadConfig({dataDir:fs.mkdtempSync(path.join(os.tmpdir(),'boji-startup-')),env:{AMB_AGENT:'off',AMB_UI_PORT:'0',AMB_UI_TOKEN:'startup-fixture',AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1',AMB_MAGPIE_API_KEY:'fixture',AMB_DEFAULT_MODEL:'gpt-6.1-sol'}}),{printQrToTerminal:false});
 for(const id of ['default','second']){app.store.createBot({id,name:id==='default'?'活跃会话':'静态会话',defaultModel:'gpt-6.1-sol'});const conv=app.store.ensureConversation(id,'web','console');for(let i=0;i<80;i++){app.store.addMessage(conv.id,'user','historical input '+i);app.store.addMessage(conv.id,'assistant',id==='default'?'old saved answer '+i:'static answer '+i);}}
 await app.start();const origin=new URL(app.web.url).origin;browser=await chromium.launch({headless:true,args:['--no-proxy-server','--mute-audio']});const context=await browser.newContext({viewport:{width:1440,height:1000}});await context.addInitScript(()=>{localStorage.setItem('amb-lang','zh-CN');localStorage.setItem('amb-theme','dark');});page=await context.newPage();page.setDefaultTimeout(12000);page.on('pageerror',error=>report.errors.push(error.message));
 const current=async bot=>{const res=await context.request.get(origin+'/amb/api/bots/'+bot+'/chat');const data=await res.json();return compactChat({...data,live:bot==='default'?[live]:[]});};
 await page.route('**/amb/static/built/**',route=>route.fulfill({path:path.resolve('build/web-ui/'+new URL(route.request().url()).pathname.slice('/amb/static/'.length))}));
 await page.route(origin+'/',route=>route.fulfill({path:path.resolve('build/web-ui/index.html'),contentType:'text/html'}));
 await page.route('**/amb/api/**',async route=>{
  const req=route.request(),url=new URL(req.url());if(!['GET','HEAD'].includes(req.method())){report.writes.push(url.pathname);return route.abort();}
  const json=data=>route.fulfill({json:data});
  if(url.pathname==='/amb/api/bootstrap'){
   report.bootstrapReads++;const data={};for(const key of ['/modelflare','/status','/settings','/bots'])data[key]=await context.request.get(origin+'/amb/api'+key).then(res=>res.json());
   const bot=url.searchParams.get('bot');if(bot)data['/bots/'+bot+'/chat?tail=40&compact=1']=await current(bot);return json({version:1,data});
  }
  if(url.pathname==='/amb/api/bots/default/chat/activity'){
   report.details++;const ids=new Set((url.searchParams.get('ids')||'').split(','));return json({steps:live.steps.filter(step=>ids.has(step.id))});
  }
  if(url.pathname.endsWith('/chat/live'))return route.fulfill({contentType:'text/event-stream',body:'event: snapshot\ndata: '+JSON.stringify(compactLive(live))+'\n\n: heartbeat\n\n'});
  const match=/\/bots\/([^/]+)\/chat$/.exec(url.pathname);
  if(match){report.historyReads++;if(hold&&match[1]==='default')await new Promise(resolve=>waiting.push(resolve));try{return await json(await current(match[1]));}catch{return;}}
  return route.continue();
 });
 await context.request.get(origin+'/?token=startup-fixture');await page.goto(origin+'/#/chat/default',{waitUntil:'domcontentloaded'});await page.locator('.chat-col').getByText('latest live progress',{exact:true}).waitFor();
 check('Startup paints the current live turn from the early authenticated read',report.bootstrapReads===1&&report.historyReads===0);check('Only the recent history tail is rendered',await page.locator('.msg-row').count()<50);check('Complete tool output is absent until the user expands it',report.details===0&&await page.locator('.act-body').count()===0);
 await page.locator('.process-operation summary').last().click();await page.waitForFunction(()=>document.querySelectorAll('.act-head[aria-expanded]').length>0);await page.locator('.act-head[aria-expanded]').last().click();await page.locator('.act-body').last().getByText(/FULL ORIGINAL RESULT 99/).waitFor();check('Expanding a live execution loads its original complete command and output',report.details===1);await page.locator('.process-operation summary').last().click();
 const side=name=>page.locator('.side-list .thread').filter({hasText:name});await side('静态会话').click();await page.locator('.chat-col').getByText('static answer 79',{exact:true}).waitFor();hold=true;await side('活跃会话').click();await page.waitForTimeout(350);
 check('Returning to active work shows sync instead of replaying old saved-only history',waiting.length>0&&await page.locator('.chat-col').getByText('old saved answer 79',{exact:true}).count()===0);hold=false;for(const done of waiting.splice(0))done();await page.locator('.chat-col').getByText('latest live progress',{exact:true}).waitFor();
 live.text='newer live progress after reconnect';await page.locator('.chat-col').getByText(live.text,{exact:true}).waitFor();check('The display reconnects to the same original turn and receives newer progress');
 await page.setViewportSize({width:390,height:844});await page.reload({waitUntil:'domcontentloaded'});await page.locator('.chat-col').getByText(live.text,{exact:true}).waitFor();check('Mobile reload also begins at the current live turn',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:out+'/mobile-current.png'});
 await page.setViewportSize({width:1440,height:1000});await page.evaluate(()=>location.hash='#/settings/about');await page.locator('[data-screen="settings"]').first().waitFor();check('Deferred settings still open after conversation startup');
 check('No model, message, goal or task writes',report.writes.length===0);check('No runtime errors',report.errors.length===0);report.ok=true;
}catch(error){report.error=String(error.stack||error);await page?.screenshot({path:out+'/failure.png'}).catch(()=>{});process.exitCode=1;}
finally{hold=false;for(const done of waiting.splice(0))done();await browser?.close();await app?.stop();fs.writeFileSync(out+'/browser-report.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
