import { IOS_ORIGIN } from "../mobile/apns.js";
import { COMPLETION_DEVICE, COMPLETION_ENROLL, COMPLETION_RESULT, CompletionHttpError } from "../mobile/completion.js";
import { orcaRelease } from "./orca-release.js";
import { nativeMode } from "../agent/native-controls.js";
import { GPU_PATH, GpuMonitor } from "./gpu-monitor.js";
import { gpuBotTag } from "../agent/gpu-tag.js";
import { presentStoredActivity } from "../agent/activity.js";
import { goalChange } from "../agent/goals.js";
import { resolveSkillSelection } from "../agent/skills.js";
import { WebUploads, UploadError } from "./uploads.js";
import { consoleInputText, replayConsoleParts, retainedMessageFiles } from "./chat-input.js";
import { storeInbound } from "../core/runtime.js";
import { officeSnapshot } from "./office.js";
import { workspaceApi } from '../workspaces/api.js';
import { WorkspaceError } from '../workspaces/service.js';
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { appVersion, type App } from "../app.js";
import type { InboundEvent, OutboundOp, ReplySession } from "../core/types.js";
import { eventText, isMessenger, isPushChannel } from "../core/types.js";
import type { PlatformError } from "../channels/messenger/transport.js";
import { findAppRoot } from "../magpie/supervisor.js";
import { botAppApi, serveBotAppStatic } from "./botapp.js";
import { createStaticFileHandler } from "./static-files.js";
import { collectHostMemorySnapshot, validHostMemorySnapshot, type HostMemorySnapshot } from "./host-memory.js";
import { logFilePath, logger, readLogTail, registerSecret } from "../log.js";
import { diagnosticsReport, safeStatus, testAgent, testModel } from "../diagnostics.js";
import { REASONING_EFFORTS, ZOOMS, normalizeLowBalance, saveConfigFile } from "../config.js";
import { ApiError, ROUTING_STRATEGIES } from "../account/client.js";
import { OAuthError } from "../account/oauth.js";
import { normalizeLine } from "../modelflare.js";
import { officialProvider } from "../official-providers.js";
import { testModelflareDomains } from "../modelflare-domains.js";
import { SseReply } from "./sse-reply.js";
import { createTokenLogin, tokenLoginPage } from "./token-login.js";
import { LiveTurns, visibleChatMessages, type LiveTurn } from "./live.js";
import { botWorkspace, describeFile, resolveFile, runnable, sendFile } from "./files.js";
import { connectionFromPids } from "../agent/peer-guard.js";
import { type ApprovalRow, type Message, type Store } from "../store/db.js";
import { GroupWeb, GroupHttpError } from "./group-service.js";
import { handleWebPush, publicPushAsset } from "../notifications/web-api.js";
import { CollaborationError } from "../core/collaboration-protocol.js";
import { resolveGroupAttachment } from "./group-attachments.js";
import { defaultLine } from "../agent/approvals.js";
import { normalizeSettings } from "../agent/settings.js";
import { SEARCH_PROVIDERS, normalizeSearxUrl, type SearchProvider } from "../agent/search.js";
import { ConnectionError, connectionUserMessage } from "../agent/accounts.js";
import { scopeLabel } from "../agent/memory.js";
import { pwshProbe, type PwshMode, type PwshStatus } from "../agent/pwsh.js";
import { ACCESS_CHANNELS, peerName, shortPeer, whoText, type AccessChannel } from "../core/access.js";
import type { AccessEntry, RuleMode } from "../store/db.js";
import { normalizeSchedule, type Schedule } from "../tasks/schedule.js";
import { exportFileName } from "../tasks/export.js";
import type { StageGroup } from "../tasks/stage.js";
import { GUIDE_STEPS, deriveGuide, isGuideStep, mergeGuide, normalizeGuide, type GuideState } from "../guide.js";
import { lang, normalizeLang, requestLang, setLangPref, t, withLang, type LangPref, t as tr } from "../i18n/index.js";

const log = logger("web");
const require = createRequire(import.meta.url);

export interface WebServer {
  url: string;
  port: number;
  token: string;
  close(): Promise<void>;
}

function vendorFiles(): Record<string, string> {
  const resolve = (spec: string) => {
    try {
      return require.resolve(spec);
    } catch {
      return "";
    }
  };
  const three = resolve("three");
  const threeBuild = three ? path.dirname(three) : "";
  const threeRoot = threeBuild ? path.dirname(threeBuild) : "";
  const threeFiles = threeRoot ? Object.fromEntries([
    ...["three.module.js", "three.core.js"].map(name => [name, path.join(threeBuild, name)]),
    ...["controls/OrbitControls.js", "renderers/CSS2DRenderer.js", "environments/RoomEnvironment.js", "geometries/RoundedBoxGeometry.js", "utils/BufferGeometryUtils.js"].map(name => ["three/addons/" + name, path.join(threeRoot, "examples/jsm", name)]),
  ]) : {};
  const preact = resolve("preact");
  const preactDir = preact ? path.dirname(path.dirname(preact)) : "";
  return {
    ...threeFiles,
    "preact.mjs": preactDir ? path.join(preactDir, "dist", "preact.mjs") : "",
    "hooks.mjs": preactDir ? path.join(preactDir, "hooks", "dist", "hooks.mjs") : "",
    "htm.mjs": (() => {
      const h = resolve("htm");
      return h ? path.join(path.dirname(h), "htm.mjs") : "";
    })(),
  };
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function readJson(req: http.IncomingMessage, limit = 1_000_000): Promise<any> {
  const ct = String(req.headers["content-type"] || "");
  if (!ct.includes("application/json")) throw new HttpError(415, t("web.needJson"));
  let body = "";
  for await (const c of req) {
    body += c;
    if (body.length > limit) throw new HttpError(413, t("web.bodyTooLarge"));
  }
  return body ? JSON.parse(body) : {};
}

/** Notion 一键授权的回调地址（必须和注册时一致，所以固定） */
const NOTION_CALLBACK = "/oauth/notion/callback";

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** 下载一份 Markdown（3f 的导出）：文件名用 RFC 5987 编码，中文标题照样 */
function sendMarkdown(res: http.ServerResponse, title: string, text: string): void {
  const name = exportFileName(title);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "_");
  res.writeHead(200, {
    "content-type": "text/markdown; charset=utf-8",
    "cache-control": "no-store",
    "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
  });
  res.end(text);
}

function publicBot(b: NonNullable<ReturnType<App["store"]["getBot"]>>) {
  return {
    id: b.id,
    gpuTag: gpuBotTag(b.id),
    name: b.name,
    systemPrompt: b.systemPrompt,
    defaultModel: b.defaultModel,
    settings: b.settings,
    origin: b.origin,
    app: b.app,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  };
}

/** 历史消息给界面：交付的文件带上名字、大小、是不是直接显示的图片、还在不在 */
function publicMessage(m: Message) {
  return m.files ? { ...m, files: m.files.map((p) => describeFile(p)) } : m;
}

function publicConsoleMessage(m: Message) {
  return publicMessage(m.role === "user" ? { ...m, inputText: consoleInputText(m) } : m);
}

/** 网页“测试对话”渠道：收集输出 */
class CollectReply implements ReplySession {
  text = "";
  prompts: Array<{ kind: string; prompt: string; requestId?: string; code?: string }> = [];
  files: string[] = [];
  async apply(op: OutboundOp): Promise<void> {
    if (op.type === "file") this.files.push(op.name);
    if (op.type === "stream.finish" || op.type === "text") this.text += (this.text ? "\n" : "") + op.text;
    else if (op.type === "interactive") this.prompts.push({ kind: op.kind, prompt: op.prompt, requestId: op.requestId, code: op.code });
  }
}

/** 网页控制台对话：每个机器人一个固定会话 <botId>:web:console */
function webEvent(
  botId: string,
  text: string,
  conversation: InboundEvent["conversation"] = { kind: "dm", id: "console" },
  parts: InboundEvent["parts"] = [{ type: "text", text }],
): InboundEvent {
  return {
    id: crypto.randomUUID(),
    channel: "web",
    botId,
    conversation,
    sender: { id: "owner", name: "控制台" },
    parts,
    replyHandle: {},
    receivedAt: Date.now(),
  };
}
const consoleConvId = (botId: string) => `${botId}:web:console`;

/** 审批 / 提问给界面的字段；后台任务的带上任务名（卡片上「GPU 价格调研」想问你），有默认回答的带上「不回复就按中文做」 */
function publicApproval(r: ApprovalRow, store?: Store) {
  const { payload, result, ...rest } = r;
  let questions: unknown = undefined;
  if (r.kind === "question") {
    try {
      questions = JSON.parse(payload);
    } catch {
      questions = [];
    }
  }
  const taskTitle = r.taskId ? store?.getTask(r.taskId)?.title : undefined;
  const note = r.taskId && r.status === "pending" ? defaultLine(r) : undefined;
  return { ...rest, questions, ...(taskTitle ? { taskTitle } : {}), ...(note ? { note } : {}) };
}

/** 允许名单 / 使用请求：界面要的字段（平台 id 只给末尾几位，界面不需要完整的） */
function publicAccess(e: AccessEntry) {
  return {
    id: e.id,
    channel: e.channel,
    peer: shortPeer(e.peerId),
    who: whoText(e),
    status: e.status,
    source: e.source,
    code: e.code,
    text: e.text,
    requests: e.requests,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    decidedAt: e.decidedAt,
  };
}

/** 账户操作的错误：Modelflare 返回的状态码原样带给界面（没有状态码的网络错误按 502） */
async function accountCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError) throw new HttpError(e.status >= 400 && e.status < 500 ? e.status : 502, e.message);
    if (e instanceof OAuthError) throw new HttpError(502, e.message);
    throw e;
  }
}

function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

