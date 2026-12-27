import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ChatMessage, ChatRequest, ModelClient } from "./client.js";
import { isGrokBuildModel } from "./grok-build.js";

const execFileAsync = promisify(execFile);
const MODEL_PREFIX = "antigravity/";
const COMMAND_TIMEOUT_MS = 30_000;
const CHAT_TIMEOUT_MS = 10 * 60_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const MAX_STDERR = 12_000;

export const ANTIGRAVITY_PREFIX = MODEL_PREFIX;

export function isAntigravityModel(model: string): boolean {
  return model.trim().toLowerCase().startsWith(MODEL_PREFIX);
}

export function isAccountCliModel(model: string): boolean {
  return isAntigravityModel(model) || isGrokBuildModel(model);
}

export function bareAntigravityModel(model: string): string {
  return isAntigravityModel(model) ? model.trim().slice(MODEL_PREFIX.length) : model.trim();
}

export interface AntigravityStatus {
  available: boolean;
  signedIn: boolean;
  account?: string;
  executable?: string;
  version?: string;
  models: number;
  loginPending: boolean;
  loginUrl?: string;
  error?: string;
}

export interface AntigravityLoginStart {
  status: AntigravityStatus;
  loginUrl?: string;
}

type CommandResult = { code: number; stdout: string; stderr: string };

function candidateExecutables(): string[] {
  const env = process.env.AMB_ANTIGRAVITY_BIN?.trim() || process.env.AGY_BIN?.trim();
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA;
  const candidates = [
    env,
    process.platform === "win32" && localAppData ? path.join(localAppData, "agy", "bin", "agy.exe") : undefined,
    path.join(home, ".local", "bin", "agy"),
    path.join(home, "Library", "Application Support", "agy", "bin", "agy"),
    path.join(home, ".agy", "bin", "agy"),
    "agy",
  ];
  return [...new Set(candidates.filter((value): value is string => !!value))];
}

export function parseAntigravityModels(text: string): Array<{ id: string; label: string }> {
  const out: Array<{ id: string; label: string }> = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^fetching available models/i.test(line) || /^available models/i.test(line)) continue;
    const match = /^(\S+)\s+(.*?)\s*$/.exec(line);
    if (!match || !/^(?:gemini|claude)-/i.test(match[1])) continue;
    if (seen.has(match[1])) continue;
    seen.add(match[1]);
    out.push({ id: match[1], label: match[2] || match[1] });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function parseAntigravityAccount(text: string): string | undefined {
  const match = /Signed in as\s+([^\s(]+(?:@[^\s)]+)?)/i.exec(text);
  return match?.[1];
}

function antigravityModelLabel(model?: string): string {
  const bare = model ? bareAntigravityModel(model) : "";
  if (/^claude-/i.test(bare)) return "the Claude model";
  if (/^gemini-/i.test(bare)) return "the Gemini model";
  return "the Antigravity model";
}

export function formatAntigravityPrompt(messages: ChatMessage[], model?: string): string {
  const body = messages.map((message) => {
    const role = message.role.toUpperCase();
    const content = typeof message.content === "string"
      ? message.content
      : message.content.map((part) => part.type === "text"
        ? part.text
        : "[Image attachment omitted by the text-only Antigravity CLI adapter. If the conversation includes a workspace path, use that path as the source.]").join("\n");
    return `\n[${role}]\n${content}`;
  }).join("\n");
  return [
    `You are ${antigravityModelLabel(model)} inside Boji Bot.`,
    "Answer the conversation directly and concisely.",
    "Do not use tools, browse the web, modify files, or ask for permission for ordinary chat. Use the conversation context below.",
    body,
    "\n[ASSISTANT]",
  ].join("\n");
}

export function parseAntigravityStreamLine(line: string): { delta?: string; result?: string; error?: string; done?: boolean } {
  let event: any;
  try {
    event = JSON.parse(line);
  } catch {
    return {};
  }
  if (event?.error) return { error: String(event.error.message ?? event.error) };
  if (event?.event === "step_update") {
    const step = event.step_update;
    const delta = typeof step?.text_delta === "string" ? step.text_delta : undefined;
    return delta ? { delta } : {};
  }
  if (event?.event === "result") {
    const result = event.result;
    if (result?.status && result.status !== "SUCCESS") return { error: String(result.error ?? result.status) };
    return { result: typeof result?.response === "string" ? result.response : "", done: true };
  }
  return {};
}

export class AntigravityCliClient implements ModelClient {
  private executable: string | undefined;
  private version: string | undefined;
  private modelCache: { at: number; models: string[] } | undefined;
  private loginChild: ChildProcessWithoutNullStreams | undefined;
  private loginUrl: string | undefined;
  private loginWait: Promise<void> | undefined;
  private lastError: string | undefined;

