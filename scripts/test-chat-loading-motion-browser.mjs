import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Test the emitted stylesheet, without sending a real message or using an account.
const { chromium } = await import(process.env.BOJI_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href : "playwright");
const ui = path.resolve(process.env.BOJI_CHAT_UI_DIR || "build/web-ui");
const manifest = JSON.parse(await fs.readFile(path.join(ui, "asset-manifest.json"), "utf8"));
const stylesheet = manifest.find(url => /^\/amb\/static\/built\/styles-[\w-]+\.css$/.test(url));
assert.ok(stylesheet, "Build the web UI before running the motion test");
const css = await fs.readFile(path.join(ui, stylesheet.slice("/amb/static/".length)), "utf8");
const checks = [];
const check = (label, condition) => { assert.ok(condition, label); checks.push(label); };
const browser = await chromium.launch({ headless: true });
try {
  for (const [name, viewport] of [["desktop", { width: 1360, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport });
    const settle = label => `<div class="chat-turn-status"><div class="work-line live"><span class="wl execution-sweep">${label}</span><span class="chat-turn-timing">· 3 秒</span></div></div>`;
    await page.setContent(`<main class="chat">
      <div class="chat-skel"><i class="skel" style="width:40%"></i><i class="skel" style="width:28%"></i></div>
      <div class="composer-dock">${settle("思考中")}</div>
      <div class="msg-row assistant live">
        <div class="live-reply-timeline"><div class="process-record-list">
          <details class="process-operation"><summary>旧命令</summary></details>
          <div class="process-note">先前的记录</div>
          <details class="process-operation"><summary>新命令</summary></details>
          <section class="command-output"><pre>正在读取</pre></section>
          <section class="assistant-stream" id="live-prose"><p>正在输出正文</p></section>
        </div></div>${settle("运行命令")}
      </div>
      <div class="reply-process"><p id="history">已保存的回复</p></div>
    </main>`);
    await page.evaluate(() => { document.documentElement.dataset.motion = "full"; });
    await page.addStyleTag({ content: css });
    const animation = (selector, pseudo) => page.locator(selector).evaluate((el, pseudo) => getComputedStyle(el, pseudo).animationName, pseudo);
    check(`${name}: both cache placeholders breathe`, (await page.locator(".chat-skel > .skel").evaluateAll(els =>
      els.every(el => getComputedStyle(el).animationName === "chat-loading-breathe"))));
    check(`${name}: single chat has a fixed-size activity indicator`, await animation(".composer-dock .work-line", "::after") === "chat-loading-breathe");
    check(`${name}: group bot has its own activity indicator`, await animation(".msg-row .work-line", "::after") === "chat-loading-breathe");
    const arrival = await page.locator(".process-record-list").evaluate(el => Array.from(el.children, child => getComputedStyle(child).animationName));
    check(`${name}: arrival is limited to recent command and text rows`, arrival.join(",") === "none,none,chat-content-arrive,chat-content-arrive,chat-content-arrive");
    check(`${name}: saved messages do not animate`, await animation("#history") === "none");
    check(`${name}: subsequent stream text preserves the same animation and is visible without delay`, await page.locator("#live-prose").evaluate(el => {
      const row = el.cloneNode(true);
      el.replaceWith(row);
      const running = row.getAnimations().find(a => a.animationName === "chat-content-arrive");
      row.firstElementChild.append("，后续流式内容。");
      return running && row.getAnimations().includes(running) && row.firstElementChild.textContent.endsWith("后续流式内容。")
        && getComputedStyle(row).animationDelay === "0s";
    }));
    check(`${name}: no indicator when active status is cleared`, await page.locator(".composer-dock .work-line").evaluate(el => {
      el.querySelector(".wl").classList.remove("execution-sweep");
      el.classList.remove("live");
      el.firstElementChild.textContent = "连接中断，正在重连";
      return getComputedStyle(el, "::after").content === "none";
    }));
    for (const pref of ["reduce", "off"]) {
      await page.evaluate(value => { document.documentElement.dataset.motion = value; }, pref);
      check(`${name}: ${pref} leaves clear static placeholders and status`, await animation(".chat-skel > .skel:first-child") === "none"
        && await animation(".msg-row .work-line", "::after") === "none" && await animation("#live-prose") === "none"
        && await page.locator(".msg-row .wl").textContent() === "运行命令");
    }
    await page.close();
  }
  console.log(JSON.stringify({ ok: true, checks }, null, 2));
} finally {
  await browser.close();
}
