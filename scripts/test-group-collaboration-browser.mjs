/** Local browser acceptance: a real App/Web/SQLite, a fake task host and no external models. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { App } from "../dist/src/app.js";
import { loadConfig } from "../dist/src/config.js";
import { BotRuntime } from "../dist/src/core/runtime.js";
import { DEFAULT_SETTINGS } from "../dist/src/agent/settings.js";
import { GroupCollaboration } from "../dist/src/core/group-collaboration.js";
import { TaskService } from "../dist/src/tasks/service.js";
import { collaborationArtifacts } from "../dist/src/web/group-artifacts.js";

const { BOJI_PLAYWRIGHT_MODULE, BOJI_GROUP_REPORT_DIR, BOJI_GROUP_UI_DIR, BOJI_CHROME_BIN } = process.env;
if (!BOJI_PLAYWRIGHT_MODULE) throw Error("Set BOJI_PLAYWRIGHT_MODULE to your local Playwright module");
const { chromium } = await import(pathToFileURL(path.resolve(BOJI_PLAYWRIGHT_MODULE)));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "boji-collab-browser-"));
const reportDir = BOJI_GROUP_REPORT_DIR && path.resolve(BOJI_GROUP_REPORT_DIR);
const uiDir = path.resolve(BOJI_GROUP_UI_DIR || "build/web-ui");
process.env.AMB_CATALOG = "off";
process.env.AMB_PWSH_AUTO_INSTALL = "0";
process.env.AMB_PWSH_HOME = path.join(dataDir, "fixture-pwsh");
const token = "boji-local-collaboration-fixture";
const model = "fixture-model";
const checks = [], pageErrors = [], prompts = [], stops = [];
const check = (name, actual) => { assert.ok(actual, name); checks.push(name); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async fn => {
  for (let i = 0; i < 300; i++) { const value = fn(); if (value) return value; await wait(15); }
  throw Error("Fixture state did not become ready");
};
let app, browser, service, controller, completeChat;
try {
  app = new App(loadConfig({ dataDir, env: { AMB_AGENT: "off", AMB_UI_PORT: "0", AMB_UI_TOKEN: token,
    AMB_MAGPIE_BASE_URL: "http://127.0.0.1:9/v1", AMB_MAGPIE_API_KEY: "fixture", AMB_DEFAULT_MODEL: model } }), { printQrToTerminal: false });
  for (const [id, name] of [["default", "审阅"], ["worker", "优化"], ["review", "复核"], ["spectator", "旁观"]]) {
    app.store.createBot({ id, name, defaultModel: model });
  }
  const group = app.store.createGroup("本地协作验收", ["default", "worker", "review", "spectator"]);
  const second = app.store.createGroup("另一群", group.members);
  const workspace = id => { const folder = path.join(dataDir, "mock-workspaces", id); fs.mkdirSync(folder, { recursive: true }); return fs.realpathSync(folder); };
  const host = { available: true, ready: () => true, workspace, settings: () => DEFAULT_SETTINGS, memoryPrefix: () => "",
    async prompt(botId, input) { const id = `fixture-${prompts.length}`; prompts.push({ ...input, id, botId }); return id; },
    async steer() { return false; }, async quiet() { return { quiet: true }; },
    async stop(_, session) { stops.push(session); }, async cancel(_, session) { stops.push(session); },
  };
  service = app.tasks = new TaskService({ store: app.store, host, defaultModel: () => model,
    onChange: id => controller.taskChanged(id), allowCollaborationStart: task => controller.allowStart(task) });
  controller = app.collaboration = new GroupCollaboration({ store: app.store, tasks: service, available: () => true,
    binding: id => `${id}:1:fixture`, ...collaborationArtifacts({ preflight: id => ({ id, revision: 1, device: { kind: "local" } }),
      directory: w => workspace(w.id), assertCurrent() {}, async transferFiles() {} }, dataDir) });
  app.runtime = new BotRuntime({ store: app.store, defaultModel: () => model, contextMessages: 20, contextChars: 20000,
    models: { listModels: async () => [model], streamChat: async ({ messages }, delta) => {
      assert.ok(messages.some(m => String(m.content).includes("普通并行消息")));
      assert.ok(!messages.some(m => String(m.content).includes("Fixture 审核回执")), "ordinary turn should not receive collaboration tasks");
      delta("普通回复进行中");
      await new Promise(resolve => { completeChat = resolve; });
      return "普通回复结束";
    } } });
  await app.start(); controller.start(); service.start();
  const origin = app.web.url.replace(/\/$/, "");
  const apiRoot = `${origin}/amb/api/groups/${group.id}`;
  function finish(prompt, receipt) {
    const { botId, sessionId } = prompt;
    const event = (type, data) => service.onEvent(botId, sessionId, { method: "session.event", params: { sessionId, event: { type, time: Date.now(), data } } });
    service.onEvent(botId, sessionId, { method: "session.status", params: { sessionId, status: "running" } });
    event("turn/start", { turn: 1 });
    event("user/message", { id: prompt.id, role: "user", content: [{ type: "text", text: prompt.text }] });
    assert.equal(service.report({ botId, sessionId, state: "done", verification: "本地固定证据", ...receipt }).error, undefined);
    event("turn/end", { turn: 1, reason: { kind: "completed" } });
    service.onEvent(botId, sessionId, { method: "session.status", params: { sessionId, status: "idle" } });
  }
  browser = await chromium.launch({ headless: true, executablePath: BOJI_CHROME_BIN, args: ["--no-proxy-server"] });
  const context = await browser.newContext({ viewport: { width: 1240, height: 880 } });
  await context.addInitScript(() => { localStorage.setItem("amb-lang", "zh-CN"); localStorage.setItem("amb-theme", "dark"); });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.route(origin + "/", route => route.fulfill({ path: path.join(uiDir, "index.html"), contentType: "text/html" }));
  await context.route("**/amb/static/built/**", route => route.fulfill({ path: path.join(uiDir, new URL(route.request().url()).pathname.slice("/amb/static/".length)) }));
  let captured, receiptReads = 0;
  await context.route(`${apiRoot}/collaboration?requestId=*`, route => { receiptReads++; return route.continue(); });
  await context.route(`${apiRoot}/messages`, async route => {
    const body = route.request().postDataJSON();
    if (body.collaboration && !captured) {
      captured = body;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort("failed"); // Lose the HTTP ACK after the source was committed.
    } else await route.continue();
  });
  const signIn = await context.request.get(`${origin}/?token=${token}`);
  assert.equal(signIn.status(), 200);
  const page = await context.newPage();
  page.setDefaultTimeout(11000);
  page.on("pageerror", err => pageErrors.push(err.message));
  await page.goto(`${origin}/#/group/${group.id}`);
  const composer = page.locator(".composer textarea");
  const toggle = page.locator(".composer").getByRole("button", { name: "协作任务", exact: true });
  const status = page.locator(".collaboration-status");
  const dismiss = status.getByRole("button", { name: "关闭协作状态卡片", exact: true });
  const send = page.locator(".composer button.send:not(.stop)");
  await composer.waitFor();
  check("Default-off composer", await toggle.count() === 0);
  await page.locator(".chat-head .head-bot").click();
  await page.getByRole("checkbox", { name: /自动协作/ }).check();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await toggle.waitFor();
  check("Group-only enablement does not launch or replay", app.store.getGroup(group.id).collaborationEnabled && !app.store.getGroup(second.id).collaborationEnabled && prompts.length === 0);
  await toggle.click();
  await composer.fill("@所有人 开始");
  await page.getByText("请逐个 @，协作任务不使用 @所有人。").waitFor();
  check("Broadcast cannot be submitted as collaboration", await send.isDisabled());
  const text = "@审阅 制定计划；@优化 按方案执行并回传结果；@复核 验收。";
  await composer.fill(text);
  const setDependencies = async () => {
    await page.getByLabel("@优化 · 开始条件").selectOption("default");
    await page.getByLabel("@复核 · 开始条件").selectOption("worker");
    await page.getByLabel("@复核 · 填写职责").fill("验收");
    await page.getByLabel("@审阅 · 填写职责").fill("计划与验收");
    await page.getByLabel("@优化 · 填写职责").fill("执行并提交回执");
  };
  await setDependencies();
  check("Only explicitly @mentioned bots get an assignment", await page.locator(".collaboration-assignment").count() === 3);
  await page.reload();
  await page.getByLabel("@优化 · 填写职责").waitFor();
  check("Dependencies and collaboration status survive a reload before submit", await page.getByLabel("@优化 · 填写职责").inputValue() === "执行并提交回执" && await toggle.getAttribute("aria-pressed") === "true");
  await page.locator(".composer input[type=file]").setInputFiles({ name: "fixture.csv", mimeType: "text/csv", buffer: Buffer.from("baseline,44\n") });
  await send.click();
  const plan = await until(() => prompts[0]);
  await status.locator(".collaboration-focus").filter({hasText: /^审阅$/}).waitFor();
  const overview = await (await context.request.get(apiRoot + "/collaboration?work=summary")).json();
  check("Sidebar receives current runtime without history", overview.collaboration.runtime.currentBotId === "default" &&
    !("activity" in overview.collaboration) && !("goal" in overview.collaboration));
  const detail = await (await context.request.get(apiRoot + "/collaboration")).json();
  const summaryBytes = Buffer.byteLength(JSON.stringify(overview));
  const detailBytes = Buffer.byteLength(JSON.stringify(detail));
  check("The sidebar reads a smaller payload for the same collaboration",
    detail.collaboration.id === overview.collaboration.id && summaryBytes < detailBytes);
  console.log(JSON.stringify({ summaryBytes, detailBytes }));
  if (reportDir) {
    fs.mkdirSync(reportDir, {recursive:true});
    await page.screenshot({path:path.join(reportDir,"active.png")});
  }
  check("An active relay shows Stop and no dismissal", await status.getByRole("button", { name: "停止协作" }).isVisible() && await dismiss.count() === 0);
  await until(() => receiptReads > 0);
  check("Lost ACK resolved by exact request ID; only one source and stage", prompts.length === 1 && app.store.listGroupMessages(group.id).filter(m => m.role === "user").length === 1 && fs.existsSync(path.join(plan.folder, "inputs", "01-fixture.csv")));
  const duplicate = await context.request.post(`${apiRoot}/messages`, { data: captured });
  const ack = await duplicate.json();
  check("Replaying same ID does not consume uploads twice or make a new task", duplicate.ok() && ack.collaborationId === controller.view(group.id).id && prompts.length === 1);
  const unsafeEdit = await context.request.patch(`${apiRoot}/messages/${ack.sourceId}`, { data: { text: "不得编辑为普通消息", editedAt: 0 } });
  check("Original collaboration message cannot be edited into a regular turn", unsafeEdit.status() === 409);
  finish(plan, { handoff: "result", summary: "Fixture 审核回执" });
  const worker = await until(() => prompts[1]);
  await status.locator(".collaboration-focus").filter({ hasText: /^优化$/ }).waitFor();
  check("Receipt phase refreshes without a normal chat connection", await page.getByText("Fixture 审核回执", { exact: false }).first().isVisible());
  await composer.fill("@优化 普通并行消息");
  await send.click(); await until(() => completeChat);
  await page.getByText("普通回复进行中").first().waitFor();
  fs.writeFileSync(path.join(worker.folder, "fixture-result.csv"), "mAP,45\n");
  finish(worker, { handoff: "result", summary: "Fixture 优化回执", files: ["fixture-result.csv"] });
  const review = await until(() => prompts[2]);
  await status.locator(".collaboration-focus").filter({ hasText: /^复核$/ }).waitFor();
  await page.getByText("Fixture 优化回执", { exact: false }).first().waitFor();
  const card = page.locator(".file-card").filter({ hasText: "fixture-result.csv" });
  const downloadPath = await card.getByRole("link", { name: "下载" }).getAttribute("href");
  const downloaded = await context.request.get(origin + downloadPath);
  check("Receipt remains visible during a live ordinary reply and the group download works", downloaded.ok() && await downloaded.text() === "mAP,45\n" && downloadPath.includes(`group%3A${group.id}`) && review.text.includes("fixture-result.csv"));
  const denied = await context.request.get(origin + downloadPath.replace(group.id, second.id));
  check("Receipt attachment is scoped to the correct group", denied.status() === 404);
  completeChat(); completeChat = null;
  await page.getByText("普通回复结束", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "停止协作", exact: true }).click();
  await status.locator("[role=status]").getByText("已停止", { exact: true }).waitFor();
  finish(review, { handoff: "result", summary: "Fixture 晚到回执" });
  await page.getByText("Fixture 晚到回执", { exact: false }).first().waitFor();
  check("Stopping keeps the late report without starting another phase", prompts.length === 3 && stops.length === 0 && controller.view(group.id).status === "stopped");
  await page.setViewportSize({ width: 390, height: 840 });
  await page.reload(); await status.getByText("已停止", { exact: true }).waitFor();
  await toggle.click(); await composer.fill(text);
  check("Collaboration fields fit the mobile composer", await page.locator(".collaboration-assignment").first().evaluate(el => {
    const bounds = el.getBoundingClientRect(); return bounds.left >= 0 && bounds.right <= window.innerWidth && el.scrollWidth <= el.clientWidth;
  }));
  const messagesBeforeDismissal = app.store.listGroupMessages(group.id).map(message => message.id);
  await dismiss.press("Enter");
  await status.waitFor({ state: "detached" });
  const focusedComposer = await composer.evaluate(el => document.activeElement === el);
  check("Dismissing only removes the card and preserves the draft, focus, service status and message IDs",
    focusedComposer && await composer.inputValue() === text && controller.view(group.id).id === ack.collaborationId &&
    controller.view(group.id).status === "stopped" && JSON.stringify(app.store.listGroupMessages(group.id).map(m => m.id)) === JSON.stringify(messagesBeforeDismissal));
  const polled = page.waitForResponse(r => r.url() === `${apiRoot}/collaboration` && r.request().method() === "GET" && r.ok());
  await page.reload(); await polled;
  await page.getByText("Fixture 晚到回执", { exact: false }).first().waitFor();
  check("The dismissal survives reload while the receipt remains visible", await status.count() === 0);
  await setDependencies();
  await send.click();
  await until(() => prompts[3]);
  await status.getByText("协作中", { exact: true }).waitFor();
  await status.getByRole("button", { name: "停止协作", exact: true }).click();
  await status.getByText("已停止", { exact: true }).waitFor();
  check("A later relay appears and has its own removable status", controller.view(group.id).id !== ack.collaborationId && await dismiss.isVisible());
  await dismiss.click();
  await status.waitFor({ state: "detached" });
  check("No browser runtime errors", !pageErrors.length);
  if (reportDir) {
    fs.mkdirSync(reportDir, { recursive: true });
    await page.screenshot({ path: path.join(reportDir, "mobile.png") });
  }
  console.log(`${checks.length} group collaboration browser checks passed.\n${checks.map(s => `- ${s}`).join("\n")}`);
} finally {
  if (reportDir) { fs.mkdirSync(reportDir, { recursive: true }); fs.writeFileSync(path.join(reportDir, "receipt.json"), JSON.stringify({ checks, pageErrors }, null, 2)); }
  completeChat?.();
  await browser?.close(); await app?.stop();
  if (path.dirname(fs.realpathSync(dataDir)) !== fs.realpathSync(os.tmpdir()) || !path.basename(dataDir).startsWith("boji-collab-browser-")) throw Error("Unsafe fixture cleanup path");
  fs.rmSync(dataDir, { recursive: true, force: true });
}
