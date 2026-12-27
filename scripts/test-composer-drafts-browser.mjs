// Real local App + shipped production-derived UI. All sends/uploads are local fixtures.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { App } from "../dist/src/app.js";
import { loadConfig } from "../dist/src/config.js";
import { compactChat, compactLive } from "../deploy/chat-fast-transport.mjs";
const { chromium } = await import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE));
const out = path.resolve(process.env.BOJI_DRAFT_REPORT_DIR || "build/composer-drafts-sweep-20261118/browser");
const ui = path.resolve(process.env.BOJI_DRAFT_UI_DIR || "build/composer-drafts-sweep-20261118/production-stage/build/web-ui");
fs.mkdirSync(out, { recursive: true });
const report = { ok: false, checks: [], errors: [], unexpectedWrites: [], uploads: [], submissions: [] };
const check = (name, value = true) => { assert(value, name); report.checks.push(name); fs.writeFileSync(out + "/progress.json", JSON.stringify(report, null, 2)); };
let app, browser, page, mode = "ok", releaseAck, releaseUpload, liveEnabled = false, commandStatus = "running", stopping = false;
const gates = [];
const waitUntil = async fn => { for (let i = 0; i < 200; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 20)); } throw Error("Fixture acknowledgement was not reached"); };
try {
  process.env.AMB_CATALOG = "off"; process.env.AMB_PWSH_AUTO_INSTALL = "0";
  app = new App(loadConfig({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "boji-drafts-")), env: { AMB_AGENT: "off", AMB_UI_PORT: "0", AMB_UI_TOKEN: "draft-fixture", AMB_MAGPIE_BASE_URL: "http://127.0.0.1:9/v1", AMB_MAGPIE_API_KEY: "fixture", AMB_DEFAULT_MODEL: "gpt-6.1-sol" } }), { printQrToTerminal: false });
  for (const id of ["default", "second"]) {
    app.store.createBot({ id, name: id === "default" ? "草稿会话 A" : "草稿会话 B", defaultModel: "gpt-6.1-sol" });
    const conv = app.store.ensureConversation(id, "web", "console"); app.store.addMessage(conv.id, "user", "fixture history " + id); app.store.addMessage(conv.id, "assistant", "fixture answer " + id);
  }
  const group = app.store.createGroup("草稿群聊", ["default", "second"]);
  await app.start(); const origin = new URL(app.web.url).origin;
  browser = await chromium.launch({ headless: true, args: ["--no-proxy-server", "--mute-audio"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(() => { localStorage.setItem("amb-lang", "zh-CN"); localStorage.setItem("amb-theme", "dark"); });
  page = await context.newPage(); page.setDefaultTimeout(12000); page.on("pageerror", e => report.errors.push(e.message));
  const live = () => ({ id: "fixture-running-turn", startedAt: Date.now() - 1000, userText: "Inspect fixture", text: "", interim: [], steps: [{ id: "old-command", kind: "tool", title: "bash", summary: "echo already-done", status: "ok", at: Date.now() - 1500, ms: 40 }, { id: "active-command", kind: "tool", title: "bash", summary: "python inspect-fixture.py", status: commandStatus, at: Date.now() - 900, updatedAt: Date.now(), outputPreview: "Inspecting local fixture…", outputChars: 25, ...(commandStatus !== "running" ? { ms: 500, exitCode: commandStatus === "error" ? 1 : 0 } : {}) }], interruptions: [], files: [], prompts: [], stopping });
  const current = async bot => { const response = await context.request.get(origin + "/amb/api/bots/" + bot + "/chat"); const data = await response.json(); return compactChat({ ...data, live: liveEnabled && bot === "default" ? [live()] : [] }); };
  await page.route("**/amb/static/built/**", route => route.fulfill({ path: path.join(ui, new URL(route.request().url()).pathname.slice("/amb/static/".length)) }));
  await page.route(origin + "/", route => route.fulfill({ path: ui + "/index.html", contentType: "text/html" }));
  await page.route("**/amb/api/**", async route => {
    const req = route.request(), url = new URL(req.url());
    try {
      if (req.method() === "POST" && /\/uploads$/.test(url.pathname)) {
        const body = req.postDataBuffer(); report.uploads.push({ bot: url.pathname.split("/")[4], name: decodeURIComponent(req.headers()["x-upload-name"]), size: body.length, bytes: body.toString("hex") });
        const id = "fixture-upload-" + report.uploads.length;
        if (mode === "reject-one-file" && decodeURIComponent(req.headers()["x-upload-name"]) === "bad.txt") return await route.fulfill({status: 422, json:{error:"invalid fixture file"}});
        if (mode === "upload-wait") await new Promise(resolve => { releaseUpload = resolve; gates.push(resolve); });
        return await route.fulfill({ json: { id } });
      }
      if (req.method() === "POST" && /\/chat\/stream$/.test(url.pathname)) {
        report.submissions.push({ bot: url.pathname.split("/")[4], ...req.postDataJSON() });
        if (mode === "fail") return await route.fulfill({ status: 422, json: { error: "Fixture send failed" } });
        if (mode === "ack-wait") await new Promise(resolve => { releaseAck = resolve; gates.push(resolve); });
        return await route.fulfill({ contentType: "text/event-stream", body: 'event: input\ndata: {"id":"fixture-accepted","files":[]}\n\nevent: text\ndata: {"text":"Fixture result delivered"}\n\nevent: done\ndata: {}\n\n' });
      }
      if (req.method() === "POST" && /\/groups\/[^/]+\/messages$/.test(url.pathname)) {
        report.submissions.push({ group: url.pathname.split("/")[4], ...req.postDataJSON() });
        if (mode === "ack-wait") await new Promise(resolve => { releaseAck = resolve; gates.push(resolve); });
        return await route.fulfill({ json: { ok: true } });
      }
      if (!["GET", "HEAD"].includes(req.method())) { report.unexpectedWrites.push(url.pathname); return await route.abort(); }
      if (url.pathname === "/amb/api/bootstrap") {
        const response = await context.request.get(req.url()), data = await response.json();
        const bot = url.searchParams.get("bot"); if (bot) data.chat = { ...data.chat, botId: bot, ...(await current(bot)) };
        return await route.fulfill({ json: data });
      }
      const match = /\/bots\/([^/]+)\/chat$/.exec(url.pathname);
      if (match) return await route.fulfill({ json: await current(match[1]) });
      if (url.pathname.endsWith("/chat/live")) return await route.fulfill({ contentType: "text/event-stream", body: "event: snapshot\ndata: " + JSON.stringify(compactLive(live())) + "\n\n: heartbeat\n\n" });
      return await route.continue();
    } catch (error) { if (!/Target.*closed|already handled|disposed|net::ERR_ABORTED/i.test(error.message)) throw error; }
  });
  await context.request.get(origin + "/?token=draft-fixture");
  const textarea = () => page.locator(".composer textarea"), side = name => page.locator(".side-list .thread").filter({ hasText: name });
  const open = async id => { await page.evaluate(id => { location.hash = "/chat/" + id; }, id); await page.locator(".chat").waitFor(); await page.waitForTimeout(100); };
  const waitDraft = async (text, files = 0) => { await page.waitForFunction(t => document.querySelector(".composer textarea")?.value === t, text); await page.waitForFunction(n => document.querySelectorAll(".composer-attachment").length === n, files); };
  const fileInput = () => page.locator('input[type="file"]');
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  const textBytes = Buffer.from("中文附件内容\nDo not lose this file.");
  const md = { name: "研究计划.md", mimeType: "text/markdown", buffer: textBytes }, image = { name: "示意.png", mimeType: "image/png", buffer: png };
  await page.goto(origin + "/#/chat/default", { waitUntil: "domcontentloaded" }); await textarea().waitFor();
  await textarea().fill("会话 A 的未发送内容\n第二行也要保留"); await fileInput().setInputFiles([md, image]);
  await waitDraft("会话 A 的未发送内容\n第二行也要保留", 2);
  await textarea().evaluate(el => { el.setSelectionRange(3, 7, "backward"); el.dispatchEvent(new Event("select", { bubbles: true })); });
  await side("草稿会话 B").click(); await waitDraft(""); await textarea().fill("会话 B 的独立草稿"); await fileInput().setInputFiles({ name: "B.txt", mimeType: "text/plain", buffer: Buffer.from("only B") });
  await side("草稿会话 A").click(); await waitDraft("会话 A 的未发送内容\n第二行也要保留", 2);
  check("A→B→A restores exact multiline draft text and both pending attachments");
  check("Image preview remains a valid blob URL after switching", await page.locator(".composer-attachment img").evaluate(img => img.complete && img.naturalWidth === 1));
  check("Cursor selection is restored", await textarea().evaluate(el => el.selectionStart === 3 && el.selectionEnd === 7));
  await side("草稿会话 B").click(); await waitDraft("会话 B 的独立草稿", 1); check("Each conversation retains its own text and files");
  check("Draft navigation never uploads or submits anything", report.uploads.length === 0 && report.submissions.length === 0);
  await open("default"); await waitDraft("会话 A 的未发送内容\n第二行也要保留", 2);
  await page.reload({ waitUntil: "domcontentloaded" }); await waitDraft("会话 A 的未发送内容\n第二行也要保留", 2); await page.locator('.attachment-hint', { hasText: "正在恢复" }).waitFor({ state: "hidden" });
  check("Refresh restores text and actual File attachments from local binary storage");
  check("Restored image preview decodes correctly", await page.locator(".composer-attachment img").evaluate(img => img.complete && img.naturalWidth === 1));
  await page.screenshot({ path: out + "/draft-restored-desktop.png" });
  mode = "fail"; await page.locator(".composer .send").click(); await waitUntil(() => report.submissions.length === 1); await page.locator(".composer-upload").waitFor({state:"detached"}); await waitDraft("会话 A 的未发送内容\n第二行也要保留", 2);
  check("Failed sends preserve text and attachments instead of silently clearing");
  check("Restored File bytes upload unchanged", report.uploads.find(f => f.name === md.name)?.bytes === textBytes.toString("hex") && report.uploads.find(f => f.name === image.name)?.bytes === png.toString("hex"));
  mode = "ack-wait"; releaseAck = null; await page.locator(".composer .send").click(); await waitUntil(() => releaseAck);
  await textarea().fill("下一条新草稿"); releaseAck(); await page.getByText("Fixture result delivered", { exact: true }).waitFor(); await waitDraft("下一条新草稿", 0);
  check("Successful acknowledgement removes sent files but preserves new typing");
  await side("草稿会话 B").click(); await waitDraft("会话 B 的独立草稿", 1); check("Sending A does not clear B’s draft");
  await open("default"); mode = "upload-wait"; releaseUpload = null; await fileInput().setInputFiles(md); await page.locator(".composer .send").click(); await waitUntil(() => releaseUpload);
  const beforeUploads = report.uploads.length, beforePosts = report.submissions.length;
  await side("草稿群聊").click(); await waitDraft(""); check("Leaving an uploading chat never shows its progress in a group", !await page.locator(".composer-upload").count());
  await open("default"); await page.locator(".composer-upload").waitFor(); await waitDraft("");
  await side("草稿会话 B").click(); await waitDraft("会话 B 的独立草稿", 1);
  mode = "ack-wait"; releaseAck = null; releaseUpload(); await waitUntil(() => releaseAck);
  await open("default"); await page.locator(".composer-upload").waitFor(); await side("草稿群聊").click(); await waitDraft(""); releaseAck();
  await open("default"); await page.locator(".composer-upload").waitFor({state:"detached"}); await waitDraft("");
  check("An offscreen chat sends exactly once to its original bot and keeps its file handle", report.uploads.length === beforeUploads && report.submissions.length === beforePosts + 1 && report.submissions.at(-1).bot === "default" && report.submissions.at(-1).uploads.length === 1 && !await page.locator('.composer-recovery').count());
  await side("草稿群聊").click(); await waitDraft(""); await textarea().fill("群聊并发上传"); await fileInput().setInputFiles([md, image]);
  const gi = report.uploads.length, gp = report.submissions.length, gatesAt = gates.length; mode = "upload-wait"; await page.locator(".composer .send").click();
  await waitUntil(() => gates.length === gatesAt+2); await open("second"); await waitDraft("会话 B 的独立草稿", 1);
  await side("草稿群聊").click(); await page.locator(".composer-upload").waitFor(); await textarea().fill("新群草稿"); await textarea().press('Enter');
  check("Returning to a group shows the same batch without reupload or duplicate send", report.uploads.length===gi+2 && report.submissions.length===gp && await page.locator(".composer .send").isDisabled());
  await open("second"); mode="ack-wait"; releaseAck=null; gates[gatesAt+1](); gates[gatesAt](); await waitUntil(()=>releaseAck);
  const gpost=report.submissions.at(-1); check("The background group POST preserves the source group and original attachment order", gpost.group===group.id && gpost.text==="群聊并发上传" && report.submissions.length===gp+1 && gpost.uploads.map(id=>report.uploads[Number(id.split('-').at(-1))-1].name).join(',')===[md.name,image.name].join(','));
  releaseAck(); await side("草稿群聊").click(); await page.locator(".composer-upload").waitFor({state:'detached'}); await waitDraft("新群草稿"); await textarea().fill('');
  mode='ok'; await open("default"); await waitDraft("");
  await page.reload({ waitUntil: "domcontentloaded" }); await waitDraft("", 0); check("Accepted drafts do not resurrect after refresh");
  await side("草稿群聊").click(); await page.locator('[data-screen="group"] textarea').waitFor(); await textarea().fill("群聊未发送草稿"); await side("草稿会话 B").click(); await waitDraft("会话 B 的独立草稿", 1); await side("草稿群聊").click(); await waitDraft("群聊未发送草稿"); check("Group chat text drafts survive navigation without mixing with bot chats");
  mode = "ack-wait"; releaseAck = null; await page.locator(".composer .send").click(); await waitUntil(() => releaseAck); await textarea().fill("群聊下一条"); releaseAck(); await waitDraft("群聊下一条"); check("Delayed group acknowledgement preserves the next draft");
  mode = "reject-one-file"; await textarea().fill("all attachments or none"); await fileInput().setInputFiles([md, {name:"bad.txt", mimeType:"text/plain", buffer:Buffer.from("reject this file")}]);
  const beforeRejected = report.submissions.length, beforeRejectedUploads = report.uploads.length;
  await page.locator(".composer .send").click(); await waitUntil(() => report.uploads.length === beforeRejectedUploads + 2);
  await page.locator(".composer-upload").waitFor({state:"detached"}); await waitDraft("all attachments or none", 2);
  check("A rejected attachment keeps the complete group draft and never sends a partial message", report.submissions.length === beforeRejected);
  if (process.env.BOJI_UPLOAD_NAV_ONLY !== '1') {
  liveEnabled = true; commandStatus = "running"; await open("default"); await page.locator("[data-execution-active=true] .execution-sweep").waitFor();
  const sweep = page.locator(".process-operation .execution-sweep"); check("Only the current running command receives the text sweep", await sweep.count() === 1 && await page.locator(".process-operation.ok .execution-sweep").count() === 0);
  const firstPosition = await sweep.evaluate(el => getComputedStyle(el).backgroundPositionX); await page.waitForTimeout(500); const secondPosition = await sweep.evaluate(el => getComputedStyle(el).backgroundPositionX);
  check("The light pass actually moves over time without changing text/layout", firstPosition !== secondPosition); report.animation = { firstPosition, secondPosition };
  await page.screenshot({ path: out + "/running-sweep-desktop.png" });
  await page.emulateMedia({ reducedMotion: "reduce" }); check("System reduced-motion preference disables the sweep", await sweep.evaluate(el => getComputedStyle(el).animationName === "none"));
  check("Reduced-motion fallback text remains readable", await sweep.evaluate(el => getComputedStyle(el).color !== "rgba(0, 0, 0, 0)" && getComputedStyle(el).webkitTextFillColor !== "transparent"));
  await page.emulateMedia({ reducedMotion: "no-preference" }); await page.waitForTimeout(100); check("User animation-off preference disables the sweep", await sweep.evaluate(el => { document.documentElement.dataset.motion = "off"; return getComputedStyle(el).animationName === "none"; })); await page.evaluate(() => delete document.documentElement.dataset.motion);
  await open("second"); stopping = true; await open("default"); await page.locator(".process-operation.running").waitFor(); check("Stop-request state removes command sweep immediately", await sweep.count() === 0);
  stopping = false; for (const status of ["ok", "error"]) { await open("second"); commandStatus = status; await open("default"); await page.locator(".process-operation." + status).last().waitFor(); check("A command in " + status + " state no longer animates", await sweep.count() === 0); }
  await page.setViewportSize({ width: 390, height: 844 }); liveEnabled = false; await open("second"); await waitDraft("会话 B 的独立草稿", 1); await page.screenshot({ path: out + "/draft-mobile.png" }); check("Mobile keeps restored draft and attachments within the viewport", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await open("default"); liveEnabled = true; commandStatus = "running"; await open("second"); await open("default"); await sweep.waitFor(); check("Mobile also displays the current execution sweep", await sweep.isVisible()); await page.screenshot({ path: out + "/running-sweep-mobile.png" });
  }
  check("No unrelated mutations or browser exceptions", report.unexpectedWrites.length === 0 && report.errors.length === 0);
  report.ok = true;
} catch (e) { report.failure = e.stack; await page?.screenshot({ path: out + "/failure.png" }).catch(() => {}); process.exitCode = 1; }
finally { gates.forEach(done => done()); await browser?.close(); await app?.stop(); fs.writeFileSync(out + "/browser-report.json", JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2)); }
