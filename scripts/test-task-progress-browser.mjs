import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import {pathToFileURL}from'node:url';
import {App}from'../dist/src/app.js';import {loadConfig}from'../dist/src/config.js';
const {chromium}=await import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE)),out='build/task-progress-20261112/browser';fs.mkdirSync(out,{recursive:true});const report={ok:false,checks:[],errors:[],writes:[]},check=(n,v=true)=>{assert(v,n);report.checks.push(n);};
let app,browser,page,activityLoads=0,revision=1,fail=false;
const data=fs.mkdtempSync(path.join(os.tmpdir(),'boji-task-progress-')),startedAt=Date.now()-60_000;
const task=()=>({id:'fixture-task',botId:'default',title:'既有评分监控任务',stage:{key:'working',group:'working',label:'进行中'},latest:revision===1?'正式提交 58254086 仍为 PENDING，原采集进程继续监控。':'已读取新的官方评分记录，正在核对结果。',updatedAt:startedAt+revision*1000,createdAt:startedAt-5000,spentUsd:0,budgetUsd:0,live:{runId:'active',since:startedAt,steps:4}});
const command="Get-Content 'official-status-58254086.json'",encoded=Buffer.from(JSON.stringify({command,session:'fixture'})).toString('base64');
const records=()=>[{id:'check',kind:'tool',title:'bash',status:'ok',at:startedAt,ms:50,summary:'powershell.exe -Command node codex-command…',input:JSON.stringify({command:`& 'node.exe' 'C:\\connector\\codex-command.mjs' '${encoded}'`}),output:'PENDING'},
 {id:'report',kind:'tool',title:'task_report',status:'ok',at:startedAt+1000,ms:50},
 {id:'monitor',kind:'job',title:'监控官方评分',status:'running',at:startedAt+2000,summary:'existing collector'},
 ...(revision>1?[{id:'new-record',kind:'tool',title:'read_file',status:'ok',at:Date.now(),summary:'latest-official-feedback.json',output:'official feedback'}]:[])];
