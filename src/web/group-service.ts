import type http from "node:http";
import crypto from "node:crypto";
import type { App } from "../app.js";
import { wireReasoningEffort } from "../llm/effort.js";
import type { InboundEvent } from "../core/types.js";
import { requestKey } from "../core/collaboration-protocol.js";
import { attachmentContext } from "../core/attachment-text.js";
import { eventText } from "../core/types.js";
import { storeInbound, inboundImages } from "../core/runtime.js";
import { GroupChats, GroupChangedError } from "../core/groups.js";
import { groupPeer, type BotGroup, type GroupReplyMode, type Message, type ApprovalRow } from "../store/db.js";
import { t } from "../i18n/index.js";
import { SseReply } from "./sse-reply.js";
import { retainedMessageFiles } from "./chat-input.js";
import type { LiveTurn, LiveTurns } from "./live.js";
import type { WebUploads } from "./uploads.js";
import { readGroupAttachments, removeGroupAttachments, storeGroupAttachments } from "./group-attachments.js";

export class GroupHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
function readReplyMode(value: unknown, members: string[]): GroupReplyMode | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value === "object" && "kind" in value) {
    if (value.kind === "all" || value.kind === "mentions") return { kind: value.kind };
    if (value.kind === "bot" && "botId" in value && typeof value.botId === "string" && members.includes(value.botId)) {
      return { kind: "bot", botId: value.botId };
    }
  }
  throw new GroupHttpError(400, "请选择群内成员、全部成员或仅在被提及时回复。");
}

interface Options {
  app: App;
  uploads?: WebUploads;
  live: LiveTurns;
  runLive(turn: LiveTurn, event: InboundEvent): Promise<void>;
  stopConversation(id: string): boolean;
  publicMessage(message: Message): object;
  publicApproval(row: ApprovalRow, store: App["store"]): unknown;
}
const send = (res: http.ServerResponse, body: unknown) => {
  res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};
async function readJson(req: http.IncomingMessage): Promise<any> {
  if (!String(req.headers["content-type"] || "").includes("application/json")) throw new GroupHttpError(415, t("web.needJson"));
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) throw new GroupHttpError(413, t("web.bodyTooLarge"));
  }
  try { return body ? JSON.parse(body) : {}; }
  catch { throw new GroupHttpError(400, "Invalid JSON"); }
}

/** 同一个群只有一条 SSE 连接，每个事件都有独立的 turnId / botId / conversationId。 */
export class GroupWeb {
  readonly groups: GroupChats;
  private accepting = new Map<string,{fingerprint: string; result: Promise<{ok:true; sourceId?:number; collaborationId?:string}>}>();
  readonly turns = new Map<string, Map<string, LiveTurn>>();
  private readonly turnModels = new WeakMap<LiveTurn, {model: string; effort: string}>();
  constructor(private o: Options) {
    this.groups = new GroupChats({
      store: o.app.store,
      // A web room can run a requester and three independent peer checks together.
      concurrency: 4,
      taskActive: (taskId, group, source) => o.app.tasks.groupTaskActive(taskId, group, source),
      taskReply: (taskId, group, source, text) => o.app.tasks.receiveGroupReply(taskId, group, source, text),
      runTurn: (botId, groupId, input, files, sourceId) => this.run(botId, groupId, input, files, sourceId),
    });
    if (o.app.tasks) {
      o.app.tasks.groupSend = (group, bot, args, dispatch) => dispatch
        ? this.groups.sendTaskPeer(group, bot, args, dispatch)
        : this.groups.sendPeer(group, bot, args);
      o.app.tasks.pendingPeers = taskId => this.groups.deliveries.pendingAssignments(taskId);
    }
  }

