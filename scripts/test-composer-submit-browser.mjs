// Exercise real chunked HTTP SSE, not a buffered route.fulfill response.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { App } from '../dist/src/app.js';
import { loadConfig } from '../dist/src/config.js';
const { chromium } = await import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE));
const ui = path.resolve(process.env.BOJI_SUBMIT_UI_DIR || 'build/composer-submit-20261118/production-stage/build/web-ui');
const out = path.resolve(process.env.BOJI_SUBMIT_REPORT_DIR || 'build/composer-submit-20261118/submit-browser');
const baseline = process.env.BOJI_SUBMIT_BASELINE === '1';
fs.mkdirSync(out, { recursive: true });
const report = { ok: false, checks: [], errors: [], posts: [], uploads: [], unexpectedWrites: [] };
const check = (name, value = true) => { assert(value, name); report.checks.push(name); fs.writeFileSync(out + '/progress.json', JSON.stringify(report, null, 2)); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async fn => { for (let i = 0; i < 300; i++) { if (fn()) return; await wait(20); } throw Error('Fixture gate not reached'); };
let app, server, browser, page, mode = 'ok', gates = [], conversations = new Map(), deferredHistory;
const gate = () => new Promise(resolve => gates.push(resolve));
const release = () => { for (const resolve of gates.splice(0)) resolve(); };
const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
const body = async req => { const chunks = []; for await (const chunk of req) chunks.push(chunk); return Buffer.concat(chunks); };
const event = (res, name, value) => res.write(`event: ${name}\ndata: ${JSON.stringify(value)}\n\n`);
try {
  process.env.AMB_CATALOG = 'off'; process.env.AMB_PWSH_AUTO_INSTALL = '0';
  app = new App(loadConfig({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'boji-submit-')), env: { AMB_AGENT: 'off', AMB_UI_PORT: '0', AMB_UI_TOKEN: 'submit-fixture', AMB_MAGPIE_BASE_URL: 'http://127.0.0.1:9/v1', AMB_MAGPIE_API_KEY: 'fixture', AMB_DEFAULT_MODEL: 'gpt-6.1-sol' } }), { printQrToTerminal: false });
  for (const id of ['default', 'second']) {
    app.store.createBot({ id, name: id === 'default' ? '发送会话 A' : '发送会话 B', defaultModel: 'gpt-6.1-sol' });
    const conv = app.store.ensureConversation(id, 'web', 'console'); conversations.set(id, conv.id); app.store.addMessage(conv.id, 'user', 'fixture history ' + id); app.store.addMessage(conv.id, 'assistant', 'fixture answer ' + id);
  }
  await app.start(); const upstream = new URL(app.web.url);
  const proxy = (req, res) => { const request = http.request(new URL(req.url, upstream), { method: req.method, headers: { ...req.headers, host: upstream.host } }, response => { res.writeHead(response.statusCode, response.headers); response.pipe(res); }); request.on('error', error => { if (!res.headersSent) json(res, 502, { error: error.message }); else res.end(); }); req.pipe(request); };
  server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://fixture');
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname.startsWith('/amb/static/built/'))) {
        const file = url.pathname === '/' ? ui + '/index.html' : path.join(ui, url.pathname.slice('/amb/static/'.length));
        // Token query establishes the ordinary App session before serving UI.
        if (url.searchParams.has('token')) return proxy(req, res);
        res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); fs.createReadStream(file).pipe(res); return;
      }
      if (req.method === 'POST' && /\/chat\/uploads$/.test(url.pathname)) {
        const bytes = await body(req); const item = { name: decodeURIComponent(req.headers['x-upload-name']), bytes: bytes.toString('hex'), id: 'upload-' + report.uploads.length }; report.uploads.push(item);
        if (mode === 'upload-wait') await gate();
        return json(res, mode === 'upload-fail' ? 422 : 200, mode === 'upload-fail' ? { error: 'Fixture upload rejected' } : { id: item.id });
      }
      if (req.method === 'POST' && /\/chat\/stream$/.test(url.pathname)) {
        const data = JSON.parse((await body(req)).toString()), bot = url.pathname.split('/')[4], id = 'turn-' + (report.posts.length + 1), scenario = mode;
        report.posts.push({ ...data, bot, id, scenario });
        if (scenario === 'fail') return json(res, 422, { error: 'Fixture send rejected' });
        if (scenario === 'gateway-unknown') return json(res, 502, { error: 'Fixture gateway interrupted' });
        if (scenario === 'gateway-delivered') {
          deferredHistory = data.text;
          return json(res, 504, { error: 'Fixture gateway timed out after acceptance' });
        }
        if (scenario === 'delayed-headers') await gate();
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' }); res.flushHeaders();
        if (scenario === 'delayed-input' || scenario === 'reject-late') { res.write(': real HTTP heartbeat\n\n'); await gate(); }
        if (scenario === 'reject-late') { event(res, 'error', { message: 'Fixture send rejected' }); return res.end(); }
        const files = (data.uploads || []).map(id => report.uploads.find(u => u.id === id)).map(u => ({ name: u.name, size: u.bytes.length / 2, path: 'inbox/' + u.name }));
        app.store.addMessage(conversations.get(bot), 'user', data.text, undefined, { files: files.map(f => f.path) });
        event(res, 'input', { id, files });
        if (scenario === 'hold-done') { event(res, 'interim', { text: 'Fixture still running' }); await gate(); }
        const answer = 'Fixture answer ' + id;
        app.store.addMessage(conversations.get(bot), 'assistant', answer);
        event(res, 'text', { text: answer, final: true, ack: scenario === 'steer' });
        event(res, 'done', { ended: scenario !== 'hold-done' && scenario !== 'steer' }); res.end(); return;
      }
      if (!['GET', 'HEAD'].includes(req.method) && url.pathname.startsWith('/amb/api/')) { report.unexpectedWrites.push(url.pathname); return json(res, 405, { error: 'Unexpected fixture write' }); }
      proxy(req, res);
    } catch (error) { report.errors.push(error.message); if (!res.headersSent) json(res, 500, { error: error.message }); else res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, args: ['--no-proxy-server', '--mute-audio'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(() => { localStorage.setItem('amb-lang', 'zh-CN'); localStorage.setItem('amb-theme', 'dark'); });
  await context.request.get(origin + '/?token=submit-fixture'); page = await context.newPage(); page.setDefaultTimeout(12000); page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(origin + '/#/chat/default', { waitUntil: 'domcontentloaded' });
  const textarea = () => page.locator('.composer textarea');
  const draft = async (text, files = 0) => { await page.waitForFunction(t => document.querySelector('.composer textarea')?.value === t, text); await page.waitForFunction(n => document.querySelectorAll('.composer-attachment').length === n, files); };
  const marker = (name = 'A') => page.locator('.side-list button.thread').filter({ hasText: '发送会话 ' + name }).locator('.has-draft');
  const open = async id => { await page.evaluate(value => { location.hash = '/chat/' + value; }, id); await page.waitForFunction(value => location.hash === '#/chat/' + value && document.querySelector('.chat .head-identity')?.textContent.includes(value === 'default' ? '发送会话 A' : '发送会话 B'), id); await textarea().waitFor(); };
  const click = () => page.locator('.composer button.send:not(.stop)').click();
  const quiet = () => page.locator('.chat-turn-status').waitFor({ state: 'detached' });
  const file = (name, text) => ({ name, mimeType: 'text/markdown', buffer: Buffer.from(text) });
  const addFiles = (...files) => page.locator('.composer input[type=file]').setInputFiles(files);
  const bubble = t => page.locator('.msg-row.user').getByText(t, { exact: true });
  const reload = () => page.reload({ waitUntil: 'domcontentloaded' });
  await textarea().waitFor();
  const original = '我发现数据好像都下降了，没错吧。';
  mode = 'delayed-input'; await textarea().fill(original); await marker().waitFor(); await textarea().press('Enter'); await until(() => gates.length);
  await wait(500); report.beforeFirstInput = { draft: await textarea().inputValue(), posts: report.posts.length };
  await page.screenshot({ path: out + '/before-ack.png' });
  if (baseline) {
    check('Reproduced: sent message remains until first input SSE event', report.beforeFirstInput.draft === original);
    release(); await draft(''); check('Baseline eventually clears after the acknowledgement');
  } else {
    await draft(''); await marker().waitFor({ state: 'detached' }); await bubble(original).waitFor();
    check('Enter clears the input and sidebar draft before the first SSE acknowledgement; keeps the sent bubble');
    await textarea().fill(original); release(); await quiet(); await draft(original); await reload(); await draft(original);
    check('Delayed acceptance and refresh preserve intentionally retyped identical text');

    const navigating = '点击发送后立刻切换'; mode = 'delayed-headers';
    await textarea().fill(navigating); await click(); await until(() => gates.length); await draft(''); await marker().waitFor({ state: 'detached' });
    await open('second'); await textarea().fill('B 会话草稿'); await marker('B').waitFor(); release();
    await until(() => app.store.listMessages(conversations.get('default')).some(m => m.content === navigating));
    await open('default'); await draft(''); await bubble(navigating).waitFor(); await reload(); await draft(''); await bubble(navigating).waitFor();
    check('Click clears before response headers; switching back and refreshing do not resurrect the delivered text', await marker().count() === 0 && await marker('B').count() === 1);

    const old = file('旧附件.md', '# 原文件\n' + '原样上传'.repeat(48_000)), next = file('新附件.md', '# 下一条的文件');
    mode = 'upload-wait'; await addFiles(old); await draft('', 1); await marker().waitFor(); const postsBeforeUpload = report.posts.length;
    const network = await page.context().newCDPSession(page);
    await network.send('Network.enable');
    await network.send('Network.emulateNetworkConditions', {offline:false,latency:0,downloadThroughput:-1,uploadThroughput:128_000});
    await click();
    await page.waitForFunction(() => {
      const bar = document.querySelector('.composer-upload progress');
      return bar?.value > 0 && bar.value < 100 && document.querySelector('.composer-upload').textContent.includes('约剩');
    });
    check('Throttled native upload shows intermediate byte progress and an ETA');
    await until(() => gates.length); await network.detach();
    await draft(''); await marker().waitFor({ state: 'detached' });
    check('Attachment-only send detaches the file and its sidebar marker before upload completes', report.posts.length === postsBeforeUpload);
    const progress = page.getByRole('progressbar', { name: /旧附件/ });
    await progress.waitFor();
    await page.waitForFunction(() => document.querySelector('.composer-upload progress')?.value === 100);
    check('Upload progress reaches 100 percent before the server acknowledges the file', (await page.locator('.composer-upload').innerText()).includes('正在确认'));
    await addFiles(next); await textarea().fill('上传时新写的草稿'); release(); await until(() => report.posts.length === postsBeforeUpload + 1); await quiet();
    await draft('上传时新写的草稿', 1); await reload(); await draft('上传时新写的草稿', 1);
    check('Only the submitted bytes are uploaded; a new attachment and text survive acceptance and refresh', report.uploads.at(-1).bytes === old.buffer.toString('hex') && report.posts.at(-1).uploads[0] === report.uploads.at(-1).id && (await page.locator('.composer-attachment').innerText()).includes(next.name));
    await page.locator('.composer-attachment button').click();

    mode = 'upload-fail'; const postsBeforeFailure = report.posts.length;
    await textarea().fill('上传失败保留文字和附件'); await addFiles(old); await click();
    await until(() => report.uploads.length === 2); await draft('上传失败保留文字和附件', 1); await marker().waitFor();
    check('A failed upload restores the original text and file without posting chat', report.posts.length === postsBeforeFailure);
    await page.locator('.composer-attachment button').click();

    mode = 'fail'; await textarea().fill('服务端明确拒绝'); await click(); await until(() => report.posts.at(-1).scenario === 'fail');
    await quiet(); await draft('服务端明确拒绝'); await marker().waitFor();
    check('A definite HTTP rejection restores the untouched draft');

    mode = 'reject-late'; await textarea().fill('较早失败的问题'); await addFiles(old); await click(); await until(() => gates.length);
    await draft(''); await textarea().fill('失败期间写的下一条'); release(); await page.locator('.composer-recovery').getByText('较早失败的问题', { exact: true }).waitFor();
    await draft('失败期间写的下一条'); await reload(); await draft('失败期间写的下一条');
    await page.locator('.composer-recovery button').click(); await draft('失败期间写的下一条\n\n较早失败的问题', 1);
    check('Late rejection retains the new draft and keeps old file bytes recoverable after refresh');
    await page.locator('.composer-attachment button').click();

    mode = 'gateway-unknown'; const unresolved = '网关断开未确认，不能重发';
    await textarea().fill(unresolved); await click(); await page.locator('.composer-recovery').getByText(unresolved, { exact: true }).waitFor();
    await draft(''); await reload(); await draft(''); await marker().waitFor({ state: 'detached' });
    check('An ambiguous 502 never silently prefills or retries the sent text', report.posts.filter(p => p.text === unresolved).length === 1);
    await page.locator('.composer-recovery button').click(); await draft(unresolved);

    mode = 'gateway-delivered'; const delivered = '网关超时但服务端已接收';
    await textarea().fill(delivered); await click(); await page.locator('.composer-recovery').getByText(delivered, { exact: true }).waitFor();
    assert.equal(deferredHistory, delivered); app.store.addMessage(conversations.get('default'), 'user', deferredHistory);
    await reload(); await draft(''); await bubble(delivered).waitFor(); await page.locator('.composer-recovery').waitFor({ state: 'detached' });
    check('Fresh delivery evidence after an ambiguous 504 retires the backup and leaves the sent bubble', report.posts.filter(p => p.text === delivered).length === 1);

    mode = 'hold-done'; await textarea().fill('第一条运行中的消息'); await click(); await until(() => gates.length);
    await draft(''); await page.locator('.msg-row.assistant p').filter({hasText: /^Fixture still running$/}).first().waitFor();
    mode = 'steer'; await textarea().fill('运行中追加的问题'); await click();
    await draft(''); await marker().waitFor({ state: 'detached' }); await until(() => report.posts.at(-1).scenario === 'steer');
    release(); await quiet();
    check('Appending a message mid-turn also clears the input and sends exactly once', report.posts.filter(p => p.text === '运行中追加的问题').length === 1);

    const legacy = '旧版送达但未清理的草稿', conv = conversations.get('default'), afterId = app.store.listMessages(conv).at(-1).id;
    app.store.addMessage(conv, 'user', legacy);
    const seedLegacy = revision => page.evaluate(({ legacy, revision, afterId }) => {
      const prefix = 'amb-composer-draft-v1:', key = prefix + sessionStorage.getItem(prefix + 'tab') + ':' + JSON.stringify(['chat', 'default']);
      sessionStorage.setItem(key, JSON.stringify({ text: legacy, textRevision: revision, attachments: [], submissions: [{ id: 'fixture-legacy', at: Date.now(), afterId, texts: [legacy], liveIds: [], draft: { text: legacy, textRevision: 3, skillsRevision: 0, attachments: [] } }] }));
    }, { legacy, revision, afterId });
    await seedLegacy(3); await reload(); await draft(''); await bubble(legacy).waitFor(); await marker().waitFor({ state: 'detached' });
    check('Old residue with a matching saved receipt is reconciled without touching chat history');
    await seedLegacy(4); await reload(); await draft(legacy); await marker().waitFor();
    check('Old history does not remove a fresh draft with the same text and a different revision');
    check('Exactly one chat POST for each attempted submit', report.posts.length === 9);
  }
  check('No real model or unexpected mutating endpoints were invoked', report.unexpectedWrites.length === 0);
  check('No browser or HTTP fixture errors', report.errors.length === 0); report.ok = true;
} catch (error) { report.errors.push(error.stack || error.message); if (page) await page.screenshot({ path: out + '/failure.png' }).catch(() => {}); }
finally { release(); await browser?.close(); server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve)); await app?.stop(); fs.writeFileSync(out + '/browser-report.json', JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2)); }
if (!report.ok) process.exitCode = 1;
