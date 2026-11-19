/** Opt-in headless UI smoke test with a local fixture API. No desktop UI control. */
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { App } from "../dist/src/app.js";
import { loadConfig } from "../dist/src/config.js";
const playwright = await import("playwright").catch((e) => {
  if (!process.env.BOJI_PLAYWRIGHT_MODULE) throw e;
  return import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href);
});
const output = path.resolve("test-results/custom-ui"); await fs.mkdir(output, { recursive: true });
const server = http.createServer((req, res) => {
  if (!req.url.endsWith("/models")) return res.writeHead(404).end();
  if (req.url === "/models") return res.writeHead(200, { "content-type": "text/html" }).end("<title>Login</title>");
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "gpt-6.1-sol" }, { id: "gpt-image-2" }] }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const vendor = "http://127.0.0.1:" + server.address().port;
process.env.AMB_LANG = "zh-CN"; process.env.AMB_CATALOG = "off";
const app = new App(loadConfig({ dataDir: path.join(output, "data-" + Date.now()), env: { AMB_UI_PORT: "0", AMB_AGENT: "off", AMB_WEIXIN_API_BASE: "http://127.0.0.1:9" } }), { printQrToTerminal: false });
let browser; let page; const errors = [];
try {
  await app.start();
  browser = await playwright.chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1400, height: 1100 }, locale: "zh-CN", reducedMotion: "reduce" });
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(app.web.url);
  await page.getByRole("button", { name: "使用自己的 API Key", exact: true }).click();
  await page.getByRole("button", { name: "填写自己的 URL 和 Key", exact: true }).click();
  await page.getByLabel("服务名称", { exact: true }).fill("Local UI fixture");
  await page.getByLabel("API Base URL", { exact: true }).fill(vendor);
  await page.getByLabel("API Key", { exact: true }).fill("fixture-ui-only-key");
  await page.getByRole("button", { name: "读取模型列表", exact: true }).click();
  await page.getByText("发现 2 个模型：", { exact: false }).waitFor();
  assert.equal(await page.getByLabel("API Base URL", { exact: true }).inputValue(), vendor + "/v1");
  await page.screenshot({ path: path.join(output, "onboarding-form.png"), fullPage: true });
  await page.getByRole("button", { name: "验证并保存", exact: true }).click();
  await page.getByRole("button", { name: "开始对话", exact: true }).click();
  await page.locator(".app").waitFor();
  const p = app.customProviders.list()[0];
  assert.equal(app.config.llm.defaultModel, p.id + "/gpt-6.1-sol");
  await page.goto(app.web.url + "#/settings/providers");
  await page.locator("#set-custom-image-model button.pick").waitFor();
  await page.locator("#set-custom-image-model button.pick").click();
  await page.getByRole("option").filter({ hasText: "gpt-image-2" }).click();
  await page.waitForFunction(() => !document.querySelector('[aria-expanded="true"].pick'));
  assert.equal(app.config.media.imageModel, p.id + "/gpt-image-2");
  await page.screenshot({ path: path.join(output, "model-services.png"), fullPage: true });
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  assert.equal(await page.getByLabel("API Key", { exact: true }).inputValue(), "");
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  await page.goto(app.web.url + "#/bot/default/settings");
  await page.locator("#bot-image-model button").click();
  await page.getByRole("option").filter({ hasText: "gpt-image-2" }).click();
  await page.waitForFunction(() => !document.querySelector('[aria-expanded="true"].pick'));
  assert.equal(app.store.getBot("default").settings.media.imageModel, p.id + "/gpt-image-2");
  await page.locator("#bot-image-model").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(output, "bot-models.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(app.web.url + "#/settings/providers");
  await page.getByRole("button", { name: "添加模型服务", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(overflow, false);
  await page.screenshot({ path: path.join(output, "mobile-form.png"), fullPage: true });
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(output, "report.json"), JSON.stringify({ ok: true, checks: ["onboarding", "model discovery", "credential privacy", "global image selection", "per-bot image selection", "mobile layout"], pageErrors: errors }, null, 2));
  console.log(JSON.stringify({ ok: true, output }));
} catch (e) {
  console.error(JSON.stringify({ pageErrors: errors, url: page?.url() }));
  if (page) { await page.screenshot({ path: path.join(output, "failure.png"), fullPage: true }).catch(() => {}); console.error((await page.locator("body").innerText()).slice(0, 4500)); }
  throw e;
} finally {
  await browser?.close(); await app.stop(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
}