  private identity(turn: LiveTurn) { return { turnId: turn.id, botId: turn.botId, conversationId: turn.conversationId }; }
  private snapshot(turn: LiveTurn) { return { ...turn.snapshot(), modelPick: this.turnModels.get(turn), afterMessageId: turn.afterMessageId, ...this.identity(turn) }; }
  private track(groupId: string, turn: LiveTurn): () => void {
    let turns = this.turns.get(groupId);
    if (!turns) this.turns.set(groupId, turns = new Map());
    if (turns.has(turn.id)) throw new Error("Duplicate group turn");
    turns.set(turn.id, turn);
    this.groups.emit(groupId, "turn", this.snapshot(turn));
    return turn.subscribe((event, data) => {
      if (event !== "done" && event !== "error") this.groups.emit(groupId, event, { ...(data as object), ...this.identity(turn) });
    });
  }
  private untrack(groupId: string, turn: LiveTurn, off: () => void): void {
    off();
    const turns = this.turns.get(groupId);
    turns?.delete(turn.id);
    if (!turns?.size) this.turns.delete(groupId);
    this.groups.emit(groupId, "turnEnd", this.identity(turn));
  }
  private replies(turn: LiveTurn) {
    return this.o.app.store.listMessages(turn.conversationId, 200).filter((m) => m.id > turn.afterMessageId && m.role === "assistant" && !m.groupCollaborationId && !this.o.app.tasks.groupBackground.isReceipt(m.id));
  }
  private async run(botId: string, groupId: string, input: string, files: string[], sourceId: number): Promise<string> {
    const { app, live } = this.o;
    const peer = groupPeer(groupId);
    const conv = app.store.ensureConversation(botId, "web", peer, app.store.getGroup(groupId)?.name ?? "", "group");
    const bot = app.store.getBot(botId);
    const selected = conv.model || bot?.defaultModel || app.config.llm?.defaultModel || "";
    const routed = app.routeModel?.(botId, selected) || selected;
    const setting = app.store.conversationEffort(conv.id, routed) ?? app.config.llm?.reasoningEffort ?? "auto";
    const effort = app.store.conversationPersistent(conv.id, routed) ? "persistent" : wireReasoningEffort(setting) ?? "auto";
    const turn = live.start(conv.id, botId, "", app.store.listMessages(conv.id, 1).at(-1)?.id ?? 0);
    if (routed) this.turnModels.set(turn, {model: routed, effort});
    const off = this.track(groupId, turn);
    let failure = "";
    const onError = turn.subscribe((event, data) => { if (event === "error") failure = String((data as { message?: string }).message || ""); });
    try {
      const media = files.length ? readGroupAttachments(app.config.dataDir, groupId, files) : [];
      await this.o.runLive(turn, { id: crypto.randomUUID(), channel: "web", botId, conversation: { kind: "group", id: peer }, sender: { id: "owner", name: "控制台" }, parts: [{ type: "text", text: input }, ...media], replyHandle: {}, receivedAt: Date.now() });
    } catch (error) {
      failure = (error as Error).message;
      if (!turn.done) live.end(turn, "error", { message: failure });
    } finally {
      onError();
      const replies = this.replies(turn);
      if (!replies.length && (failure || turn.text)) {
        const text = failure || turn.text;
        app.store.addMessage(conv.id, "assistant", text.startsWith("⚠️") ? text : `⚠️ ${text}`);
      }
      if (!failure && routed && !turn.abort.signal.aborted) {
        for (const m of replies) {
          if (!m.content.startsWith("⚠️")) app.store.recordGroupReplyModel(m.id, routed, effort);
        }
      }
      if (sourceId) app.tasks.groupBackground.linkForeground(conv.id, turn.afterMessageId, sourceId);
      this.untrack(groupId, turn, off);
    }
    return failure ? "" : this.replies(turn).map((m) => m.content).join("\n\n");
  }

