/** Real browser image acceptance. Explicit opt-in; one message, no retries or model changes. Credentials only on stdin. */
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const config = JSON.parse(raw);
raw = '';
assert.equal(config.send, true, 'A real image request requires explicit send:true');
assert.match(config.botId, /^[\w-]+$/);
assert.ok(config.expectedModel && config.prompt && config.token);
const base = config.url.replace(/\/$/, '');
const output = path.resolve(config.output);
await fs.mkdir(output, {recursive:true});
const report = {
  ok:false, checkedAt:new Date().toISOString(), botId:config.botId,
  expectedModel:config.expectedModel, prompt:config.prompt,
  chatPostRequests:0, chatHistoryChanged:false, modelChanged:false,
  originalRejectedPromptRetried:false, automaticRetries:false,
  desktopControlled:false, checks:[], networkErrors:[], pageErrors:[], imageResponses:[],
};
const playwright = await import('playwright').catch(error => {
  if (!process.env.BOJI_PLAYWRIGHT_MODULE) throw error;
  return import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href);
});
let browser, page, phase = 'launch';
let sendAllowed = false;
const check = (name, condition = true) => { assert.ok(condition, name); report.checks.push(name); };
const phaseStart = name => { phase = name; console.log('IMAGE_E2E_PHASE',name); };
const getJson = async (context, suffix) => {
  const response = await context.request.get(base + '/amb/api' + suffix);
  assert.equal(response.status(),200,'Authenticated API '+suffix);
  return response.json();
};
try {
  browser = await playwright.chromium.launch({headless:true});
  const context = await browser.newContext({viewport:{width:1440,height:1050},locale:'zh-CN',colorScheme:'dark'});
  page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror',error => report.pageErrors.push(error.message));
  page.on('response',response => {
    const pathname = new URL(response.url()).pathname;
    if (response.status() >= 400) report.networkErrors.push({path:pathname,status:response.status()});
    if (pathname.includes('/conversations/') && pathname.endsWith('/file')) {
      report.imageResponses.push({status:response.status(),mime:response.headers()['content-type']});
    }
  });
  await page.route('**/amb/api/bots/**',route => {
    const request = route.request();
    if (request.method() === 'GET') return route.continue();
    const pathname = new URL(request.url()).pathname;
    if (pathname === `/amb/api/bots/${config.botId}/chat/stream` && request.method() === 'POST' && sendAllowed && report.chatPostRequests === 0) {
      const body = request.postDataJSON();
      assert.equal(body.text,config.prompt,'The typed prompt must remain unchanged');
      report.chatPostRequests++;
      report.chatHistoryChanged = true;
      return route.continue();
    }
    report.unexpectedBotWrite = {method:request.method(),path:pathname};
    return route.abort();
  });
  phaseStart('login');
  await page.goto(base+'/',{waitUntil:'domcontentloaded',timeout:45000});
  await page.getByLabel('访问令牌',{exact:true}).fill(config.token);
  config.token = '';
  await page.getByRole('button',{name:'进入',exact:true}).click();
  await page.locator('.app').waitFor();
  check('Password login succeeds without putting the token in the URL',new URL(page.url()).search === '');

  phaseStart('read-current-bot');
  const [{bot}, before, agent] = await Promise.all([
    getJson(context,`/bots/${config.botId}`),
    getJson(context,`/bots/${config.botId}/chat`),
    getJson(context,'/agent'),
  ]);
  report.botName = bot.name;
  report.modelBefore = before.model || bot.defaultModel || '';
  report.previousImageMessageCount = before.messages.filter(message => message.files?.some(file => file.image)).length;
  check('The existing image bot still uses the expected image model',report.modelBefore === config.expectedModel);
  check('The target chat is idle before the test',!before.live?.length && !agent.busy?.includes(config.botId));
  const previousMaxId = Math.max(0,...before.messages.map(message => message.id));
  await page.goto(base+`/#/chat/${config.botId}`,{waitUntil:'domcontentloaded'});
  const composer = page.locator('.composer textarea');
  await composer.waitFor();
  await page.locator('.chat-skel').waitFor({state:'detached'});
  await page.waitForFunction(model => document.querySelector('.composer-model')?.textContent.includes(model),config.expectedModel.split('/').at(-1));
  check('The browser composer shows the selected image model', (await page.locator('.composer-model').innerText()).includes(config.expectedModel.split('/').at(-1)));

  phaseStart('send-one-image-message');
  report.startedAt = new Date().toISOString();
  const started = performance.now();
  await composer.fill(config.prompt);
  sendAllowed = true;
  const streamPromise = page.waitForResponse(response => new URL(response.url()).pathname === `/amb/api/bots/${config.botId}/chat/stream` && response.request().method() === 'POST',{timeout:30000});
  await page.locator('.composer button.send').click();
  const stream = await streamPromise;
  assert.equal(stream.status(),200,'Chat stream status');
  // Inspect the application's completed state, not Playwright response.finished():
  // intercepted SSE requests can stay pending in the driver after the UI has finished.
  await page.waitForFunction(() => {
    const composer = document.querySelector('.composer');
    return composer?.querySelector('textarea')?.value === '' &&
      !!composer.querySelector('button.send:not(.stop)') &&
      !composer.querySelector('button.stop');
  }, undefined, {timeout:300000});
  sendAllowed = false;
  report.browserTurnCompleted = true;
  report.durationMs = Math.round(performance.now()-started);
  check('Exactly one real chat request was sent',report.chatPostRequests === 1);
  const fresh = await getJson(context,`/bots/${config.botId}/chat`);
  const added = fresh.messages.filter(message => message.id > previousMaxId);
  const newUsers = added.filter(message => message.role === 'user' && message.content === config.prompt);
  const answer = added.findLast(message => message.role === 'assistant');
  report.addedMessageCount = added.length;
  report.answerId = answer?.id;
  report.answerText = answer?.content;
  report.files = answer?.files?.map(file => ({path:file.path,name:file.name,size:file.size,image:file.image,gone:file.gone}));
  check('The test prompt is saved once in the real image bot chat',newUsers.length === 1);
  check('The completed chat answer includes a delivered image file',answer?.files?.some(file => file.image && !file.gone));

  phaseStart('verify-visible-image');
  const picture = page.locator('.msg-files .msg-img img').last();
  await picture.scrollIntoViewIfNeeded();
  await picture.waitFor({state:'visible'});
  await picture.evaluate(async image => {if(!image.complete)await new Promise((resolve,reject)=>{image.addEventListener('load',resolve,{once:true});image.addEventListener('error',reject,{once:true});});});
  report.image = await picture.evaluate(image => ({width:image.naturalWidth,height:image.naturalHeight,complete:image.complete}));
  check('The actual chat displays a decoded nonempty image',report.image.complete && report.image.width > 0 && report.image.height > 0);
  const imageUrl = await picture.getAttribute('src');
  const image = await context.request.get(base + imageUrl);
  check('The authenticated image download returns HTTP 200',image.status() === 200 && image.headers()['content-type']?.startsWith('image/'));
  const imageBytes = await image.body();
  report.image.bytes = imageBytes.length;
  await fs.writeFile(path.join(output,'chat-kitten.png'),imageBytes);
  await page.screenshot({path:path.join(output,'image-chat-success.png'),fullPage:true});

  phaseStart('verify-after-refresh');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('.composer textarea').waitFor();
  await page.locator('.chat-skel').waitFor({state:'detached'});
  const refreshed = page.locator('.msg-files .msg-img img').last();
  await refreshed.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => {const image=[...document.querySelectorAll('.msg-files .msg-img img')].at(-1);return image?.complete && image.naturalWidth > 0;});
  const afterReload = await getJson(context,`/bots/${config.botId}/chat`);
  check('The generated image remains visible after refreshing the page',await refreshed.isVisible() && afterReload.messages.some(message => message.id === report.answerId && message.files?.length));
  check('The selected image model was not changed',afterReload.model === before.model);
  check('No extra chat requests or bot configuration writes occurred',report.chatPostRequests === 1 && !report.unexpectedBotWrite);
  await page.screenshot({path:path.join(output,'image-chat-after-refresh.png'),fullPage:true});
  report.ok = true;
} catch(error) {
  report.phase = phase;
  report.error = error?.message || String(error);
  await page?.screenshot({path:path.join(output,'image-chat-failure.png'),fullPage:true}).catch(()=>{});
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await fs.writeFile(path.join(output,'image-chat-report.json'),JSON.stringify(report,null,2)+'\n');
  await browser?.close();
}
console.log(JSON.stringify(report));
