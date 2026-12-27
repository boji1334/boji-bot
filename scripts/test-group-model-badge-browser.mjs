/** Group author badges through the real local API; BOJI_LEGACY_GROUP_MODELS=1 simulates the deployed older response. */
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
const legacy = process.env.BOJI_LEGACY_GROUP_MODELS === "1";
const storage = fs.mkdtempSync(path.join(os.tmpdir(), "boji-group-model-badge-"));
const token = "local-group-model-badge-fixture";
const globalModel = "custom-0123456789abcdef01234567/gpt-6.2-sol";
const override = "gpt-6.1-sol", botDefault = "gpt-6.2-astra", plain = "gemini-flash-fixture";
const supports = { effort: true, endpoints: ["openai-response"], effortLevels: ["low", "medium", "high", "max"] };
process.env.AMB_CATALOG = "off";
process.env.AMB_PWSH_AUTO_INSTALL = "0";
const app = new App(loadConfig({ dataDir: storage, env: {
  AMB_AGENT: "off", AMB_UI_PORT: "0", AMB_UI_TOKEN: token,
  AMB_MAGPIE_BASE_URL: "http://127.0.0.1:9/v1", AMB_MAGPIE_API_KEY: "fixture",
  AMB_DEFAULT_MODEL: globalModel,
} }), { printQrToTerminal: false });
const report = { ok: false, legacy, checks: [], errors: [] };
const check = (name, condition = true) => { assert.ok(condition, name); report.checks.push(name); };
let browser;
try {
  app.setReasoningEffort("ultra");
  app.store.createBot({ id: "default", name: "成员甲", defaultModel: botDefault });
  app.store.createBot({ id: "second", name: "成员乙" });
  app.store.createBot({ id: "third", name: "成员丙", defaultModel: plain });
  const group = app.store.createGroup("群聊署名模型验收", ["default", "second", "third"]);
  const elsewhere = app.store.createGroup("无关群聊", ["default", "second"]);
  const conv = (id, groupId) => app.store.ensureConversation(id, "web", groupPeer(groupId), "", "group");
  const a = conv("default", group.id), b = conv("second", group.id), c = conv("third", group.id);
  app.store.setConversationModel(a.id, override);
  app.store.setConversationEffort(a.id, override, "low");
  app.store.setConversationModel(conv("second", elsewhere.id).id, "elsewhere-fixture");
  app.store.setConversationModel(app.store.ensureConversation("second", "web", "console").id, "private-fixture");
  app.store.addMessage(groupPeer(group.id), "user", "群聊测试");
  const historicalId = app.store.addMessage(a.id, "assistant", "甲的旧消息");
  app.store.recordGroupReplyModel(historicalId, override, "high");
  app.store.addMessage(b.id, "assistant", "乙的旧消息");
  app.store.addMessage(c.id, "assistant", "丙不支持推理档位");
  await app.start();
  const origin = new URL(app.web.url).origin;
  const endpoint = `/amb/api/groups/${group.id}`;
  browser = await chromium.launch({ headless: true, executablePath: process.env.BOJI_CHROME_BIN, args: ["--no-proxy-server"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(() => localStorage.setItem("amb-lang", "zh-CN"));
  await context.route("**/amb/static/built/**", r => r.fulfill({ path: path.join(ui, new URL(r.request().url()).pathname.slice("/amb/static/".length)) }));
  await context.route(origin + "/", r => r.fulfill({ path: path.join(ui, "index.html"), contentType: "text/html" }));
  await context.route("**/amb/api/models", r => r.fulfill({ json: { models: [globalModel, botDefault, override, plain], providers: [{id: globalModel.split("/")[0], name:"测试路由"}] } }));
  await context.route("**/amb/api/models/info", r => r.fulfill({ json: { models: {
    [globalModel]: supports, [override]: supports, [botDefault]: supports, [plain]: { effort: false, endpoints: ["openai"] },
  } } }));
  if (legacy) await context.route(origin + endpoint, async r => {
    const response = await r.fetch();
    const {memberModels, ...body} = await response.json();
    await r.fulfill({ response, json: body });
  });
  await context.request.get(origin + "/?token=" + token);
  const page = await context.newPage();
  page.on("pageerror", e => report.errors.push(e.message));
  const overrideRequests = [];
  page.on("request", r => {
    if (new URL(r.url()).pathname === "/amb/api/conversations") overrideRequests.push(r.method());
  });
  page.setDefaultTimeout(10_000);
  const author = name => page.locator("button.group-author").filter({hasText: name});
  const badge = name => page.locator(".msg-author").filter({ has: author(name) }).locator(".group-model-badge");
  const expectBadge = async (name, model, effort) => {
    await badge(name).getByText(model, { exact: true }).waitFor({state:"visible"});
    if (effort) await badge(name).getByText(effort, { exact: true }).waitFor({state:"visible"});
    else assert.equal(await badge(name).locator(".group-model-effort").count(), 0);
  };
  await page.goto(origin + "/#/group/" + group.id, { waitUntil: "domcontentloaded" });
  await expectBadge("成员甲", "GPT-6.1 Sol", "High");
  check("Completed replies retain their recorded model and effort");
  await expectBadge("成员乙", "GPT-6.2 Sol", "当前 Max");
  check("Other groups and private-chat overrides do not leak into this group");
  check("The tooltip identifies the current configuration, not the historical generation model", (await badge("成员乙").getAttribute("title")).startsWith("当前模型配置: GPT-6.2 Sol"));
  await expectBadge("成员丙", plain, "");
  check("A non-reasoning model does not inherit the global effort label");
  check("The legacy server uses a read-only lookup; the current API needs no extra request", legacy ? overrideRequests.length === 1 && overrideRequests[0] === "GET" : overrideRequests.length === 0);
  await page.getByRole("button", {name:"群聊模型", exact:true}).click();
  const menu = page.locator(".group-model-members");
  const memberInfo = name => menu.getByRole("button", {name: new RegExp(name)}).locator("small").innerText();
  check("The menu displays the scoped or inherited effort per member", (await memberInfo("成员甲")).endsWith(legacy ? "Max" : "Low") && (await memberInfo("成员乙")).endsWith("Max"));
  check("The menu omits effort for a non-reasoning model", !(await memberInfo("成员丙")).includes("Max"));
  await page.keyboard.press("Escape");
  await author("成员甲").click();
  check("The existing author click still @mentions the bot", (await page.locator("[data-screen=group] .composer textarea").inputValue()).includes("@成员甲"));
  app.store.setConversationModel(a.id, "");
  app.setReasoningEffort("auto");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expectBadge("成员甲", "GPT-6.1 Sol", "High");
  await expectBadge("成员乙", "GPT-6.2 Sol", "当前 自动");
  check("Changing the current settings only affects labels identified as current");
  await page.setViewportSize({ width: 390, height: 844 });
  check("Model badge fits the group header on mobile", await badge("成员甲").evaluate(el => {
    const previous = el.previousElementSibling.getBoundingClientRect(), rect = el.getBoundingClientRect();
    return rect.left >= previous.right && rect.right <= el.parentElement.getBoundingClientRect().right + 1;
  }));
  if (!legacy) {
    app.setReasoningEffort("ultra");
    const pending = Promise.withResolvers();
    app.runtime.handle = async ev => {
      assert.equal(ev.botId, "second");
      await pending.promise;
      app.store.addMessage(b.id, "assistant", "本轮档位已记录");
    };
    const detail = async () => (await context.request.get(origin + endpoint)).json();
    const sent = await context.request.post(origin + endpoint + "/messages", {headers:{origin}, data:{text:"@成员乙 测试本轮档位"}});
    assert.ok(sent.ok());
    try {
      const live = (await detail()).lives.find(turn => turn.botId === "second");
      assert.equal(live?.modelPick?.effort, "max");
      app.setReasoningEffort("low");
      pending.resolve();
      await page.getByText("本轮档位已记录", {exact:true}).first().waitFor();
      const saved = (await detail()).messages.find(m => m.content === "本轮档位已记录");
      check("A newly completed reply keeps the inherited wire effort from the start of its turn", saved?.modelPick?.effort === "max");
    } finally { pending.resolve(); }
  }
  check("No page errors", report.errors.length === 0);
  report.ok = true;
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
} finally {
  await browser?.close();
  await app.stop();
  console.log(JSON.stringify(report, null, 2));
}
