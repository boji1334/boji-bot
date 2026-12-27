/** Checks the group composer with parallel replies through the real local web API. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
const compiled = path.resolve(process.env.BOJI_TEST_APP_DIR || "dist");
const [{ App }, { loadConfig }, { storeInbound }] = await Promise.all([
  "app.js", "config.js", "core/runtime.js",
].map(file => import(pathToFileURL(path.join(compiled, "src", file)).href)));

const { chromium } = await import(process.env.BOJI_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href : "playwright");
const ui = path.resolve(process.env.BOJI_CHAT_UI_DIR || "build/web-ui");
const storage = fs.mkdtempSync(path.join(os.tmpdir(), "boji-group-status-"));
const token = "local-group-status-fixture";
process.env.AMB_CATALOG = "off";
process.env.AMB_PWSH_AUTO_INSTALL = "0";
const app = new App(loadConfig({ dataDir: storage, env: {
  AMB_AGENT: "off", AMB_UI_PORT: "0", AMB_UI_TOKEN: token,
  AMB_MAGPIE_BASE_URL: "http://127.0.0.1:9/v1", AMB_MAGPIE_API_KEY: "fixture",
  AMB_DEFAULT_MODEL: "gpt-6.1-sol",
} }), { printQrToTerminal: false });
const report = { ok: false, checks: [], errors: [] };
const check = (name, condition = true) => { assert.ok(condition, name); report.checks.push(name); };
const testActivity = process.env.BOJI_TEST_GROUP_ACTIVITY === "1";
const finishReply = new Map();
const replySessions = new Map();
const activityByBot = new Map();
const interimByBot = new Map();
const received = new Map();
const receivedText = new Map();
const completedReplies = new Map();
let browser;
try {
  app.store.createBot({ id: "default", name: "成员甲" });
  app.store.createBot({ id: "second", name: "成员乙" });
  const group = app.store.createGroup("群聊状态验收", ["default", "second"]);
  const other = app.store.createGroup("附件隔离验收", ["default", "second"]);
  await app.start();
  const origin = new URL(app.web.url).origin;
  const route = origin + "/#/group/" + group.id;
  browser = await chromium.launch({ headless: true, args: ["--no-proxy-server"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(() => localStorage.setItem("amb-lang", "zh-CN"));
  await context.route("**/amb/static/built/**", r => r.fulfill({ path: path.join(ui, new URL(r.request().url()).pathname.slice("/amb/static/".length)) }));
  await context.route(origin + "/", r => r.fulfill({ path: path.join(ui, "index.html"), contentType: "text/html" }));
  await context.request.get(origin + "/?token=" + token);
  const page = await context.newPage();
  page.on("pageerror", e => report.errors.push(e.message));
  page.setDefaultTimeout(12_000);
  app.runtime.handle = async (event, reply, { signal }) => {
    receivedText.set(event.botId, event.parts.find(part => part.type === "text")?.text);
    const workspace = app.workspaces.directory(app.workspaces.active(event.botId));
    storeInbound(workspace, event);
    received.set(event.botId, event.parts.filter(part => part.type === "file" || part.type === "image")
      .map(part => ({ name: part.name, type: part.type, bytes: fs.readFileSync(path.join(workspace, part.path)) })));
    const done = new Promise(resolve => {
      finishReply.set(event.botId, resolve);
      signal.addEventListener("abort", resolve, { once: true });
    });
    replySessions.set(event.botId, reply);
    if (!testActivity || completedReplies.size) await reply.apply({ type: "stream.update", text: "正在处理" });
    await done;
    const conversationId = `${event.botId}:web:${event.conversation.id}`;
    const count = (completedReplies.get(event.botId) || 0) + 1;
    completedReplies.set(event.botId, count);
    const image = event.parts.find(part => part.type === "image");
    const files = image && event.botId === "default" ? [path.join(workspace, image.path)] : [];
    app.store.addMessage(conversationId, "assistant", `已完成 ${event.botId} ${count}`, activityByBot.get(event.botId), { files, interim: interimByBot.get(event.botId) });
    interimByBot.delete(event.botId);
    activityByBot.delete(event.botId);
  };
  await page.setViewportSize({ width: 1920, height: 940 });
  const started = await context.request.post(origin + "/amb/api/groups/" + group.id + "/messages", { data: { text: "@所有人 布局验收" } });
  check("Two members can start a real local group turn", started.ok());
  await page.goto(route, { waitUntil: "domcontentloaded" });
  const strip = page.locator(".group-running");
  await strip.getByText("成员甲").waitFor();
  await strip.getByText("成员乙").waitFor();
  if (process.env.BOJI_TEST_GROUP_RECONNECT === "1") {
    const liveUrl = origin + "/amb/api/groups/" + group.id + "/live";
    const retryNotice = page.locator('.chat-connection, [data-turn-state="reconnecting"]');
    // Hold the healthy attachment open before its first response, so a
    // spurious retry label cannot disappear before the assertion runs.
    let capture;
    const hold = route => capture(route);
    await page.route(liveUrl, hold);
    for (const [name, navigate] of [
      ["Reload", () => page.reload({waitUntil: "domcontentloaded"})],
      ["Conversation switch", async () => {
        await page.goto(origin + "/#/group/" + other.id);
        await page.getByRole("region", {name: other.name}).waitFor();
        await page.goto(route);
      }],
      ["Foreground return", () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))],
    ]) {
      const held = new Promise(resolve => { capture = resolve; });
      const request = page.waitForRequest(liveUrl);
      await navigate();
      await request;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      check(name + " stays silent before the live snapshot arrives", await retryNotice.count() === 0);
      await (await held).continue();
      await strip.getByText("成员甲").waitFor();
    }
    await page.unroute(liveUrl, hold);
  }
  const aligned = (el) => {
    const strip = el.getBoundingClientRect();
    const composer = document.querySelector(".composer").getBoundingClientRect();
    const transcript = document.querySelector(".chat-scroll").getBoundingClientRect();
    return Math.abs(strip.left - composer.left) < 1 && Math.abs(strip.width - composer.width) < 1
      && strip.bottom <= composer.top + 1 && transcript.bottom <= strip.top + 1;
  };
  check("Parallel member status aligns with the desktop composer below the transcript", await strip.evaluate(aligned));
  await page.setViewportSize({ width: 390, height: 844 });
  check("Parallel member status aligns with the mobile composer", await strip.evaluate(aligned));
  if (testActivity) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const reply = replySessions.get("default");
    const liveRow = name => page.locator(".msg-row.assistant.live").filter({ has: page.getByRole("button", { name: `@${name}`, exact: true }) });
    const a = liveRow("成员甲"), b = liveRow("成员乙");
    const state = (row, value) => row.locator(`[data-turn-state="${value}"]`).waitFor();
    await state(a, "waitingFirst");
    const at = Date.now();
    const intro = "先核对这次的实验记录。";
    const command = "fixture-check --seed 3450";
    const commandStep = { id: "group-fixture-command", at: at + 1, kind: "tool", title: "bash", summary: command,
      input: JSON.stringify({ command }), status: "running" };
    const first = { id: "group-first-prose", turnId: "native-fixture", at, updatedAt: at, phase: "commentary",
      version: 1, offset: 0, delta: intro, status: "streaming" };
    await reply.apply({ type: "assistant.stream", update: first });
    const initial = a.locator(".live-reply-timeline").getByText(intro, { exact: true });
    await initial.waitFor();
    await reply.apply({ type: "assistant.stream", update: { ...first, version: 2, offset: intro.length, delta: "", status: "complete", text: intro } });
    await reply.apply({ type: "interim", text: intro });
    interimByBot.set("default", [intro]);
    await reply.apply({ type: "activity", step: commandStep });
    const batch = a.locator(".command-run").first();
    await batch.locator(":scope > summary").waitFor();
    check("The command summary starts collapsed without raw output", !await batch.evaluate(el=>el.open) && await batch.locator("[data-command-output]").count() === 0);
    await batch.locator(":scope > summary").click();
    const operation = a.locator('.process-operation[data-command-id="group-fixture-command"]');
    const output = a.locator('[data-command-output="group-fixture-command"]');
    await operation.locator("summary").waitFor();
    await state(a, "operation");
    check("Running command is shown after the first prose without expanding the group process", await operation.evaluate((node, intro) => {
      const prose = [...node.closest(".live-reply-timeline").querySelectorAll(".md")].find(el => el.textContent === intro);
      return prose && Boolean(prose.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
    }, intro));
    check("Running command is scoped to the right member", await b.locator(".process-operation").count() === 0 && await initial.count() === 1);
    check("The UI identifies a silent command as running, not as completed", await output.getByText("命令正在运行，等待新的输出。", { exact: true }).isVisible());

    await operation.locator(".operation-detail pre").getByText(command, { exact: true }).waitFor();
    await operation.evaluate(el => { window.fixtureOpenOperation = el; });
    await reply.apply({ type: "activity", step: { ...commandStep, updatedAt: Date.now(), output: "reading records 1/3" } });
    await output.getByText("reading records 1/3", { exact: true }).waitFor();
    await reply.apply({ type: "activity", step: { ...commandStep, updatedAt: Date.now(), output: "reading records 2/3" } });
    await output.getByText("reading records 2/3", { exact: true }).waitFor();
    check("Output updates arrive before the command ends and keep the same open DOM row", await operation.evaluate(el => el === window.fixtureOpenOperation && el.open));
    const complete = { ...commandStep, status: "ok", ms: 600, updatedAt: Date.now(), output: "3/3 records ready", exitCode: 0 };
    await reply.apply({ type: "activity", step: complete });
    await output.getByText("3/3 records ready", { exact: true }).waitFor();
    await state(a, "waitingNext");
    check("Completion updates the original row and stops the active command indication", await operation.evaluate(el =>
      el === window.fixtureOpenOperation && el.open && el.classList.contains("ok") && !el.hasAttribute("data-execution-active")));
    check("An ended command is distinct from waiting for the next step", await a.getByText(/等待下一步/).isVisible());

    const search = { ...commandStep, id: "group-fixture-search", title: "web_search", at: Date.now(),
      input: '{"query":"fixture experiment records"}', summary: "fixture experiment records" };
    await reply.apply({ type: "activity", step: search });
    const searchRow = a.locator(".process-operation.web.running");
    await searchRow.getByText(search.summary, { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    // The shell's sidebar transition briefly narrows the reading column.
    await page.waitForFunction(() => document.querySelector(".main")?.clientWidth > 300);
    await searchRow.locator(".operation-preview").waitFor();
    check("A real search summary remains visible on a narrow screen");
    const searched = { ...search, status: "ok", ms: 400, output: "fixture result" };
    await reply.apply({ type: "activity", step: searched });
    await state(a, "waitingNext");

    const final = { id: "group-next-prose", turnId: "native-fixture", at: Date.now(), phase: "final_answer",
      version: 1, offset: 0, delta: "记录已读取", status: "streaming" };
    await reply.apply({ type: "assistant.stream", update: final });
    await a.locator('[data-assistant-message="group-next-prose"]').getByText(final.delta, { exact: true }).waitFor();
    await state(a, "streaming");
    check("Later text follows the finished command and search", await a.locator('[data-assistant-message="group-next-prose"]').evaluate(el =>
      Boolean(el.closest(".live-reply-timeline").querySelector(".process-operation.web").compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)));
    await page.reload({ waitUntil: "domcontentloaded" });
    await a.locator('[data-assistant-message="group-next-prose"]').getByText(final.delta, { exact: true }).waitFor();
    await reply.apply({ type: "assistant.stream", update: { ...final, version: 2, offset: final.delta.length, delta: "，继续检查。" } });
    await a.locator('[data-assistant-message="group-next-prose"]').getByText("记录已读取，继续检查。", { exact: true }).waitFor();
    await batch.locator(":scope > summary").click();
    // The native details toggle mounts the records asynchronously.
    await batch.locator(".command-run-records").waitFor();
    check("Refreshing reconnects without duplicate prose, commands or searches", await initial.count() === 1 && await a.locator(".process-operation").count() === 2 && await a.locator('[data-assistant-message="group-next-prose"]').count() === 1);

    const failure = { ...commandStep, id: "group-fixture-failure", at: Date.now(), status: "error", ms: 200,
      summary: "fixture-check --missing", exitCode: 7, output: "fixture input not found" };
    await reply.apply({ type: "activity", step: failure });
    const failedBatch = a.locator(".command-run").filter({has:page.locator(".command-failures")});
    await failedBatch.locator(":scope > summary").click();
    const failureRow = a.locator(".process-operation.command.error");
    await failureRow.locator(".operation-error").getByText(/fixture input not found/).waitFor();
    check("Failed commands display their actual failure and exit code", await a.locator('[data-command-output="group-fixture-failure"]').getByText(/7/).isVisible());
    activityByBot.set("default", [complete, searched, failure]);
    check("Progress and commands do not announce a final summary", !await a.locator(".group-final-heading").count());
    const answerStream = a.locator('[data-assistant-message="group-next-prose"]');
    check("The real answer stream has a divider while progress is still visible", await answerStream.evaluate(el =>
      parseFloat(getComputedStyle(el).borderBlockStartWidth) >= 1) && await initial.isVisible());
    await page.setViewportSize({ width: 1440, height: 1000 });
    if (process.env.BOJI_GROUP_ACTIVITY_SCREENSHOT) await page.screenshot({ path: process.env.BOJI_GROUP_ACTIVITY_SCREENSHOT });
  }
  finishReply.get("default")();
  await strip.getByText("成员甲").waitFor({ state: "detached" });
  check("One member finishing leaves only the remaining active member", await strip.getByText("成员乙").isVisible());
  finishReply.get("second")();
  await strip.waitFor({ state: "detached" });
  check("The status strip disappears when all replies finish");
  const statusHeader = page.locator(".group-work");
  await statusHeader.getByText("群聊空闲", { exact: true }).waitFor();
  await statusHeader.getByText("后台空闲", { exact: true }).waitFor();
  const statusApi = origin + "/amb/api/groups/" + group.id + "/collaboration";
  let background = "working";
  await page.route(statusApi, async route => {
    if (background === "offline") return route.fulfill({ status: 503, json: { error: "fixture offline" } });
    const response = await route.fetch();
    const payload = await response.json();
    assert.ok(payload.work, "The group API includes its background status");
    if (background === "legacy") delete payload.work;
    else {
      payload.work.tasks[background] = 1;
      if (background === "working") payload.work.checks.watching = 1;
    }
    await route.fulfill({ response, json: payload });
  });
  const pollStatus = () => page.evaluate(() => window.dispatchEvent(new Event("online")));
  await pollStatus();
  await statusHeader.getByText("后台任务执行中", { exact: true }).waitFor();
  check("A foreground reply can end while background work and job checks continue",
    await statusHeader.getByText("群聊空闲", { exact: true }).isVisible() &&
    await statusHeader.getByText("作业监测中", { exact: true }).isVisible());
  if (process.env.BOJI_GROUP_STATUS_SCREENSHOT) {
    await statusHeader.locator("..").screenshot({ path: process.env.BOJI_GROUP_STATUS_SCREENSHOT, animations: "disabled" });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  check("The group work indicators fit inside the mobile header", await statusHeader.evaluate(node => {
    const header = node.closest("header").getBoundingClientRect();
    return [...node.querySelectorAll(".group-work-status")].every(item => {
      const bounds = item.getBoundingClientRect();
      return bounds.right <= header.right && bounds.bottom <= header.bottom;
    });
  }));
  background = "waiting";
  await pollStatus();
  await statusHeader.getByText("后台任务等你", { exact: true }).waitFor();
  check("A background approval uses the Orca waiting indicator",
    await statusHeader.locator('[data-state="waiting"] .group-work-glyph').textContent() === "?");
  background = "completed";
  await pollStatus();
  await statusHeader.getByText("后台任务已完成", { exact: true }).waitFor();
  check("Completing background work leaves untracked jobs unverified",
    await statusHeader.getByText("远程作业未核验", { exact: true }).isVisible());
  background = "offline";
  await pollStatus();
  await statusHeader.getByText("后台状态待确认", { exact: true }).waitFor();
  check("An unavailable status endpoint cannot keep a completion indicator",
    await statusHeader.getByText("后台任务已完成", { exact: true }).count() === 0);
  const legacyTasks = "**/amb/api/tasks?conversation=*";
  await page.route(legacyTasks, route => {
    const conversation = new URL(route.request().url()).searchParams.get("conversation");
    assert.ok(conversation.endsWith(`:web:group:${group.id}`), "Legacy status only reads this group");
    return route.fulfill({ json: { tasks: [{ live: {}, stage: { group: "working" } }] } });
  });
  background = "legacy";
  await pollStatus();
  await statusHeader.getByText("后台任务执行中", { exact: true }).waitFor();
  check("The existing API reports active group tasks during a server upgrade",
    await statusHeader.getByText("远程作业未核验", { exact: true }).isVisible());
  await page.unroute(legacyTasks);
  await page.unroute(statusApi);
  await pollStatus();
  if (testActivity) {
    const final = page.locator(".msg-row.assistant").filter({ has: page.getByText("已完成 default 1", { exact: true }) });
    await final.getByRole("heading", { name: "最终总结" }).waitFor();
    const details = final.locator(".group-reply-progress");
    check("Completed progress starts collapsed; a plain reply gets no summary heading", !await details.evaluate(el => el.open)
      && !await page.locator(".msg-row.assistant").filter({ hasText: "已完成 second 1" }).locator(".group-final-heading").count());
    await details.locator("summary").click();
    await details.getByText("先核对这次的实验记录。", {exact:true}).waitFor();
    await final.locator(".work-line").filter({ hasText: "处理过程" }).click();
    await page.locator(".act-list").getByText("fixture-check --seed 3450", { exact: true }).waitFor();
    check("After settlement the command is still available in saved process history");
    await page.reload({waitUntil: "domcontentloaded"});
    await final.getByRole("heading", {name: "最终总结"}).waitFor();
    check("A fresh load presents the same answer with progress collapsed", !await details.evaluate(el => el.open));
  }
  const author = page.getByRole("button", { name: "@成员乙", exact: true }).last();
  const draftBox = page.locator(".composer textarea");
  await author.click();
  check("Clicking a reply author inserts their mention and puts the caret after it", await draftBox.evaluate(el =>
    el.value === "@成员乙 " && document.activeElement === el && el.selectionStart === el.value.length && el.selectionEnd === el.value.length));
  await draftBox.pressSequentially("next");
  check("Typing immediately after the click continues in the same draft", await draftBox.inputValue() === "@成员乙 next");
  await draftBox.fill("已有草稿");
  await author.focus();
  await author.press("Enter");
  await author.click();
  check("Author mentions preserve the draft and repeated activation does not add a duplicate", await draftBox.inputValue() === "已有草稿 @成员乙 ");
  check("Activating a reply author does not send a message", app.store.listGroupMessages(group.id).filter(m => m.role === "user").length === 1);
  await draftBox.fill("");
  if (process.env.BOJI_TEST_GROUP_ATTACHMENTS === "1" || process.env.BOJI_TEST_GROUP_EDIT === "1") {
    received.clear();
    const payload = Buffer.from("群聊原始文件核验\n");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aElkAAAAASUVORK5CYII=", "base64");
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "添加图片或文件", exact: true }).click();
    await (await chooser).setFiles([
      { name: "群聊验收.txt", mimeType: "text/plain", buffer: payload },
      { name: "验收图片.png", mimeType: "image/png", buffer: png },
    ]);
    await page.locator(".composer-attachment").getByText("群聊验收.txt", { exact: true }).waitFor();
    await page.locator(".composer textarea").fill("@所有人 请处理附件");
    await page.locator(".composer .send").last().click();
    const card = page.locator(".msg-row.user .file-card").filter({ hasText: "群聊验收.txt" });
    await card.waitFor();
    await strip.getByText("成员甲").waitFor();
    await strip.getByText("成员乙").waitFor();
    check("A submitted attachment leaves the draft while its delivered card remains", await draftBox.inputValue() === "" &&
      await page.locator(".composer-attachment").count() === 0);
    const expected = [
      { name: "群聊验收.txt", type: "file", bytes: payload },
      { name: "验收图片.png", type: "image", bytes: png },
    ];
    for (const id of ["default", "second"]) assert.deepEqual(received.get(id), expected);
    check("Both mentioned members receive the exact text file and image in their workspaces");
    const href = await card.locator("a[download]").getAttribute("href");
    const download = await context.request.get(origin + href);
    check("Group download returns the exact original attachment", download.ok() && (await download.body()).equals(payload));
    const outside = href.replace(encodeURIComponent("group:" + group.id), encodeURIComponent("group:" + other.id));
    check("A different group cannot fetch the attachment", (await context.request.get(origin + outside)).status() === 404);
    await card.getByRole("button", { name: "预览" }).click();
    await page.getByText("群聊原始文件核验", { exact: true }).waitFor();
    check("The group card can preview the uploaded text file");
    finishReply.get("default")();
    finishReply.get("second")();
    await strip.waitFor({ state: "detached" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await card.waitFor();
    check("The attachment card survives a full reload");
  }
  if (process.env.BOJI_TEST_GROUP_EDIT === "1") {
    const composerBox = page.locator(".composer textarea");
    const suggestions = page.getByRole("listbox", { name: "选择要 @ 的成员" });
    await composerBox.fill("@");
    await suggestions.getByRole("option", { name: "所有人", exact: true }).waitFor();
    await suggestions.getByRole("option", { name: "成员甲", exact: true }).click();
    check("The regular composer still opens the member picker and inserts a mention", await composerBox.inputValue() === "@成员甲 ");
    await composerBox.fill("");
    const before = app.store.listGroupMessages(group.id);
    const latest = before.findLast(message => message.role === "user");
    const source = before.find(message => message.role === "user" && message.id !== latest.id);
    const edit = page.getByRole("button", { name: "编辑消息", exact: true });
    await edit.waitFor();
    check("Only the latest user message has an edit action", await edit.count() === 1);
    await edit.click();
    const editor = page.locator(".group-message-editor");
    const input = editor.getByRole("textbox");
    check("Editing starts with the original text already filled", await input.inputValue() === latest.content);
    await input.fill("这一项不会保存");
    await editor.getByRole("button", { name: "取消", exact: true }).click();
    check("Cancel leaves the saved message untouched", app.store.getMessage(latest.id)?.content === latest.content);
    await edit.click();
    const revised = "@成员乙 只由你回复，核对原附件。";
    received.clear();
    receivedText.clear();
    await input.fill("@");
    await suggestions.getByRole("option", { name: "所有人", exact: true }).waitFor();
    check("Typing @ in the inline editor shows all current group members", await suggestions.getByRole("option").count() === 3);
    await input.press("Escape");
    await suggestions.waitFor({ state: "detached" });
    check("Escape closes the member list without closing the editor", await input.isVisible());
    await input.fill("@成员");
    await suggestions.getByRole("option", { name: "成员乙", exact: true }).waitFor();
    check("The inline editor filters members by the typed name", await suggestions.getByRole("option").count() === 2);
    await input.press("ArrowDown");
    await input.press("Enter");
    await suggestions.waitFor({ state: "detached" });
    check("Selecting with the keyboard inserts in the editor without resending", await input.inputValue() === "@成员乙 " &&
      await composerBox.inputValue() === "" && receivedText.size === 0);
    await input.fill(await input.inputValue() + revised.slice("@成员乙 ".length));
    await editor.getByRole("button", { name: "编辑并重发", exact: true }).click();
    await strip.getByText("成员乙").waitFor();
    const history = page.locator(".group-previous-replies");
    await history.getByText("查看旧版回复", { exact: true }).waitFor();
    check("An edit immediately folds the old replies while keeping earlier turns visible",
      !await page.getByText("已完成 default 2", { exact: true }).isVisible() &&
      await page.getByText("已完成 default 1", { exact: true }).isVisible());
    const edited = app.store.listGroupMessages(group.id).find(message => message.id === latest.id);
    check("The existing message is edited in place and keeps its attachments", edited.content === revised &&
      edited.editedAt > 0 && JSON.stringify(edited.files) === JSON.stringify(latest.files));
    check("The edited mention reroutes the reply with the new message and original attachments",
      receivedText.size === 1 && receivedText.get("second").includes(revised) &&
      received.get("second").length === (latest.files?.length ?? 0));
    const busy = await context.request.patch(origin + "/amb/api/groups/" + group.id + "/messages/" + latest.id,
      { data: { text: "修改中的冲突", editedAt: edited.editedAt } });
    check("A running reply prevents another edit from overwriting it", busy.status() === 409);
    finishReply.get("second")();
    await strip.waitFor({ state: "detached" });
    const older = await context.request.patch(origin + "/amb/api/groups/" + group.id + "/messages/" + source.id,
      { data: { text: "不应改动旧消息", editedAt: 0 } });
    check("Older user messages cannot be edited", older.status() === 409 && app.store.getMessage(source.id)?.content === source.content);
    const stale = await context.request.patch(origin + "/amb/api/groups/" + group.id + "/messages/" + latest.id,
      { data: { text: "来自旧页面的修改", editedAt: latest.editedAt ?? 0 } });
    check("An older browser version cannot overwrite the newer edit", stale.status() === 409);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".msg-row.user").filter({ hasText: revised }).getByText("已编辑", { exact: true }).waitFor();
    const after = app.store.listGroupMessages(group.id, 200, 0, { includeSuperseded: true });
    check("Every earlier reply is preserved and only the edited turn is marked as superseded", before.filter(m => m.role === "assistant")
      .every(message => after.some(m => m.id === message.id && m.content === message.content && m.supersededBy === (m.id > latest.id ? latest.id : undefined))));
    check("The new reply survives reload in the main timeline", await page.getByText("已完成 second 3", { exact: true }).isVisible());
    check("Old replies are absent from active group context", !app.store.listGroupMessages(group.id).some(m => m.content === "已完成 default 2"));
    await history.getByText("查看旧版回复", { exact: true }).click();
    await history.getByText("已完成 default 2", { exact: true }).waitFor();
    check("The history disclosure can show the old reply and its image", await history.locator(".file-card img").count() > 0);

    await edit.click();
    await input.fill("@成员乙 再核对一次");
    await editor.getByRole("button", { name: "编辑并重发", exact: true }).click();
    await strip.getByText("成员乙").waitFor();
    await history.getByText("已完成 second 3", { exact: true }).waitFor({ state: "detached" });
    check("Editing again folds all prior replies", await history.evaluate(el => !el.open));
    finishReply.get("second")();
    await strip.waitFor({ state: "detached" });

    const endpoint = origin + "/amb/api/groups/" + group.id + "/messages";
    assert.ok((await context.request.post(endpoint, { data: { text: "@成员甲 慢一点的前一轮" } })).ok());
    await page.reload({ waitUntil: "domcontentloaded" });
    await strip.getByText("成员甲").waitFor();
    assert.ok((await context.request.post(endpoint, { data: { text: "@成员乙 并行的后一轮" } })).ok());
    await strip.getByText("成员乙").waitFor();
    const parallel = app.store.listGroupMessages(group.id).findLast(m => m.role === "user");
    finishReply.get("default")();
    finishReply.get("second")();
    await strip.waitFor({ state: "detached" });
    assert.ok((await context.request.patch(`${endpoint}/${parallel.id}`, { data: { text: "@成员乙 修改后一轮", editedAt: 0 } })).ok());
    await page.reload({ waitUntil: "domcontentloaded" });
    await strip.getByText("成员乙").waitFor();
    const stillVisible = app.store.listGroupMessages(group.id);
    check("A reply for an earlier question stays visible even when it finishes after the edited question was sent",
      stillVisible.some(m => m.id > parallel.id && m.content === "已完成 default 3") &&
      !stillVisible.some(m => m.content === "已完成 second 5"));
    finishReply.get("second")();
    await strip.waitFor({ state: "detached" });
  }
  if (process.env.BOJI_TEST_GROUP_SUBMIT === "1") {
    await page.setViewportSize({ width: 1920, height: 940 });
    const endpoint = origin + "/amb/api/groups/" + group.id + "/messages";
    const routeSend = async (handler) => page.route(endpoint, handler, { times: 1 });
    const sendButton = () => page.locator(".composer .send:not(.stop)");
    const marker = page.locator('[data-draft-preview="group"]');
    const bubble = value => page.locator(".msg-row.user .msg").getByText(value, { exact: true });
    const text = "@成员乙 发送成功但回执延迟";
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await routeSend(async request => {
      const response = await request.fetch();
      assert.ok(response.ok());
      await gate;
      await request.fulfill({ response });
    });
    try {
      await draftBox.fill(text);
      await marker.waitFor();
      await sendButton().click();
      await marker.waitFor({ state: "detached", timeout: 3000 });
      check("Sending clears the group input and its sidebar draft before the POST response", await draftBox.inputValue() === "");
      await draftBox.fill("下一条草稿");
    } finally { release(); }
    await bubble(text).waitFor();
    check("POST acceptance leaves later typing in the group input", await draftBox.inputValue() === "下一条草稿");
    await strip.getByText("成员乙").waitFor();
    finishReply.get("second")();
    await strip.waitFor({ state: "detached" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await bubble(text).waitFor();
    check("Refreshing preserves the new unsent draft and the separate delivered message", await draftBox.inputValue() === "下一条草稿");

    const rejected = "服务端明确拒绝的群消息";
    await routeSend(request => request.fulfill({ status: 422, json: { error: "Fixture rejected" } }));
    await draftBox.fill(rejected);
    await sendButton().click();
    await marker.getByText(rejected, { exact: true }).waitFor();
    check("A definite rejection restores the submitted text for retry", await draftBox.inputValue() === rejected && await bubble(rejected).count() === 0);

    const delivered = "@成员乙 已送达但网关返回超时";
    await routeSend(async request => {
      assert.ok((await request.fetch()).ok());
      await request.fulfill({ status: 504, json: { error: "Fixture lost acknowledgement" } });
    });
    await draftBox.fill(delivered);
    await sendButton().click();
    await bubble(delivered).waitFor();
    check("A lost response with a matching history entry does not bring back the draft", await draftBox.inputValue() === "" &&
      await page.locator(".composer-recovery").count() === 0 && await bubble(delivered).count() === 1);
    await strip.getByText("成员乙").waitFor();
    finishReply.get("second")();
    await strip.waitFor({ state: "detached" });

    const unknown = "尚无回执的群消息";
    await routeSend(request => request.fulfill({ status: 504, json: { error: "Fixture acceptance unknown" } }));
    await draftBox.fill(unknown);
    await sendButton().click();
    const recovery = page.locator(".composer-recovery").filter({ hasText: unknown });
    await recovery.waitFor();
    check("An unconfirmed send stays recoverable without reappearing in the input", await draftBox.inputValue() === "" && await bubble(unknown).count() === 0);
  }
  if (process.env.BOJI_TEST_GROUP_RECONNECT === "1") {
    const endpoint = origin + "/amb/api/groups/" + group.id;
    let opens = 0;
    await page.route(endpoint + "/live", route => {
      if (++opens < 6) return route.fulfill({status: 502, json: {error: "HTTP 502"}});
      return route.continue();
    });
    await draftBox.fill("@成员乙 连接恢复验收");
    await page.locator(".composer .send:not(.stop)").click();
    await page.locator(".chat-connection").getByText(/第 5\/5 次/).waitFor();
    check("The first five live connection failures stay quiet while the conversation reconnects", await page.locator(".toast.err").filter({hasText: "HTTP 502"}).count() === 0);
    await page.locator(".chat-connection").waitFor({state: "detached"});
    check("A fifth retry can resume the original turn without replaying the POST", opens === 6 &&
      app.store.listGroupMessages(group.id).filter(message => message.content === "@成员乙 连接恢复验收").length === 1);
    finishReply.get("second")();
    await strip.waitFor({state: "detached"});
    await page.unroute(endpoint + "/live");
    opens = 0;
    await page.route(endpoint + "/live", route => {
      opens++;
      return route.fulfill({status: 502, json: {error: "HTTP 502"}});
    });
    await draftBox.fill("@成员乙 重试耗尽验收");
    await page.locator(".composer .send:not(.stop)").click();
    const error = page.locator(".toast.err").filter({hasText: "HTTP 502"});
    await error.waitFor();
    check("A persistent live 502 shows a red toast only after the initial attempt and five retries", opens === 6);
    await error.waitFor({state: "detached", timeout: 11_000});
    check("The red HTTP 502 toast disappears automatically and retries stop", opens === 6);
    await page.unroute(endpoint + "/live");
    await page.locator(".chat-connection").getByRole("button").click();
    await page.locator(".chat-connection").waitFor({state: "detached"});
    finishReply.get("second")();
    await strip.waitFor({state: "detached"});
  }
  if (process.env.BOJI_TEST_GROUP_HISTORY === "1") {
    const peer = `group:${group.id}`;
    for (let i = 0; i < 60; i++) app.store.addMessage(peer, "user", `历史分段验收 ${i}`);
    const path = `/amb/api/groups/${group.id}`;
    let reads = 0;
    page.on("request", request => { if (new URL(request.url()).pathname === path && request.method() === "GET") reads++; });
    await page.reload({waitUntil: "domcontentloaded"});
    const chat = page.locator(".chat-col.ready");
    const last = chat.getByText("历史分段验收 59", {exact: true});
    const earlier = chat.getByText("历史分段验收 19", {exact: true});
    await last.waitFor();
    check("Direct group startup consumes its early history fetch once", reads === 1);
    check("Group initially renders the latest 40 saved messages", await chat.locator(".msg-row").count() === 40 && await earlier.count() === 0);
    await chat.locator(".chat-load-earlier").click();
    await earlier.waitFor();
    check("Older group history expands without another network request", reads === 1 && await last.count() === 1);
    await page.evaluate(id => { location.hash = `#/group/${id}`; }, other.id);
    await page.locator('[data-screen="group"]').getByRole('heading', {name:'附件隔离验收'}).waitFor();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(origin + path, async request => { await gate; await request.continue(); }, {times: 1});
    try {
      await page.evaluate(id => { location.hash = `#/group/${id}`; }, group.id);
      await last.waitFor({timeout: 3000});
      check("Returning to an idle group paints cached history while the fresh read is pending", await earlier.count() === 0);
    } finally { release(); }
  }
  if (process.env.BOJI_TEST_GROUP_FOLLOWUP === "1") {
    const { checkGroupFollowupOrder } = await import("./test-group-followup-browser.mjs");
    await checkGroupFollowupOrder({ page, context, origin, group, replySessions, finishReply, completedReplies, check });
  }
  check("No browser exceptions", report.errors.length === 0);
  report.ok = true;
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
} finally {
  for (const finish of finishReply.values()) finish();
  await browser?.close();
  await app.stop();
  const result = JSON.stringify(report, null, 2);
  if (process.env.BOJI_GROUP_REPORT_PATH) fs.writeFileSync(process.env.BOJI_GROUP_REPORT_PATH, result);
  console.log(result);
}
