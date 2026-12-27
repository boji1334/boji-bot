import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { FakeFeishu, mockIlink, mockOpenAI } from "./helpers.js";

const TOKEN = "fixture-browser-token%&with-space";

describe("browser token login on the real web server", () => {
  let app: App;
  let llm: Awaited<ReturnType<typeof mockOpenAI>>;
  let ilink: Awaited<ReturnType<typeof mockIlink>>;
  let dataDir: string;
  let base: string;
  const login = (token = TOKEN, headers: Record<string, string> = {}) => fetch(base + "/__amb/login", {
    method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: base, ...headers },
    body: new URLSearchParams({ token }),
  });
  beforeAll(async () => {
    llm = await mockOpenAI({ key: "fixture-gateway" });
    ilink = await mockIlink();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "boji-token-login-"));
    app = new App(loadConfig({ dataDir, env: {
      AMB_UI_PORT: "0", AMB_UI_TOKEN: TOKEN, AMB_AGENT: "off",
      AMB_MAGPIE_BASE_URL: llm.url + "/v1", AMB_MAGPIE_API_KEY: "fixture-gateway",
      AMB_WEIXIN_API_BASE: ilink.url, AMB_WEIXIN_CDN_BASE: ilink.cdnBase,
    } }), { feishuTransport: () => new FakeFeishu(), printQrToTerminal: false });
    vi.stubEnv("AMB_GPU_MONITOR", "1");
    try {
      await app.start();
    } finally {
      vi.unstubAllEnvs();
    }
    base = app.web!.url.replace(/\/$/, "");
  });
  afterAll(async () => {
    expect(llm?.calls ?? []).toHaveLength(0);
    await app?.stop();
    await llm?.close();
    await ilink?.close();
    if (dataDir && path.dirname(dataDir) === path.resolve(os.tmpdir())) fs.rmSync(dataDir, { recursive: true, force: true });
  });
  it("shows a UTF-8 token-only form without exposing app data or the token", async () => {
    const response = await fetch(base + "/");
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
    expect(response.headers.get("content-security-policy")).toContain("form-action 'self'");
    expect(html).toContain("访问令牌");
    expect(html).toContain('type="password"');
    expect(html).not.toContain('name="username"');
    expect(html).not.toContain(TOKEN);
    expect(html).not.toContain("/amb/static/main.js");
    const head = await fetch(base + "/", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });
  it("keeps APIs, files and application scripts behind authentication", async () => {
    for (const target of ["/amb/api/status", "/amb/api/models", "/amb/api/bots", "/amb/static/main.js", "/amb/static/built/app-ABCDEFGH.js"]) {
      const response = await fetch(base + target);
      expect(response.status, target).toBe(401);
      await response.text();
    }
    const response = await fetch(base + "/amb/api/status", { headers: { cookie: "amb_token=forged", "x-amb-token": "wrong" } });
    expect(response.status).toBe(401);
    await response.text();
  });
  it("rejects wrong tokens without reflecting input or setting a cookie", async () => {
    const response = await login('<script>secret-submitted</script>');
    const html = await response.text();
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(html).toContain("访问令牌错误");
    expect(html).not.toContain("secret-submitted");
  });
  it("rejects foreign origins, non-form payloads and oversized submissions", async () => {
    const foreign = await login(TOKEN, { origin: "https://other.invalid" });
    expect(foreign.status).toBe(403);
    await foreign.text();
    const json = await fetch(base + "/__amb/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: TOKEN }) });
    expect(json.status).toBe(415);
    await json.text();
    const large = await login("x".repeat(5000));
    expect(large.status).toBe(413);
    await large.text();
  });
  it("logs in through a cookie, removes secrets from the URL and allows the real UI and API", async () => {
    const response = await login();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/");
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain(encodeURIComponent(TOKEN));
    const headers = { cookie: cookie.split(";", 1)[0] };
    await response.text();
    const home = await fetch(base + "/", { headers });
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("/amb/static/main.js");
    const status = await fetch(base + "/amb/api/status", { headers });
    expect(status.status).toBe(200);
    expect(await status.json()).toHaveProperty("version");
    const script = await fetch(base + "/amb/static/main.js", { headers });
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("javascript");
    await script.text();
  });
  it("retains direct header and existing one-time URL token authentication", async () => {
    const header = await fetch(base + "/amb/api/status", { headers: { "x-amb-token": TOKEN } });
    expect(header.status).toBe(200);
    await header.text();
    const response = await fetch(base + "/?token=" + encodeURIComponent(TOKEN), { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/");
    const cookie = response.headers.get("set-cookie")!.split(";", 1)[0];
    await response.text();
    const status = await fetch(base + "/amb/api/status", { headers: { cookie } });
    expect(status.status).toBe(200);
    await status.text();
  });
  it("requires the same login for the read-only GPU monitor and reports missing configuration", async () => {
    const endpoint = base + "/amb/api/gpu/status";
    expect((await fetch(endpoint)).status).toBe(401);
    const headers = { "x-amb-token": TOKEN, "content-type": "application/json" };
    const status = await fetch(endpoint, { headers });
    expect(status.status).toBe(200);
    expect(status.headers.get("cache-control")).toBe("no-store");
    expect(await status.json()).toMatchObject({ state: "unconfigured", snapshot: null, history: [] });
    expect((await fetch(endpoint, { headers, method: "POST", body: "{}" })).status).toBe(405);
  });
  it("limits repeated failed login attempts", async () => {
    const valid = await login();
    expect(valid.status).toBe(303);
    await valid.text();
    for (let i = 0; i < 8; i++) {
      const response = await login("bad-fixture-token");
      expect(response.status).toBe(401);
      await response.text();
    }
    const blocked = await login();
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("300");
    await blocked.text();
  });
});

