import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { App } from "../dist/src/app.js";
import { loadConfig } from "../dist/src/config.js";
import { groupPeer } from "../dist/src/store/db.js";

const { chromium } = await import(process.env.BOJI_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href : "playwright");
const ui = path.resolve(process.env.BOJI_CHAT_UI_DIR || "build/web-ui");
const storage = fs.mkdtempSync(path.join(os.tmpdir(), "boji-final-copy-"));
process.env.AMB_CATALOG = "off";
process.env.AMB_PWSH_AUTO_INSTALL = "0";
const app = new App(loadConfig({dataDir: storage, env: {
  AMB_AGENT: "off", AMB_UI_PORT: "0", AMB_UI_TOKEN: "copy-fixture",
  AMB_MAGPIE_BASE_URL: "http://127.0.0.1:9/v1", AMB_MAGPIE_API_KEY: "fixture",
}}));
let browser;
try {
  app.store.createBot({id: "default", name: "Alpha"});
  app.store.createBot({id: "beta", name: "Beta"});
  const group = app.store.createGroup("Copy test", ["default", "beta"]);
  const direct = app.store.ensureConversation("default", "web", "console");
  const member = app.store.ensureConversation("default", "web", groupPeer(group.id), "", "group");
  const answer = "**Final result**\n\n1. `data/train/`\n2. [Download](https://example.org/manifest)";
  for (const conv of [direct, member]) {
    app.store.addMessage(conv.id, "assistant", "Earlier answer");
    app.store.addMessage(conv.id, "assistant", answer, [], {interim: ["First update", "Second update", answer]});
  }
  await app.start();
  const origin = new URL(app.web.url).origin;
  browser = await chromium.launch({executablePath: process.env.BOJI_CHROME_BIN});
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: {writeText: async value => { window.copiedValue = value; }},
  }));
  await ctx.route(origin + "/", route => route.fulfill({path: path.join(ui, "index.html"), contentType: "text/html"}));
  await ctx.route("**/amb/static/built/**", route => route.fulfill({
    path: path.join(ui, new URL(route.request().url()).pathname.slice("/amb/static/".length)),
  }));
  await ctx.request.get(origin + "/?token=copy-fixture");
  const page = await ctx.newPage();
  for (const screen of ["chat/default", "group/" + group.id]) {
    await page.goto(origin + "/#/" + screen, {waitUntil: "domcontentloaded"});
    const row = page.locator(".msg-row.assistant").filter({has: page.getByText("Final result", {exact:true})});
    const button = row.locator(".msg-actions .copy");
    await row.hover();
    const check = async () => {
      await page.evaluate(() => { window.copiedValue = null; });
      await button.click();
      assert.equal(await page.evaluate(() => window.copiedValue), answer);
    };
    await check();
    if (screen.startsWith("group/")) {
      await row.locator(".group-reply-progress summary").click();
      await check();
    }
    console.log(screen.split("/")[0], "final Markdown copied exactly");
  }
} finally {
  await browser?.close();
  await app.stop();
  fs.rmSync(storage, {recursive:true, force:true});
}
