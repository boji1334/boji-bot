/** Workspace reconnection UI against a local App. No models or production writes. */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';
import {App} from '../dist/src/app.js';import {loadConfig} from '../dist/src/config.js';
const {chromium}=await import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE)),out=path.resolve('build/device-reconnect-20261109/browser');fs.mkdirSync(out,{recursive:true});
const data=fs.mkdtempSync(path.join(os.tmpdir(),'boji-device-reconnect-'));process.env.AMB_CATALOG='off';
const app=new App(loadConfig({dataDir:data,env:{AMB_AGENT:'off',AMB_UI_PORT:'0',AMB_UI_TOKEN:'reconnect-fixture',AMB_DEFAULT_MODEL:'fixture',AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1',AMB_MAGPIE_API_KEY:'fixture'}}),{printQrToTerminal:false});app.store.createBot({id:'default',name:'Reconnect fixture',defaultModel:'fixture'});
let browser,page,online=false;const report={ok:false,checks:[],errors:[],writes:[]},check=(name,value)=>{assert(value,name);report.checks.push(name);};
try{
 await app.start();const origin=new URL(app.web.url).origin;browser=await chromium.launch({headless:true});const ctx=await browser.newContext({viewport:{width:1100,height:900}});page=await ctx.newPage();page.on('pageerror',e=>report.errors.push(e.message));
 await page.route('**/amb/static/built/**',r=>r.fulfill({path:path.resolve('build/web-ui/'+new URL(r.request().url()).pathname.slice('/amb/static/'.length))}));await page.route(origin+'/',r=>r.fulfill({path:path.resolve('build/web-ui/index.html'),contentType:'text/html'}));
 const device=()=>({id:'paired-fixture',name:'原设备',kind:'connector',online,revoked:false});
 await page.route('**/amb/api/devices',async r=>{const original=await(await r.fetch()).json();return r.fulfill({json:{...original,devices:[...original.devices,device()]}});});
 await page.route('**/amb/api/bots/default/workspaces',async r=>{const original=await(await r.fetch()).json();return r.fulfill({json:{...original,active:{...original.active,device:device()},workspaces:original.workspaces.map(w=>({...w,device:device()}))}});});
 await page.route('**/amb/api/devices/paired-fixture/browse*',r=>r.fulfill({status:online?200:409,json:online?{path:data,parent:null,entries:[{name:'fixture-folder',path:data,directory:true}]}:{error:'设备已离线；请启动原设备连接器。'}}));
 await ctx.request.get(origin+'/?token=reconnect-fixture');await page.goto(origin+'/#/chat/default');await page.locator('.workspace-chip.offline').waitFor();await page.locator('.workspace-bar>.workspace-chip').click();const dialog=page.getByRole('dialog',{name:'工作区与设备'});await dialog.getByRole('button',{name:'添加工作区 / 选择文件夹',exact:true}).click();await dialog.locator('select').first().selectOption('paired-fixture');await dialog.getByText('设备暂时离线。',{exact:false}).waitFor();
 check('Offline paired device explains automatic reconnect without requesting another pairing',await dialog.innerText().then(s=>s.includes('无需重新配对')&&s.includes('自动重连')));
 online=true;await dialog.getByRole('button',{name:'fixture-folder',exact:false}).waitFor({timeout:15000});await page.locator('.workspace-chip.offline').waitFor({state:'detached'});
 check('An open workspace dialog refreshes after reconnect without reopening it',await dialog.isVisible()&&await dialog.innerText().then(s=>!s.includes('设备已离线')&&!s.includes('设备暂时离线')));
 check('Original device remains selected after automatic browse recovery',await dialog.locator('select').first().inputValue()==='paired-fixture');
 await page.setViewportSize({width:390,height:844});check('Reconnected phone layout stays inside the viewport',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:path.join(out,'reconnected-mobile.png')});check('No browser exceptions',report.errors.length===0);report.ok=true;
}catch(e){report.error=String(e.stack||e);await page?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});process.exitCode=1;}
finally{await browser?.close();await app.stop();fs.writeFileSync(path.join(out,'browser-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
