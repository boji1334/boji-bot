import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import vm from 'node:vm';import {createECDH, randomBytes} from 'node:crypto';import {pathToFileURL} from 'node:url';
// A disposable private App, browser profile and controlled push endpoint. Never read or message a user's device.
const pw=await import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href);const dist=path.resolve(process.env.BOJI_TEST_DIST||'dist');const {App}=await import(pathToFileURL(path.join(dist,'src/app.js')));const {loadConfig}=await import(pathToFileURL(path.join(dist,'src/config.js')));
const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-push-browser-')),checks=[];const ok=(s)=>{checks.push(s);console.log('PASS '+s);};let app,browser;
process.env.AMB_CATALOG = 'off';
process.env.AMB_PWSH_AUTO_INSTALL = '0';
try{
app=new App(loadConfig({dataDir:root,env:{AMB_UI_PORT:'0',AMB_UI_TOKEN:'fixture-only',AMB_AGENT:'off',AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1',AMB_MAGPIE_API_KEY:'fixture',AMB_DEFAULT_MODEL:'test'}}),{fileLog:false});await app.start();const o=new URL(app.web.url).origin;
browser=await pw.chromium.launch({executablePath:process.env.BOJI_TEST_CHROME||undefined,headless:true});const ctx=await browser.newContext({locale:'zh-CN',viewport:{width:420,height:860},permissions:['notifications'],userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile Safari/604.1'});
await ctx.addCookies([{name:'amb_token',value:'fixture-only',url:o}]);const p=await ctx.newPage();const manage=o+'/amb/static/web-completion/settings.html';await p.goto(manage);await p.getByText('先添加到主屏幕',{exact:true}).waitFor();assert(!await p.locator('#enable').isVisible());ok('iPhone browser tab shows installation guide without prompting');
const ec=createECDH('prime256v1');ec.generateKeys();const s={endpoint:'https://web.push.apple.com/fixture-'+randomBytes(4).toString('hex'),keys:{p256dh:ec.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
await ctx.addInitScript(s=>{Object.defineProperty(navigator,'standalone',{value:true});const sub={toJSON:()=>s,unsubscribe:async()=>{localStorage.removeItem('test-subscription');return true;}};PushManager.prototype.getSubscription=async()=>localStorage.getItem('test-subscription')?sub:null;PushManager.prototype.subscribe=async function(options){if(!navigator.userActivation.isActive||!options.userVisibleOnly||options.applicationServerKey.length!==65)throw Error('missing gesture/key');localStorage.setItem('test-subscription','1');return sub;};},s);
const cdp=await ctx.newCDPSession(p);let regId;cdp.on('ServiceWorker.workerRegistrationUpdated',({registrations})=>{for(const r of registrations)if(!r.isDeleted&&r.scopeURL===o+'/')regId=r.registrationId;});await cdp.send('ServiceWorker.enable');await p.reload();await p.getByRole('button',{name:'开启完成提醒'}).click();await p.getByText('已开启',{exact:true}).waitFor();ok('user gesture, real service worker activation, VAPID key and authenticated enrollment');
let delivered;app.webCompletion.send=async(sub,body)=>{assert.equal(sub.endpoint,s.endpoint);delivered=body;return 201;};await p.getByRole('button',{name:'发送测试通知'}).click();await p.getByText('测试已发给推送服务',{exact:true}).waitFor();assert.equal(delivered.test,true);assert(regId);await cdp.send('ServiceWorker.deliverPushMessage',{origin:o,registrationId:regId,data:JSON.stringify(delivered)});
await p.waitForFunction(async()=> (await(await navigator.serviceWorker.ready).getNotifications()).some(n=>n.title==='Boji Bot · 测试通知'));ok('test traverses authenticated server, then the browser worker displays a real Notification via an injected push');
const conv=app.store.ensureConversation('default','web','console');const mid=app.store.addMessage(conv.id,'assistant','fixture private text');app.webCompletion.saved({id:'test-browser-result',conversationId:conv.id,messageId:mid});await app.webCompletion.flush();assert.equal(delivered.route,'/#/chat/default');await p.goto('about:blank');await cdp.send('ServiceWorker.deliverPushMessage',{origin:o,registrationId:regId,data:JSON.stringify(delivered)});await p.goto(manage);await p.waitForFunction(async()=> (await(await navigator.serviceWorker.ready).getNotifications()).some(n=>n.data?.route==='/#/chat/default'));ok('saved result is displayed while no Boji page is open; notification carries its conversation route');
// A real user POST (not the test button and not an artificial database insert) must also call showNotification.
app.store.updateBot('default',{name:'boji1334yd'});
app.models.streamChat=async(_req,delta)=>{delta('private fragment');return 'private final';};
const realChat=await p.request.post(o+'/amb/api/bots/default/chat/stream',{data:{text:'short private question'}});
assert.equal(realChat.status(),200);assert((await realChat.text()).includes('event: done'));
await app.webCompletion.flush();assert.equal(delivered.reply,true);assert.equal(delivered.route,'/#/chat/default');assert(!JSON.stringify(delivered).includes('private'));
await cdp.send('ServiceWorker.deliverPushMessage',{origin:o,registrationId:regId,data:JSON.stringify(delivered)});
await p.waitForFunction(async tag=>(await(await navigator.serviceWorker.ready).getNotifications({tag})).some(n=>n.title==='boji1334yd 已回复'&&n.data?.route==='/#/chat/default'),delivered.tag);
ok('ordinary streamed DM shows a named system notification even with Boji open, deep links, no message body');
// No team tab or SSE listener: the POST starts a real group turn, and its saved result reaches the worker.
app.store.createBot({id:'group-helper',name:'Helper'});
const group=app.store.createGroup('private team',['default','group-helper']);
const team=await p.request.post(`${o}/amb/api/groups/${group.id}/messages`,{data:{text:'@Helper private group request'}});
assert.equal(team.status(),200);await p.goto('about:blank');
// The group dispatcher waits for five quiet seconds after the last member reply.
const deadline = Date.now() + 12000;
while (delivered.route !== '/#/group/' + group.id && Date.now() < deadline) {
  await new Promise(resolve => setTimeout(resolve, 100));
  await app.webCompletion.flush();
}
assert.equal(delivered.route,'/#/group/'+group.id);assert.equal(delivered.reply,true);
await cdp.send('ServiceWorker.deliverPushMessage',{origin:o,registrationId:regId,data:JSON.stringify(delivered)});await p.goto(manage);
await p.waitForFunction(async({tag,route})=>(await(await navigator.serviceWorker.ready).getNotifications({tag})).some(n=>n.title==='Helper 已回复'&&n.body.includes('团队会话')&&n.data?.route===route),delivered);
ok('ordinary team reply shows a named system notification with the team deep link after leaving the app');
await p.getByRole('button',{name:'关闭提醒'}).click();await p.getByText('已关闭',{exact:true}).waitFor();assert.equal(app.webCompletion.device('state',s).enabled,false);ok('disabling removes this device server-side');
// Exercise the actual click handler independently, including internal-route allowlisting and existing-window focus.
const listeners={};const navigations=[];let matches=[];const fake={location:new URL(o),navigator:{language:'zh-CN'},importScripts(){vm.runInNewContext(fs.readFileSync('ui/locales/completion.js','utf8'),{self:fake});},clients:{matchAll:async()=>matches,openWindow:async url=>navigations.push(url)},addEventListener:(t,f)=>listeners[t]=f};vm.runInNewContext(fs.readFileSync('ui/web-completion/sw.js','utf8'),{self:fake,URL});async function click(route){let task;listeners.notificationclick({notification:{data:{route},close(){}},waitUntil(p){task=p;}});await task;}
await click('https://other.invalid');await click('/#/group/example');let focused=false;matches=[{url:o+'/#/group/example',focus:async()=>{focused=true;}}];await click('/#/group/example');assert(focused);assert.deepEqual(navigations,[o+'/',o+'/#/group/example']);ok('notification click only opens same-origin conversations; existing exact window is focused');console.log(JSON.stringify({checks:checks.length,realAppleDelivery:false}));
}finally{await browser?.close();await app?.stop();if(path.dirname(fs.realpathSync(root))===fs.realpathSync(os.tmpdir())&&path.basename(root).startsWith('boji-push-browser-'))fs.rmSync(root,{recursive:true,force:true});}
