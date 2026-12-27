// Verify a built UI against an isolated macOS snapshot, without a live agent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {App} from '../dist/src/app.js';
import {loadConfig} from '../dist/src/config.js';

const {chromium} = await import(process.env.BOJI_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href : 'playwright');
const ui = path.resolve(process.env.BOJI_MEMORY_UI_DIR || 'build/web-ui');
const out = path.resolve(process.env.BOJI_MEMORY_REPORT_DIR || 'build/host-memory-browser');
fs.mkdirSync(out, {recursive: true});
const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'boji-memory-'));
const token = 'local-memory-fixture';
process.env.AMB_CATALOG = 'off';
process.env.AMB_PWSH_AUTO_INSTALL = '0';
const app = new App(loadConfig({dataDir: storage, env: {
  AMB_AGENT: 'off', AMB_UI_PORT: '0', AMB_UI_TOKEN: token,
  AMB_MAGPIE_BASE_URL: 'http://127.0.0.1:9/v1', AMB_MAGPIE_API_KEY: 'fixture',
  AMB_DEFAULT_MODEL: 'gpt-6.1-sol',
}}), {printQrToTerminal: false});
const gib = 1024 ** 3;
const halfDay = 12 * 60 * 60_000;
const noon = Date.parse('2026-11-23T12:00:00+08:00');
const disk = {totalBytes: 255_716_540_416, usedBytes: 56_400_000_000};
let snapshot = {totalBytes: 8 * gib, usedBytes: 5.5 * gib, disk, sampledAt: noon - halfDay, nextSampleAt: noon};
const report = {ok: false, checks: [], errors: [], snapshotReads: 0};
const check = (name, condition = true) => {assert.ok(condition, name); report.checks.push(name);};
let browser, page;
try {
  app.store.createBot({id: 'default', name: '内存验收机器人'});
  app.store.createBot({id: 'second', name: '成员乙'});
  const group = app.store.createGroup('内存验收群', ['default', 'second']);
  await app.start();
  const origin = new URL(app.web.url).origin;
  browser = await chromium.launch({headless: true, args: ['--no-proxy-server']});
  const context = await browser.newContext({viewport: {width: 1440, height: 940}, timezoneId: 'Asia/Shanghai'});
  await context.addInitScript(() => {localStorage.setItem('amb-lang', 'zh-CN'); localStorage.setItem('amb-theme', 'dark');});
  await context.request.get(origin + '/?token=' + token);
  await context.route(origin + '/', route => route.fulfill({path: path.join(ui, 'index.html'), contentType: 'text/html'}));
  await context.route('**/amb/static/built/**', route => route.fulfill({path: path.join(ui, new URL(route.request().url()).pathname.slice('/amb/static/'.length))}));
  await context.route('**/amb/static/host-memory.json', route => {
    report.snapshotReads++;
    return route.fulfill({json: snapshot});
  });
  const status = await context.request.get(origin + '/amb/api/status').then(response => response.json());
  await context.route('**/amb/api/bootstrap?**', route => route.fulfill({json: {version: 1, data: {'/status': {...status, platform: 'darwin'}}}}));
  await context.route('**/amb/api/status', route => route.fulfill({json: {...status, platform: 'darwin'}}));
  page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => report.errors.push(error.message));
  const start = noon - 180_000;
  await page.clock.install({time: start});
  await page.goto(origin + '/#/chat/default', {waitUntil: 'domcontentloaded'});
  const ram = page.locator('.chat-head .host-meter[data-resource="ram"][role="meter"]');
  const diskMeter = page.locator('.chat-head .host-meter[data-resource="disk"][role="meter"]');
  await diskMeter.waitFor();
  check('Direct chat displays RAM and startup disk with their own capacity scales',
    await ram.getAttribute('aria-valuenow') === '69' && await ram.locator('.host-meter-usage').innerText() === '5.5 / 8 GB'
    && await diskMeter.getAttribute('aria-valuenow') === '22' && await diskMeter.locator('.host-meter-usage').innerText() === '56.4 / 255.7 GB');
  check('Both hover labels include the same sampling time', /69%.*00:00/.test(await ram.getAttribute('title'))
    && /22%.*00:00/.test(await diskMeter.getAttribute('title')));
  check('The two meters share one snapshot fetch', report.snapshotReads === 1);
  const fit = async (label) => {
    check(label, await page.locator('.chat-head .host-resources').evaluate(el => {
      const header = el.closest('.chat-head');
      const bounds = header.getBoundingClientRect();
      const meters = Array.from(el.querySelectorAll('.host-meter'));
      const boxes = meters.map(meter => meter.getBoundingClientRect());
      const overlaps = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
      return meters.length === 2 && boxes[0].right < boxes[1].left
        && meters.every((meter, i) => {
          const box = boxes[i];
          return box.width > 0 && meter.querySelector('.host-meter-track').getBoundingClientRect().width > 0
            && box.left >= bounds.left && box.right <= bounds.right + 1 && box.right <= innerWidth + 1
            && box.top >= bounds.top && box.bottom <= bounds.bottom + 1
            && !Array.from(header.querySelectorAll('.head-bot, .chat-head-controls button')).some(control => overlaps(box, control.getBoundingClientRect()));
        });
    }));
  };
  await fit('Both meters fit in the desktop direct header without overlapping controls');
  await page.locator('.chat-head').screenshot({path: path.join(out, 'desktop-header.png')});
  await page.locator('button.thread', {has: page.getByText('内存验收群', {exact: true})}).click();
  await page.locator('[data-screen="group"] .chat-head .host-resources').waitFor();
  check('Switching to a group reuses both values', await ram.getAttribute('aria-valuenow') === '69'
    && await diskMeter.getAttribute('aria-valuenow') === '22' && report.snapshotReads === 1);
  await fit('Both meters fit in the desktop group header');
  const resize = async width => {
    await page.setViewportSize({width, height: 840});
    if (width <= 600) await page.waitForFunction(() => document.querySelector('.main').getBoundingClientRect().width >= innerWidth - 1);
  };
  for (const width of [1100, 768, 390, 320]) {
    await resize(width);
    await fit(`The group meters fit at ${width}px`);
  }
  await page.evaluate(() => {location.hash = '#/chat/default';});
  await page.locator('[data-screen="chat"] .chat-head .host-resources').waitFor();
  check('Returning to the direct chat does not refetch', report.snapshotReads === 1);
  for (const width of [320, 390, 601, 768, 1100]) {
    await resize(width);
    await fit(`The direct meters fit at ${width}px`);
  }
  await resize(390);
  await page.locator('.chat-head').screenshot({path: path.join(out, 'mobile-header.png')});
  await page.clock.fastForward(noon + 1 - await page.evaluate(() => Date.now()));
  check('No polling before the scheduled sample is ready', report.snapshotReads === 1);
  const firstRefresh = page.waitForResponse('**/amb/static/host-memory.json');
  await page.clock.fastForward(5_000);
  await firstRefresh;
  await page.locator('.host-meter[data-resource="disk"][data-stale="true"]').waitFor();
  check('A delayed sample keeps both previous values marked as stale', report.snapshotReads === 2
    && await ram.getAttribute('data-stale') === 'true' && await diskMeter.getAttribute('aria-valuenow') === '22');
  snapshot = {totalBytes: 8 * gib, usedBytes: 6 * gib, disk: {...disk, usedBytes: 64_000_000_000}, sampledAt: noon + 2000, nextSampleAt: noon + halfDay};
  const secondRefresh = page.waitForResponse('**/amb/static/host-memory.json');
  await page.clock.fastForward(5 * 60_000 + 50);
  await secondRefresh;
  await page.locator('.host-meter[data-resource="disk"][aria-valuenow="25"]:not([data-stale])').waitFor();
  check('Both values update without a page reload', report.snapshotReads === 3
    && await ram.locator('.host-meter-usage').innerText() === '6 / 8 GB'
    && await diskMeter.locator('.host-meter-usage').innerText() === '64 / 255.7 GB');
  delete snapshot.disk;
  await page.reload({waitUntil: 'domcontentloaded'});
  await ram.waitFor();
  check('A legacy RAM-only snapshot still displays the RAM bar', report.snapshotReads === 4 && await diskMeter.count() === 0);
  check('No browser exceptions', report.errors.length === 0);
  report.ok = true;
} catch (error) {
  report.failure = String(error.stack || error);
  if (page && !page.isClosed()) {
    report.screen = await page.locator('body').innerText().then(text => text.slice(0, 500)).catch(() => '');
    await page.screenshot({path: path.join(out, 'failure.png'), timeout: 5000}).catch(() => {});
  }
  process.exitCode = 1;
} finally {
  await browser?.close();
  await app.stop();
  fs.writeFileSync(path.join(out, 'browser-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}