  /** 迁移现存任务：监听原回合完成，不再派发一次，也不关闭原会话。 */
  adopt(groupId: string, turn: LiveTurn, completion: Promise<string>): void {
    const off = this.track(groupId, turn);
    const done = completion.finally(() => this.untrack(groupId, turn, off));
    this.groups.adopt(groupId, turn.botId, done);
  }
  private promote(groupId: string, id: number) {
    const { app } = this.o;
    return this.groups.promote(groupId, id, async (botId, message) => {
      const turn = [...this.turns.get(groupId)?.values() ?? []].find(t => t.botId === botId && !t.done && !t.stopping);
      if (!turn || !app.agent.canSteer(turn.conversationId)) return false;
      const ev: InboundEvent = { id: crypto.randomUUID(), channel: "web", botId, conversation: { kind: "group", id: groupPeer(groupId) },
        sender: { id: "owner" }, parts: [{ type: "text", text: message.content }], replyHandle: {}, receivedAt: Date.now() };
      let context = "";
      if (message.files?.length) {
        ev.parts.push(...readGroupAttachments(app.config.dataDir, groupId, message.files));
        storeInbound(app.workspaces.directory(app.workspaces.active(botId)), ev);
        context = await attachmentContext(ev, turn.abort.signal);
      }
      if (turn.done || turn.abort.signal.aborted || !this.turns.get(groupId)?.has(turn.id)) return false;
      return app.agent.steer(botId, turn.conversationId, { text: eventText(ev) + context, images: inboundImages(ev) });
    });
  }

  publicGroup(g: BotGroup) {
    const last = this.o.app.store.listGroupMessages(g.id, 5).filter((m) => m.role !== "system").at(-1);
    return { ...g, revision: g.updatedAt, orcaView: this.groups.orca.sha256, running: this.groups.isRunning(g.id), current: this.groups.current(g.id), currentIds: this.groups.currentIds(g.id), queued: this.groups.queued(g.id), followups: this.groups.followups(g.id), concurrency: this.groups.concurrency, last: last ? { id: last.id, botId: last.botId, role: last.role, text: last.content.slice(0, 120), at: last.createdAt } : null };
  }
  private members(input: unknown): string[] {
    const ids = [...new Set(Array.isArray(input) ? input.map(String) : [])].filter((id) => this.o.app.store.getBot(id));
    if (ids.length < 2) throw new GroupHttpError(400, t("web.groupTooFew"));
    return ids;
  }
  private memberModels(group: BotGroup) {
    const { app } = this.o;
    return group.members.flatMap((botId) => {
      const bot = app.store.getBot(botId);
      if (!bot) return [];
      const conversationId = `${botId}:web:${groupPeer(group.id)}`;
      const model = app.store.getConversation(conversationId)?.model || "";
      const effective = model || bot.defaultModel || app.config.llm.defaultModel;
      const effort = app.store.conversationEffort(conversationId,app.routeModel?.(botId,effective) || effective);
      const fastModels = app.store.conversationFastModels(conversationId);
      const persistentModels = app.store.conversationPersistentModels(conversationId);
      return [{ botId, model, effective, ...(fastModels.length ? { fastModels } : {}),
        ...(persistentModels.length ? { persistentModels } : {}), ...(effort ? { reasoningEffort: effort } : {}) }];
    });
  }
  stop(groupId: string, botId?: string): string[] {
    const ids = this.groups.stop(groupId, botId);
    for (const id of ids) this.o.stopConversation(`${id}:web:${groupPeer(groupId)}`);
    return ids;
  }
  stopAll(): void { for (const g of this.o.app.store.listGroups()) this.stop(g.id); }

