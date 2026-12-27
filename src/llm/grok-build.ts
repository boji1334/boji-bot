import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ChatRequest, ModelClient } from "./client.js";
import { GrokAcp } from "./grok-acp.js";

const execFileAsync = promisify(execFile);
const PREFIX = "grok-build/";
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const CATALOG_TTL_MS = 30_000;
const loginHosts = new Set(["accounts.x.ai", "accounts.spacexsi.com", "grok.com"]);

export function isGrokBuildModel(model: string): boolean {
  return model.trim().toLowerCase().startsWith(PREFIX);
}

export function grokDeviceUrl(output: string): string | undefined {
  const clean = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  for (const match of clean.matchAll(/https:\/\/[^\s<>"]+/g)) {
    try {
      const url = new URL(match[0]);
      if (url.protocol !== "https:" || url.username || url.password || url.port) continue;
      // Unified Grok Build starts its official device flow on cursor.com.
      if (loginHosts.has(url.hostname) || (url.hostname === "cursor.com" && url.pathname === "/api/auth/login")) return url.href;
    } catch {}
  }
  return undefined;
}

export function parseGrokBuildModels(stdout: string): string[] {
  const models = new Set<string>();
  const lines = stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").split(/\r?\n/);
  const start = lines.findIndex((line) => /^Available models:\s*$/i.test(line.trim()));
  if (start < 0) return [];
  for (const line of lines.slice(start + 1)) {
    // Only expose explicit first-party Grok IDs. The "default"/Auto model can
    // select a different provider on accounts that allow third-party routing.
    const match = /^\s*(?:[*•]\s*)?(grok-\d[\w.-]*)(?:\s|$)/i.exec(line);
    if (match) models.add(PREFIX + match[1]);
  }
  return [...models];
}

function accountEnv(dir: string): NodeJS.ProcessEnv {
  const vars = /^(PATH|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|LOCALAPPDATA|APPDATA|LANG|LC_.*|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR)$/i;
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => vars.test(key))),
    GROK_HOME: path.join(dir, "grok"),
    CURSOR_CONFIG_DIR: path.join(dir, "cursor"),
    TERM: "dumb",
    NO_COLOR: "1",
  };
}

interface GrokCatalog {
  signedIn: boolean;
  models: string[];
  error?: "statusFailed" | "modelsFailed";
}

interface LoginAttempt {
  child: ChildProcessWithoutNullStreams;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  url?: string;
}

interface GrokSession {
  sessionId: string;
  configOptions?: Array<{ id: string; category?: string; currentValue?: string }>;
  models?: { currentModelId?: string; availableModels?: Array<{ modelId: string }> };
}