  constructor(private readonly cwd = os.tmpdir()) {}

  async listModels(): Promise<string[]> {
    if (this.modelCache && Date.now() - this.modelCache.at < 30_000) return this.modelCache.models;
    const command = await this.resolveExecutable();
    if (!command) return [];
    const result = await this.run(["models"], COMMAND_TIMEOUT_MS);
    if (result.code !== 0) {
      this.lastError = compactError(result.stderr || result.stdout || `agy models exited with ${result.code}`);
      return [];
    }
    const models = parseAntigravityModels(result.stdout).map((model) => MODEL_PREFIX + model.id);
    this.modelCache = { at: Date.now(), models };
    this.lastError = undefined;
    return models;
  }

  async refreshModels(): Promise<string[]> {
    this.modelCache = undefined;
    return this.listModels();
  }

  async streamChat(req: ChatRequest, onDelta: (delta: string) => void): Promise<string> {
    const model = bareAntigravityModel(req.model);
    if (!model) throw new Error("Antigravity model is empty");
    const command = await this.resolveExecutable();
    if (!command) throw new Error("Antigravity CLI was not found. Install agy and sign in first.");
    const prompt = formatAntigravityPrompt(req.messages, model);
    const child = spawn(command, [
      "-p", prompt,
      "--model", model,
      "--output-format", "stream-json",
      "--print-timeout", `${Math.ceil(CHAT_TIMEOUT_MS / 1000)}s`,
      "--disable-slash-commands",
    ], { cwd: this.cwd, env: process.env, stdio: "pipe", windowsHide: true });
    let full = "";
    let stdoutBuffer = "";
    let stderr = "";
    let settled = false;
    const abort = () => {
      if (!settled) child.kill();
    };
    req.signal?.addEventListener("abort", abort, { once: true });
    const result = new Promise<string>((resolve, reject) => {
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      const consume = (line: string) => {
        const parsed = parseAntigravityStreamLine(line);
        if (parsed.error) {
          fail(new Error(parsed.error));
          return;
        }
        if (parsed.delta) {
          full += parsed.delta;
          onDelta(parsed.delta);
        }
        if (parsed.result && !full) {
          full = parsed.result;
          onDelta(parsed.result);
        }
      };
      child.stdout.on("data", (chunk: Buffer | string) => {
        stdoutBuffer += String(chunk);
        let index = -1;
        while ((index = stdoutBuffer.search(/\r?\n/)) >= 0) {
          const line = stdoutBuffer.slice(0, index);
          stdoutBuffer = stdoutBuffer.slice(index + (stdoutBuffer[index] === "\r" ? 2 : 1));
          consume(line);
        }
      });
      child.stderr.on("data", (chunk: Buffer | string) => {
        stderr = (stderr + String(chunk)).slice(-MAX_STDERR);
      });
      child.once("error", (error) => fail(error));
      child.once("close", (code, signal) => {
        if (settled) return;
        if (stdoutBuffer.trim()) consume(stdoutBuffer.trim());
        settled = true;
        if (req.signal?.aborted) {
          reject(new Error("Antigravity request was cancelled"));
          return;
        }
        if (code !== 0) {
          reject(new Error(compactError(stderr || `agy exited with ${code ?? signal ?? "unknown status"}`)));
          return;
        }
        if (!full) {
          reject(new Error(compactError(stderr || "Antigravity returned an empty response")));
          return;
        }
        resolve(full);
      });
    });
    try {
      return await result;
    } finally {
      req.signal?.removeEventListener("abort", abort);
      if (!settled) child.kill();
    }
  }

  async status(): Promise<AntigravityStatus> {
    const command = await this.resolveExecutable();
    if (!command) return { available: false, signedIn: false, models: 0, loginPending: !!this.loginChild, error: this.lastError };
    const version = this.version ?? (await this.run(["--version"], COMMAND_TIMEOUT_MS)).stdout.trim();
    this.version = version || undefined;
    const auth = await this.run(["login", "--status"], COMMAND_TIMEOUT_MS);
    const combined = `${auth.stdout}\n${auth.stderr}`;
    const signedIn = auth.code === 0 && /signed in as/i.test(combined);
    const account = parseAntigravityAccount(combined);
    return {
      available: true,
      signedIn,
      ...(account ? { account } : {}),
      executable: command,
      ...(version ? { version } : {}),
      models: this.modelCache?.models.length ?? 0,
      loginPending: !!this.loginChild,
      ...(this.loginUrl ? { loginUrl: this.loginUrl } : {}),
      ...(!signedIn && auth.code !== 0 && !this.loginChild ? { error: compactError(combined) } : {}),
    };
  }