export async function startWebServer(app: App, opts: { port?: number; host?: string } = {}): Promise<WebServer> {
  const cfg = app.config;
  const host = opts.host ?? cfg.ui.host;
  const uiDir = path.join(findAppRoot(), "ui");
  const hostMemoryFiles = [path.join(uiDir, "host-memory.json"), path.join(cfg.dataDir, "host-memory.json")];
  let hostMemorySnapshot: HostMemorySnapshot | null = null;
  const vendor = vendorFiles();
  // 非回环地址（如 Docker 0.0.0.0）必须带访问令牌；未配置则生成并写入数据目录（不打印到日志）
  let token = cfg.ui.token;
  // 用上目录 Bot 之后，命令行方式在非 Linux 的回环模式下也要令牌：技能脚本是外部代码，而进程来源检查只在 Linux 生效（agent/peer-guard.ts）。
  // 目录没启用时没有外部代码，行为不变
  const usesCatalog = app.catalog.remoteEnabled || app.store.listBots().some((b) => b.origin === "catalog");
  const loopbackNeedsToken = isLoopback(host) && !app.desktop && process.platform !== "linux" && usesCatalog;
  if ((!isLoopback(host) || loopbackNeedsToken) && !token) {
    const f = path.join(cfg.dataDir, "ui-token");
    token = fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim() : crypto.randomBytes(18).toString("base64url");
    fs.writeFileSync(f, token, { mode: 0o600 });
    log.warn(`UI 监听在 ${host}，访问需带令牌：见 ${f}（打开 /?token=<令牌> 一次即可）`);
  }
  registerSecret(token);
  const browserTokenLogin = createTokenLogin(token);
  let gpuMonitor: GpuMonitor | undefined;
  const uploads = new WebUploads(cfg.dataDir, { onCleanup: result => log.info("expired temporary uploads removed", result) });
  let mediaTurns = 0;
  async function prepareChat(req: http.IncomingMessage, id: string) {
    const b = await readJson(req);
    let text = String(b.text ?? "").trim();
    const ids = b.uploads ?? [];
    if (!Array.isArray(ids)) throw new HttpError(400, "附件标识格式错误");
    if (!text && !ids.length) throw new HttpError(400, t("web.emptyText"));
    if (ids.length && text.startsWith("/")) throw new HttpError(400, "附件请与普通消息一起发送，不要与斜杠命令混用");
    let selected;
    try { selected = resolveSkillSelection(b.skills); } catch(e) { throw new HttpError(400, (e as Error).message); }
    let skillSignature: string | undefined;
    if (selected.length) {
      if (text.startsWith("/")) throw new HttpError(400, "技能请与任务描述一起发送，不要与斜杠命令混用。");
      skillSignature = app.workspaces.signature(id);
      if (b.skillWorkspace !== skillSignature) throw new HttpError(409, "工作区已切换，请重新选择技能；草稿已保留。");
      app.workspaces.preflight(id, skillSignature);
      if (!app.agent.available || app.agent.host(id).engine !== "codex") throw new HttpError(400, "所选技能需要原生 Codex 执行引擎。");
      const catalog = await app.agent.host(id).skills(app.store.getBot(id)?.defaultModel || app.config.llm.defaultModel);
      app.workspaces.preflight(id, skillSignature);
      try { selected = resolveSkillSelection(selected, catalog); } catch(e) { throw new HttpError(400, (e as Error).message); }
      text = selected.map(skill => "$" + skill.name).join(" ") + "\n\n" + text;
    }
    const ev = webEvent(id, text);
    if (selected.length) { ev.skills = selected; ev.workspaceSignature = skillSignature; }
    const userFiles = [];
    let reserved = false;
    const releaseMedia = () => {
      if (!reserved) return;
      reserved = false; mediaTurns--;
      for (const part of ev.parts) if (part.type === "image" || part.type === "file" || part.type === "video") part.data = undefined;
    };
    try {
      if (ids.length) {
      if (mediaTurns >= 4) throw new HttpError(429, "正在处理的附件较多，请稍后重试；草稿已保留");
      mediaTurns++; reserved = true;
      const signature = app.workspaces.signature(id);
      ev.workspaceSignature = signature;
      app.workspaces.preflight(id, signature);
      const batch = await uploads.take(ids, id, signature);
      try {
        app.workspaces.preflight(id, signature);
        const workspace = app.workspaces.directory(app.workspaces.active(id));
        ev.parts.push(...batch.parts);
        storeInbound(workspace, ev);
        for (const p of batch.parts) {
          if (p.type === "text" || p.type === "voice" || p.type === "quote") continue;
          if (!p.path || p.error) throw new HttpError(500, "附件保存失败，消息尚未发送，请重试");
          userFiles.push({ ...describeFile(path.resolve(workspace, p.path), p.name), ...(p.type === "image" ? { image: true } : {}) });
        }
      } finally { await batch.release(); }
    }
      return { text, ev, userFiles, releaseMedia, delivery: b.delivery === "steer" ? "steer" as const : "queue" as const };
    } catch (e) { releaseMedia(); throw e; }
  }

  let boundPort = 0;
  const allowedHosts = () => new Set([`127.0.0.1:${boundPort}`, `localhost:${boundPort}`, `[::1]:${boundPort}`]);

  // —— 网页控制台进行中的消息：切走再切回、刷新后能接上，停止按钮不依赖发消息的那个请求 ——
  const live = new LiveTurns(app.store);
  function startLive(botId: string, text: string): LiveTurn {
    const convId = consoleConvId(botId);
    const last = app.store.getConversation(convId) ? (app.store.listMessages(convId, 1).at(-1)?.id ?? 0) : 0;
    return live.start(convId, botId, text, last);
  }
  // 代理自己醒来的一轮（后台命令结束）：像一条进行中的消息那样登记（没有用户消息），界面接上就能看到；结束时移出登记
  app.runtime.registerReplier("*", "web", (conv) => {
    if (conv.id !== consoleConvId(conv.botId)) return undefined;
    const t = startLive(conv.botId, "");
    return { out: t, done: () => live.end(t, "done", { conversationId: conv.id }) };
  });

  /** 排进会话队列交给运行时；结束时先移出登记，再通知发消息的请求和所有接上的界面。不抛错 */
  async function runLive(t: LiveTurn, ev: InboundEvent, out: ReplySession = t, existingUserMessageId?: number): Promise<void> {
    let err: Error | undefined;
    await app.queue.run(t.conversationId === consoleConvId(t.botId) ? `web:${t.botId}:console` : `web:${t.conversationId}`, async () => {
      try {
        const isConsole = t.conversationId === consoleConvId(t.botId);
        await app.runtime.handle(ev, out, { signal: t.abort.signal, existingUserMessageId, followup: t.followup,
          ...(isConsole ? { inputText: t.userText, onUserStored: (id: number) => t.markUserStored(id) } : {}),
        });
      } catch (e) {
        err = e as Error;
      }
    });
    if (err) {
      log.warn("web chat failed", { message: err.message.slice(0, 300) });
      live.end(t, "error", { message: err.message });
    } else live.end(t, "done", { conversationId: t.conversationId });
  }

  const groupWeb = new GroupWeb({ app, uploads, live, runLive, stopConversation, publicMessage, publicApproval });
  /** 停止会话里在处理的消息：网页的（含排队的）和其它渠道的都停 */
  function stopConversation(convId: string): boolean {
    const n = live.stop(convId);
    return app.runtime.stop(convId) || n > 0;
  }
  /** 网页里发的 /stop 连排在后面的网页消息一起停；其余同 interceptReply */
  function interceptWeb(ev: InboundEvent): { handled: boolean; ack?: string } {
    if (eventText(ev).trim().toLowerCase() === "/stop") live.stop(consoleConvId(ev.botId));
    return app.runtime.interceptReply(ev);
  }

  function authorized(req: http.IncomingMessage, url: URL, res: http.ServerResponse): boolean {
    // 代理沙箱可访问回环网络：拒绝一切来自 DSH 子进程及其工具进程的请求（防止自行批准/读取配置）
    const pids = app.agent.childPids();
    if (pids.length && connectionFromPids(req.socket.remotePort, req.socket.localPort, pids)) {
      log.warn("blocked request from agent sandbox", { path: url.pathname });
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" }).end("forbidden from agent sandbox");
      return false;
    }
    // 防 DNS rebinding：回环模式只接受 127.0.0.1/localhost 的 Host
    if (isLoopback(host) && !allowedHosts().has(String(req.headers.host))) {
      res.writeHead(421).end("bad host");
      return false;
    }
    // This exact write route authenticates its own installation-only bearer in api().
    if (req.method === "PUT" && url.pathname === COMPLETION_DEVICE) return true;
    if (!token) return true;
    if (browserTokenLogin(req, url, res)) return false;
    if ((req.method === "GET" || req.method === "HEAD") && publicPushAsset(url.pathname)) return true;
    // 目录 Bot 的界面跑在不透明来源的沙箱里，带不上 Cookie；这条路径下只有静态文件，没有用户数据（web/botapp.ts）
    if (url.pathname.startsWith("/amb/botapp/") && (req.method === "GET" || req.method === "HEAD")) return true;
    const cookie = String(req.headers.cookie || "");
    const ok = cookie.split(/;\s*/).includes(`amb_token=${encodeURIComponent(token)}`) || req.headers["x-amb-token"] === token;
    if (ok) return true;
    if (url.searchParams.get("token") === token) {
      url.searchParams.delete("token");
      res.writeHead(302, { "set-cookie": `amb_token=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=34560000`, location: url.pathname + url.search });
      res.end();
      return false;
    }
    if ((req.method === "GET" || req.method === "HEAD") && (url.pathname === "/" || url.pathname === "/index.html")) {
      tokenLoginPage(res, 200, "", req.method === "HEAD");
      return false;
    }
    res.writeHead(401, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end(t("web.needToken"));
    return false;
  }

  async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const p = url.pathname.slice("/amb/api".length);
    const m = req.method || "GET";
    const seg = p.split("/").filter(Boolean);
    // JSON writes and binary upload routes both require non-simple content types (CORS preflight).
    const rawUpload = m === "POST" && (
      seg.length === 4 && seg[0] === "bots" && seg[2] === "chat" && seg[3] === "uploads"
      || seg.length === 3 && seg[0] === "groups" && seg[2] === "uploads");
    if (rawUpload && (!/^application\/octet-stream\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim()) || !req.headers["x-upload-name"])) throw new HttpError(415, "附件上传需要二进制类型和文件名");
    if (!rawUpload && (m === "POST" || m === "PUT" || m === "PATCH") && !/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) {
      throw new HttpError(415, t("web.needJson"));
    }

    if (m === "PUT" && (url.pathname === COMPLETION_DEVICE || url.pathname === COMPLETION_ENROLL)) {
      const enroll = url.pathname === COMPLETION_ENROLL;
      if (!token) throw new HttpError(403, "iPhone alerts require authenticated web access");
      const origin = req.headers.origin;
      if (enroll ? (origin !== undefined && origin !== IOS_ORIGIN) : origin !== undefined) throw new HttpError(403, "Invalid iPhone alert origin");
      const body = await readJson(req, 12_000).catch(error => {
        if (error instanceof SyntaxError) throw new HttpError(400, "Invalid iPhone settings JSON");
        throw error;
      });
      const key = enroll ? body?.key : String(req.headers.authorization ?? "").match(/^Bearer ([a-f0-9]{64})$/i)?.[1];
      return send(res, 200, app.mobileCompletion.register(key, body, enroll));
    }

    if (m === "GET" && url.pathname === COMPLETION_RESULT) {
      const message = app.mobileCompletion.result(url.searchParams.get("kind") ?? "", url.searchParams.get("routeId") ?? "", Number(url.searchParams.get("messageId")));
      if (!message) throw new HttpError(404, "Task result not found in this conversation");
      return send(res, 200, publicMessage(message));
    }

    if (seg[0] === "web-push") return handleWebPush(req, res, p, app.webCompletion, !!token);

    if (await workspaceApi(app,req,res,url,seg,() => readJson(req),send)) return;

    if (seg[0] === "catalog" || (seg[0] === "bots" && seg[2] === "app")) {
      const handled = await botAppApi(req, res, url, seg, {
        catalog: app.catalog,
        installer: app.botInstaller,
        getBot: (id) => app.store.getBot(id),
        publicBot,
        deleteBot: (id, keepData) => app.deleteBot(id, { keepData }),
        send,
        readJson,
        appLang: () => String(req.headers["x-amb-lang"] || "en"),
        loopback: isLoopback(host),
        desktop: app.desktop,
      });
      if (handled) return;
    }
    if (gpuMonitor && url.pathname === GPU_PATH) {
      if (m !== "GET") return send(res, 405, { error: "GET required" });
      return send(res, 200, gpuMonitor.view());
    }

    if (p === "/status" && m === "GET") {
      const mp = app.magpie;
      return send(res, 200, {
        version: appVersion(),
        dataDir: cfg.dataDir,
        username: app.username,
        desktop: !!app.desktop,
        platform: process.platform,
        // 诊断信息：内置网关只是实现细节，界面里只在"关于 → 诊断信息"展示
        gateway: mp ? { mode: "managed", state: mp.state, lastError: mp.lastError, restarts: mp.restarts } : { mode: "external", state: "external" },
        notices: app.recentNotices,
      });
    }
    if (p === "/update" && m === "GET") return send(res, 200, app.updates.status());
    if (p === "/models" && m === "GET") {
      try {
        const enabled = new Set(app.customProviders.enabledModels());
        const upstreamIds = new Set([...enabled].map(id => id.slice(id.indexOf("/") + 1)));
        const models = (await app.runtime.listModels(true)).filter(id => {
          if (id.startsWith("auto/")) return !upstreamIds.has(id.slice(5));
          return !/^custom-[a-f0-9]{24}\//.test(id) || enabled.has(id);
        });
        return send(res, 200, { models, providers: app.customProviders.list().map(({ id, name }) => ({ id, name })) });
      } catch (e) {
        return send(res, 200, { models: [], error: (e as Error).message });
      }
    }
    if (p === "/antigravity" && m === "GET") {
      const models = await app.antigravity.listModels().catch(() => []);
      return send(res, 200, { status: await app.antigravity.status(), models });
    }
    if (p === "/antigravity/refresh" && m === "POST") {
      const models = await app.antigravity.refreshModels();
      return send(res, 200, { status: await app.antigravity.status(), models });
    }
    if (p === "/antigravity/test" && m === "POST") {
      const body = await readJson(req);
      const models = await app.antigravity.listModels();
      const model = typeof body.model === "string" && models.includes(body.model) ? body.model : models[0];
      if (!model) throw new HttpError(409, "Antigravity 没有可用模型，请先登录并刷新模型列表");
      const text = await app.antigravity.streamChat({
        model,
        messages: [{ role: "user", content: "Reply with exactly AGY_OK" }],
        signal: AbortSignal.timeout(120_000),
      }, () => {});
      return send(res, 200, { ok: true, model, text, status: await app.antigravity.status() });
    }
    if (p === "/antigravity/login" && m === "POST") {
      const started = await app.antigravity.startLogin();
      if (started.loginUrl) app.desktop?.openExternal(started.loginUrl);
      return send(res, 200, { ...started.status, loginUrl: started.loginUrl, opened: !!app.desktop });
    }
    if (p === "/antigravity/login/complete" && m === "POST") {
      const body = await readJson(req);
      const code = String(body.code ?? body.link ?? "").trim();
      if (!code) throw new HttpError(400, "请输入 Google 授权码");
      return send(res, 200, await app.antigravity.completeLogin(code));
    }
    if (p === "/antigravity/logout" && m === "POST") {
      return send(res, 200, await app.antigravity.logout());
    }
    if (seg[0] === "grok-build") {
      const grok = app.grokBuild;
      if (p === "/grok-build" && m === "GET") {
        const status = await grok?.status() ?? { available: false, signedIn: false, models: [], loginPending: false };
        if (status.signedIn) app.invalidateModelInfo();
        return send(res, 200, status);
      }
      if (grok && m === "POST") {
        const body = await readJson(req);
        if (p === "/grok-build/login") return send(res, 200, await grok.startLogin());
        if (p === "/grok-build/cancel-login") {
          grok.cancelLogin();
          return send(res, 200, await grok.status());
        }
        if (p === "/grok-build/refresh" || p === "/grok-build/logout") {
          const status = p.endsWith("/logout") ? await grok.logout() : await grok.status(true);
          app.invalidateModelInfo();
          return send(res, 200, status);
        }
        if (p === "/grok-build/test") {
          const models = await grok.listModels();
          const model = typeof body.model === "string" ? body.model : models[0];
          if (!model || !models.includes(model)) throw new HttpError(409, "请登录 Grok Build 并选择可用模型。");
          const text = await grok.streamChat({
            model,
            messages: [{ role: "user", content: "Reply with exactly GROK_OK" }],
            signal: AbortSignal.timeout(90_000),
          }, () => {});
          return send(res, 200, { model, text });
        }
      }
    }
    if (p === "/modelflare/domains/test" && m === "POST") return send(res, 200, { results: await testModelflareDomains() });
    if (p === "/modelflare" && m === "GET") return send(res, 200, app.modelflareStatus());
    if (p === "/modelflare/line" && m === "PUT") {
      if (!app.magpie) throw new HttpError(409, t("web.externalNoConnection"));
      const b = await readJson(req);
      await app.setModelflareLine(normalizeLine(b.line));
      return send(res, 200, app.modelflareStatus());
    }
    if (seg[0] === "custom-providers") {
      if (!app.magpie) throw new HttpError(409, t("web.externalNoConnection"));
      try {
        if (seg.length === 1 && m === "GET") return send(res, 200, { providers: app.customProviders.list() });
        if (seg.length === 2 && seg[1] === "discover" && m === "POST") return send(res, 200, await app.customProviders.discover(await readJson(req)));
        if (seg.length === 1 && m === "POST") return send(res, 200, { providers: await app.saveCustomProvider(await readJson(req)) });
        if (seg.length === 2 && m === "PUT") return send(res, 200, { providers: await app.saveCustomProvider({ ...await readJson(req), id: seg[1] }) });
        if (seg.length === 2 && m === "DELETE") {
          await app.removeCustomProvider(seg[1]);
          return send(res, 200, { providers: app.customProviders.list() });
        }
      } catch (e) { throw new HttpError(400, (e as Error).message); }
      throw new HttpError(405, "method not allowed");
    }
    if (seg[0] === "official") {
      if (!app.magpie) throw new HttpError(409, t("web.externalNoConnection"));
      if (seg.length === 1 && m === "GET") return send(res, 200, { providers: app.officialStatus() });
      const id = decodeURIComponent(seg[1] ?? "");
      // 只认表里的厂商：接口上不能填地址，Key 不会被发到别处
      if (seg.length !== 2 || !officialProvider(id)) throw new HttpError(404, "not found");
      if (m === "DELETE") {
        await app.disconnectOfficial(id);
        return send(res, 200, { providers: app.officialStatus() });
      }
      if (m === "PUT") {
        const b = await readJson(req);
        const key = typeof b.key === "string" ? b.key.trim() : "";
        if (!key || key.length > 1024 || /\s/.test(key)) throw new HttpError(400, t("web.officialBadKey"));
        const r = await app.connectOfficial(id, key);
        if (!r.ok) throw new HttpError(r.code === "invalid_key" ? 400 : 502, r.message);
        return send(res, 200, { providers: app.officialStatus(), models: r.models });
      }
      throw new HttpError(405, "method not allowed");
    }
    if (p === "/media/models" && m === "GET") return send(res, 200, await app.mediaModels());
    if (p === "/models/info" && m === "GET") {
      if (!app.magpie) return send(res, 200, { models: {} });
      return send(res, 200, { models: await app.modelInfo(url.searchParams.get("refresh") === "1") });
    }
    if (seg[0] === "account") {
      const sub = seg.slice(1).join("/");
      if (m !== "GET" && !app.magpie) throw new HttpError(409, t("web.externalNoAccount"));
      // 浏览器登录的回调落在本程序所在机器的 127.0.0.1；界面监听在非本机地址（Docker、远程部署）时，
      // 用户的浏览器回不到它：登录后把地址栏里的链接贴回来
      const manualLogin = !isLoopback(host);
      const status = () => ({ ...app.account.status(), manualLogin });
      if (sub === "" && m === "GET") return send(res, 200, status());
      if (sub === "refresh" && m === "POST") {
        // 切回窗口时界面会来刷新；20 秒内刚读过就直接返回
        if (Date.now() - app.account.status().updatedAt >= 20_000) await app.account.refresh();
        return send(res, 200, status());
      }
      if (sub === "login" && m === "POST") {
        const loginUrl = await accountCall(() => app.account.startLogin());
        app.desktop?.openExternal(loginUrl);
        return send(res, 200, { ...status(), loginUrl, opened: !!app.desktop });
      }
      if (sub === "login/complete" && m === "POST") {
        const b = await readJson(req);
        await accountCall(async () => app.account.completeLoginFromLink(String(b.link ?? "")));
        return send(res, 200, status());
      }
      if (sub === "login/cancel" && m === "POST") {
        app.account.cancelLogin();
        return send(res, 200, status());
      }
      if (sub === "logout" && m === "POST") {
        const r = await app.account.logout();
        return send(res, 200, { ...status(), revoked: r.revoked });
      }
      if (sub === "alerts" && m === "PUT") {
        const b = await readJson(req);
        const mf = cfg.modelflare;
        if (b.lowBalanceUsd !== undefined) {
          const v = normalizeLowBalance(b.lowBalanceUsd);
          if (v !== Number(b.lowBalanceUsd)) throw new HttpError(400, t("web.lowBalanceRange"));
          mf.lowBalanceUsd = v;
        }
        if (b.lowBalancePush !== undefined) mf.lowBalancePush = !!b.lowBalancePush;
        saveConfigFile(cfg.dataDir, (f) => (f.modelflare = { ...(f.modelflare ?? {}), lowBalanceUsd: mf.lowBalanceUsd, lowBalancePush: mf.lowBalancePush }));
        return send(res, 200, status());
      }
      if (sub === "usage" && m === "GET") {
        // Modelflare 一次最多给 30 天的用量
        const days = Math.min(30, Math.max(1, Math.floor(Number(url.searchParams.get("days") || 7)) || 7));
        return send(res, 200, await accountCall(() => app.account.usage(days)));
      }
      if (sub === "notifications" && m === "GET") return send(res, 200, { data: await accountCall(() => app.account.notifications()) });
      if (sub === "invite" && m === "GET") return send(res, 200, await accountCall(() => app.account.invite()));
      if (sub === "budgets" && m === "GET") return send(res, 200, { budgets: await accountCall(() => app.account.botBudgets()) });
      if (sub === "key-quality" && m === "PUT") {
        const b = await readJson(req);
        const strategy = ROUTING_STRATEGIES.find((x) => x === b.strategy);
        if (!strategy) throw new HttpError(400, t("account.routing_invalid"));
        await accountCall(() => app.account.setRoutingStrategy(strategy));
        return send(res, 200, status());
      }
    }
    if (p === "/settings") {
      if (m === "PUT") {
        const b = await readJson(req);
        if (b.defaultModel !== undefined) app.setDefaultModel(String(b.defaultModel));
        if (b.reasoningEffort !== undefined) {
          const effort = REASONING_EFFORTS.find((x) => x === b.reasoningEffort);
          if (!effort) throw new HttpError(400, t("web.badReasoningEffort"));
          app.setReasoningEffort(effort);
        }
        if (b.imageModel !== undefined || b.videoModel !== undefined) {
          app.setMediaModels({
            ...(b.imageModel !== undefined ? { imageModel: String(b.imageModel) } : {}),
            ...(b.videoModel !== undefined ? { videoModel: String(b.videoModel) } : {}),
          });
        }
        if (b.closeToTray !== undefined) {
          cfg.ui.closeToTray = !!b.closeToTray;
          saveConfigFile(cfg.dataDir, (f) => (f.ui = { ...(f.ui ?? {}), closeToTray: cfg.ui.closeToTray }));
        }
        if (b.zoom !== undefined) {
          const z = Number(b.zoom);
          if (!ZOOMS.includes(z)) throw new HttpError(400, t("web.badZoom"));
          cfg.ui.zoom = z;
          saveConfigFile(cfg.dataDir, (f) => (f.ui = { ...(f.ui ?? {}), zoom: z }));
          app.desktop?.applyZoom(z);
        }
        if (b.lang !== undefined) {
          const l = b.lang === "system" ? "system" : normalizeLang(b.lang);
          if (!l) throw new HttpError(400, t("web.badLang"));
          cfg.ui.lang = l as LangPref;
          saveConfigFile(cfg.dataDir, (f) => (f.ui = { ...(f.ui ?? {}), lang: l }));
          setLangPref(cfg.ui.lang);
        }
        if (b.autostart !== undefined) {
          if (!app.desktop?.autostart().supported) throw new HttpError(400, t("web.noAutostart"));
          app.desktop.setAutostart(!!b.autostart);
        }
        if (b.webSearch && typeof b.webSearch === "object") {
          const w = b.webSearch as Record<string, unknown>;
          if (w.provider !== undefined && !SEARCH_PROVIDERS.includes(w.provider as SearchProvider)) throw new HttpError(400, t("web.badSearchProvider"));
          const url = w.url === undefined ? undefined : normalizeSearxUrl(String(w.url));
          if (url === undefined && w.url !== undefined) throw new HttpError(400, t("web.badSearchUrl"));
          app.setWebSearch({
            ...(w.provider !== undefined ? { provider: w.provider as SearchProvider } : {}),
            ...(w.key !== undefined ? { key: String(w.key).trim() } : {}),
            ...(url !== undefined ? { url } : {}),
          });
        }
      } else if (m !== "GET") throw new HttpError(405, "method not allowed");
      return send(res, 200, {
        defaultModel: cfg.llm.defaultModel,
        reasoningEffort: cfg.llm.reasoningEffort,
        imageModel: cfg.media.imageModel,
        videoModel: cfg.media.videoModel,
        closeToTray: cfg.ui.closeToTray,
        zoom: cfg.ui.zoom,
        lang: cfg.ui.lang,
        autostart: app.desktop ? app.desktop.autostart() : { supported: false, on: false },
        desktop: !!app.desktop,
        listen: { host, port: boundPort, tokenRequired: !!token },
        dataDir: cfg.dataDir,
        webSearch: app.webSearchView(),
      });
    }
    if (p === "/notices" && m === "GET") {
      const read = (f: string) => {
        try {
          return fs.readFileSync(path.join(findAppRoot(), f), "utf8");
        } catch {
          return "";
        }
      };
      const locale = lang();
      const notices = locale === "zh-CN" ? "THIRD_PARTY_NOTICES.md" : `THIRD_PARTY_NOTICES_${locale}.md`;
      return send(res, 200, { license: read("LICENSE"), notices: read(notices) || read("THIRD_PARTY_NOTICES.md") });
    }
    if (p === "/desktop/open-data-dir" && m === "POST") {
      if (!app.desktop) throw new HttpError(400, t("web.desktopOnly"));
      app.desktop.openDataDir();
      return send(res, 200, { ok: true });
    }
    // 界面主题变了（或刚加载完）：窗口按钮的符号颜色跟着换。只有 Windows 桌面版有这个钩子，其他环境静默忽略
    if (p === "/desktop/title-bar" && m === "POST") {
      const b = await readJson(req);
      app.desktop?.setTitleBarTheme?.(b.dark === true);
      return send(res, 200, { ok: true });
    }
    if (p === "/desktop/open-in-browser" && m === "POST") {
      if (!app.desktop) throw new HttpError(400, t("web.desktopOnly"));
      app.desktop.openInBrowser();
      return send(res, 200, { ok: true });
    }
    // busy：有消息在处理的机器人（纯对话、排队、代理还在启动都算），侧栏的"正在工作"
    // background：每个机器人正在进行的后台任务数
    // attention："需要你"的件数（侧栏那一行，没有就是 0）；needs：每个机器人几件、最早那件（机器人行的第二行）
    if (p === "/agent" && m === "GET") {
      const items = app.attention.list();
      const snapshot = { ...app.agent.status(), busy: [...new Set([...live.bots(), ...app.runtime.busyBots()])],
        ...app.tasks.backgroundCounts(), attention: items.length, needs: app.attention.byBot(items) };
      return send(res, 200, { ...snapshot, ...(url.searchParams.get("office") === "1" ? { office: officeSnapshot(app.store, app.workspaces, snapshot, items) } : {}) });
    }
    // —— 需要你（3b）：所有机器人里在等人的事，和对它们的操作 ——
    // 全局渠道账号（设置 › 连接）：所有机器人共用，消息交给哪个机器人见 core/routes.ts。key 只是账号的命名空间
    if (seg[0] === "channel-accounts") {
      if (seg.length === 1 && m === "GET") return send(res, 200, { accounts: app.channelAccounts() });
      if (p === "/channel-accounts/new-key" && m === "POST") return send(res, 200, { key: `acct_${crypto.randomBytes(6).toString("hex")}` });
      const id = decodeURIComponent(seg[1] ?? "");
      if (!/^[\w-]{1,80}$/.test(id)) throw new HttpError(404, "not found");
      const sub = seg.slice(2).join("/");
      if (sub === "channels" && m === "GET") return send(res, 200, app.channelStatus(id));
      if (seg.length === 4 && seg[3] === "settings" && m === "PUT") {
        const b = await readJson(req);
        const r = await app.updateChannelAccount(id, seg[2], {
          ...(b.label !== undefined ? { label: String(b.label) } : {}),
          ...(b.defaultBot !== undefined ? { defaultBot: String(b.defaultBot) } : {}),
          ...(b.enabled !== undefined ? { enabled: !!b.enabled } : {}),
        });
        if (r === "taken") throw new HttpError(400, tr("web.accountNameTaken"));
        if (r === "invalid") throw new HttpError(400, tr("web.badAccountName"));
        if (r !== "ok") throw new HttpError(404, tr("web.recordNotFound"));
        return send(res, 200, { accounts: app.channelAccounts() });
      }
      if (sub === "access" && m === "GET") {
        const v = app.access.view(id);
        const owner = (ch: AccessChannel) => {
          const o = v.owners[ch];
          if (!o) return null;
          const e = (o.entryId ? app.store.getAccessById(o.entryId) : undefined) ?? { channel: ch, peerId: o.peerId, senderId: o.peerId, name: "" };
          return { peer: shortPeer(o.peerId), name: peerName(e), via: o.via };
        };
        return send(res, 200, {
          policy: v.policy,
          owners: Object.fromEntries(ACCESS_CHANNELS.map((ch) => [ch, owner(ch)])),
          requests: v.requests.map(publicAccess),
          entries: v.entries.filter((e) => e.status !== "owner").map(publicAccess),
        });
      }
      if (seg[2] === "access" && seg.length === 5 && m === "POST") {
        const entry = app.store.getAccessById(decodeURIComponent(seg[3]));
        if (!entry || entry.botId !== id) throw new HttpError(404, tr("web.recordNotFound"));
        if (seg[4] === "approve" || seg[4] === "deny") {
          const r = app.access.decide(entry.id, seg[4] === "approve", "web");
          if (!r) throw new HttpError(409, tr("web.requestAlreadyHandled"));
          return send(res, 200, { entry: publicAccess(r) });
        }
      }
      // 更换主人：清掉"第一个发消息"的主人，下一个发单聊消息的人成为主人（扫码登录的微信要重新扫码）
      if (seg[2] === "access" && seg[3] === "owner" && seg.length === 5 && m === "DELETE") {
        const ch = seg[4];
        if (!isPushChannel(ch)) throw new HttpError(404, tr("web.noSuchChannel"));
        if (app.access.owner(id, ch)?.via === "login") throw new HttpError(409, tr("web.weixinOwnerRescan"));
        app.access.resetOwner(id, ch);
        return send(res, 200, { ok: true });
      }
      if (seg[2] === "access" && seg.length === 4 && m === "DELETE") {
        const entry = app.store.getAccessById(decodeURIComponent(seg[3]));
        if (!entry || entry.botId !== id) throw new HttpError(404, tr("web.recordNotFound"));
        app.access.remove(entry.id);
        return send(res, 200, { ok: true });
      }
      if (sub === "feishu" && m === "PUT") {
        const b = await readJson(req);
        await app.connectFeishu(id, String(b.appId ?? "").trim(), String(b.appSecret ?? "").trim());
        return send(res, 200, app.channelStatus(id));
      }
      // 一键添加：扫码创建应用（流程状态在 /connections/flows/:id），连上后账号才出现
      if (sub === "feishu/one-click" && m === "POST") {
        const flow = app.connections.feishu.startAppFlow(async (created) => {
          await app.connectFeishu(id, created.appId, created.appSecret, created.brand);
          return app.store.getChannelAccount(id, "feishu")?.label ?? "";
        });
        return send(res, 200, { flow });
      }
      if (sub === "feishu" && m === "DELETE") {
        await app.removeChannelAccount(id, "feishu");
        return send(res, 200, app.channelStatus(id));
      }
      if (isMessenger(sub) && m === "PUT") {
        try {
          await app.connectMessenger(id, sub, await readJson(req));
        } catch (e) {
          if ((e as PlatformError).rejected) throw new HttpError(400, (e as Error).message);
          throw e;
        }
        return send(res, 200, app.channelStatus(id));
      }
      if (isMessenger(sub) && m === "DELETE") {
        await app.removeChannelAccount(id, sub);
        return send(res, 200, app.channelStatus(id));
      }
      if (sub === "weixin" && m === "PUT") {
        const b = await readJson(req);
        await app.updateChannelAccount(id, "weixin", { enabled: !!b.enabled });
        return send(res, 200, app.channelStatus(id));
      }
      if (sub === "weixin/login" && m === "POST") {
        const login = app.startWeixinLogin(id);
        // 等待二维码就绪（最多 10 秒）
        const t0 = Date.now();
        while (login.snapshot.state === "idle" || login.snapshot.state === "fetching") {
          if (Date.now() - t0 > 10_000) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        return send(res, 200, login.snapshot);
      }
      if (sub === "weixin/login" && m === "GET") return send(res, 200, app.channels.get(id)?.weixinLogin?.snapshot ?? { state: "idle" });
      if (sub === "weixin/verify" && m === "POST") {
        const b = await readJson(req);
        app.channels.get(id)?.weixinLogin?.submitVerifyCode(String(b.code ?? ""));
        return send(res, 200, { ok: true });
      }
      if (sub === "weixin/cancel" && m === "POST") {
        app.channels.get(id)?.weixinLogin?.cancel();
        return send(res, 200, { ok: true });
      }
      if (sub === "weixin/logout" && m === "POST") {
        await app.removeChannelAccount(id, "weixin");
        return send(res, 200, app.channelStatus(id));
      }
      throw new HttpError(405, "method not allowed");
    }
    // 已授权账号（设置 › 连接）：全局一份，所有机器人共用。令牌不出现在任何回复里
    if (seg[0] === "connections") {
      const c = app.connections;
      const guard = async <T>(run: () => Promise<T>): Promise<T> => {
        try {
          return await run();
        } catch (e) {
          if (!(e instanceof ConnectionError)) log.warn("connection authorization failed", { message: e instanceof Error ? e.message : String(e) });
          throw new HttpError(e instanceof ConnectionError ? 400 : 500, connectionUserMessage(e));
        }
      };
      if (seg.length === 1 && m === "GET") return send(res, 200, { accounts: c.accounts.view() });
      if (p === "/connections/notion/token" && m === "POST") {
        const b = await readJson(req);
        const token = String(b.token ?? "").trim();
        if (!token) throw new HttpError(400, t("web.notionTokenRejected"));
        const who = await c.notion.verifyToken(token);
        if (who.rejected) throw new HttpError(400, t("web.notionTokenRejected"));
        c.accounts.upsert({ service: "notion", label: who.label, identity: who.identity, auth: { kind: "notion-token", token } });
        return send(res, 200, { accounts: c.accounts.view() });
      }
      if (p === "/connections/notion/oauth" && m === "POST") {
        const url = await guard(() => c.notion.startAuthorization(`http://127.0.0.1:${boundPort}${NOTION_CALLBACK}`));
        return send(res, 200, { url });
      }
      if (p === "/connections/feishu" && m === "POST") {
        const b = await readJson(req);
        const appId = String(b.appId ?? "").trim();
        const appSecret = String(b.appSecret ?? "").trim();
        if (Boolean(appId) !== Boolean(appSecret)) throw new HttpError(400, t("web.feishuAppIncomplete"));
        return send(res, 200, { flow: c.feishu.startFlow(appId ? { appId, appSecret } : undefined) });
      }
      if (seg[1] === "flows" && seg[2]) {
        if (m === "DELETE") {
          c.feishu.cancelFlow(seg[2]);
          return send(res, 200, { ok: true });
        }
        const flow = c.feishu.flow(seg[2]);
        if (!flow) throw new HttpError(404, "not found");
        return send(res, 200, { flow, accounts: c.accounts.view() });
      }
      if (seg.length === 2 && m === "PUT") {
        const b = await readJson(req);
        const renamed = c.accounts.rename(seg[1], String(b.label ?? ""));
        if (renamed !== "ok") throw new HttpError(400, t(renamed === "taken" ? "web.accountNameTaken" : "web.badAccountName"));
        return send(res, 200, { accounts: c.accounts.view() });
      }
      if (seg.length === 2 && m === "DELETE") {
        c.accounts.remove(seg[1]);
        return send(res, 200, { accounts: c.accounts.view() });
      }
      throw new HttpError(405, "method not allowed");
    }
    if (seg[0] === "attention") {
      if (seg.length === 1 && m === "GET") return send(res, 200, { items: app.attention.list() });
      const id = decodeURIComponent(seg[1] ?? "");
      const action = seg[2] ?? "";
      if (seg.length !== 3 || m !== "POST") throw new HttpError(404, "not found");
      const item = app.attention.list().find((x) => x.id === id);
      if (!item) throw new HttpError(409, tr("web.alreadyHandled"));
      if (!(item.actions as string[]).includes(action)) throw new HttpError(400, tr("web.unsupportedAction"));
      const b = await readJson(req);
      let ok = false;
      if (action === "approve" || action === "deny") ok = app.agent.approvals.decide(item.approvalId!, action === "approve", "web");
      else if (action === "answer") {
        ok = Array.isArray(b.answers)
          ? app.agent.approvals.answer(item.approvalId!, { answers: b.answers.map((a: any) => ({ id: String(a.id), selected: (a.selected ?? []).map(String), ...(a.custom ? { custom: String(a.custom) } : {}) })) }, "web")
          : app.agent.approvals.answerText(item.approvalId!, String(b.text ?? ""), "web");
      } else if (item.kind === "delivery" && (action === "retry" || action === "dismiss")) ok = app.delivery.act(item.id, action);
      // 观察够了的规则：改为执行（和规则详情里切模式一样）、继续观察（这一版不再问）
      else if (item.kind === "suggest") ok = action === "act" ? !app.tasks.updateRule(item.ruleId!, { mode: "act" }).error : app.tasks.keepObserving(item.ruleId!);
      else if (item.kind === "rule" && action === "retry") ok = !app.tasks.resumeRule(item.ruleId!).error;
      // 加预算接着做：规则每月再给 $3，任务再给 $1
      else if (item.kind === "rule" && action === "continue") ok = !app.tasks.addRuleBudget(item.ruleId!).error;
      else if (action === "continue") ok = !(await app.tasks.addBudget(item.taskId!, undefined, "web")).error;
      else if (action === "retry") ok = !(await app.tasks.retry(item.taskId!)).error;
      else if (action === "stop") ok = await app.tasks.stopTask(item.taskId!, "web");
      if (!ok) throw new HttpError(409, tr("web.couldntComplete"));
      app.attention.kick();
      return send(res, 200, { ok: true, items: app.attention.list() });
    }
    // —— 后台任务（3a：列表、详情、一个 run 的步骤、停止；3f：分组、大小、改预算、保留、打开文件夹、删除、导出）——
    if (seg[0] === "tasks") {
      if (seg.length === 1 && m === "GET") {
        const recent = url.searchParams.get("recent");
        // group=working|needs|ended（可以用逗号写几组）：进行中、等你、结束了（归档了的不列）
        const groups = (url.searchParams.get("group") || "").split(",").map((g) => g.trim()).filter(Boolean);
        if (groups.some((g) => !["working", "needs", "ended"].includes(g))) throw new HttpError(400, tr("web.badGroup"));
        return send(res, 200, {
          tasks: app.tasks.list({
            botId: url.searchParams.get("bot") || undefined,
            conversationId: url.searchParams.get("conversation") || undefined,
            since: recent ? Date.now() - Math.min(30, Math.max(0, Number(recent) || 1)) * 86400_000 : undefined,
            limit: Math.min(100, Number(url.searchParams.get("limit")) || 50),
            group: groups as StageGroup[],
          }),
        });
      }
      const taskId = seg[1] ? decodeURIComponent(seg[1]) : "";
      const detail = seg.length === 2 && m === "GET";
      // 先等待磁盘统计，再一次性读取最新状态，扫描期间任务可能已结束或被删除。
      const sizes = detail && taskId ? await app.tasks.sizes(taskId) : undefined;
      const task = taskId ? app.tasks.get(taskId) : undefined;
      if (!task) throw new HttpError(404, tr("web.taskNotFound"));
      if (detail) {
        const runs = app.tasks.runHistory(task.id);
        // 来自（渠道、时间、原话）、文件夹和会话记录的大小、能不能在系统里打开文件夹（桌面版）
        return send(res, 200, { task, runs, goal: app.tasks.groupBackground.goal(task.id), goalHistory: app.tasks.groupBackground.history(task.id),
          checkpoints: app.tasks.journal.recent(task.id, 12), origin: app.tasks.origin(task.id), sizes, canOpen: !!app.desktop?.openPath });
      }
      // 删掉任务：在跑的先停下，文件夹、会话记录、运行记录一起删
      if (seg.length === 2 && m === "DELETE") {
        await app.tasks.deleteTask(task.id, "web");
        return send(res, 200, { ok: true });
      }
      // 预算（3e、3f）：{addUsd} 加多少（默认 $1），或 {budgetUsd} 改成多少；停在预算上的任务接着做
      if (seg.length === 3 && seg[2] === "budget" && m === "POST") {
        const b = await readJson(req);
        const r =
          b.budgetUsd !== undefined
            ? await app.tasks.setBudget(task.id, Number(b.budgetUsd), "web")
            : await app.tasks.addBudget(task.id, b.addUsd === undefined ? undefined : Number(b.addUsd), "web");
        if (r.error) throw new HttpError(400, r.error);
        return send(res, 200, { task: r.task });
      }
      // 保留文件夹：定了清理的不清理了，从现在起再算 30 天
      if (seg.length === 3 && seg[2] === "keep" && m === "POST") {
        const v = app.tasks.keepFolder(task.id);
        if (!v) throw new HttpError(409, tr("web.couldntComplete"));
        return send(res, 200, { task: v });
      }
      // 在系统的文件管理器里打开任务文件夹（桌面版）
      if (seg.length === 3 && seg[2] === "open" && m === "POST") {
        const dir = app.tasks.folderPath(task.id);
        if (!app.desktop?.openPath) throw new HttpError(400, tr("web.desktopOnly"));
        if (!dir) throw new HttpError(404, tr("web.taskNotFound"));
        fs.mkdirSync(dir, { recursive: true });
        app.desktop.openPath(dir);
        return send(res, 200, { ok: true });
      }
      // 导出成 Markdown：?lang= 是界面的语言（下载链接带不了请求头）
      if (seg.length === 3 && seg[2] === "export" && m === "GET") {
        const r = withLang(normalizeLang(url.searchParams.get("lang")), () => app.tasks.exportTask(task.id));
        if (!r) throw new HttpError(404, tr("web.taskNotFound"));
        return sendMarkdown(res, r.title, r.text);
      }
      if (seg.length === 5 && seg[2] === "runs" && seg[4] === "activity" && m === "GET") {
        const run = app.store.getRun(decodeURIComponent(seg[3]));
        if (!run || run.taskId !== task.id) throw new HttpError(404, tr("web.runNotFound"));
        return send(res, 200, { steps: app.tasks.activity(run) });
      }
      if (seg.length === 3 && seg[2] === "group-goal" && m === "POST") {
        const b = await readJson(req);
        if (!Number.isSafeInteger(b?.source) || typeof b.objective !== "string" ||
            (b.watch !== undefined && typeof b.watch !== "string")) throw new HttpError(400, "请提供群消息和总目标。");
        const run = app.store.latestRun(task.id);
        if (!run || run.id !== b.lastRunId || (b.revision !== undefined && b.revision !== app.tasks.groupBackground.revision(task.id))) throw new HttpError(409, "任务已更新，请核对当前进度。");
        const result = app.tasks.trackGroupGoal(task.id, {
          source: b.source, objective: b.objective.trim(), watch: b.watch?.trim() ?? app.tasks.groupBackground.goal(task.id)?.watch ?? "",
        });
        if (result.error) throw new HttpError(400, result.error);
        return send(res, 200, { task: app.tasks.get(task.id), goal: app.tasks.groupBackground.goal(task.id) });
      }
      if (seg.length === 3 && seg[2] === "stop" && m === "POST") {
        const ok = await app.tasks.stopTask(task.id, "web");
        if (!ok) throw new HttpError(409, tr("web.taskAlreadyStopped"));
        return send(res, 200, { task: app.tasks.get(task.id) });
      }
      throw new HttpError(404, "not found");
    }
    // —— 规则（3d）：列表、新建、改（原话、时间表、模式、发到哪）、删、立即运行、运行记录与一次运行的步骤 ——
    if (seg[0] === "rules") {
      const scheduleOf = (raw: unknown, tz: string): Schedule => {
        const r = normalizeSchedule(raw, tz, Date.now());
        if (!r.schedule) throw new HttpError(400, r.error ?? t("rules.badSchedule"));
        return r.schedule;
      };
      if (seg.length === 1 && m === "GET") {
        return send(res, 200, { rules: app.tasks.listRules({ botId: url.searchParams.get("bot") || undefined, conversationId: url.searchParams.get("conversation") || undefined }) });
      }
      if (seg.length === 1 && m === "POST") {
        const b = await readJson(req);
        // 检查默认执行；mode observe = 用户在编辑器里选了先观察
        if (b.mode !== undefined && !["observe", "act"].includes(b.mode)) throw new HttpError(400, t("rules.badMode"));
        const r = app.tasks.createRule({
          botId: String(b.botId ?? ""),
          conversationId: String(b.conversationId ?? ""),
          title: String(b.title ?? ""),
          instruction: String(b.instruction ?? ""),
          kind: b.kind === "remind" ? "remind" : "check",
          ...(b.mode === "observe" ? { mode: "observe" as const } : {}),
          message: String(b.message ?? ""),
          schedule: scheduleOf(b.schedule, app.delivery.timeZone),
          ...(b.runBudgetUsd !== undefined ? { runBudgetUsd: Number(b.runBudgetUsd) } : {}),
          ...(b.monthBudgetUsd !== undefined ? { monthBudgetUsd: Number(b.monthBudgetUsd) } : {}),
        });
        if (!r.rule) throw new HttpError(400, r.error ?? t("rules.createFailed"));
        return send(res, 200, { rule: app.tasks.getRuleView(r.rule.id) });
      }
      const rule = seg[1] ? app.store.getRule(decodeURIComponent(seg[1])) : undefined;
      if (!rule) throw new HttpError(404, t("rules.notFound"));
      if (seg.length === 2 && m === "GET") return send(res, 200, { rule: app.tasks.getRuleView(rule.id) });
      if (seg.length === 2 && m === "PUT") {
        const b = await readJson(req);
        const patch: Parameters<typeof app.tasks.updateRule>[1] = {};
        if (b.title !== undefined) patch.title = String(b.title);
        if (b.instruction !== undefined) patch.instruction = String(b.instruction);
        if (b.message !== undefined) patch.message = String(b.message);
        if (b.conversationId !== undefined) patch.conversationId = String(b.conversationId);
        if (b.runBudgetUsd !== undefined) patch.runBudgetUsd = Number(b.runBudgetUsd);
        if (b.monthBudgetUsd !== undefined) patch.monthBudgetUsd = Number(b.monthBudgetUsd);
        if (b.mode !== undefined) {
          if (!["off", "observe", "act"].includes(b.mode)) throw new HttpError(400, t("rules.badMode"));
          patch.mode = b.mode as RuleMode;
        }
        if (b.schedule !== undefined) patch.schedule = scheduleOf(b.schedule, rule.trigger.kind === "schedule" ? rule.trigger.schedule.tz : app.delivery.timeZone);
        const r = app.tasks.updateRule(rule.id, patch);
        if (!r.rule) throw new HttpError(400, r.error ?? t("rules.saveFailed"));
        return send(res, 200, { rule: app.tasks.getRuleView(rule.id) });
      }
      if (seg.length === 2 && m === "DELETE") {
        await app.tasks.deleteRule(rule.id);
        return send(res, 200, { ok: true });
      }
      if (seg.length === 3 && seg[2] === "run" && m === "POST") {
        const r = rule.pausedReason ? app.tasks.resumeRule(rule.id) : app.tasks.runRuleNow(rule.id);
        if (r.error) throw new HttpError(409, r.error);
        return send(res, 200, { rule: app.tasks.getRuleView(rule.id) });
      }
      if (seg.length === 3 && seg[2] === "runs" && m === "GET") {
        const before = Number(url.searchParams.get("before")) || undefined;
        return send(res, 200, { runs: app.tasks.ruleLog(rule.id, { before, limit: Math.min(100, Number(url.searchParams.get("limit")) || 20) }) });
      }
      // 运行记录导出成 Markdown（3f）
      if (seg.length === 3 && seg[2] === "export" && m === "GET") {
        const r = withLang(normalizeLang(url.searchParams.get("lang")), () => app.tasks.exportRule(rule.id));
        if (!r) throw new HttpError(404, t("rules.notFound"));
        return sendMarkdown(res, r.title, r.text);
      }
      if (seg.length === 5 && seg[2] === "runs" && seg[4] === "activity" && m === "GET") {
        const run = app.store.getRun(decodeURIComponent(seg[3]));
        if (!run || run.ruleId !== rule.id) throw new HttpError(404, t("rules.runNotFound"));
        return send(res, 200, { steps: app.tasks.activity(run) });
      }
      throw new HttpError(404, "not found");
    }
    // —— Windows：代理用的 PowerShell（对话空状态、设置 → 常规、故障排查）——
    if (seg[0] === "pwsh") {
      const view = () => ({ ...pwshProbe.snapshot(), dismissed: cfg.ui.pwshHintDismissed });
      const setMode = (mode: PwshMode) => {
        if (cfg.agent.pwsh === mode) return;
        cfg.agent.pwsh = mode;
        saveConfigFile(cfg.dataDir, (f) => (f.agent = { ...(f.agent ?? {}), pwsh: mode }));
      };
      if (seg.length === 1 && m === "GET") {
        await pwshProbe.check();
        return send(res, 200, view());
      }
      // 重新检测：重新找、重新试运行（装好系统 PowerShell 7 后点它；空闲的代理进程随后换用）
      if (seg[1] === "recheck" && m === "POST") {
        await pwshProbe.check(true);
        return send(res, 200, view());
      }
      // 安装 / 重新安装应用内置的 PowerShell 7：后台进行，进度从 GET 读
      if (seg[1] === "install" && m === "POST") {
        if (process.platform !== "win32" || !pwshProbe.applicable) throw new HttpError(400, tr("web.windowsOnly"));
        const b = await readJson(req);
        setMode("auto");
        await pwshProbe.check();
        pwshProbe.install({ reinstall: !!b.reinstall });
        return send(res, 200, view());
      }
      // 改回系统默认（system）/ 重新用内置的（auto）
      if (seg[1] === "mode" && m === "PUT") {
        const b = await readJson(req);
        const mode: PwshMode = b.mode === "system" ? "system" : "auto";
        setMode(mode);
        pwshProbe.setMode(mode);
        return send(res, 200, view());
      }
      if (seg.length === 1 && m === "PUT") {
        const b = await readJson(req);
        if (b.dismissed !== undefined) {
          cfg.ui.pwshHintDismissed = !!b.dismissed;
          saveConfigFile(cfg.dataDir, (f) => (f.ui = { ...(f.ui ?? {}), pwshHintDismissed: cfg.ui.pwshHintDismissed }));
        }
        await pwshProbe.check();
        return send(res, 200, view());
      }
      throw new HttpError(405, "method not allowed");
    }
    // —— 新手引导（上手清单）：进度写进 config.json；读的时候把能从数据里看出来做过的步骤并进去 ——
    if (p === "/guide") {
      const save = (g: GuideState) => {
        cfg.ui.guide = g;
        saveConfigFile(cfg.dataDir, (f) => (f.ui = { ...(f.ui ?? {}), guide: g }));
      };
      if (m === "PUT") {
        const b = await readJson(req);
        const add: unknown[] = b.done === undefined ? [] : Array.isArray(b.done) ? b.done : [b.done];
        if (!add.every(isGuideStep)) throw new HttpError(400, t("web.unknownGuideStep"));
        const g = b.reset ? normalizeGuide({}) : cfg.ui.guide;
        save(normalizeGuide({
          done: [...g.done, ...add],
          hidden: b.hidden !== undefined ? !!b.hidden : g.hidden,
          seen: [...g.seen, ...(typeof b.seen === "string" ? [b.seen] : [])],
        }));
      } else if (m !== "GET") throw new HttpError(405, "method not allowed");
      const bots = app.store.listBots();
      const derived = deriveGuide({
        conversations: app.store.listConversations(),
        bots,
        channelBound: () => app.store.listChannelAccounts().length > 0,
        // 机器人自己的记忆，或所有机器人共享的团队记忆，有一条就算记下过
        memoryCount: (id) =>
          [{ kind: "bot" as const, id }, { kind: "team" as const, id: "" }].reduce((n, s) => n + app.agent.memory.entries(s).length + app.agent.memory.topics(s).length, 0),
      });
      const merged = mergeGuide(cfg.ui.guide, derived);
      if (merged.done.length !== cfg.ui.guide.done.length) save(merged);
      return send(res, 200, { steps: GUIDE_STEPS, ...cfg.ui.guide });
    }
    // —— 故障排查（设置 → 故障排查）：所有输出都已脱敏 ——
    if (m === "GET" && p === "/orca-release") return send(res, 200, await orcaRelease());
    if (seg[0] === "diagnostics") {
      const sub = seg.slice(1).join("/");
      if (sub === "" && m === "GET") return send(res, 200, safeStatus(app));
      if (sub === "logs" && m === "GET") {
        const n = Math.min(Math.max(Number(url.searchParams.get("lines")) || 200, 1), 2000);
        return send(res, 200, { file: logFilePath() ?? "", lines: readLogTail(n) });
      }
      if (sub === "report" && m === "GET") return send(res, 200, { text: diagnosticsReport(app, Math.min(Math.max(Number(url.searchParams.get("lines")) || 200, 1), 2000)) });
      if (sub === "test-model" && m === "POST") {
        const b = await readJson(req);
        const botId = b.botId ? String(b.botId) : undefined;
        if (botId && !app.store.getBot(botId)) throw new HttpError(404, t("web.botNotFound"));
        return send(res, 200, await testModel(app, { botId, model: b.model ? String(b.model) : undefined, timeoutMs: b.timeoutMs ? Number(b.timeoutMs) : undefined }));
      }
      if (sub === "test-agent" && m === "POST") {
        const b = await readJson(req);
        const botId = b.botId ? String(b.botId) : undefined;
        if (botId && !app.store.getBot(botId)) throw new HttpError(404, t("web.botNotFound"));
        return send(res, 200, await testAgent(app, { botId, model: b.model ? String(b.model) : undefined, timeoutMs: b.timeoutMs ? Number(b.timeoutMs) : undefined }));
      }
      if (sub === "restart-agent" && m === "POST") {
        const b = await readJson(req);
        const restarted = await app.agent.restartHosts(b.botId ? String(b.botId) : undefined);
        log.info("agent hosts restarted from troubleshooting", { restarted });
        return send(res, 200, { restarted, agent: (safeStatus(app) as any).agent });
      }
      throw new HttpError(404, "not found");
    }
    if (seg[0] === "approvals") {
      if (seg.length === 1 && m === "GET") {
        const status = url.searchParams.get("status") || undefined;
        return send(res, 200, { approvals: app.store.listApprovals({ status: status as any, botId: url.searchParams.get("bot") || undefined, limit: 100 }).map((r) => publicApproval(r, app.store)) });
      }
      const row = seg[1] ? app.store.getApproval(decodeURIComponent(seg[1])) : undefined;
      if (!row) throw new HttpError(404, t("web.requestNotFound"));
      if (seg.length === 2 && m === "GET") return send(res, 200, { approval: publicApproval(row, app.store) });
      if (seg.length === 3 && m === "POST" && (seg[2] === "approve" || seg[2] === "deny")) {
        if (row.kind !== "approval") throw new HttpError(400, t("web.notApproval"));
        const ok = app.agent.approvals.decide(row.id, seg[2] === "approve", "web");
        if (!ok) throw new HttpError(409, t("web.requestDone"));
        return send(res, 200, { approval: publicApproval(app.store.getApproval(row.id)!, app.store) });
      }
      if (seg.length === 3 && m === "POST" && seg[2] === "answer") {
        if (row.kind !== "question" || row.status !== "pending") throw new HttpError(409, t("web.requestDone"));
        const b = await readJson(req);
        const ok = Array.isArray(b.answers)
          ? app.agent.approvals.answer(row.id, { answers: b.answers.map((a: any) => ({ id: String(a.id), selected: (a.selected ?? []).map(String), ...(a.custom ? { custom: String(a.custom) } : {}) })) }, "web")
          : app.agent.approvals.answerText(row.id, String(b.text ?? ""), "web");
        if (!ok) throw new HttpError(409, t("web.submitFailed"));
        return send(res, 200, { approval: publicApproval(app.store.getApproval(row.id)!, app.store) });
      }
    }
    if (seg[0] === "groups") return groupWeb.api(req, res, url);
    if (seg[0] === "conversations") {
      if (seg.length === 1 && m === "GET") return send(res, 200, { conversations: app.store.listConversations(url.searchParams.get("bot") || undefined) });
      if (seg.length === 3 && seg[2] === "messages" && m === "GET") {
        const conv = app.store.getConversation(decodeURIComponent(seg[1]));
        if (!conv) throw new HttpError(404, t("web.conversationNotFound"));
        return send(res, 200, { conversation: conv, messages: (conv.id === consoleConvId(conv.botId)
          ? visibleChatMessages(app.store.listMessages(conv.id), live.list(conv.id)).map(publicConsoleMessage)
          : app.store.listMessages(conv.id).map(publicMessage)), canOpen: !!app.desktop?.openPath });
      }
      if (seg.length === 4 && seg[2] === "messages" && m === "PATCH") {
        const conv = app.store.getConversation(decodeURIComponent(seg[1]));
        if (!conv || conv.id !== consoleConvId(conv.botId)) throw new HttpError(404, t("web.conversationNotFound"));
        const b = await readJson(req);
        const messageId = Number(seg[3]);
        const expectedEditedAt = b?.editedAt;
        const text = typeof b?.text === "string" ? b.text.trim() : undefined;
        if (!Number.isSafeInteger(messageId) || messageId < 1 || !Number.isSafeInteger(expectedEditedAt) || expectedEditedAt < 0 || text === undefined || text.startsWith("/")) {
          throw new HttpError(400, "只可编辑普通消息，请检查输入内容。");
        }
        const readLatest = () => {
          const latest = app.store.latestConversationInput(conv.id);
          if (!latest || latest.id !== messageId || (latest.editedAt ?? 0) !== expectedEditedAt) {
            throw new HttpError(409, "消息已更新，或不是最后一条用户消息。请刷新后重试。");
          }
          const files = retainedMessageFiles(latest.files, b.removedFiles);
          if (files === null) throw new HttpError(400, "所选附件不属于这条消息。");
          if ((!text && !files.length) || (text === consoleInputText(latest) && files.length === (latest.files?.length ?? 0)) || consoleInputText(latest).startsWith("/")) {
            throw new HttpError(400, "请修改普通消息的内容后再发送。");
          }
          return files;
        };
        const checkIdle = () => {
          if (live.list(conv.id).length || app.runtime.busySince(conv.id) !== undefined || app.agent.approvals.pendingChat(conv.id).length) {
            throw new HttpError(409, "请等当前回复和待确认操作结束，再编辑消息。");
          }
          if (app.agent.available && app.store.getAgentSession(conv.id)) {
            const native = app.agent.host(conv.botId).nativeStatus(conv.id);
            if (native.running || native.mode === "plan" || (native.goal && native.goal.status !== "complete")) {
              throw new HttpError(409, "请先结束当前持续目标或退出规划模式，再编辑消息。");
            }
          }
        };
        const files = readLatest();
        checkIdle();
        const signature = app.workspaces.signature(conv.botId);
        app.workspaces.preflight(conv.botId, signature);
        const ev = webEvent(conv.botId, text);
        ev.workspaceSignature = signature;
        let reserved = false;
        const release = () => {
          if (reserved) { reserved = false; mediaTurns--; }
          for (const p of ev.parts) if (p.type === "image" || p.type === "file") p.data = undefined;
        };
        try {
          if (files.length) {
            if (mediaTurns >= 4) throw new HttpError(429, "正在处理的附件较多，请稍后重试。");
            mediaTurns++; reserved = true;
            try { ev.parts.push(...await replayConsoleParts(app.workspaces.directory(app.workspaces.active(conv.botId)), files)); }
            catch (e) { if (e instanceof UploadError) throw new HttpError(e.status, e.message); throw e; }
          }
          // Commit without yielding after the final workspace, version and idle checks.
          app.workspaces.preflight(conv.botId, signature);
          readLatest();
          checkIdle();
          const before = app.agent.available ? app.store.contextWindow(conv.id, 24, 24_000, messageId) : [];
          const handoff = before.length ? "以下是这次编辑之前的历史消息（仅作上下文，不是新的请求）：\n" + JSON.stringify(before) : "";
          const edited = app.store.editLatestConversationMessage(conv.id, messageId, expectedEditedAt, eventText(ev), text, handoff, files);
          if (!edited) throw new HttpError(409, "消息已更新，请刷新后重试。");
          const turn = startLive(conv.botId, "");
          turn.markUserStored(edited.id);
          void runLive(turn, ev, turn, edited.id).finally(release).catch((e) => log.warn("edited web chat failed", { message: (e as Error).message.slice(0, 300) }));
          return send(res, 200, { ok: true, message: publicConsoleMessage(edited) });
        } catch (e) { release(); throw e; }
      }
      // 一条回复的代理活动记录（展开时才取）
      if (seg.length === 5 && seg[2] === "messages" && seg[4] === "activity" && m === "GET") {
        return send(res, 200, { steps: app.store.getActivity(decodeURIComponent(seg[1]), Number(seg[3])).map(presentStoredActivity) });
      }
      // 正在处理的回合：处理了多久、最近一次进展、到目前为止的步骤（信息面板轮询）
      if (seg.length === 3 && seg[2] === "turn" && m === "GET") {
        const t = app.agent.turnsInProgress.get(decodeURIComponent(seg[1]));
        return send(res, 200, { turn: t ? { since: t.since, lastProgress: t.lastProgress, steps: t.activity.steps, interim: t.interim } : null });
      }
      // 停止：网页消息（排队的也算）、纯对话、还在等代理启动的、代理回合，都在这里停
      if (seg.length === 3 && seg[2] === "stop" && m === "POST") {
        return send(res, 200, { stopped: stopConversation(decodeURIComponent(seg[1])) });
      }
      // 交付的文件（web/files.ts）：GET file?path= 发给浏览器（图片、PDF、纯文本直接显示，其余下载）；
      // 桌面版 POST file/open 用系统的默认程序打开（打开就会运行的只在文件夹中显示），file/reveal 在文件夹中显示。
      // 只给这个会话交付过的文件和这个机器人工作区里的文件
      if (seg[2] === "file" && (seg.length === 3 ? m === "GET" : seg.length === 4 && (seg[3] === "open" || seg[3] === "reveal") && m === "POST")) {
        const conversationId = decodeURIComponent(seg[1]);
        if (m === "GET" && conversationId.startsWith("group:")) {
          const groupId = conversationId.slice("group:".length);
          const file = url.searchParams.get("path") ?? "";
          const resolved = app.store.getGroup(groupId) && app.store.hasGroupAttachment(groupId, file)
            ? resolveGroupAttachment(cfg.dataDir, groupId, file) : undefined;
          if (!resolved) throw new HttpError(404, t("web.fileNotFound"));
          return sendFile(req, res, resolved);
        }
        const conv = app.store.getConversation(conversationId);
        if (!conv) throw new HttpError(404, t("web.conversationNotFound"));
        const desktop = app.desktop;
        if (m === "POST" && !desktop?.openPath) throw new HttpError(400, t("web.desktopOnly"));
        const input = m === "GET" ? url.searchParams.get("path") : (await readJson(req)).path;
        const ws = app.store.getBot(conv.botId) ? app.workspaces.directory(app.workspaces.active(conv.botId)) : undefined;
        const f = ws ? resolveFile(String(input ?? ""), { workspace: ws, dataDir: cfg.dataDir, delivered: app.store.deliveredFiles(conv.id) }) : undefined;
        if (!f) throw new HttpError(404, t("web.fileNotFound"));
        if (m === "GET") return sendFile(req, res, f);
        if (seg[3] === "open" && !runnable(f)) {
          desktop!.openPath!(f.path);
          return send(res, 200, { ok: true });
        }
        if (desktop!.showItemInFolder) desktop!.showItemInFolder(f.path);
        else desktop!.openPath!(path.dirname(f.path));
        return send(res, 200, { ok: true, revealed: true });
      }
    }
    if (seg[0] === "bots") {
      if (seg.length === 1) {
        if (m === "GET") return send(res, 200, { bots: app.store.listBots().map(publicBot) });
        if (m === "POST") {
          const b = await readJson(req);
          if (!String(b.name || "").trim()) throw new HttpError(400, t("web.nameRequired"));
          const bot = app.store.createBot({
            name: String(b.name).trim(),
            systemPrompt: String(b.systemPrompt ?? ""),
            defaultModel: String(b.defaultModel ?? ""),
            settings: normalizeSettings({ avatar: b.avatar }),
          });
          await app.startBot(bot.id);
          return send(res, 201, { bot: publicBot(bot) });
        }
      }
      const id = seg[1];
      const bot = id ? app.store.getBot(id) : undefined;
      if (!bot) throw new HttpError(404, t("web.botNotFound"));
      if (seg.length === 2) {
        if (m === "GET") return send(res, 200, { bot: publicBot(bot) });
        if (m === "PUT") {
          const b = await readJson(req);
          // 目录 Bot 的人设被用户改过：之后不再跟随目录升级
          if (bot.app && b.systemPrompt !== undefined && String(b.systemPrompt) !== bot.systemPrompt) app.botInstaller.markCustomized(id);
          const next = app.store.updateBot(id, {
            ...(b.name !== undefined ? { name: String(b.name) } : {}),
            ...(b.systemPrompt !== undefined ? { systemPrompt: String(b.systemPrompt) } : {}),
            ...(b.defaultModel !== undefined ? { defaultModel: String(b.defaultModel) } : {}),
          })!;
          return send(res, 200, { bot: publicBot(next) });
        }
        if (m === "DELETE") {
          await app.deleteBot(id, { keepData: url.searchParams.get("keepData") === "1" });
          return send(res, 200, { ok: true });
        }
      }
      const sub = seg.slice(2).join("/");
      if (sub === "native" && (m === "GET" || m === "POST")) {
        const signature=app.workspaces.signature(id), w=app.workspaces.active(id), h=app.agent.host(id);
        const context={signature,workspace:{id:w.id,name:w.name,deviceName:w.device.name,root:w.root},permission:app.agent.settings(id).permission,selectedModel:app.store.getConversation(consoleConvId(id))?.model||bot.defaultModel||cfg.llm.defaultModel,selectedEffort:cfg.llm.reasoningEffort||"auto"};
        if(m==='GET')return send(res,200,{...context,...h.nativeStatus(consoleConvId(id))});
        if(h.engine!=="codex")throw new HttpError(409,"此功能需要原生 Codex 执行引擎。");
        const b=await readJson(req);
        if(b.signature!==signature)throw new HttpError(409,"工作区已改变，请重新打开功能面板。");
        app.workspaces.preflight(id,signature);
        if(b.action!=='mode'&&b.action!=='mcp')throw new HttpError(400,"请选择支持的原生功能。");
        let value;
        if(b.action==='mode'){
          try{value=nativeMode(b.mode);}catch(e){throw new HttpError(400,(e as Error).message);}
          if(!app.agent.nativeIdle(id)||Number(h.status().activeTurns)>0)throw new HttpError(409,"请等待本轮完成后再切换模式。");
          app.store.ensureConversation(id,"web","console");
        }else{
          if(b.cursor!==undefined&&(typeof b.cursor!=='string'||b.cursor.length>4096))throw new HttpError(400,"MCP 分页游标无效。");
          value=b.cursor;
        }
        const result=await h.nativeControl(consoleConvId(id),context.selectedModel,b.action,value);
        app.workspaces.preflight(id,signature);
        return send(res,200,{...context,...result});
      }
      if (sub === "goal" && (m === "GET" || m === "PUT")) {
        const signature = app.workspaces.signature(id);
        const h = app.agent.host(id), w = app.workspaces.active(id);
        const context = { signature, workspace: { id: w.id, name: w.name, deviceName: w.device.name, root: w.root }, supported: h.engine === "codex" };
        if (m === "GET") {
          if (h.engine !== "codex") return send(res, 200, { ...context, goal: null, synced: false });
          const result = await h.goal(consoleConvId(id), app.store.getConversation(consoleConvId(id))?.model || bot.defaultModel || cfg.llm.defaultModel);
          return send(res, 200, { ...context, ...result });
        }
        if(h.engine!=="codex")throw new HttpError(409,"持续目标需要原生 Codex 执行引擎。");
        const b = await readJson(req);
        if (b.signature !== signature) throw new HttpError(409, "工作区已改变，请重新打开目标面板。");
        app.workspaces.preflight(id, signature);
        let change;
        try { change = goalChange(b); } catch (e) { throw new HttpError(400, (e as Error).message); }
        app.store.ensureConversation(id, "web", "console");
        const result = await h.goal(consoleConvId(id), app.store.getConversation(consoleConvId(id))?.model || bot.defaultModel || cfg.llm.defaultModel, change);
        app.workspaces.preflight(id, signature);
        return send(res, 200, { ...context, ...result });
      }
      if (sub === "skills" && m === "GET") {
        const signature = app.workspaces.signature(id);
        app.workspaces.preflight(id, signature);
        const catalog = await app.agent.host(id).skills(bot.defaultModel || app.config.llm.defaultModel);
        app.workspaces.preflight(id, signature);
        const w = app.workspaces.active(id);
        return send(res, 200, { ...catalog, signature, workspace: { id: w.id, revision: w.revision, name: w.name, deviceName: w.device.name, root: w.root } });
      }
      if (sub === "settings" && m === "GET") return send(res, 200, { settings: app.agent.settings(id), computerUse: app.agent.computerUse(id), engine: app.agent.host(id).engine });
      if (sub === "settings" && m === "PUT") {
        const b = await readJson(req);
        // 只接受已知字段；未给出的沿用当前值
        const cur = app.agent.settings(id);
        if (b.taskSlots !== undefined && (!Number.isInteger(b.taskSlots) || b.taskSlots < 1 || b.taskSlots > 8)) {
          throw new HttpError(400, "taskSlots must be an integer from 1 to 8.");
        }
        if (b.backgroundRevision !== undefined && b.backgroundRevision !== app.store.getBot(id)?.updatedAt) {
          throw new HttpError(409, "Bot settings changed. Review the current settings and retry.");
        }
        const merged = normalizeSettings({
          ...cur,
          ...(b.taskSlots !== undefined ? { taskSlots: b.taskSlots } : {}),
          ...(b.permission !== undefined ? { permission: b.permission } : {}),
          ...(b.utilityModel !== undefined ? { utilityModel: b.utilityModel } : {}),
          ...(b.avatar !== undefined ? { avatar: b.avatar } : {}),
          ...(b.computerUse !== undefined ? { computerUse: { ...cur.computerUse, ...b.computerUse } } : {}),
          ...(b.media !== undefined ? { media: { ...cur.media, ...b.media } } : {}),
          ...(b.quietHours !== undefined ? { quietHours: { ...cur.quietHours, ...b.quietHours } } : {}),
          ...(b.nudge !== undefined ? { nudge: b.nudge } : {}),
          memory: { ...cur.memory, ...(b.memory ?? {}) },
          steward: { ...cur.steward, ...(b.steward ?? {}) },
        });
        if (b.permission !== undefined) await app.workspaces.update(id,app.workspaces.active(id).id,{permission:merged.permission});
        // Workspace updates can yield while a different client pauses the bot.
        const latest = app.store.getBot(id)!.settings;
        merged.paused = latest.paused;
        if (b.taskSlots === undefined) merged.taskSlots = latest.taskSlots;
        app.store.updateBot(id, { settings: merged });
        // 暂停 / 恢复后台工作：恢复时排着的 run、主动消息要放出来，经任务服务改
        if (typeof b.paused === "boolean") app.tasks.setPaused(id, b.paused, "web");
        if (merged.taskSlots > latest.taskSlots) app.tasks.pump();
        const next = app.store.getBot(id)!;
        return send(res, 200, { settings: next.settings, computerUse: app.agent.computerUse(id) });
      }
      if (sub === "budget" && m === "PUT") {
        const b = await readJson(req);
        const limitUsd = Number(b.limitUsd ?? bot.settings.budget.limitUsd);
        if (!Number.isFinite(limitUsd) || limitUsd < 0 || limitUsd > 100_000) throw new HttpError(400, t("web.budgetRange"));
        const next = await accountCall(() => app.setBotBudget(id, normalizeSettings({ budget: { enabled: !!b.enabled, limitUsd } }).budget));
        return send(res, 200, { settings: next.settings });
      }
      if (sub === "memory" && m === "GET") {
        const scopes = [
          { kind: "team" as const, id: "" },
          { kind: "bot" as const, id },
          ...app.store
            .listConversations(id)
            .filter((c) => c.kind === "group")
            .map((c) => ({ kind: "group" as const, id: c.id })),
        ];
        return send(res, 200, {
          scopes: scopes.map((s) => ({
            kind: s.kind,
            id: s.id,
            label: scopeLabel(s),
            entries: app.agent.memory.entries(s).map((e) => ({ text: e.text, meta: e.meta })),
            topics: app.agent.memory.topics(s).map((t) => ({ name: t, entries: app.agent.memory.entries(s, t).map((e) => ({ text: e.text, meta: e.meta })) })),
          })),
          journal: app.agent.memory.journalTail(30).filter((j) => j.scope === "team" || j.scope.includes(id)),
          steward: app.agent.stewardLog.filter((l) => l.conversationId.startsWith(id + ":")).slice(-20),
        });
      }
      if (sub === "memory/forget" && m === "POST") {
        const b = await readJson(req);
        const kind = String(b.kind ?? "bot");
        const scope = kind === "team" ? { kind: "team" as const, id: "" } : kind === "group" ? { kind: "group" as const, id: String(b.id ?? "") } : { kind: "bot" as const, id };
        if (scope.kind === "group" && !scope.id.startsWith(id + ":")) throw new HttpError(400, t("web.groupNotOwned"));
        try {
          const text = app.agent.memory.forget(scope, String(b.match ?? ""), { topic: b.topic ? String(b.topic) : undefined, by: "web" });
          return send(res, 200, { ok: true, text });
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
      // —— 谁能使用：主人、允许名单、使用请求 ——
      if (sub === "chat" && m === "GET") {
        const conv = app.store.getConversation(consoleConvId(id));
        // 进行中的消息由 live 显示（用户消息、到目前为止的回复与步骤）；它开始之后存下的消息先不列，免得重复
        const turns = live.list(consoleConvId(id));
        return send(res, 200, {
          conversationId: consoleConvId(id),
          model: conv?.model ?? "",
          fastModels: app.store.conversationFastModels(consoleConvId(id)),
          persistentModels: app.store.conversationPersistentModels(consoleConvId(id)),
          messages: conv ? visibleChatMessages(app.store.listMessages(conv.id, 200), turns).map(publicConsoleMessage) : [],
          pending: app.store.listApprovals({ status: "pending", conversationId: consoleConvId(id), limit: 50 }).map((r) => publicApproval(r, app.store)),
          live: turns.map((t) => t.snapshot()),
          // 桌面版：交付的文件用系统程序打开；网页里在新标签页打开
          canOpen: !!app.desktop?.openPath,
        });
      }
      // 接上进行中的消息（切走再切回、刷新后）：先发 snapshot，再转发之后的事件（同 chat/stream），最后 done / error。
      // turn 不给就接正在处理的那条；已经结束了直接 done
      if (sub === "chat/queue" && m === "GET") {
        const rows = live.list(consoleConvId(id)).filter(turn => turn.followup?.promote && !turn.steered && !turn.stopping);
        return send(res, 200, { rows: rows.map(turn => ({ id: turn.id, text: turn.userText || turn.userFiles[0]?.name || "附件" })) });
      }
      if (sub === "chat/steer" && m === "POST") {
        const body = await readJson(req);
        const turns = live.list(consoleConvId(id));
        const turn = turns.find(t => t.id === body.id);
        const parent = turns.find(t => t !== turn && !t.done && !t.steered && t.userMessageId !== undefined);
        if (turn && parent && turn.followup?.promote) {
          turn.steerParent = parent;
          turn.steerPoint = { interimCount: parent.interim.length, text: parent.text, fileCount: parent.files.length, activityIds: [...parent.steps.keys()] };
          return send(res, 200, { steered: await turn.followup.promote() });
        }
        return send(res, 200, { steered: false });
      }
      if (sub === "chat/live" && m === "GET") {
        const t = live.get(consoleConvId(id), url.searchParams.get("turn"));
        const out = new SseReply(res);
        if (!t) return out.end("done", { conversationId: consoleConvId(id), ended: true });
        out.send("snapshot", t.snapshot());
        const off = t.subscribe((e, d) => (e === "done" || e === "error" ? out.end(e, d) : out.send(e, d)));
        res.on("close", off);
        return;
      }
      if (sub === "chat/model" && m === "PUT") {
        const b = await readJson(req);
        const selection = (conversationId: string, model: string) => ({
          conversationId, model, fastModels: app.store.conversationFastModels(conversationId),
          persistentModels: app.store.conversationPersistentModels(conversationId),
        });
        if (b?.fast !== undefined || b?.persistent !== undefined) {
          const { fast, persistent, expectedModel } = b;
          if ((persistent !== undefined ? typeof persistent !== "boolean" || fast !== undefined : typeof fast !== "boolean")
              || typeof expectedModel !== "string" || !expectedModel || expectedModel.length > 512)
            throw new HttpError(400, "无效的模型模式。");
          const configured = () => app.store.getConversation(consoleConvId(id))?.model || app.store.getBot(id)?.defaultModel || cfg.llm.defaultModel;
          const before = configured();
          const model = await app.runtime.resolveModel(before, "");
          if (fast && model === expectedModel && !await app.fastServiceTier(model))
            throw new HttpError(400, "当前中转模型未声明支持 Fast。");
          if (persistent && model === expectedModel && !(await app.infoOf(model))?.codexPersistent)
            throw new HttpError(400, "当前模型或执行引擎不支持 Persistent。");
          if (!app.store.getBot(id) || model !== expectedModel || configured() !== before)
            throw new HttpError(409, "会话模型已更改，请重新选择。");
          const conv = app.store.ensureConversation(id, "web", "console", "控制台");
          if (persistent !== undefined) app.store.setConversationPersistent(conv.id, model, persistent);
          else app.store.setConversationFast(conv.id, model, fast);
          return send(res, 200, selection(conv.id, conv.model));
        }
        const conv = app.store.ensureConversation(id, "web", "console", "控制台");
        app.store.setConversationModel(conv.id, String(b.model ?? ""));
        return send(res, 200, selection(conv.id, String(b.model ?? "")));
      }
      if (sub === "chat/files" && m === "GET") {
        const paths = app.store.deliveredFiles(consoleConvId(id)).reverse();
        const cursor = url.searchParams.get("before");
        const start = cursor ? paths.indexOf(cursor) + 1 : 0;
        if (cursor && !start) throw new HttpError(409, "附件列表已变化，请刷新");
        const page = paths.slice(start, start + 40);
        return send(res, 200, { files: page.map(p => describeFile(p)), next: start + page.length < paths.length ? page.at(-1) : null });
      }
      if (sub === "chat/uploads" && m === "POST") {
        const signature = app.workspaces.signature(id);
        app.workspaces.preflight(id, signature);
        try { return send(res, 201, await uploads.receive(req, id, signature)); }
        catch (e) { if (e instanceof UploadError) throw new HttpError(e.status, e.message); throw e; }
      }
      if (sub === "chat" && m === "POST") {
        let prepared;
        try { prepared = await prepareChat(req, id); }
        catch (e) { if (e instanceof UploadError) throw new HttpError(e.status, e.message); throw e; }
        const { text, ev, userFiles, releaseMedia } = prepared;
        try {
        const intercepted = interceptWeb(ev);
        if (intercepted.handled) return send(res, 200, { reply: intercepted.ack ?? "", prompts: [] });
        const out = new CollectReply();
        const lt = startLive(id, text);
        lt.followup = { mode: prepared.delivery };
        lt.userFiles = userFiles;
        await runLive(lt, ev, { apply: async (op) => (await lt.apply(op), await out.apply(op)) });
        return send(res, 200, { reply: out.text, prompts: out.prompts, files: out.files, conversationId: consoleConvId(id) });
        } finally { releaseMedia(); }
      }
      // 断开连接（切走、刷新、关窗口）不再中止这条消息：回合照常跑完，界面回来时经 chat/live 接上；停止走 /conversations/:id/stop
      if (sub === "chat/stream" && m === "POST") {
        let prepared;
        try { prepared = await prepareChat(req, id); }
        catch (e) { if (e instanceof UploadError) throw new HttpError(e.status, e.message); throw e; }
        const { text, ev, userFiles, releaseMedia } = prepared;
        try {
        const out = new SseReply(res);
        try {
          const intercepted = interceptWeb(ev);
          if (intercepted.handled) {
            if (intercepted.ack) out.send("text", { text: intercepted.ack, final: true, ack: true });
            return out.end("done", { conversationId: consoleConvId(id) });
          }
        } catch (e) {
          return out.end("error", { message: (e as Error).message });
        }
        const lt = startLive(id, text);
        lt.followup = { mode: prepared.delivery };
        lt.userFiles = userFiles;
        out.send("input", { id: lt.id, files: userFiles });
        const off = lt.subscribe((e, d) => (e === "done" || e === "error" ? out.end(e, d) : out.send(e, d)));
        res.on("close", off);
        await runLive(lt, ev);
        return;
        } finally { releaseMedia(); }
      }
    }
    throw new HttpError(404, "not found");
  }

  const serveFile = createStaticFileHandler();

  function readHostMemoryFile(): { file: string; snapshot: HostMemorySnapshot } | null {
    for (const file of hostMemoryFiles) {
      try {
        const snapshot: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
        if (validHostMemorySnapshot(snapshot)) return { file, snapshot };
      } catch {
        // The file may be absent while the Mac mini is being restored.
      }
    }
    return null;
  }

  function serveHostMemory(req: http.IncomingMessage, res: http.ServerResponse): void {
    const fileSnapshot = readHostMemoryFile();
    const now = Date.now();
    if (fileSnapshot && fileSnapshot.snapshot.nextSampleAt > now) {
      serveFile(req, res, fileSnapshot.file);
      return;
    }
    if (process.platform === "darwin") {
      if (!hostMemorySnapshot || hostMemorySnapshot.nextSampleAt <= now) {
        try {
          hostMemorySnapshot = collectHostMemorySnapshot(now);
        } catch (error) {
          log.warn("Mac mini resource sampling failed", { message: (error as Error).message });
        }
      }
      if (hostMemorySnapshot) {
        send(res, 200, hostMemorySnapshot);
        return;
      }
    }
    if (fileSnapshot) {
      serveFile(req, res, fileSnapshot.file);
      return;
    }
    res.writeHead(404, { "cache-control": "no-store" }).end("not found");
  }

  // 界面请求带 x-amb-lang（界面当前的语言）：整个请求里的报错和状态文字都用这种语言（src/i18n）；
  // 没带的（curl、旧页面）按应用的语言偏好。连接关闭后，请求里启动的后台任务退回应用语言
  async function notionCallback(res: http.ServerResponse, url: URL): Promise<void> {
    let title = t("web.oauthDone");
    let detail = t("web.oauthClose");
    try {
      const account = await app.connections.notion.finishAuthorization({ state: url.searchParams.get("state"), code: url.searchParams.get("code"), error: url.searchParams.get("error") });
      detail = `${account.label} · ${detail}`;
    } catch (e) {
      title = t("web.oauthFailed");
      detail = connectionUserMessage(e);
      if (!(e instanceof ConnectionError)) log.warn("notion authorization failed", { message: (e as Error).message });
    }
    const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" }).end(
      `<!doctype html><html lang="${escape(lang())}"><head><meta charset="utf-8"><title>${escape(title)}</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="font:16px system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;text-align:center"><h1 style="font-size:20px;font-weight:600">${escape(title)}</h1><p>${escape(detail)}</p></body></html>`,
    );
  }

  const server = http.createServer((req, res) => {
    const scope = requestLang(normalizeLang(req.headers["x-amb-lang"]));
    res.once("close", scope.end);
    scope.run(() => handle(req, res));
  });
  function handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = new URL(req.url || "/", "http://localhost");
    // Notion 授权页跳回来：地址是固定的回环地址，浏览器不一定带着控制台的令牌；一次性的 state 就是凭据（notion.ts）
    if (url.pathname === NOTION_CALLBACK && req.method === "GET") {
      void notionCallback(res, url);
      return;
    }
    if (url.pathname === "/amb/connector/pair" && req.method === "POST") {
      if (req.headers.origin || !/^application\/json/.test(String(req.headers["content-type"] || ""))) return send(res,403,{error:"Connector CLI required"});
      void readJson(req).then(b => send(res,201,app.workspaces.redeem(String(b.code||""),req.socket.remoteAddress))).catch(() => send(res,401,{error:"Pairing code expired or invalid"}));
      return;
    }
    if (!authorized(req, url, res)) return;
    const pushAsset = publicPushAsset(url.pathname);
    if (pushAsset && (req.method === "GET" || req.method === "HEAD")) return serveFile(req, res, path.join(uiDir, pushAsset));
    if (url.pathname.startsWith("/amb/api/")) {
      api(req, res, url).catch((e) => {
        const status = e instanceof WorkspaceError ? 409 : (e instanceof HttpError || e instanceof GroupHttpError || e instanceof CompletionHttpError || e instanceof UploadError || e instanceof CollaborationError) ? e.status : 500;
        if (status === 500) log.error("api error", { path: url.pathname, message: (e as Error).message });
        if (!res.headersSent) send(res, status, { error: (e as Error).message });
      });
      return;
    }
    if (serveBotAppStatic(req, res, url, { uiDir, vendor, catalog: app.catalog })) return;
    if (url.pathname === "/" || url.pathname === "/index.html") return serveFile(req, res, path.join(uiDir, "index.html"));
    if (url.pathname === "/amb/static/host-memory.json" && (req.method === "GET" || req.method === "HEAD")) return serveHostMemory(req, res);
    if (url.pathname.startsWith("/amb/static/")) {
      const rel = path.normalize(url.pathname.slice("/amb/static/".length)).replace(/^(\.\.[/\\])+/, "");
      return serveFile(req, res, path.join(uiDir, rel));
    }
    if (url.pathname.startsWith("/amb/vendor/")) {
      const f = vendor[url.pathname.slice("/amb/vendor/".length)];
      if (!f) return void res.writeHead(404).end();
      return serveFile(req, res, f);
    }
    if (url.pathname === "/amb/healthz") return send(res, 200, { ok: true });
    // 不再反代内置网关的界面或 /v1：网关只供本进程内部调用
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("not found");
  }
  app.workspaces.attachPublic(server);

  const port = opts.port ?? cfg.ui.port;
  const listen = (p: number) =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(p, host, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
  try {
    await listen(port);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || port === 0) { uploads.close(); serveFile.dispose(); throw e; }
    log.warn(`端口 ${port} 被占用，改用随机端口`);
    try { await listen(0); } catch (error) { uploads.close(); serveFile.dispose(); throw error; }
  }
  groupWeb.groups.recover();
  boundPort = (server.address() as import("node:net").AddressInfo).port;
  const shownHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const url = `http://${shownHost}:${boundPort}/`;
  // Only start the shared read-only sampler for authenticated, opt-in deployments.
  if (token && process.env.AMB_GPU_MONITOR === "1") {
    gpuMonitor = new GpuMonitor({
      dataDir: cfg.dataDir,
      token,
      allowedOrigin: new URL(url).origin,
      cacheDir: process.env.AMB_GPU_CACHE_DIR,
    });
  }
  log.info(`UI: ${url}`);
  return {
    url,
    port: boundPort,
    token,
    close: () =>
      new Promise<void>((r) => {
        gpuMonitor?.close();
        groupWeb.groups.suspend();
        groupWeb.stopAll();
        uploads.close();
        serveFile.dispose();
        server.closeAllConnections?.();
        server.close(() => r());
      }),
  };
}
