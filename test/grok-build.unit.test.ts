import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { grokDeviceUrl, GrokBuildClient, parseGrokBuildModels } from "../src/llm/grok-build.js";
import { UnifiedModelClient } from "../src/llm/antigravity.js";
import { acceptsImages, type ModelClient } from "../src/llm/client.js";

const cli = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn() }));
vi.mock("node:child_process", () => cli);

const listing = "Default model: grok-4.7\nAvailable models:\n  * grok-4.7 (Grok 4.7)\n    grok-4.6 (Grok 4.6)\n    auto\n    claude-sonnet-5.5\n";
const request = { model: "grok-build/grok-4.6", messages: [{ role: "user" as const, content: "你好" }] };

function processFixture() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  });
  const receive = (message: object) => child.stdout.write(JSON.stringify(message) + "\n");
  return { child, receive };
}

describe("Grok Build account provider", () => {
  let dir: string;
  let grok: GrokBuildClient;
  let authenticated: boolean;

  beforeEach(() => {
    vi.stubEnv("AMB_GROK_BIN", "fake-grok");
    vi.stubEnv("XAI_API_KEY", "test-api-key");
    vi.stubEnv("CURSOR_API_KEY", "test-cursor-key");
    dir = mkdtempSync(path.join(tmpdir(), "amb-grok-test-"));
    grok = new GrokBuildClient(dir);
    authenticated = true;
    cli.execFile.mockImplementation((_bin, args, options, callback) => {
      expect(options.env.XAI_API_KEY).toBeUndefined();
      expect(options.env.CURSOR_API_KEY).toBeUndefined();
      const stdout = args[0] === "--version" ? "grok 2.0.25"
        : args[0] === "whoami" ? JSON.stringify({ isAuthenticated: authenticated })
        : args[0] === "models" ? listing : "";
      callback(null, { stdout, stderr: "" });
    });
  });

  afterEach(() => {
    grok.cancelLogin();
    rmSync(dir, { recursive: true, force: true });
    vi.resetAllMocks();
    vi.unstubAllEnvs();
  });

  it("lists only explicit first-party Grok models from an authenticated catalog", async () => {
    expect(parseGrokBuildModels(listing)).toEqual(["grok-build/grok-4.7", "grok-build/grok-4.6"]);
    expect(await grok.listModels()).toEqual(["grok-build/grok-4.7", "grok-build/grok-4.6"]);
    authenticated = false;
    expect(await grok.status(true)).toMatchObject({ signedIn: false, models: [] });
    await expect(grok.streamChat(request, vi.fn())).rejects.toThrow(/模型服务/);
    expect(cli.spawn).not.toHaveBeenCalled();
    expect(acceptsImages(request.model)).toBe(false);
  });

  it("accepts the official device link and rejects lookalikes", () => {
    expect(grokDeviceUrl("Open in browser:\nhttps://cursor.com/api/auth/login?mode=login\n")).toBe("https://cursor.com/api/auth/login?mode=login");
    expect(grokDeviceUrl("https://accounts.x.ai/activate")).toBe("https://accounts.x.ai/activate");
    expect(grokDeviceUrl("https://cursor.com.example.test/api/auth/login\nhttps://cursor.com/other")).toBeUndefined();
  });

  it("publishes the whole login URL and refreshes models after authorization", async () => {
    authenticated = false;
    const { child } = processFixture();
    cli.spawn.mockReturnValue(child);
    expect(await grok.startLogin()).toMatchObject({ loginPending: true, signedIn: false });
    child.stderr.write("https://cursor.com/api/auth/login?mode=");
    expect((await grok.status()).loginUrl).toBeUndefined();
    child.stderr.write("login\n");
    expect((await grok.status()).loginUrl).toBe("https://cursor.com/api/auth/login?mode=login");
    authenticated = true;
    child.emit("close", 0);
    expect(await grok.status()).toMatchObject({ loginPending: false, signedIn: true, models: parseGrokBuildModels(listing) });
  });

  it("confirms the selected ACP model and streams text using the Grok account method", async () => {
    const { child, receive } = processFixture();
    const seen: Array<{ method: string; params: any }> = [];
    child.stdin.on("data", (chunk: Buffer) => {
      const message = JSON.parse(String(chunk));
      seen.push(message);
      const model = { category: "model", id: "model", currentValue: "grok-4.7" };
      let result = {};
      if (message.method === "initialize") result = { authMethods: [{ id: "xai.api_key" }, { id: "grok.com" }] };
      if (message.method === "session/new") result = { sessionId: "test", configOptions: [model] };
      if (message.method === "session/set_config_option") result = { configOptions: [{ ...model, currentValue: message.params.value }] };
      if (message.method === "session/prompt") {
        for (const text of ["你", "好"]) receive({
          method: "session/update",
          params: { sessionId: "test", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
        });
        result = { stopReason: "end_turn" };
      }
      receive({ id: message.id, result });
    });
    cli.spawn.mockReturnValue(child);
    const delta = vi.fn();
    expect(await grok.streamChat(request, delta)).toBe("你好");
    expect(delta.mock.calls).toEqual([["你"], ["好"]]);
    expect(seen.find(({ method }) => method === "authenticate")?.params.methodId).toBe("grok.com");
    expect(seen.find(({ method }) => method === "session/set_config_option")?.params.value).toBe("grok-4.6");
    expect(cli.spawn.mock.calls[0][2].env.XAI_API_KEY).toBeUndefined();
    expect(child.kill).toHaveBeenCalled();
  });

  it("keeps Grok Build choices on the account route when the account request fails", async () => {
    const primary: ModelClient = { listModels: vi.fn(async () => ["official-xai/grok-4.6"]), streamChat: vi.fn() };
    const local: ModelClient = { listModels: vi.fn(async () => [request.model]), streamChat: vi.fn(async () => { throw new Error("signed out"); }) };
    const unified = new UnifiedModelClient(primary, undefined, local);
    expect(await unified.listModels()).toEqual(["official-xai/grok-4.6", request.model]);
    await expect(unified.streamChat(request, vi.fn())).rejects.toThrow("signed out");
    expect(primary.streamChat).not.toHaveBeenCalled();
  });
});