try{
 process.env.AMB_CATALOG='off';process.env.AMB_PWSH_AUTO_INSTALL='0';app=new App(loadConfig({dataDir:data,env:{AMB_AGENT:'off',AMB_UI_PORT:'0',AMB_UI_TOKEN:'progress-fixture',AMB_DEFAULT_MODEL:'gpt-6.1-sol',AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1',AMB_MAGPIE_API_KEY:'fixture'}}),{printQrToTerminal:false});app.store.createBot({id:'default',name:'任务测试',defaultModel:'gpt-6.1-sol'});app.tasks.background=()=>({default:1});await app.start();const origin=new URL(app.web.url).origin;
 browser=await chromium.launch({headless:true,args:['--no-proxy-server','--mute-audio']});const ctx=await browser.newContext({viewport:{width:1500,height:1000}});await ctx.addInitScript(()=>{localStorage.setItem('amb-lang','zh-CN');localStorage.setItem('amb-theme','dark');});page=await ctx.newPage();page.setDefaultTimeout(12000);await page.clock.install();page.on('pageerror',e=>report.errors.push(e.message));
 await page.route('**/amb/static/built/**',r=>r.fulfill({path:path.resolve('build/web-ui/'+new URL(r.request().url()).pathname.slice('/amb/static/'.length))}));await page.route(origin+'/',r=>r.fulfill({path:path.resolve('build/web-ui/index.html'),contentType:'text/html'}));
 await page.route('**/amb/api/**',async r=>{
  const req=r.request(),u=new URL(req.url());if(!['GET','HEAD'].includes(req.method())){report.writes.push(u.pathname);return r.abort();}
  if(u.pathname==='/amb/api/tasks')return r.fulfill({json:{tasks:[task()]}});
  if(u.pathname==='/amb/api/tasks/fixture-task')return r.fulfill({json:{task:task(),runs:[{id:'old-failure',state:'ended',outcome:'failed',startedAt:startedAt-10000,endedAt:startedAt-5000,steps:1,error:'old failure'}, {id:'active',state:'running',outcome:'',startedAt,steps:records().length}]}});
  if(u.pathname==='/amb/api/tasks/fixture-task/runs/active/activity'){activityLoads++;return r.fulfill({status:fail?500:200,json:fail?{error:'fixture refresh failure'}:{steps:records()}});}
  return r.continue();
 });
 await ctx.request.get(origin+'/?token=progress-fixture');await page.goto(origin+'/#/chat/default',{waitUntil:'domcontentloaded'});await page.locator('.run-overview-latest').waitFor();
 check('Latest progress and update time appear without opening task details',await page.locator('.run-overview-latest').innerText().then(s=>s.includes('58254086')&&s.includes('PENDING')&&s.includes('更新于')));
 check('Collapsed task does not poll bulky activity records',activityLoads===0);
 await page.locator('.side-list .thread').getByText('有后台任务',{exact:true}).waitFor();check('Background-only work has a distinct sidebar label');
 await page.locator('.run-overview-trigger').click();const d=page.getByRole('dialog',{name:'既有评分监控任务',exact:true});await d.locator('.task-current-progress .process-operation').first().waitFor();
 check('Opening a task exposes the current run immediately',activityLoads===1&&await d.locator('.task-current-progress').innerText().then(s=>s.includes('后台执行记录')&&s.includes('最近操作')&&s.includes('监控官方评分')));
 check('Current operations are visible without expanding old run history',await d.locator('.task-current-progress .process-operation').count()>0&&await d.locator('.task-run .activity.open').count()===0);
 check('Connector commands show meaningful original input',await d.locator('.task-current-progress .operation-preview').allTextContents().then(a=>a.includes(command)));
 await d.locator('.task-current-progress .process-operation').first().locator('summary').click();await d.locator('.task-current-progress .act-step').first().waitFor();await d.locator('.task-current-progress .act-head').first().click();check('Original command arguments and output remain inspectable',await d.locator('.task-current-progress').innerText().then(s=>s.includes('PENDING')));
 revision=2;await page.clock.fastForward(10100);await d.getByText('latest-official-feedback.json',{exact:true}).waitFor();check('Open execution records refresh automatically',activityLoads>=2);
 fail=true;await page.clock.fastForward(10100);await d.locator('.task-current-progress .task-load-error').waitFor();check('A failed refresh keeps the last verified operations visible',await d.getByText('latest-official-feedback.json',{exact:true}).isVisible());
 fail=false;await d.locator('.task-current-progress').getByRole('button',{name:'重试',exact:true}).click();await d.locator('.task-current-progress .task-load-error').waitFor({state:'detached'});check('Activity refresh can be retried without mutating the task');
 await page.clock.runFor(300);await page.screenshot({path:out+'/task-progress-desktop.png'});await page.keyboard.press('Escape');await d.waitFor({state:'detached'});await page.clock.runFor(300);const previous=activityLoads;await page.clock.runFor(31000);report.pollingAfterClose={before:previous,after:activityLoads};check('Closing details stops activity polling',activityLoads===previous);
 await page.setViewportSize({width:390,height:844});await page.locator('.run-overview-trigger').click();await d.locator('.task-current-progress .process-operation').first().waitFor();check('Live task progress fits mobile',await d.evaluate(e=>{const r=e.getBoundingClientRect();return r.x>=0&&r.right<=innerWidth+1;}));await page.screenshot({path:out+'/task-progress-mobile.png'});
 check('No task/model mutations or browser exceptions',report.writes.length===0&&report.errors.length===0);report.ok=true;
}catch(e){report.error=String(e.stack||e);await page?.screenshot({path:out+'/failure.png'}).catch(()=>{});process.exitCode=1;}
finally{await browser?.close();await app?.stop();fs.writeFileSync(out+'/browser-report.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