  private async acceptMessage(group: BotGroup, body: Record<string,any>, request?: {key:string;fingerprint:string}): Promise<{ok:true;sourceId?:number;collaborationId?:string}> {
    const {app}=this.o, id=group.id;
    const text = String(body.text ?? "").trim();
    const ids = body.uploads ?? [];
    const collaboration = Object.hasOwn(body, "collaboration");
    if (!collaboration && body.revision !== undefined && body.revision !== group.updatedAt) throw new GroupChangedError();
    if (collaboration) {
      const existing = app.collaboration.preflight(id, text, body.collaboration);
      if (existing) return { ok: true, collaborationId: existing.id, sourceId: existing.sourceId };
    }
    if (!Array.isArray(ids)) throw new GroupHttpError(400, "附件标识格式错误");
    if (!text && !ids.length) throw new GroupHttpError(400, t("web.emptyText"));
    if (!group.members.some((botId) => app.store.getBot(botId))) throw new GroupHttpError(400, t("web.groupTooFew"));
    const scope = groupPeer(id);
    const batch = ids.length ? await this.o.uploads?.take(ids, scope, scope) : undefined;
    if (ids.length && !batch) throw new GroupHttpError(503, "群聊附件服务未就绪");
    let files: string[] = [];
    try {
      const current = app.store.getGroup(id);
      if (!current) throw new GroupHttpError(404, t("web.groupNotFound"));
      if (!collaboration && group.updatedAt !== current.updatedAt) throw new GroupChangedError();
      if (batch) files = storeGroupAttachments(app.config.dataDir, id, batch.parts);
      if (collaboration) {
        const { job, created } = app.collaboration.submit(id, text, body.collaboration, files);
        if (!created) removeGroupAttachments(files);
        return { ok: true, collaborationId: job.id, sourceId: job.sourceId };
      }
      const sourceId = await this.groups.post(id, text, files, request);
      if (body.delivery === "steer" && sourceId) {
        const targets = this.groups.followups(id).filter(row => row.source === sourceId);
        await Promise.allSettled(targets.map(row => this.promote(id, row.id)));
      }
      return {ok:true,sourceId};
    } catch (error) {
      removeGroupAttachments(files);
      throw error;
    } finally {
      await batch?.release();
    }
  }