  async startLogin(): Promise<AntigravityLoginStart> {
    const command = await this.resolveExecutable();
    if (!command) throw new Error("Antigravity CLI was not found. Install agy first.");
    if (this.loginChild) return { status: await this.status(), ...(this.loginUrl ? { loginUrl: this.loginUrl } : {}) };
    const child = spawn(command, ["login", "--no-browser"], { cwd: this.cwd, env: process.env, stdio: "pipe", windowsHide: true });
    this.loginChild = child;
    this.loginUrl = undefined;
    let buffer = "";
    let resolveUrl!: (url: string) => void;
    let rejectUrl!: (error: Error) => void;
    const url = new Promise<string>((resolve, reject) => { resolveUrl = resolve; rejectUrl = reject; });
    const read = (chunk: Buffer | string) => {
      buffer += String(chunk);
      const match = /https:\/\/accounts\.google\.com\/[^\s]+/i.exec(buffer);
      if (match && !this.loginUrl) {
        this.loginUrl = match[0];
        resolveUrl(match[0]);
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("error", (error) => rejectUrl(error));
    this.loginWait = new Promise<void>((resolve) => {
      child.once("close", () => {
        this.loginChild = undefined;
        this.loginWait = undefined;
        resolve();
      });
    });
    const timer = setTimeout(() => rejectUrl(new Error("Antigravity login did not provide a Google login URL")), 10_000);
    timer.unref();
    try {
      const loginUrl = await url;
      return { status: await this.status(), loginUrl };
    } finally {
      clearTimeout(timer);
    }
  }

  async completeLogin(code: string): Promise<AntigravityStatus> {
    const value = code.trim();
    if (!value) throw new Error("Authorization code is empty");
    const child = this.loginChild;
    if (!child) throw new Error("No Antigravity login is waiting for an authorization code");
    child.stdin.write(value + "\n");
    await this.loginWait;
    const status = await this.status();
    if (!status.signedIn) throw new Error(status.error || "Antigravity login did not complete");
    this.modelCache = undefined;
    return status;
  }

  async logout(): Promise<AntigravityStatus> {
    if (this.loginChild) this.loginChild.kill();
    const command = await this.resolveExecutable();
    if (!command) throw new Error("Antigravity CLI was not found");
    const result = await this.run(["logout"], COMMAND_TIMEOUT_MS);
    if (result.code !== 0) throw new Error(compactError(result.stderr || result.stdout || "Antigravity logout failed"));
    this.modelCache = undefined;
    this.loginUrl = undefined;
    return this.status();
  }

  private async resolveExecutable(): Promise<string | undefined> {
    if (this.executable) return this.executable;
    for (const candidate of candidateExecutables()) {
      if (candidate === "agy" || fs.existsSync(candidate)) {
        const probe = await this.run(["--version"], COMMAND_TIMEOUT_MS, candidate);
        if (probe.code === 0) {
          this.executable = candidate;
          this.version = probe.stdout.trim() || undefined;
          return candidate;
        }
      }
    }
    this.lastError = "agy executable not found";
    return undefined;
  }

  private async run(args: string[], timeoutMs: number, command = this.executable ?? candidateExecutables()[0]): Promise<CommandResult> {
    try {
      const result = await execFileAsync(command, args, { cwd: this.cwd, env: process.env, windowsHide: true, timeout: timeoutMs, maxBuffer: 256 * 1024, encoding: "utf8" });
      return { code: 0, stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
    } catch (error) {
      const e = error as Error & { code?: number | string; stdout?: string; stderr?: string; killed?: boolean };
      return { code: typeof e.code === "number" ? e.code : 1, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? e.message ?? "") };
    }
  }
}

export class UnifiedModelClient implements ModelClient {
  constructor(
    private readonly primary: ModelClient,
    private readonly antigravity?: ModelClient,
    private readonly grokBuild?: ModelClient,
  ) {}

  async listModels(): Promise<string[]> {
    // Keep local account models available while the gateway is offline.
    const lists = await Promise.all([this.primary, this.antigravity, this.grokBuild]
      .map((client) => client?.listModels().catch(() => []) ?? []));
    return [...new Set(lists.flat())];
  }

  streamChat(req: ChatRequest, onDelta: (delta: string) => void): Promise<string> {
    if (isAntigravityModel(req.model)) {
      if (!this.antigravity) return Promise.reject(new Error("Antigravity is not available in this process"));
      return this.antigravity.streamChat(req, onDelta);
    }
    if (isGrokBuildModel(req.model)) {
      if (!this.grokBuild) return Promise.reject(new Error("Grok Build account models are unavailable in this process"));
      return this.grokBuild.streamChat(req, onDelta);
    }
    return this.primary.streamChat(req, onDelta);
  }
}

function compactError(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, MAX_STDERR);
}
