/** Headless public-login acceptance. Read {url, token, output} from stdin; never log credentials. */
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const config = JSON.parse(input);
input = "";
const playwright = await import("playwright").catch((error) => {
  if (!process.env.BOJI_PLAYWRIGHT_MODULE) throw error;
  return import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href);
});
const base = config.url.replace(/\/$/, "");
const output = path.resolve(config.output);
await fs.mkdir(output, { recursive: true });
let browser;
let activePage;
const failedResponses = [];
let phase = "launch";
const checks = [];
const pageErrors = [];
try {
  browser = await playwright.chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  const page = await context.newPage();
  activePage = page;
  page.on("response", response => {
    if (response.status() >= 400) failedResponses.push({ path: new URL(response.url()).pathname, status: response.status() });
  });
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => pageErrors.push(error.name));
  phase = "desktop-login-form";
  await page.goto(base + "/", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.getByLabel("访问令牌", { exact: true }).waitFor();
  assert.equal(await page.locator('input[type="password"]').count(), 1);
  assert.equal(await page.locator('input[name="username"]').count(), 0);
  await page.screenshot({ path: path.join(output, "public-token-login.png"), fullPage: true });
  checks.push("Desktop browser displays one access-token field without a username");
  phase = "submit-login";
  phase = "fill-token";
  await page.getByLabel("访问令牌", { exact: true }).fill(config.token);
  config.token = "";
  phase = "click-login";
  const [loginResponse] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/__amb/login" && response.request().method() === "POST"),
    page.getByRole("button", { name: "进入", exact: true }).click(),
  ]);
  assert.equal(loginResponse.status(), 303);
  phase = "load-application";
  await page.locator(".app").waitFor();
  if (config.botName) await page.getByText(config.botName, { exact: true }).first().waitFor();
  await page.locator(".chat-skel").waitFor({ state: "detached" });
  assert.equal(new URL(page.url()).search, "");
  checks.push("Real browser form submission opens the Bot application with a clean URL");
  phase = "authenticated-api-and-reload";
  const status = await context.request.get(base + "/amb/api/status");
  assert.equal(status.status(), 200);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".app").waitFor();
  if (config.botName) await page.getByText(config.botName, { exact: true }).first().waitFor();
  await page.locator(".chat-skel").waitFor({ state: "detached" });
  await page.screenshot({ path: path.join(output, "public-bot-home.png"), fullPage: true });
  checks.push("Authenticated API and browser reload retain the login");
  phase = "mobile-and-new-browser";
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "zh-CN" });
  const mobilePage = await mobile.newPage();
  await mobilePage.goto(base + "/", { waitUntil: "domcontentloaded", timeout: 20_000 });
  await mobilePage.getByLabel("访问令牌", { exact: true }).waitFor();
  assert.equal(await mobilePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mobilePage.screenshot({ path: path.join(output, "public-token-login-mobile.png"), fullPage: true });
  const unauthenticated = await mobile.request.get(base + "/amb/api/status");
  assert.equal(unauthenticated.status(), 401);
  checks.push("Mobile login fits the viewport and a fresh browser cannot access APIs");
  assert.deepEqual(pageErrors, []);
  const report = { ok: true, checks, pageErrors, desktopControlled: false, paidModelRequests: 0 };
  await fs.writeFile(path.join(output, "public-browser-report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
} catch (error) {
  const pageState = activePage ? await activePage.evaluate(() => ({ path: location.pathname, title: document.title, text: document.body.innerText.slice(0, 600), rootClasses: [...document.body.children].map(x => x.className) })).catch(() => null) : null;
  await activePage?.screenshot({ path: path.join(output, "public-browser-failure.png"), fullPage: true }).catch(() => undefined);
  const report = { ok: false, phase, errorName: error?.name || "Error", pageState, pageErrors, failedResponses, desktopControlled: false };
  await fs.writeFile(path.join(output, "public-browser-report.json"), JSON.stringify(report, null, 2) + "\n");
  console.error(JSON.stringify(report));
  process.exitCode = 1;
} finally {
  config.token = "";
  await browser?.close();
}