  async api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    try {
      await this.dispatch(req, res, url);
    } catch (error) {
      if (error instanceof GroupChangedError) throw new GroupHttpError(409, error.message);
      const code = (error as { data?: { botFailure?: { code?: string } } })?.data?.botFailure?.code;
      if (code === "groupMentionAmbiguous") throw new GroupHttpError(400, "群里有同名成员，请先区分成员名称再点名。");
      if (code === "groupMentionUnavailable") throw new GroupHttpError(400, "请检查开头 @ 的成员名称，或从群成员列表中选择。");
      if (code === "groupReplierNotMember" || code === "groupEmptyBeforeSend" || code === "groupChangedBeforeSend") {
        throw new GroupHttpError(409, "群成员已变更，请刷新后重试。");
      }
      throw error;
    }
  }

  private async dispatch(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const seg = url.pathname.slice("/amb/api/".length).split("/");
    const method = req.method;
    const { app } = this.o;
    if (seg.length === 2 && seg[1] === "view.mjs" && method === "GET") {
      const { engine, sha256 } = this.groups.orca;
      const version = url.searchParams.get("v");
      if (version && version !== sha256) throw new GroupChangedError();
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "private, no-cache",
        "x-content-type-options": "nosniff" });
      res.end(engine.viewModule);
      return;
    }
    if (seg.length === 1) {
      if (method === "GET") return send(res, { groups: app.store.listGroups().map((g) => this.publicGroup(g)), orcaGroups: this.groups.orca.tag });
      if (method === "POST") {
        const b = await readJson(req), members = this.members(b.members);
        const name = String(b.name ?? "").trim() || members.map((id) => app.store.getBot(id)!.name).join("、");
        const mode = readReplyMode(b.replyMode, members) ?? undefined;
        return send(res, { group: this.publicGroup(app.store.createGroup(name, members, mode)) });
      }
    }
    const id = decodeURIComponent(seg[1] ?? ""), group = app.store.getGroup(id);
    if (!group) throw new GroupHttpError(404, t("web.groupNotFound"));
    if (seg.length === 2) {
      if (method === "GET") {
        const turns = [...(this.turns.get(id)?.values() ?? [])];
        const messages = app.store.listGroupMessages(id, 200, 0, { includeSuperseded: true })
          .filter((m) => m.groupCollaborationId || !turns.some((turn) => m.conversationId === turn.conversationId && m.id > turn.afterMessageId) || app.tasks.groupBackground.isReceipt(m.id));
        const focus = Number(url.searchParams.get("focus"));
        if (Number.isSafeInteger(focus) && focus > 0 && !messages.some(m => m.id === focus)) {
          const [archived] = app.store.listGroupMessages(id, 1, focus - 1, {throughId:focus});
          if (archived?.id === focus && archived.role === "assistant") messages.unshift(archived);
        }
        const keys = this.groups.deliveries.keys(id,messages.filter(m => m.role === "user").map(m => m.id));
        const picks = app.store.groupReplyModels(messages.map(m => m.id));
        const lives = turns.map((turn) => this.snapshot(turn));
        return send(res, { group: this.publicGroup(group), collaboration: app.collaboration?.view(id) ?? null, memberModels: this.memberModels(group), messages: messages.map(m => ({ ...this.o.publicMessage(m), ...(picks.has(m.id) ? {modelPick:picks.get(m.id)} : {}), ...(keys.has(m.id) ? {groupRequestId:keys.get(m.id)} : {}) })), lives, live: lives[0] ?? null, pending: app.store.groupConversations(id).flatMap((c) => app.store.listApprovals({ status: "pending", conversationId: c.id, limit: 50 }).map((r) => this.o.publicApproval(r, app.store))), canOpen: !!app.desktop?.openPath });
      }
      if (method === "PUT") {
        const b = await readJson(req);
        const latest = app.store.getGroup(id);
        if (!latest || (b.revision !== undefined && b.revision !== latest.updatedAt)) throw new GroupChangedError();
        const members = b.members === undefined ? undefined : this.members(b.members);
        const replyMode = readReplyMode(b.replyMode, members ?? latest.members);
        if (b.collaborationEnabled !== undefined && typeof b.collaborationEnabled !== "boolean") throw new GroupHttpError(400, "Invalid collaboration setting");
        if (members) for (const botId of latest.members) if (!members.includes(botId)) this.stop(id, botId);
        app.store.updateGroup(id, { ...(b.name !== undefined && String(b.name).trim() ? { name: String(b.name).trim() } : {}),
          ...(members ? { members } : {}), replyMode, collaborationEnabled: b.collaborationEnabled });
        app.collaboration?.groupChanged(id);
        return send(res, { group: this.publicGroup(app.store.getGroup(id)!) });
      }
      if (method === "DELETE") {
        const job = app.store.collaboration.activeFor(id);
        if (job) app.collaboration?.stop(id, job.id, "群聊已删除，已停止接力。");
        this.stop(id);
        for (const c of app.store.groupConversations(id)) { this.o.stopConversation(c.id); app.agent.resetConversation(c.id); app.agent.memory.dropGroup(c.id); }
        app.store.deleteGroup(id);
        return send(res, { ok: true });
      }
    }
    if (seg.length === 3 && seg[2] === "collaboration" && method === "GET") {
      const requestId = url.searchParams.get("requestId");
      if (requestId) {
        const job = app.store.collaboration.byRequest(id, requestId);
        return send(res, { accepted: !!job, sourceId: job?.sourceId });
      }
      const workMode = url.searchParams.get("work");
      if (workMode === "summary") return send(res, {
        collaboration: app.collaboration.summary(id), enabled: group.collaborationEnabled, work: app.tasks.groupWork(id),
      });
      return send(res, { collaboration: app.collaboration.view(id), enabled: group.collaborationEnabled,
        messageId: app.store.latestGroupCollaborationMessageId(id),
        backgroundMessageId: app.tasks.groupBackground.latest(id),
        work: app.tasks.groupWork(id, workMode === "detail") });
    }
    if (seg.length === 4 && seg[2] === "collaboration" && seg[3] === "stop" && method === "POST") {
      const body = await readJson(req);
      if (typeof body.id !== "string" || !app.collaboration.stop(id, body.id)) throw new GroupHttpError(404, "协作任务未找到");
      return send(res, { collaboration: app.collaboration.view(id) });
    }
    if (seg.length === 3 && seg[2] === "model" && method === "PUT") {
      const body = await readJson(req);
      const { botId, model } = body ?? {};
      const current = app.store.getGroup(id);
      if (!current) throw new GroupHttpError(404, t("web.groupNotFound"));
      if (typeof botId !== "string" || !current.members.includes(botId) || !app.store.getBot(botId)) {
        throw new GroupHttpError(400, "Invalid group model selection");
      }
      if (body.fast !== undefined || body.persistent !== undefined) {
        const { fast, persistent, expectedModel } = body;
        if ((persistent !== undefined ? typeof persistent !== "boolean" || fast !== undefined : typeof fast !== "boolean")
            || typeof expectedModel !== "string" || !expectedModel || expectedModel.length > 512)
          throw new GroupHttpError(400, "无效的模型模式。");
        const conversationId = `${botId}:web:${groupPeer(id)}`;
        const configured = () => app.store.getConversation(conversationId)?.model || app.store.getBot(botId)?.defaultModel || app.config.llm.defaultModel;
        const before = configured();
        const selected = await app.runtime.resolveModel(before, "");
        if (fast && selected === expectedModel && !await app.fastServiceTier(selected))
          throw new GroupHttpError(400, "当前中转模型未声明支持 Fast。");
        if (persistent && selected === expectedModel && !(await app.infoOf(selected))?.codexPersistent)
          throw new GroupHttpError(400, "当前模型或执行引擎不支持 Persistent。");
        const latest = app.store.getGroup(id);
        if (!latest?.members.includes(botId) || !app.store.getBot(botId)) throw new GroupHttpError(409, "群成员已更改，请刷新。");
        if (selected !== expectedModel || configured() !== before)
          throw new GroupHttpError(409, "成员模型已更改，请重新选择。");
        const conv = app.store.ensureConversation(botId, "web", groupPeer(id), latest.name, "group");
        if (persistent !== undefined) app.store.setConversationPersistent(conv.id, selected, persistent);
        else app.store.setConversationFast(conv.id, selected, fast);
        return send(res, { memberModels: this.memberModels(latest) });
      }
      if (typeof model !== "string" || model.length > 512) throw new GroupHttpError(400, "Invalid group model selection");
      const effort = body.reasoningEffort;
      const selected = model.trim() || app.store.getBot(botId)!.defaultModel || app.config.llm.defaultModel;
      const routed = app.routeModel?.(botId, selected) || selected;
      if (effort !== undefined) {
        if (!["auto","low","medium","high","xhigh","max"].includes(effort))
          throw new GroupHttpError(400,"无效的推理强度。");
        if (effort !== "auto") {
          const info = await app.infoOf(routed);
          if (!info?.effort || !info.effortLevels?.includes(effort) || info.endpoints?.includes("images") ||
              (info.endpoints?.includes("anthropic") && !info.endpoints.includes("openai-response") && !["low","medium","high"].includes(effort)))
            throw new GroupHttpError(400,"当前模型未声明支持所选推理强度。");
        }
      }
      const latest = app.store.getGroup(id);
      if (!latest?.members.includes(botId) || !app.store.getBot(botId)) throw new GroupHttpError(409,"群成员已更改，请刷新。");
      if (effort !== undefined && this.groups.currentIds(id).includes(botId)) throw new GroupHttpError(409,"请等这个成员的当前回复结束后再修改。");
      const conv = app.store.ensureConversation(botId, "web", groupPeer(id), current.name, "group");
      if (effort !== undefined && body.expectedModel !== undefined) {
        const effective = conv.model || app.store.getBot(botId)!.defaultModel || app.config.llm.defaultModel;
        if (effective !== body.expectedModel || selected !== effective) throw new GroupHttpError(409, "模型已更改，请重新选择强度。");
      }
      app.store.db.exec("BEGIN IMMEDIATE");
      try {
        app.store.setConversationModel(conv.id, model.trim());
        if (effort !== undefined) app.store.setConversationEffort(conv.id,routed,effort);
        app.store.db.exec("COMMIT");
      } catch (e) {app.store.db.exec("ROLLBACK"); throw e;}
      return send(res, { memberModels: this.memberModels(current) });
    }
    if (seg.length === 3 && seg[2] === "uploads" && method === "POST" && this.o.uploads) {
      const scope = groupPeer(id);
      return send(res, await this.o.uploads.receive(req, scope, scope));
    }
    if (seg.length === 3 && seg[2] === "steer" && method === "POST") {
      const body = await readJson(req);
      return send(res, { steered: await this.promote(id, Number(body.id)) });
    }
    if (seg.length === 3 && seg[2] === "messages" && method === "POST") {
      const body = await readJson(req);
      if (body.requestId === undefined || Object.hasOwn(body,"collaboration")) return send(res, await this.acceptMessage(group,body));
      if (!requestKey(body.requestId)) throw new GroupHttpError(400,"群消息发送标识无效");
      const key: string = body.requestId;
      const fingerprint = crypto.createHash("sha256").update(JSON.stringify([String(body.text ?? "").trim(),body.uploads ?? []])).digest("hex");
      const prior = this.groups.deliveries.receipt(id,key);
      const slot = JSON.stringify([id,key]), active = this.accepting.get(slot);
      if ((prior && prior.fingerprint !== fingerprint) || (active && active.fingerprint !== fingerprint))
        throw new GroupHttpError(409,"同一发送标识对应的消息发生变化");
      if (prior) return send(res,{ok:true,sourceId:prior.source});
      if (active) return send(res,await active.result);
      const result = this.acceptMessage(group,body,{key,fingerprint});
      this.accepting.set(slot,{fingerprint,result});
      try { return send(res,await result); } finally { this.accepting.delete(slot); }
    }
    if (seg.length === 4 && seg[2] === "messages" && method === "PATCH") {
      const body = await readJson(req);
      if (body?.revision !== undefined && body.revision !== app.store.getGroup(id)?.updatedAt) throw new GroupChangedError();
      const messageId = Number(seg[3]), expectedEditedAt = body?.editedAt;
      if (!Number.isSafeInteger(messageId) || messageId < 1 || !Number.isSafeInteger(expectedEditedAt) || expectedEditedAt < 0 || typeof body?.text !== "string") {
        throw new GroupHttpError(400, "消息编辑参数错误");
      }
      let files: string[] | undefined;
      if (body.removedFiles !== undefined) {
        const original = app.store.latestConversationInput(groupPeer(id));
        if (original?.id !== messageId || (original.editedAt ?? 0) !== expectedEditedAt) throw new GroupHttpError(409, "消息已更新，请重新编辑。");
        const kept = retainedMessageFiles(original.files, body.removedFiles);
        if (!kept || (!body.text.trim() && !kept.length)) throw new GroupHttpError(400, "请保留文字或附件，并检查所选附件。");
        files = kept;
      }
      if (!this.groups.edit(id, messageId, expectedEditedAt, body.text.trim(), files)) {
        throw new GroupHttpError(409, "请在群聊空闲时编辑最新一条消息。若消息刚更新，请刷新后再试。");
      }
      return send(res, { ok: true });
    }
    if (seg.length === 3 && seg[2] === "live" && method === "GET") {
      const out = new SseReply(res);
      if (!this.groups.isRunning(id)) return out.end("done", { idle: true });
      out.send("snapshot", { lives: [...(this.turns.get(id)?.values() ?? [])].map((turn) => this.snapshot(turn)) });
      for (const turn of this.turns.get(id)?.values() ?? []) out.send("turn", this.snapshot(turn));
      out.send("state", { currentIds: this.groups.currentIds(id), queued: this.groups.queued(id), followups: this.groups.followups(id), concurrency: this.groups.concurrency, running: true });
      const off = this.groups.subscribe(id, (event, data) => event === "idle" ? out.end("done", { idle: true }) : out.send(event, data));
      res.on("close", off);
      return;
    }
    if (seg.length === 3 && seg[2] === "stop" && method === "POST") {
      const b = await readJson(req), botId = typeof b.botId === "string" ? b.botId : undefined;
      if (botId && !group.members.includes(botId)) throw new GroupHttpError(400, "Unknown group member");
      return send(res, { stopped: this.stop(id, botId) });
    }
    throw new GroupHttpError(404, "Not found");
  }
}
