/** Isolated headless UI + local model fixture. Never controls a desktop or calls a paid model. */
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {App} from '../dist/src/app.js';
import {loadConfig} from '../dist/src/config.js';
import {checkEffortTrack} from './effort-visual-check.mjs';
const playwright=await import('playwright').catch(e=>{if(!process.env.BOJI_PLAYWRIGHT_MODULE)throw e;return import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href);});
const output=path.resolve('test-results/compact-effort-20261106');
await fs.mkdir(output,{recursive:true});
const report={checks:[],errors:[],trackPixels:[],modelRequests:[],paidModelRequests:0,desktopControlled:false};
const check=(name,condition=true)=>{assert.ok(condition,name);report.checks.push(name);};
const vendor=http.createServer(async(req,res)=>{
  let raw='';for await(const c of req)raw+=c;
  const body=raw?JSON.parse(raw):{};
  const json=o=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(o));
  if(req.url.endsWith('/models'))return json({data:[{id:'gpt-6.1-sol'},{id:'gpt-6-astra'},{id:'gpt-image-2'}]});
  if(req.url.endsWith('/chat/completions')){
    report.modelRequests.push({path:req.url,model:body.model,effort:body.reasoning_effort});
    res.writeHead(200,{'content-type':'text/event-stream'});
    return res.end('data: '+JSON.stringify({choices:[{delta:{content:'fixture '+body.reasoning_effort}}]})+'\n\ndata: [DONE]\n\n');
  }
  res.writeHead(404).end();
});
await new Promise(r=>vendor.listen(0,'127.0.0.1',r));
process.env.AMB_LANG='zh-CN';process.env.AMB_CATALOG='off';process.env.AMB_PWSH_AUTO_INSTALL='0';
const data=await fs.mkdtemp(path.join(output,'data-'));
const app=new App(loadConfig({dataDir:data,env:{AMB_UI_PORT:'0',AMB_AGENT:'off',AMB_WEIXIN_API_BASE:'http://127.0.0.1:9'}}),{printQrToTerminal:false});
let browser;
try{
  await app.start();
  await app.saveCustomProvider({name:'mine',baseUrl:`http://127.0.0.1:${vendor.address().port}/v1`,apiKey:'fixture-ui-only-key',selectedModels:['gpt-6.1-sol','gpt-6-astra','gpt-image-2']});
  const provider=app.customProviders.list()[0];
  const model=provider.id+'/gpt-6.1-sol';
  app.setDefaultModel(model);app.setReasoningEffort('ultra');
  app.store.updateBot('default',{name:'Boji',defaultModel:model});
  const gateway=app.magpie;
  const seeded=await fetch(gateway.webOrigin+'/api/provider/save',{method:'POST',headers:{'content-type':'application/json',cookie:gateway.cookieName+'='+gateway.webKey,origin:gateway.webOrigin},body:JSON.stringify({...gateway.readProviderRaw(provider.id),from:provider.id,modelPrefs:{'gpt-6.1-sol':{efforts:['low','medium','high','xhigh','max']},'gpt-6-astra':{efforts:['low','medium','high','xhigh','max']}}})});
  assert.equal(seeded.status,200);
  browser=await playwright.chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN',colorScheme:'dark'});
  await context.addInitScript(()=>{localStorage.setItem('amb-lang','zh-CN');localStorage.setItem('amb-theme','dark');});
  const page=await context.newPage();page.setDefaultTimeout(20000);
  page.on('pageerror',e=>report.errors.push(e.message));
  const ready=async()=>{await page.locator('.composer-model').waitFor();await page.locator('.chat-skel').waitFor({state:'detached'});await page.getByText('Boji',{exact:true}).first().waitFor();};
  await page.goto(app.web.url+'#/chat/default');await ready();
  await page.locator('.composer-model .composer-effort').filter({hasText:'Ultra'}).waitFor();
  check('toolbar model and effort', (await page.locator('.composer-model').textContent()).includes('GPT-6.1 Sol (mine)Ultra'));
  await page.screenshot({path:path.join(output,'composer-closed.png'),animations:'disabled'});
  await page.locator('.composer-model').click();
  const slider=page.locator('.compact-picker [role=slider]');await slider.waitFor();
  check('one compact slider',await page.locator('[role=slider]').count()===1);
  check('compact width',Math.abs((await page.locator('.compact-picker').boundingBox()).width-264)<2);
  check('six real stops',await slider.getAttribute('aria-valuemax')==='5');
  check('no duplicate tick controls',await page.locator('.compact-picker .effort-ticks').count()===0);
  await page.screenshot({path:path.join(output,'composer-open.png'),animations:'disabled'});
  const a=await slider.boundingBox();const x=i=>a.x+a.height/2+(a.width-a.height)*i/5;const y=a.y+a.height/2;
  let writes=0;page.on('request',req=>{if(req.url().endsWith('/amb/api/settings')&&req.method()==='PUT')writes++;});
  const stars=page.locator('.stops-stars i').first();
  // Each stop is visually checked while dragging; cancelling leaves production-style settings untouched.
  const names=['low','medium','high','xhigh','max','ultra'];
  for(const theme of ['dark','light']){
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    for(let i=0;i<6;i++){
      await slider.evaluate(e=>e.addEventListener('pointerdown',ev=>{e.dataset.testPointerId=String(ev.pointerId);},{once:true}));
      await page.mouse.move(x(5),y);await page.mouse.down();await page.mouse.move(x(i),y,{steps:8});
      report.trackPixels.push({theme,...await checkEffortTrack(slider,i)});
      if([2,4].includes(i))await page.locator('.compact-picker').screenshot({path:path.join(output,`track-${theme}-${names[i]}.png`),animations:'disabled'});
      if(theme==='dark'&&i===2){
        for(let frame=0;frame<3;frame++){
          await page.waitForTimeout(120);
          await checkEffortTrack(slider,i,{freeze:false});
        }
        check('animated light stays inside selected left rail');
      }
      await slider.dispatchEvent('pointercancel',{pointerId:Number(await slider.getAttribute('data-test-pointer-id')),isPrimary:true});await page.mouse.up();
    }
    check('neutral unselected right rail at all six stops in '+theme);
  }
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  check('visual previews do not save settings',writes===0&&app.config.llm.reasoningEffort==='ultra');

  const fx1=await stars.evaluate(e=>getComputedStyle(e).transform);
  await page.waitForTimeout(180);
  const fx2=await stars.evaluate(e=>getComputedStyle(e).transform);
  check('live animated particles',fx1!==fx2);
  await page.mouse.move(x(5),y);await page.mouse.down();await page.mouse.move(x(1),y,{steps:16});
  check('preview label while dragging',(await page.locator('.compact-picker .tier-val').textContent())==='Medium');
  check('preview does not save',writes===0&&app.config.llm.reasoningEffort==='ultra');
  check('drag glow active',await slider.evaluate(e=>getComputedStyle(e,'::after').opacity)!=='0');
  const releaseSave=page.waitForResponse(r=>r.url().endsWith('/amb/api/settings')&&r.request().method()==='PUT');
  await page.mouse.up();await releaseSave;await page.waitForFunction(()=>document.querySelector('.composer-effort')?.textContent==='Medium');
  check('one save on release',writes===1&&app.config.llm.reasoningEffort==='medium');
  const beforeCancel=writes;
  await slider.evaluate(e=>e.addEventListener('pointerdown',ev=>{e.dataset.testPointerId=String(ev.pointerId);},{once:true}));
  await page.mouse.move(x(1),y);await page.mouse.down();await page.mouse.move(x(4),y,{steps:8});
  await slider.dispatchEvent('pointercancel',{pointerId:Number(await slider.getAttribute('data-test-pointer-id')),isPrimary:true});
  await page.mouse.up();
  check('cancelled drag does not save',writes===beforeCancel&&app.config.llm.reasoningEffort==='medium');
  const beforeBurst=writes;
  await slider.evaluate(e=>{for(const key of ['Home','ArrowRight','ArrowRight','ArrowRight','End','ArrowLeft'])e.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));});
  await page.waitForFunction(()=>document.querySelector('.composer-effort')?.textContent==='Max');
  for(let attempt=0;attempt<100&&(app.config.llm.reasoningEffort!=='max'||writes<beforeBurst+6);attempt++)await new Promise(r=>setTimeout(r,20));
  check('rapid keyboard commits remain ordered',app.config.llm.reasoningEffort==='max'&&writes===beforeBurst+6);
  let rejectSetting=true;
  await page.route('**/amb/api/settings',async route=>{
    if(route.request().method()==='PUT'&&rejectSetting){rejectSetting=false;return route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({error:'fixture-save-error'})});}
    return route.continue();
  });
  await slider.press('Home');
  await page.getByText('fixture-save-error',{exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('.composer-effort')?.textContent==='Max');
  check('save error rolls back to last persisted level',app.config.llm.reasoningEffort==='max');
  await page.unroute('**/amb/api/settings');

  // Keyboard changes use the same six positions. Real outgoing calls terminate at the local fixture.
  const efforts=['low','medium','high','xhigh','max','ultra'];
  for(let i=0;i<efforts.length;i++){
    if(!await slider.isVisible())await page.locator('.composer-model').click();
    await slider.focus();await slider.press('Home');
    for(let k=0;k<i;k++)await slider.press('ArrowRight');
    const effort=efforts[i];
    await page.waitForFunction(e=>document.querySelector('.composer-effort')?.textContent.toLowerCase()===e,effort);
    for(let attempt=0;attempt<80&&app.config.llm.reasoningEffort!==effort;attempt++)await new Promise(r=>setTimeout(r,20));
    assert.equal(app.config.llm.reasoningEffort,effort);
    await page.keyboard.press('Escape');
    await page.locator('.composer textarea').fill('fixture '+effort);
    await page.getByRole('button',{name:'发送',exact:true}).click();
    await page.locator('.chat').getByText('fixture '+(effort==='ultra'?'max':effort),{exact:true}).last().waitFor();
    await page.getByRole('button',{name:'发送',exact:true}).waitFor();
    check('wire effort '+effort,report.modelRequests.at(-1).effort===(effort==='ultra'?'max':effort));
    check('fixed selected model '+effort,report.modelRequests.at(-1).model==='gpt-6.1-sol');
  }
  await page.reload();await ready();await page.locator('.composer-effort').filter({hasText:'Ultra'}).waitFor();check('persist after refresh');
  await page.locator('.composer-model').click();await slider.focus();
  await slider.press('Home');await slider.press('End');
  await page.locator('.compact-picker .tiers-reset').click();await page.locator('.composer-effort').filter({hasText:'自动'}).waitFor();
  check('reset effort keeps model',(await page.locator('.composer-model .v').textContent())==='GPT-6.1 Sol (mine)');
  await page.locator('.tier-model').click();await page.locator('.model-picker input').waitFor();
  const listBox=await page.locator('.model-picker').boundingBox();const modelBox=await page.locator('.composer-model').boundingBox();
  check('expanded list repositions',Math.abs(listBox.x+listBox.width-(modelBox.x+modelBox.width))<2);
  await page.getByRole('option').filter({hasText:'gpt-image-2'}).click();
  await page.waitForFunction(()=>document.querySelector('.composer-model .v')?.textContent.includes('gpt-image-2'));
  check('image model has no fake reasoning',await page.locator('.composer-effort').count()===0);
  await page.locator('.composer-model').click();await page.locator('.model-picker input').waitFor();
  check('image opens full model list',await page.locator('.compact-picker').count()===0);
  await page.getByRole('option').filter({hasText:'gpt-6.1-sol'}).filter({hasNotText:'跟随'}).click();
  await page.locator('.composer-effort').waitFor();await page.locator('.composer-model').click();await slider.press('End');
  await page.locator('.composer-effort').filter({hasText:'Ultra'}).waitFor();
  await page.evaluate(()=>document.documentElement.dataset.motion='reduce');
  check('reduced motion disables particles',await stars.evaluate(e=>getComputedStyle(e).animationName)==='none');
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:390,height:844});await page.locator('.composer-model').click();await slider.waitFor();
  check('mobile no horizontal overflow',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const mobile=await page.locator('.compact-picker').boundingBox();check('mobile panel within viewport',mobile.x>=0&&mobile.x+mobile.width<=390&&mobile.y>=0);
  await page.screenshot({path:path.join(output,'composer-mobile.png'),animations:'disabled'});
  await page.evaluate(()=>document.documentElement.dataset.motion='full');
  const touch=await page.context().newCDPSession(page);
  const mobileSlider=await slider.boundingBox();
  const tx=i=>mobileSlider.x+mobileSlider.height/2+(mobileSlider.width-mobileSlider.height)*i/5;
  const ty=mobileSlider.y+mobileSlider.height/2;
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:tx(5),y:ty}]});
  await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:tx(2),y:ty}]});
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await page.waitForFunction(()=>document.querySelector('.composer-effort')?.textContent==='High');
  check('touch slider commits selected level');
  await touch.detach();

  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1280,height:900});await page.evaluate(()=>document.documentElement.dataset.theme='light');
  await page.locator('.composer-model').click();await slider.waitFor();await page.screenshot({path:path.join(output,'composer-light.png'),animations:'disabled'});
  check('no browser errors',report.errors.length===0);
  console.log(JSON.stringify({ok:true,checks:report.checks.length,modelRequests:report.modelRequests.length,paidModelRequests:0}));
}catch(e){report.error=e.stack;throw e;}finally{
  await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));
  await browser?.close();await app.stop();await new Promise(r=>vendor.close(r));
}
