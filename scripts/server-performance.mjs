import fs from "node:fs/promises";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const config = JSON.parse(input);
input = "";
const playwright = await import("playwright").catch(error => {
  if (!process.env.BOJI_PLAYWRIGHT_MODULE) throw error;
  return import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href);
});
const base = config.url.replace(/\/$/, "");
const report = { measuredAt: new Date().toISOString(), mode: config.label, runs: [], errors: [], failures: [], desktopControlled: false, modelRequests: 0 };
let browser;
try {
  browser = await playwright.chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  page.setDefaultNavigationTimeout(90_000);
  page.on("pageerror", error => report.errors.push({ name: error.name, message: error.message.slice(0, 250) }));
  page.on("response", response => {
    if (response.status() >= 400) report.failures.push({ path: new URL(response.url()).pathname, status: response.status() });
  });
  let started = performance.now();
  await page.goto(base + "/", { waitUntil: "domcontentloaded" });
  await page.getByLabel("访问令牌", { exact: true }).waitFor();
  report.loginPageMs = Math.round(performance.now() - started);
  await page.getByLabel("访问令牌", { exact: true }).fill(config.token);
  config.token = "";
  async function ready() {
    await page.locator(".app").waitFor();
    if (config.botName) await page.getByText(config.botName, { exact: true }).first().waitFor();
    await page.locator(".chat-skel").waitFor({ state: "detached" });
    await page.waitForLoadState("load");
  }
  async function snapshot(label, elapsedMs) {
    const timing = await page.evaluate(() => ({
      navigation: performance.getEntriesByType("navigation").map(e => ({ ttfb: e.responseStart, domReady: e.domContentLoadedEventEnd, load: e.loadEventEnd, transferSize: e.transferSize, decodedSize: e.decodedBodySize }))[0],
      resources: performance.getEntriesByType("resource").map(e => ({ path: new URL(e.name).pathname, kind: e.initiatorType, start: Math.round(e.startTime), ms: Math.round(e.duration), transferSize: e.transferSize, encodedSize: e.encodedBodySize, decodedSize: e.decodedBodySize, responseStart: Math.round(e.responseStart) })),
      paint: performance.getEntriesByType("paint").map(e => ({ name: e.name, ms: Math.round(e.startTime) })),
      assets: [...document.querySelectorAll("script[src], link[rel=stylesheet]")].map(e => e.getAttribute("src") || e.getAttribute("href")),
    }));
    report.runs.push({ label, readyMs: Math.round(elapsedMs), ...timing });
    const r = timing.resources;
    console.log(JSON.stringify({ label, readyMs: Math.round(elapsedMs), requests: r.length, transferredKiB: Math.round(r.reduce((n,e) => n + e.transferSize, 0) / 1024), decodedKiB: Math.round(r.reduce((n,e) => n + e.decodedSize, 0) / 1024), navigation: timing.navigation, latest: [...r].sort((a,b) => b.start + b.ms - a.start - a.ms).slice(0, 8) }));
  }
  started = performance.now();
  await page.getByRole("button", { name: "进入", exact: true }).click();
  await ready();
  await snapshot("authenticated-cold", performance.now() - started);
  for (let i = 1; i <= 2; i++) {
    started = performance.now();
    await page.reload({ waitUntil: "domcontentloaded" });
    await ready();
    await snapshot("authenticated-warm-" + i, performance.now() - started);
  }
  if (config.verifySettings) {
    await page.goto(base + "/#/settings/providers", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "编辑", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    assert.equal(await dialog.getByLabel("API Key", { exact: true }).inputValue(), "");
    assert.ok(await dialog.getByLabel("API Base URL", { exact: true }).inputValue());
    assert.equal(await dialog.locator(".custom-model-trigger").count(), 1);
    await dialog.locator(".custom-model-trigger").click();
    await page.getByRole("listbox").waitFor();
    assert.ok(await page.getByRole("option").filter({ hasText: "gpt-image" }).count());
    assert.ok(await page.getByRole("option").filter({ hasText: "gpt-6" }).count());
    if (config.expectedModels) assert.equal(await page.locator('[role="option"][aria-selected="true"]').count(), config.expectedModels);
    await page.screenshot({ path: path.join(path.dirname(config.output), "public-model-selection.png"), fullPage: true, animations: "disabled" });
    await page.locator(".custom-model-pop .foot button").click();
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await page.goto(base + "/#/chat/default", { waitUntil: "domcontentloaded" });
    await page.getByRole("textbox", { name: "消息", exact: true }).waitFor();
    report.uiChecks = ["Provider URL retained", "API Key remains masked", "One model selector contains chat and image models", "Selected model count retained", "Chat composer available"];
  }
  report.ok = report.errors.length === 0 && report.failures.length === 0;
} catch (error) {
  report.ok = false;
  report.error = { name: error.name, message: error.message.slice(0, 500) };
  process.exitCode = 1;
} finally {
  config.token = "";
  await browser?.close();
  await fs.mkdir(path.dirname(config.output), { recursive: true });
  await fs.writeFile(config.output, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ ok: report.ok, loginPageMs: report.loginPageMs, errors: report.errors, failures: report.failures, error: report.error, output: config.output }));
}
