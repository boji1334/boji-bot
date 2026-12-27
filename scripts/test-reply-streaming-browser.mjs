/** Real local App + compact proxy + Chromium. No production, models or native jobs. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {App} from '../dist/src/app.js';
import {loadConfig} from '../dist/src/config.js';
import {BotRuntime} from '../dist/src/core/runtime.js';
import {DEFAULT_SETTINGS} from '../dist/src/agent/settings.js';
import {ActivityLog} from '../dist/src/agent/activity.js';
import {CodexTextStream} from '../dist/src/agent/reply-stream.js';
import {FastChatTransport} from '../deploy/chat-fast-transport.mjs';
const {chromium}=await import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE));
const out=path.resolve(process.env.BOJI_CHAT_REPORT_DIR||'build/reply-streaming-20261117/browser');
fs.mkdirSync(out,{recursive:true});
const data=fs.mkdtempSync(path.join(os.tmpdir(),'boji-reply-streaming-'));
process.env.AMB_CATALOG='off';process.env.AMB_PWSH_AUTO_INSTALL='0';
const report={ok:false,checks:[],errors:[],modelRequests:[],runCount:0};
const check=(name,value=true)=>{assert(value,name);report.checks.push(name);};
const statusAligned = el => {
  const status = el.getBoundingClientRect(), composer = document.querySelector('.composer').getBoundingClientRect();
  return Math.abs(status.left - composer.left) < 1 && Math.abs(status.width - composer.width) < 1;
};
const final='检查已经完成。\n\n| 种子 | mAP | AP50 |\n| --- | ---: | ---: |\n| 3450 | 46.20% | 80.10% |\n\n数据与原始记录均已核对。';
const turns=new Map(),activeRuns=new Map(),receipts=[];
let app,browser,page,entry,current,resolveRun,rejectRun,activity,stream;
const until=async fn=>{for(let i=0;i<150;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}throw Error('Fixture state did not become ready');};
try{
 app=new App(loadConfig({dataDir:data,env:{AMB_AGENT:'off',AMB_UI_PORT:'0',AMB_UI_TOKEN:'stream-fixture',AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1',AMB_MAGPIE_API_KEY:'fixture',AMB_DEFAULT_MODEL:'gpt-6.1-sol'}}),{printQrToTerminal:false});
 app.store.createBot({id:'default',name:'流式体验测试',defaultModel:'gpt-6.1-sol',settings:{avatar:'yellow'}});
 app.workspaces.active('default');const conv=app.store.ensureConversation('default','web','console');
 app.store.createBot({id:'group-other',name:'青色成员',defaultModel:'gpt-6.1-sol'});
 const group=app.store.createGroup('双成员流式验收',['default','group-other']);
 const groupRoute=origin=>origin+'/#/group/'+group.id;
 const fake={available:true,host:()=>({state:'running',workspace:data,diagnostics:()=>({})}),approvals:{bindSink:()=>()=>{},handleReply:()=>({handled:false}),pending:()=>[]},settings:()=>({...DEFAULT_SETTINGS,memory:{...DEFAULT_SETTINGS.memory,enabled:false}}),memoryPrefix:()=>'',peekSeed:()=>'',takeSeed:()=>'',turnsInProgress:turns,canSteer:id=>turns.has(id),steer:async()=>true,stopTurn:()=>false,
  runTurn:(_bot,input)=>{
   current=input;report.runCount++;input.observer.onStart();activity=new ActivityLog(input.onStep,'fixture',{chat:true});
   turns.set(input.conversationId,{since:Date.now(),lastProgress:Date.now(),activity});
   const textStream=stream=new CodexTextStream((_id,update)=>input.observer.onMessage(update));
   return new Promise((resolve,reject)=>{
    resolveRun=resolve;rejectRun=reject;activeRuns.set(input.conversationId,{resolve,input});
   }).finally(()=>{textStream.close();turns.delete(input.conversationId);activeRuns.delete(input.conversationId);});
  }};
 app.runtime=new BotRuntime({store:app.store,models:{listModels:async()=>['gpt-6.1-sol'],streamChat:async()=>{throw Error('Unexpected model request');}},defaultModel:()=> 'gpt-6.1-sol',contextMessages:20,contextChars:20000,agent:fake});
 await app.start();const core=new URL(app.web.url),headers=req=>({...req.headers,host:core.host,...(req.headers.origin?{origin:core.origin}:{})}),transport=new FastChatTransport({port:Number(core.port),headers});
 entry=http.createServer(async(req,res)=>{
  if(await transport.handle(req,res))return;
  const up=http.request({hostname:'127.0.0.1',port:core.port,path:req.url,method:req.method,headers:headers(req)},response=>{
   if(!transport.proxy(req,response,res,{...response.headers})){res.writeHead(response.statusCode||502,response.headers);response.pipe(res);}
  });
  up.on('error',()=>{if(!res.headersSent)res.writeHead(502).end();else res.destroy();});
  res.on('close',()=>up.destroy());req.pipe(up);
 });
 await new Promise(r=>entry.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+entry.address().port;
 browser=await chromium.launch({headless:true,executablePath:process.env.BOJI_TEST_CHROME,args:['--no-proxy-server']});
 const context=await browser.newContext({viewport:{width:1440,height:1000}});
 async function configure(ctx){
  await ctx.addInitScript(()=>{localStorage.setItem('amb-lang','zh-CN');localStorage.setItem('amb-theme','dark');});
  await ctx.route('**/amb/static/built/**',r=>r.fulfill({path:path.resolve((process.env.BOJI_CHAT_UI_DIR||'build/web-ui')+'/'+new URL(r.request().url()).pathname.slice('/amb/static/'.length))}));
  await ctx.route(origin+'/',r=>r.fulfill({path:path.resolve((process.env.BOJI_CHAT_UI_DIR||'build/web-ui')+'/index.html'),contentType:'text/html'}));
  await ctx.route('**/amb/api/bots/default/chat/replies?*',r=>r.fulfill({contentType:'application/json',body:JSON.stringify({turn:new URL(r.request().url()).searchParams.get('turn'),replies:receipts})}));
  await ctx.route('**/amb/api/tasks?*',r=>r.fulfill({json:{tasks:[{
    id:'past-task', title:'旧训练任务', originMessageId:410, createdAt:Date.now()-86400000,
    stage:{key:'stopped',group:'ended',label:'已停止'},
  }]}}));
  await ctx.request.get(origin+'/?token=stream-fixture');
 }
 await configure(context);page=await context.newPage();page.setDefaultTimeout(12000);
 page.on('pageerror',e=>report.errors.push(e.message));page.on('request',r=>{if(/\/(completions|generate)(?:[/?]|$)/.test(r.url()))report.modelRequests.push(r.url());});
 await page.goto(origin+'/#/chat/default',{waitUntil:'domcontentloaded'});
 await page.locator('.composer textarea').fill('请开始本地流式体验测试。');await page.locator('.composer textarea').press('Enter');await until(()=>current);
 const status=state=>page.locator(`.chat-turn-status${state?`[data-turn-state="${state}"]`:''}`);
 activity.apply('step/start',{turn:1,step:0});
 await status('waitingFirst').getByText(/思考中/).waitFor();
 check('The current model step animates its thinking status above the composer',await status().locator('.execution-sweep').count()===1);
 const liveSweep=status().locator('.execution-sweep');
 const timeLabel=await status().locator('.chat-turn-timing').innerText();
 check('Only the bold primary status gets the sweep',await liveSweep.evaluate(el=>el.textContent==='思考中'&&
   getComputedStyle(el).fontWeight==='600'&&parseFloat(getComputedStyle(el).fontSize)>=13));
 await liveSweep.evaluate(el=>{
   window.statusSweepAnimation=el.getAnimations().find(a=>a.animationName==='execution-sweep');
   const row=document.createElement('div');
   row.className='work-line';
   row.id='sweep-fixture';
   row.style.cssText='position:fixed;left:12px;bottom:12px;display:inline-flex;z-index:9999;background:#131313';
   row.append(el.cloneNode(true));
   document.body.append(row);
 });
 const sweepFixture=page.locator('#sweep-fixture .execution-sweep');
 const frame=async fraction=>{
   await sweepFixture.evaluate(async(el,fraction)=>{
     const animation=el.getAnimations().find(a=>a.animationName==='execution-sweep');
     animation.pause();
     await animation.ready;
     animation.currentTime=animation.effect.getTiming().duration*fraction;
   },fraction);
   return {pixels:await sweepFixture.screenshot(),position:await sweepFixture.evaluate(el=>parseFloat(getComputedStyle(el).backgroundPositionX))};
 };
 const before=await frame(.001), left=await frame(.28), right=await frame(.58), after=await frame(.999);
 await sweepFixture.evaluate(el=>{
   el.style.backgroundImage='linear-gradient(90deg, var(--muted) 39%, var(--fg) 50%, var(--muted) 61%)';
 });
 const previous=await frame(.28);
 const frames=[before,left,right,after,previous];
 report.sweep=await page.evaluate(async frames=>{
   const images=await Promise.all(frames.map(async data=>{
     const image=new Image();
     image.src='data:image/png;base64,'+data;
     await image.decode();
     const canvas=document.createElement('canvas');
     canvas.width=image.width;canvas.height=image.height;
     const context=canvas.getContext('2d');
     context.drawImage(image,0,0);
     return context.getImageData(0,0,canvas.width,canvas.height).data;
   }));
   const delta=(a,b)=>images[a].reduce((sum,value,index)=>sum+Math.abs(value-images[b][index]),0);
   return {reset:delta(0,3),entry:delta(0,1),exit:delta(2,3),between:delta(1,2),previousEntry:delta(0,4)};
 },frames.map(f=>f.pixels.toString('base64')));
 check('The sweep restarts at the same unlit text frame',report.sweep.reset<Math.min(report.sweep.entry,report.sweep.exit)*.05);
 check('The visible highlight moves from left to right between those frames',left.position>right.position&&report.sweep.between>0);
 check('The highlight is visibly stronger on the same dark-theme text',report.sweep.entry>report.sweep.previousEntry*1.25);
 await page.locator('#sweep-fixture').evaluate(el=>el.remove());
 await page.waitForFunction(label=>document.querySelector('.chat-turn-timing').textContent!==label,timeLabel);
 check('The changing elapsed-time label keeps the same CSS animation',await liveSweep.evaluate(el=>el.getAnimations().includes(window.statusSweepAnimation)));
 check('An old stopped task whose originating message is off-page stays out of the live turn',await page.locator('.msg-row.live .task-chip').count()===0);
 stream.start('root','native-one','commentary','commentary');const began=Date.now();
 stream.delta('root','native-one','commentary','我先检查');
 await page.locator('[data-assistant-message="commentary"]').getByText('我先检查',{exact:true}).waitFor();report.firstTextMs=Date.now()-began;
 check('Assistant commentary is visible before item or turn completion');
 const opening=page.locator('[data-assistant-message="commentary"] .md p');
 await opening.evaluate(el=>{window.opening=el;window.openingText=el.firstChild;});
 check('The first single-chat text has no fade delay',await opening.locator('.reply-text-reveal').count()===0);
 stream.delta('root','native-one','commentary',' GPU 和训练记录。');await page.locator('[data-assistant-message="commentary"]').getByText('我先检查 GPU 和训练记录。',{exact:true}).waitFor();
 check('Successive native deltas extend the same message');
 check('Only the single-chat suffix fades, with the original text node intact',await opening.evaluate(el=>{
   const suffix=el.querySelector('.reply-text-reveal');
   return el===window.opening&&el.firstChild===window.openingText&&suffix?.textContent===' GPU 和训练记录。'
     &&getComputedStyle(suffix).animationName==='reply-text-reveal';
 }));
 stream.complete('root','native-one','commentary','我先检查 GPU 和训练记录。','commentary');current.observer.onInterim('我先检查 GPU 和训练记录。');
 activity.apply('assistant/message',{turn:1,step:0,message:{content:[{type:'text',text:'我先检查 GPU 和训练记录。'}]}});
 await page.locator('[data-assistant-message="commentary"]').waitFor({state:'detached'});
 check('Completed commentary appears exactly once as canonical interim text',await page.getByText('我先检查 GPU 和训练记录。',{exact:true}).count()===1);
 check('Completing commentary keeps the same paragraph and ends its reveal',await page.locator('.live-reply-timeline .process-note p').evaluate(el=>
   el===window.opening&&!el.closest('.md-streaming')&&el.firstChild===window.openingText));
 for(let i=0;i<180;i++){activity.apply('tool/call',{callId:'old-'+i,name:'bash',arguments:JSON.stringify({command:'timeline-command '+i})});activity.apply('tool/result',{exitCode:0,message:{toolCallId:'old-'+i,content:[{type:'text',text:'old detailed output '.repeat(150)}]}});}
 const timeline=page.locator('.live-reply-timeline'),commandRows=timeline.locator('.process-operation.command');
 const batches=timeline.locator('.command-run');
 await batches.first().locator(':scope > summary').getByText('timeline-command 179',{exact:true}).waitFor();
 check('180 commands initially occupy one collapsed summary',await batches.count()===1 && await commandRows.count()===0);
 await batches.first().locator(':scope > summary').click();
 const openCommand = async id => {
   const row=timeline.locator('.process-operation[data-command-id="'+id+'"]');
   await row.waitFor();
   if(!await row.evaluate(el=>el.open)) await row.locator(':scope > summary').click();
 };
 await commandRows.last().getByText('timeline-command 179',{exact:true}).waitFor();
 check('A large batch initially mounts only the latest forty commands', await commandRows.count() === 40);
 const olderCommands = batches.first().locator('.command-run-records > .process-more');
 for (let loaded = 40; loaded < 180; loaded += 40) await olderCommands.click();
 check('Paging stops at the first command', await olderCommands.count() === 0);
 check('Live records show every command in order', await commandRows.locator('.operation-preview').allTextContents().then(text=>text.every((command,i)=>command==='timeline-command '+i)&&text.length===180));
 const firstCommand=commandRows.first();
 check('Earlier command output is initially collapsed',await firstCommand.locator('.operation-detail').count()===0);
 const commandResponse=page.waitForResponse(r=>r.url().includes('/chat/activity?')&&new URL(r.url()).searchParams.get('ids')==='old-0');
 await firstCommand.locator('summary').click();
 const loadedCommand=await commandResponse;
 if(!loadedCommand.ok())throw Error(`Command detail HTTP ${loadedCommand.status()}: ${await loadedCommand.text()}`);
 check('Earlier command detail is loaded on demand',loadedCommand.ok());
 await firstCommand.locator('.operation-detail pre').filter({hasText:'old detailed output'}).waitFor();
 check('Opening an earlier command shows its command and output together',await firstCommand.locator('.operation-detail pre').first().textContent()==='timeline-command 0');
 await firstCommand.locator('summary').click();
 await page.locator('.chat-scroll').evaluate(el=>{el.scrollTop=el.scrollHeight;});
 activity.apply('tool/call',{callId:'training',name:'bash',arguments:JSON.stringify({command:'fixture-training --epochs 200'})});
 await openCommand('training');
 await page.locator('[data-command-output="training"]').getByText('命令正在运行，等待新的输出。',{exact:true}).waitFor();
 check('An active command without stdout explicitly says it is waiting for output');
 const outputStart=Date.now();activity.apply('tool/output',{itemId:'training',delta:'epoch 1/200 · GPU 0 · loss 0.45\n'});
 await page.locator('[data-command-output="training"] pre').getByText('epoch 1/200 · GPU 0 · loss 0.45',{exact:true}).waitFor();report.firstOutputMs=Date.now()-outputStart;
 check('Real command stdout appears only in the expanded record',await page.locator('.process-operation[open]').count()===1);
 await status('operation').waitFor();
 check('A new active step does not restart the status sweep',await status('operation').locator('.execution-sweep').evaluate(el=>el.getAnimations().includes(window.statusSweepAnimation)));
 check('The footer shows command status while stdout stays in the transcript', (await status('operation').innerText()).includes('bash') && !((await status('operation').innerText()).includes('epoch 1/200')));
 check('The active commands and latest output share one list in the main scroller',await timeline.evaluate(el=>{
   const list=el.querySelector('.process-record-list'),last=list.lastElementChild;
   return Boolean(el.closest('.chat-scroll')) && !el.closest('.composer-dock')
     && last.classList.contains('command-run') && last.querySelector('.process-operation[open] [data-command-output="training"]')
     && el.querySelectorAll('.command-output').length===1;
 })&&await page.locator('.composer-dock .process-operation').count()===0);
 check('Active status is directly above the composer with no duplicate status in the message',await status().evaluate(el=>el.getBoundingClientRect().bottom<=document.querySelector('.composer').getBoundingClientRect().top)&&await page.locator('.msg-row.live .work-line').count()===0);
 check('Bottom status shares the composer column on desktop', await status().evaluate(statusAligned));
 activity.apply('tool/output',{itemId:'training',delta:'epoch 2/200 · GPU 0 · loss 0.43\n'});
 await page.locator('[data-command-output="training"] pre').filter({hasText:'epoch 2/200'}).waitFor();
 check('Trailing command output arrives even when the producer becomes silent');
 const longLine='x'.repeat(4000)+'\n最新一行 epoch 3/200\n';activity.apply('tool/output',{itemId:'training',delta:longLine});
 await page.locator('[data-command-output="training"] pre').filter({hasText:'最新一行 epoch 3/200'}).waitFor();
 const recent=await page.locator('[data-command-output="training"] pre').innerText();
 check('Large command bursts retain the recent tail with a strict character bound',recent.length<=2000&&!recent.includes('epoch 1/200'));
 check('Recent output is labelled as a bounded excerpt',await page.locator('.command-output-truncated').isVisible());
 await page.waitForFunction(()=>{const e=document.querySelector('[data-command-output="training"] pre');return e.scrollHeight-e.scrollTop-e.clientHeight<2;});
 check('Live stdout initially follows the newest line at the bottom');
 await page.locator('[data-command-output="training"] pre').evaluate(e=>{e.scrollTop=0;e.dispatchEvent(new Event('scroll'));});
 activity.apply('tool/output',{itemId:'training',delta:'下一行 epoch 4/200\n'});
 await page.locator('[data-command-output="training"] pre').filter({hasText:'下一行 epoch 4/200'}).waitFor();
 check('Reading earlier stdout pauses automatic scrolling',await page.locator('[data-command-output="training"] pre').evaluate(e=>e.scrollTop===0));
 await page.locator('[data-command-output="training"] pre').evaluate(e=>{e.scrollTop=e.scrollHeight;e.dispatchEvent(new Event('scroll'));});
 activity.apply('tool/output',{itemId:'training',delta:'最后一行 epoch 5/200\n'});
 await page.locator('[data-command-output="training"] pre').filter({hasText:'最后一行 epoch 5/200'}).waitFor();
 await page.waitForFunction(()=>{const e=document.querySelector('[data-command-output="training"] pre');return e.scrollHeight-e.scrollTop-e.clientHeight<2;});
 check('Returning to the bottom resumes following live stdout');

 const compact=await page.evaluate(async()=>{const r=await fetch('/amb/api/bots/default/chat?compact=1');return r.json();});
 report.compactSnapshotBytes=JSON.stringify(compact).length;
 check('Compact reconnect snapshots keep historic tool bodies lazy',compact.live[0].steps.filter(s=>s.outputPreview).length===1&&!compact.live[0].steps.some(s=>s.input||s.outputTail)&&report.compactSnapshotBytes<160000);
 await page.screenshot({path:path.join(out,'command-stream-desktop.png')});
 activity.apply('tool/result',{exitCode:0,message:{toolCallId:'training',content:[{type:'text',text:'训练完成：200/200\n结果已经保存。'}]}});
 await page.locator('[data-command-output="training"]').getByText(/退出码 0/).waitFor();
 check('Successful execution shows its actual exit code and final stdout');
 activity.apply('tool/call',{callId:'failure',name:'bash',arguments:'{"command":"fixture-failed-command"}'});
 activity.apply('tool/result',{exitCode:7,message:{toolCallId:'failure',isError:true,content:[{type:'text',text:'fixture operation failed'}]}});
 await openCommand('failure');
 await page.locator('[data-command-output="failure"]').getByText(/退出码 7/).waitFor();
 check('Failed commands retain their actual failure output and exit code',await page.locator('[data-command-output="failure"] pre').innerText().then(s=>s.endsWith('operation failed')&&!s.includes('fixture')));
 activity.apply('tool/call',{callId:'silent',name:'bash',arguments:'{"command":"silent-fixture-command"}'});
 activity.apply('tool/result',{exitCode:0,message:{toolCallId:'silent',content:[{type:'text',text:''}]}});
 await openCommand('silent');
 await page.locator('[data-command-output="silent"]').getByText('该命令没有文本输出。',{exact:true}).waitFor();
 check('A finished silent command is distinguished from a command still waiting for output',await page.locator('[data-command-output="silent"]').getByText(/退出码 0/).isVisible());
 await status('waitingNext').getByText(/本轮处理中/).waitFor();
 check('The waiting label and elapsed time remain readable outside the sweep',
   (await status('waitingNext').locator('.chat-turn-timing').innerText()).includes('等待下一步'));
 check('Between operations the current turn stays visible until the next real event',await status().locator('.execution-sweep').count()===1);
 stream.start('root','native-one','final','final_answer');stream.delta('root','native-one','final','检查已经完成。\n\n');
 await page.locator('[data-assistant-message="final"]').getByText('检查已经完成。',{exact:true}).waitFor();
 check('Final reply text is visible before the native item is completed');
 check('New reply text appears below commands that already ran',await page.locator('[data-assistant-message="final"]').evaluate(el=>
   Boolean(document.querySelector('[data-command-output="silent"]').compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)));
 stream.delta('root','native-one','final',final.slice('检查已经完成。\n\n'.length));
 await page.locator('[data-assistant-message="final"] table').waitFor();
 check('Markdown tables render during generation rather than waiting for turn end');
 activity.apply('tool/call',{callId:'after-reply',name:'bash',arguments:'{"command":"timeline-verify-after-reply"}'});
 await batches.last().locator(':scope > summary').filter({hasText:'timeline-verify-after-reply'}).click();
 const lastOperation=page.locator('[data-command-output="after-reply"]');
 await lastOperation.waitFor();
 check('A newly started operation and its output appear below the latest streamed reply',await lastOperation.evaluate(op=>
   document.querySelector('[data-assistant-message="final"]').compareDocumentPosition(op) & Node.DOCUMENT_POSITION_FOLLOWING));
 activity.apply('tool/result',{exitCode:0,message:{toolCallId:'after-reply',content:[{type:'text',text:'fixture verified'}]}});
 await lastOperation.getByText(/退出码 0/).waitFor();
 await page.reload({waitUntil:'domcontentloaded'});await page.locator('[data-assistant-message="final"] table').waitFor();
 check('Full document reload restores the in-progress message from an authenticated snapshot',await page.locator('[data-assistant-message="final"]').innerText().then(s=>s.includes('80.10%'))&&report.runCount===1);
 check('Reload preserves command, reply, next command order',await page.locator('[data-assistant-message="final"]').evaluate(el=>{
   const before=[...document.querySelectorAll('.operation-preview')].find(node=>node.textContent==='silent-fixture-command');
   const after=[...document.querySelectorAll('.command-run > summary .operation-preview')].find(node=>node.textContent==='timeline-verify-after-reply');
   return before&&after&&Boolean(before.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING)
     &&Boolean(el.compareDocumentPosition(after)&Node.DOCUMENT_POSITION_FOLLOWING);
 }));
 await status('streaming').getByText(/正在输出回复/).waitFor();
 check('Live message status says writing rather than waiting for a model');
 stream.complete('root','native-one','final',final,'final_answer');
 await page.locator('[data-assistant-message="final"].complete').waitFor();
 check('A completed item stays readable while its original goal continues',turns.size===1&&await page.locator('[data-assistant-message="final"]').getByText('这段回复已输出',{exact:true}).isVisible());
 await status('waitingEnd').getByText('回复已输出，等待回合结束',{exact:true}).waitFor();
 check('A completed answer without terminal turn evidence shows waiting for end, not a running command',await status('waitingEnd').getByText('未收到有命令正在执行的报告。',{exact:true}).isVisible()&&await status().locator('.execution-sweep').count()===0);
 await page.clock.setFixedTime(new Date(Date.now()+122_000));
 await status('endUncertain').getByText('回复已输出 · 结束状态待确认',{exact:true}).waitFor();
 check('A quiet nonterminal turn becomes explicitly unconfirmed with no sweep, and its answer remains',await status().locator('.execution-sweep').count()===0&&await page.locator('[data-assistant-message="final"] table').isVisible());
 await page.clock.setFixedTime(new Date());
 await page.locator('[data-assistant-message="final"] table').evaluate(el=>{window.finalTable=el;});
 receipts.push({id:'native-one',at:Date.now(),text:final});
 await page.locator('[data-native-reply="native-one"]').waitFor();
 check('An equal completed reply preserves the existing final table',await page.locator('[data-native-reply="native-one"] table').evaluate(el=>el===window.finalTable));
 check('The existing native-completion fallback replaces the same final without duplication',await page.locator('[data-assistant-message="final"]').count()===0&&await page.locator('.reply-answer table').count()===1);
 const mobileContext=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});await configure(mobileContext);const mobile=await mobileContext.newPage();mobile.on('pageerror',e=>report.errors.push(e.message));
 await mobile.goto(origin+'/#/chat/default',{waitUntil:'domcontentloaded'});await mobile.locator('[data-native-reply="native-one"] table').waitFor();
 check('Mobile width remains inside the viewport with long command output',await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 check('Mobile shows the end-wait status by the composer without a misleading sweep',await mobile.locator('[data-turn-state="waitingEnd"]').isVisible()&&await mobile.locator('.chat-turn-status .execution-sweep').count()===0);
 check('Bottom status shares the composer column on mobile', await mobile.locator('.chat-turn-status').evaluate(statusAligned));
 check('Mobile users can read the rendered result table',await mobile.locator('[data-native-reply="native-one"]').innerText().then(s=>s.includes('46.20%')&&s.includes('80.10%')));
 await mobile.screenshot({path:path.join(out,'command-and-reply-mobile.png'),fullPage:true});await mobileContext.close();
 resolveRun({text:final,files:[]});resolveRun=null;
 await page.locator('.msg-row.live').waitFor({state:'detached'});await page.locator('.reply-answer table').waitFor();
 check('A real terminal event removes the bottom live status',await status().count()===0);
 check('Canonical completion removes live drafts and journal overlays',await page.locator('.assistant-stream,.native-reply').count()===0&&await page.locator('.reply-answer table').count()===1);
 await page.reload({waitUntil:'domcontentloaded'});await page.locator('.reply-answer table').waitFor();
 const saved=app.store.listMessages(conv.id).at(-1);
 const savedCommands=page.locator('.process-operation.command .operation-preview');
 check('Reload defers historical command details', await savedCommands.count() === 0);
 await page.locator('.process-toggle[aria-expanded="false"]').last().click();
 await savedCommands.last().getByText('timeline-verify-after-reply',{exact:true}).waitFor();
 const previousPage=page.locator('.process-records .process-record-list > .process-more');
 for(let loaded=40; loaded<184; loaded+=40) await previousPage.click();
 check('Saved history shows all 184 commands after a document reload',await savedCommands.count()===184&&await savedCommands.first().textContent()==='timeline-command 0');
 check('Saved history retains original final text and commentary after reload',saved.content===final&&saved.interim.length===1&&saved.interim[0]==='我先检查 GPU 和训练记录。');
 check('Rendering and reconnect never resubmit a prompt or start another run',report.runCount===1);
 check('No model requests or browser exceptions',report.modelRequests.length===0&&report.errors.length===0);
 await page.screenshot({path:path.join(out,'completed-desktop.png')});
 receipts.length=0;
 await page.locator('.composer textarea').fill('验证已经输出的结果在后续失败时仍保留。');await page.locator('.composer textarea').press('Enter');await until(()=>report.runCount===2);
 const retained='阶段检查已完成：原始结果表已经保存。';
 stream.complete('root','native-two','delivered-before-error',retained,'final_answer');
 await page.locator('[data-assistant-message="delivered-before-error"].complete').waitFor();
 rejectRun(Error('later command failed'));resolveRun=null;
 await page.locator('.msg-row.live').waitFor({state:'detached'});
 await page.reload({waitUntil:'domcontentloaded'});await page.getByText(retained,{exact:true}).waitFor();
 check('A later failed step does not erase an already delivered native answer from saved history',app.store.listMessages(conv.id).at(-1).interim.includes(retained)&&report.runCount===2);
 await page.locator('.composer textarea').fill('开始检查图表。');await page.locator('.composer textarea').press('Enter');await until(()=>report.runCount===3);
 const startCommand=(id,command)=>activity.apply('tool/call',{callId:id,name:'bash',arguments:JSON.stringify({command})});
 const endCommand=(id,text)=>activity.apply('tool/result',{exitCode:0,message:{toolCallId:id,content:[{type:'text',text}]}});
 startCommand('before-image','identify figure.png');
 stream.start('root','native-three','between-commands','commentary');
 stream.delta('root','native-three','between-commands','已完成第一步，接着核对颜色。');
 await page.getByText('已完成第一步，接着核对颜色。',{exact:true}).waitFor();
 startCommand('before-csv','python compare_colors.py');
 endCommand('before-csv','已核对颜色');
 stream.complete('root','native-three','between-commands','已完成第一步，接着核对颜色。','commentary');
 current.observer.onInterim('已完成第一步，接着核对颜色。');
 const summaries=batches.locator(':scope > summary .operation-preview');
 await summaries.last().getByText('python compare_colors.py',{exact:true}).waitFor();
 const interimOrder=()=>page.evaluate(()=>{
   const commands=[...document.querySelectorAll('.live-reply-timeline .operation-preview')];
   const note=[...document.querySelectorAll('.live-reply-timeline .process-note')].find(node=>node.textContent==='已完成第一步，接着核对颜色。');
   const first=commands.find(node=>node.textContent==='identify figure.png'),second=commands.find(node=>node.textContent==='python compare_colors.py');
   return first&&second&&note&&Boolean(first.compareDocumentPosition(note)&Node.DOCUMENT_POSITION_FOLLOWING)
     &&Boolean(note.compareDocumentPosition(second)&Node.DOCUMENT_POSITION_FOLLOWING);
 });
 check('Finishing commentary retains its place between the commands',await interimOrder());
 await page.locator('.composer textarea').fill('这个可以吗');await page.locator('.composer textarea').press('Control+Enter');
 await until(()=>app.store.listMessages(conv.id).at(-1)?.content==='这个可以吗');
 const followup=page.locator('.msg-row.user').getByText('这个可以吗',{exact:true});
 await followup.waitFor();
 check('After a follow-up earlier commands remain visible once',
   await summaries.allTextContents().then(commands=>commands.join('|')==='identify figure.png|python compare_colors.py'));
 check('Earlier commands remain above the new input',await followup.evaluate(el=>Boolean(document.querySelector('.live-reply-timeline').compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)));
 startCommand('after-image','python verify_figure.py');
 await summaries.last().getByText('python verify_figure.py',{exact:true}).waitFor();
 await batches.last().locator(':scope > summary').click();
 await timeline.locator('[data-command-output="after-image"]').waitFor();
 check('New commands follow the intervening input',await followup.evaluate(el=>Boolean(el.compareDocumentPosition(document.querySelector('[data-command-output="after-image"]')) & Node.DOCUMENT_POSITION_FOLLOWING)));
 const latestOutput=timeline.locator('[data-command-output="after-image"]');
 activity.apply('tool/output',{itemId:'after-image',delta:'正在核对图表\n'});
 await latestOutput.locator('pre').filter({hasText:'正在核对图表'}).waitFor();
 check('A new command appends after both earlier commands',await summaries.allTextContents().then(commands=>commands.join('|')==='identify figure.png|python compare_colors.py|python verify_figure.py'));
 endCommand('before-image','先前命令最后才结束');
 await batches.first().locator(':scope > summary').getByText('已运行 1 条命令',{exact:true}).waitFor();
 activity.apply('tool/output',{itemId:'after-image',delta:'正在核对 CSV\n'});
 await latestOutput.locator('pre').filter({hasText:'正在核对 CSV'}).waitFor();
 check('A late result for an older command never moves or replaces the latest output',await timeline.locator('.command-output').count()===1&&await latestOutput.evaluate(el=>el===el.parentElement.lastElementChild));
 endCommand('after-image','图表核对成功');
 await page.reload({waitUntil:'domcontentloaded'});
 await summaries.last().getByText('python verify_figure.py',{exact:true}).waitFor();
 await batches.last().locator(':scope > summary').click();
 await latestOutput.locator('pre').filter({hasText:'图表核对成功'}).waitFor();
 check('A new snapshot retains the position of completed commentary',await interimOrder());
 await batches.first().locator(':scope > summary').click();
 await openCommand('before-image');
 const restoredInput=timeline.locator('[data-command-id="before-image"] .operation-detail pre').first();
 await restoredInput.getByText('identify figure.png',{exact:true}).waitFor();
 check('Reload restores the single timeline with earlier expandable details',await summaries.count()===3&&await restoredInput.textContent()==='identify figure.png');
 check('The follow-up and reload never create another run',report.runCount===3);
 resolveRun({text:'图表核对完成。',files:[]});resolveRun=null;
 await page.waitForFunction(()=>!document.querySelector('.live-reply-timeline'));

 // The real group route must show native text, not just completed interim notes.
 await page.goto(groupRoute(origin));
 const groupPage=page.locator('[data-screen="group"]');
 const groupInput=groupPage.locator('.composer textarea');
 await groupInput.fill('@所有人 并行输出测试');await groupInput.press('Enter');
 await until(()=>activeRuns.size===2);
 const fixtureMember=(bot,itemId)=>{
   const run=activeRuns.get(`${bot}:web:group:${group.id}`);
   let text='',version=0;const at=Date.now();
   return {
    push(delta){
      run.input.observer.onMessage({id:itemId,turnId:'same-native-turn',phase:'final_answer',at,updatedAt:Date.now(),
        version:++version,offset:text.length,delta,status:'streaming'});
      text+=delta;
    },
    finish(value=text){
      run.input.observer.onMessage({id:itemId,turnId:'same-native-turn',phase:'final_answer',at,updatedAt:Date.now(),
        version:++version,offset:text.length,delta:'',status:'complete',text:value});
      run.resolve({text:value,files:[]});
    },
    get text(){return text;},
   };
 };
 const a=fixtureMember('default','member-a'), b=fixtureMember('group-other','member-b');
 const textA=groupPage.locator('[data-assistant-message="member-a"] .md');
 const textB=groupPage.locator('[data-assistant-message="member-b"] .md');
 const groupBegan=Date.now();
 a.push('群聊首段');
 await textA.getByText('群聊首段',{exact:true}).waitFor();report.groupFirstTextMs=Date.now()-groupBegan;
 check('The first group text is visible before either member finishes',activeRuns.size===2&&await textA.locator('.reply-text-reveal').count()===0);
 b.push('第二位成员');await textB.getByText('第二位成员',{exact:true}).waitFor();
 a.push(' · grows 👩‍🔬');
 await textA.locator('.reply-text-reveal').getByText('· grows 👩‍🔬').waitFor();
 check('Group members reveal new text independently',await textB.textContent()===b.text&&await textB.locator('.reply-text-reveal').count()===0);
 const tableAndMore='\n\n| 指标 | 数值 |\n| --- | ---: |\n| mAP | 55.4% |\n\n$$x^2 + y^2 = z^2$$\n\n```js\nconst a = 1;\n```\n\n';
 a.push(tableAndMore);
 for(let n=0;n<90;n++)a.push(`Row ${n} · 群聊结果。\n\n`);
 await textA.getByText('Row 89 · 群聊结果。',{exact:true}).waitFor();
 await textA.locator('table').waitFor();await textA.locator('math').waitFor();await textA.locator('pre code').waitFor();
 check('Group burst renders tables, formulas and fenced code without skipping numbered paragraphs',await textA.evaluate(el=>
   [...el.querySelectorAll('p')].map(p=>p.textContent).filter(text=>text.startsWith('Row ')).join('|')===Array.from({length:90},(_,i)=>`Row ${i} · 群聊结果。`).join('|')));
 const groupScroll=groupPage.locator('.chat-scroll');
 const groupPinned=()=>page.waitForFunction(()=>{
   const scroll=document.querySelector('[data-screen="group"] .chat-scroll');
   return scroll&&scroll.scrollHeight-scroll.clientHeight>300&&scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<2;
 });
 await groupPinned();
 check('The group stays pinned to the newest text while reading at the bottom');
 await groupScroll.evaluate(el=>{el.scrollTop=0;el.dispatchEvent(new Event('scroll'));});
 a.push('查看历史时不会跳回。');await textA.getByText('查看历史时不会跳回。',{exact:true}).waitFor();
 check('Group reply growth does not pull an upward reader back down',await groupScroll.evaluate(el=>el.scrollTop===0));

 await page.goto(origin+'/#/chat/default');await page.locator('[data-screen="chat"] .composer textarea').waitFor();
 await page.goto(groupRoute(origin));await textA.getByText('查看历史时不会跳回。',{exact:true}).waitFor();
 await groupPinned();
 b.push('继续 after reconnect');await textB.getByText('第二位成员继续 after reconnect',{exact:true}).waitFor();
 check('Switching back restores the newest group reply and resumes the right member',await textB.textContent()===b.text&&report.runCount===5);

 await page.emulateMedia({reducedMotion:'reduce'});
 await page.waitForFunction(()=>document.documentElement.dataset.motion==='reduce');
 b.push(' · 静态');await textB.getByText('第二位成员继续 after reconnect · 静态',{exact:true}).waitFor();
 check('Reduced motion shows new text without the reveal animation',await textB.evaluate(el=>
   [...el.querySelectorAll('.reply-text-reveal')].every(span=>getComputedStyle(span).animationName==='none')));
 const corrected='第二位成员最终校正。';
 b.finish(corrected);
 await groupPage.locator('.chat-scroll').getByText(corrected,{exact:true}).waitFor();
 check('One group member can settle to authoritative text while the other keeps streaming',await textA.count()===1&&await groupPage.locator('.chat-scroll').getByText(corrected,{exact:true}).count()===1);
 a.finish();
 await groupPage.locator('.msg-row.live').waitFor({state:'detached'});
 const groupSaved=app.store.listGroupMessages(group.id);
 check('Group settlement preserves each full answer once',groupSaved.filter(m=>m.role==='assistant').length===2
   &&groupSaved.some(m=>m.content===a.text.trim())&&groupSaved.some(m=>m.content===corrected));
 check('Group switching and snapshot recovery do not resubmit or start new runs',report.runCount===5&&report.modelRequests.length===0&&report.errors.length===0);
 await page.screenshot({path:path.join(out,'group-completed.png')});
 report.ok=true;
}catch(error){report.error=String(error.stack||error);console.error(report.error);await page?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});process.exitCode=1;}
finally{stream?.close();for(const run of activeRuns.values())run.resolve({text:final,files:[]});await browser?.close();entry?.closeAllConnections();await new Promise(r=>entry?entry.close(r):r());await app?.stop();fs.writeFileSync(path.join(out,'browser-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