export class GrokBuildClient implements ModelClient {
  private readonly dir: string;
  private readonly candidates: string[];
  private cli?: { command: string; version: string };
  private probing?: Promise<typeof this.cli>;
  private catalog?: { at: number; value: Promise<GrokCatalog> };
  private login?: LoginAttempt;
  private loginError?: "loginFailed" | "loginExpired";

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "grok-build");
    const bin = process.platform === "win32" ? "grok.exe" : "grok";
    this.candidates = [...new Set([
      process.env.AMB_GROK_BIN?.trim(),
      path.join(dataDir, "..", "runtime", "grok", "bin", bin),
      path.join(homedir(), ".local", "bin", bin),
      path.join(homedir(), ".grok", "bin", bin),
      "grok",
    ].filter((value): value is string => !!value))];
  }

  private get spawnOptions() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    return { cwd: this.dir, env: accountEnv(this.dir), windowsHide: true };
  }

  private run(command: string, args: string[]) {
    return execFileAsync(command, args, {
      ...this.spawnOptions,
      encoding: "utf8",
      timeout: 12_000,
      maxBuffer: 256 * 1024,
    });
  }

  private async executable() {
    if (this.cli) return this.cli;
    this.probing ??= (async () => {
      for (const command of this.candidates) {
        if (path.isAbsolute(command) && !existsSync(command)) continue;
        const result = await this.run(command, ["--version"]).catch(() => undefined);
        const version = /^grok\s+([\d.]+)/i.exec(result?.stdout.trim() ?? "")?.[1];
        if (version) return this.cli = { command, version };
      }
      return undefined;
    })().finally(() => { this.probing = undefined; });
    return this.probing;
  }

  private async readCatalog(): Promise<GrokCatalog> {
    const cli = await this.executable();
    if (!cli || this.login) return { signedIn: false, models: [] };
    const status = await this.run(cli.command, ["whoami", "--format", "json"]).catch(() => undefined);
    if (!status) return { signedIn: false, models: [], error: "statusFailed" };
    try {
      if (JSON.parse(status.stdout).isAuthenticated !== true) return { signedIn: false, models: [] };
    } catch {
      return { signedIn: false, models: [], error: "statusFailed" };
    }
    const listing = await this.run(cli.command, ["models"]).catch(() => undefined);
    const models = listing ? parseGrokBuildModels(listing.stdout) : [];
    return models.length ? { signedIn: true, models } : { signedIn: true, models: [], error: "modelsFailed" };
  }

  private getCatalog(refresh = false): Promise<GrokCatalog> {
    if (refresh || !this.catalog || Date.now() - this.catalog.at >= CATALOG_TTL_MS) {
      this.catalog = { at: Date.now(), value: this.readCatalog() };
    }
    return this.catalog.value;
  }

  async listModels(): Promise<string[]> {
    return (await this.getCatalog()).models;
  }

  async status(refresh = false) {
    const cli = await this.executable();
    const pending = this.login;
    let catalog = await this.getCatalog(refresh);
    if (pending && !this.login) catalog = await this.getCatalog();
    return {
      available: !!cli,
      version: cli?.version,
      signedIn: catalog.signedIn,
      models: catalog.models,
      loginPending: !!this.login,
      loginUrl: this.login?.url,
      loginExpiresAt: this.login?.expiresAt,
      error: this.loginError ?? catalog.error,
    };
  }

  async startLogin() {
    const cli = await this.executable();
    if (!cli) throw new Error("Grok Build CLI is not installed");
    const catalog = await this.getCatalog(true);
    if (this.login || catalog.signedIn) return this.status();
    this.loginError = undefined;
    this.catalog = undefined;
    const child = spawn(cli.command, ["--no-auto-update", "login", "--device-auth"], {
      ...this.spawnOptions, stdio: "pipe",
    });
    child.stdin.on("error", () => {});
    child.stdin.end();
    const expiresAt = Date.now() + LOGIN_TIMEOUT_MS;
    const timer = setTimeout(() => {
      if (this.login?.child !== child) return;
      this.cancelLogin();
      this.loginError = "loginExpired";
    }, LOGIN_TIMEOUT_MS);
    timer.unref();
    const attempt: LoginAttempt = { child, expiresAt, timer };
    this.login = attempt;
    let output = "";
    const collect = (chunk: string) => {
      if (attempt.url) return;
      output = (output + chunk).slice(-16_384);
      // Wait for the whole line so a long URL split across chunks stays intact.
      const end = output.lastIndexOf("\n");
      if (end >= 0) attempt.url = grokDeviceUrl(output.slice(0, end));
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    child.once("error", () => this.finishLogin(attempt, false));
    child.once("close", (code) => this.finishLogin(attempt, code === 0));
    return this.status();
  }

  private finishLogin(attempt: LoginAttempt, completed: boolean): void {
    if (this.login !== attempt) return;
    clearTimeout(attempt.timer);
    this.login = undefined;
    this.catalog = undefined;
    this.loginError = completed ? undefined : "loginFailed";
  }

  cancelLogin(): void {
    const attempt = this.login;
    if (!attempt) return;
    this.finishLogin(attempt, true);
    attempt.child.kill();
  }

  async logout() {
    this.cancelLogin();
    const cli = await this.executable();
    if (!cli) throw new Error("Grok Build CLI is not installed");
    this.catalog = undefined;
    await this.run(cli.command, ["logout"]).catch(() => { throw new Error("Grok Build sign-out failed"); });
    this.loginError = undefined;
    return this.status(true);
  }

  async streamChat(req: ChatRequest, onDelta: (delta: string) => void): Promise<string> {
    req.signal?.throwIfAborted();
    const cli = await this.executable();
    const catalog = await this.getCatalog();
    req.signal?.throwIfAborted();
    if (!cli || !catalog.signedIn) throw new Error("请在「模型服务 → Grok 账号登录」中连接 Grok Build。");
    const id = req.model.trim();
    if (!catalog.models.includes(id)) throw new Error("这个 Grok 模型当前对已登录账号不可用，请刷新模型列表。");
    const modelId = id.slice(PREFIX.length);
    const child = spawn(cli.command, [
      "--no-auto-update", "--tools", "", "--sandbox", "strict",
      "--disable-web-search", "--no-subagents", "--no-memory", "agent", "stdio",
    ], { ...this.spawnOptions, stdio: "pipe" });
    const acp = new GrokAcp(child, req.signal);
    try {
      const init = await acp.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
      const methods = (init?.authMethods ?? []).map((method: { id: string }) => method.id);
      const methodId = ["cached_token", "grok.com"].find((id) => methods.includes(id));
      if (!methodId) throw new Error("Grok Build did not offer account authentication");
      await acp.request("authenticate", { methodId, _meta: { headless: true } });
      const session: GrokSession = await acp.request("session/new", { cwd: this.dir, mcpServers: [] });
      if (!session?.sessionId) throw new Error("Grok Build did not create a chat session");
      const { sessionId } = session;
      const modelOption = session.configOptions?.find((option) => option.category === "model" || option.id === "model");
      if (modelOption) {
        if (modelOption.currentValue !== modelId) {
          const selected: GrokSession = await acp.request("session/set_config_option", {
            sessionId, configId: modelOption.id, value: modelId,
          });
          if (!selected?.configOptions?.some((option) => option.id === modelOption.id && option.currentValue === modelId))
            throw new Error("Grok Build did not confirm the selected model");
        }
      } else if (session.models?.currentModelId !== modelId) {
        if (!session.models?.availableModels?.some((model) => model.modelId === modelId))
          throw new Error("Grok Build did not offer the selected model in this session");
        await acp.request("session/set_model", { sessionId, modelId });
      }
      let text = "";
      acp.onUpdate = ({ sessionId: from, update }) => {
        const delta = update?.content?.text;
        if (from !== sessionId || update?.sessionUpdate !== "agent_message_chunk" || update.content?.type !== "text" || !delta) return;
        text += delta;
        onDelta(delta);
      };
      const messages = req.messages.map(({ role, content }) => [
        role,
        typeof content === "string" ? content : content.filter((part) => part.type === "text").map((part) => part.text).join("\n"),
      ]);
      const response = await acp.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: "Respond to this Boji Bot conversation. Message roles and text follow in JSON.\n" + JSON.stringify(messages) }],
      }, 10 * 60_000);
      if (response?.stopReason !== "end_turn") throw new Error("Grok Build ended the turn before completion");
      if (!text.trim()) throw new Error("Grok Build returned an empty reply");
      return text;
    } finally {
      acp.close();
    }
  }
}
