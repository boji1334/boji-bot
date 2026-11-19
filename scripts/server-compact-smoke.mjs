/** Read-only production acceptance for the compact effort control. Credentials arrive only on stdin. */
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {checkEffortTrack} from './effort-visual-check.mjs';
let raw='';for await(const chunk of process.stdin)raw+=chunk;
const config=JSON.parse(raw);raw='';
const playwright=await import('playwright').catch(e=>{if(!process.env.BOJI_PLAYWRIGHT_MODULE)throw e;return import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href);});
const output=path.resolve(config.output);await fs.mkdir(output,{recursive:true});
const report={ok:false,checkedAt:new Date().toISOString(),checks:[],errors:[],unexpectedWrites:[],desktopControlled:false,paidModelRequests:0};
const check=(name,value=true)=>{assert.ok(value,name);report.checks.push(name);};
let browser;
try{
  browser=await playwright.chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:1280,height:900},locale:'zh-CN',colorScheme:'dark'});
  const page=await context.newPage();page.setDefaultTimeout(30000);
  page.on('pageerror',e=>report.errors.push(e.message));
  await page.route('**/amb/api/**',route=>{
    if(route.request().method()==='GET')return route.continue();
    report.unexpectedWrites.push({method:route.request().method(),path:new URL(route.request().url()).pathname});
    return route.abort();
  });
  const base=config.url.replace(/\/$/,'');
  await page.goto(base+'/',{waitUntil:'domcontentloaded'});
  await page.getByLabel('访问令牌',{exact:true}).fill(config.token);config.token='';
  const start=performance.now();
  await page.getByRole('button',{name:'进入',exact:true}).click();
  await page.locator('.composer-model').waitFor();await page.locator('.chat-skel').waitFor({state:'detached'});
  await page.locator('.composer-model .composer-effort').waitFor();
  report.coldReadyMs=Math.round(performance.now()-start);
  const model=await page.locator('.composer-model .v').textContent();
  const level=await page.locator('.composer-effort').textContent();
  report.selected={model,effort:level};check('model and effort shown on toolbar',model.includes('GPT-')&&!!level);
  await page.locator('.composer-model').click();
  const pop=page.locator('.compact-picker');const slider=pop.getByRole('slider');await slider.waitFor();
  check('one six-stop slider',await page.getByRole('slider').count()===1&&await slider.getAttribute('aria-valuemax')==='5');
  check('compact panel matches toolbar',await pop.locator('.tier-val').textContent()===level);
  await page.evaluate(()=>document.documentElement.dataset.motion='full');
  const star=pop.locator('.stops-stars i').first();
  const before=await star.evaluate(e=>getComputedStyle(e).transform);await page.waitForTimeout(200);
  check('particles animate',before!==await star.evaluate(e=>getComputedStyle(e).transform));
  const composer=await page.locator('.composer').boundingBox();const panel=await pop.boundingBox();
  const clip={x:Math.max(0,Math.floor(composer.x-10)),y:Math.max(0,Math.floor(panel.y-10)),width:Math.ceil(composer.width+20),height:Math.ceil(composer.y+composer.height-panel.y+20)};
  await page.screenshot({path:path.join(output,'public-compact-composer.png'),clip,animations:'disabled'});
  const box=await slider.boundingBox();
  await slider.evaluate(e=>e.addEventListener('pointerdown',ev=>{e.dataset.testPointerId=String(ev.pointerId);},{once:true}));
  await page.mouse.move(box.x+box.width-box.height/2,box.y+box.height/2);await page.mouse.down();
  await page.mouse.move(box.x+box.height/2,box.y+box.height/2,{steps:16});
  check('drag previews Low',await pop.locator('.tier-val').textContent()==='Low');
  report.trackPixels=[];
  const railNames=['low','medium','high','xhigh','max','ultra'];
  for(let i=0;i<6;i++){
    await page.mouse.move(box.x+box.height/2+(box.width-box.height)*i/5,box.y+box.height/2,{steps:8});
    report.trackPixels.push(await checkEffortTrack(slider,i,{freeze:false}));
    if([2,4].includes(i))await pop.screenshot({path:path.join(output,`public-rail-${railNames[i]}.png`),animations:'disabled'});
  }
  check('all six stops leave the unselected right rail neutral');
  check('fill and animated effects remain left of the knob');

  await slider.dispatchEvent('pointercancel',{pointerId:Number(await slider.getAttribute('data-test-pointer-id')),isPrimary:true});await page.mouse.up();
  check('cancel restores selected effort',await pop.locator('.tier-val').textContent()===level);
  await pop.locator('.tier-model').click();await page.locator('.model-picker input').waitFor();
  check('model list available',await page.getByRole('option').count()>1);
  check('selected image model remains available',await page.getByRole('option').filter({hasText:'gpt-image'}).count()>0);
  const list=await page.locator('.model-picker').boundingBox();const anchor=await page.locator('.composer-model').boundingBox();
  check('model list stays aligned',Math.abs(list.x+list.width-anchor.x-anchor.width)<2);
  await page.keyboard.press('Escape');await page.setViewportSize({width:390,height:844});await page.locator('.composer-model').click();await slider.waitFor();
  const mobile=await pop.boundingBox();check('mobile panel fits',mobile.x>=0&&mobile.x+mobile.width<=390&&await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:path.join(output,'public-compact-mobile.png'),animations:'disabled'});
  await page.evaluate(()=>document.documentElement.dataset.motion='reduce');
  check('reduced motion respected',await star.evaluate(e=>getComputedStyle(e).animationName)==='none');
  await page.keyboard.press('Escape');await page.reload({waitUntil:'domcontentloaded'});await page.locator('.composer-model').waitFor();await page.locator('.composer-effort').waitFor();
  report.reloadInitial={model:await page.locator('.composer-model .v').textContent(),effort:await page.locator('.composer-effort').textContent()};
  // The chip mounts before its asynchronous provider names and /settings hydration finish.
  await page.waitForFunction(({model,level})=>document.querySelector('.composer-model .v')?.textContent===model&&document.querySelector('.composer-effort')?.textContent===level,{model,level});
  report.reloaded={model:await page.locator('.composer-model .v').textContent(),effort:await page.locator('.composer-effort').textContent()};
  check('saved settings unchanged',report.reloaded.model===model&&report.reloaded.effort===level);
  check('read-only validation',report.unexpectedWrites.length===0);
  check('no browser errors',report.errors.length===0);
  report.ok=true;
}catch(e){report.error={name:e.name,message:e.message};process.exitCode=1;}finally{
  config.token='';await browser?.close();await fs.writeFile(path.join(output,'public-compact-report.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({ok:report.ok,checks:report.checks.length,coldReadyMs:report.coldReadyMs,errors:report.errors,unexpectedWrites:report.unexpectedWrites,error:report.error}));
}
