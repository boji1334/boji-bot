/** Uses a local App and the real group model endpoint with a fixture catalog. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { App } from "../dist/src/app.js";
import { loadConfig } from "../dist/src/config.js";

const { chromium } = await import(process.env.BOJI_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href : "playwright");
const ui = path.resolve(process.env.BOJI_CHAT_UI_DIR || "build/web-ui");
const storage = fs.mkdtempSync(path.join(os.tmpdir(), "boji-group-model-"));
const token = "local-group-model-fixture";
process.env.AMB_CATALOG = "off";
process.env.AMB_PWSH_AUTO_INSTALL = "0";
const app = new App(loadConfig({ dataDir: storage, env: {
  AMB_AGENT: "off", AMB_UI_PORT: "0", AMB_UI_TOKEN: token,
  AMB_MAGPIE_BASE_URL: "http://127.0.0.1:9/v1", AMB_MAGPIE_API_KEY: "fixture",
  AMB_DEFAULT_MODEL: "gpt-6.1-sol",
} }), { printQrToTerminal: false });
const report = { ok: false, checks: [], errors: [] };
const check = (name, condition = true) => { assert.ok(condition, name); report.checks.push(name); };
let browser;
try {
  app.store.createBot({ id: "default", name: "成员甲" });
  app.store.createBot({ id: "second", name: "成员乙" });
  const group = app.store.createGroup("模型选择验收", ["default", "second"]);
  const direct = app.store.ensureConversation("default", "web", "console");
  app.store.setConversationModel(direct.id, "gpt-6.1-sol");
  await app.start();
  const origin = new URL(app.web.url).origin;
  const route = origin + "/#/group/" + group.id;
  const endpoint = "/amb/api/groups/" + group.id + "/model";
  browser = await chromium.launch({ headless: true, args: ["--no-proxy-server"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(() => localStorage.setItem("amb-lang", "zh-CN"));
  await context.route("**/amb/static/built/**", r => r.fulfill({ path: path.join(ui, new URL(r.request().url()).pathname.slice("/amb/static/".length)) }));
  await context.route(origin + "/", r => r.fulfill({ path: path.join(ui, "index.html"), contentType: "text/html" }));
  await context.route("**/amb/api/models", r => r.fulfill({ json: { models: ["gpt-6.1-sol", "gpt-6.2-sol"], providers: [] } }));
  await context.request.get(origin + "/?token=" + token);
  const page = await context.newPage();
  page.on("pageerror", e => report.errors.push(e.message));
  page.setDefaultTimeout(12_000);
  await page.goto(route, { waitUntil: "domcontentloaded" });
  const button = page.getByRole("button", { name: "群聊模型", exact: true });
  const menu = page.getByRole("dialog", { name: "群聊模型", exact: true });
  const member = name => menu.getByRole("button", { name });
  const saved = () => page.waitForResponse(r => r.request().method() === "PUT" && new URL(r.url()).pathname === endpoint);
  await button.click();
  await member(/成员甲.*6\.1/i).click();
  const changed = saved();
  await page.getByRole("option", { name: /6\.2.*Sol/i }).click();
  check("Desktop group picker saves through the real endpoint", (await changed).ok());
  await page.reload({ waitUntil: "domcontentloaded" });
  await button.click();
  await member(/成员甲.*6\.2/i).waitFor();
  check("Reload restores only the selected member's model", await member(/成员乙.*6\.1/i).isVisible());
  check("The member's private chat retains its model", app.store.getConversation(direct.id)?.model === "gpt-6.1-sol");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await button.click();
  await member(/成员甲.*6\.2/i).click();
  const reset = saved();
  await page.getByRole("option", { name: "使用默认模型", exact: true }).click();
  check("Mobile picker can reset to the default", (await reset).ok());
  // The member editor stays open to allow effort and speed changes.
  await page.locator(".member-switch").filter({ hasText: /成员甲.*6\.1/i }).click();
  await member(/成员甲.*6\.1/i).waitFor();
  check("Mobile model controls fit the viewport", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  check("No browser exceptions", report.errors.length === 0);
  report.ok = true;
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
} finally {
  await browser?.close();
  await app.stop();
  console.log(JSON.stringify(report, null, 2));
}
