import type http from "node:http";
import crypto from "node:crypto";
import type { App } from "../app.js";
import type { InboundEvent } from "../core/types.js";
import { GroupChats } from "../core/groups.js";
import { groupPeer, type BotGroup, type Message, type ApprovalRow } from "../store/db.js";
import { t } from "../i18n/index.js";
import { SseReply } from "./sse-reply.js";
import type { LiveTurn, LiveTurns } from "./live.js";

export class GroupHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
interface Options {
  app: App;
  live: LiveTurns;
  runLive(turn: LiveTurn, event: InboundEvent): Promise<void>;
  stopConversation(id: string): boolean;
  publicMessage(message: Message): unknown;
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
  readonly turns = new Map<string, Map<string, LiveTurn>>();
  constructor(private o: Options) {
    this.groups = new GroupChats({ store: o.app.store, runTurn: (botId, groupId, input) => this.run(botId, groupId, input) });
  }

  private identity(turn: LiveTurn) { return { turnId: turn.id, botId: turn.botId, conversationId: turn.conversationId }; }
  private snapshot(turn: LiveTurn) { return { ...turn.snapshot(), afterMessageId: turn.afterMessageId, ...this.identity(turn) }; }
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
    return this.o.app.store.listMessages(turn.conversationId, 200).filter((m) => m.id > turn.afterMessageId && m.role === "assistant");
  }
  private async run(botId: string, groupId: string, input: string): Promise<string> {
    const { app, live } = this.o;
    const peer = groupPeer(groupId);
    const conv = app.store.ensureConversation(botId, "web", peer, app.store.getGroup(groupId)?.name ?? "", "group");
    const turn = live.start(conv.id, botId, "", app.store.listMessages(conv.id, 1).at(-1)?.id ?? 0);
    const off = this.track(groupId, turn);
    let failure = "";
    const onError = turn.subscribe((event, data) => { if (event === "error") failure = String((data as { message?: string }).message || ""); });
    try {
      await this.o.runLive(turn, { id: crypto.randomUUID(), channel: "web", botId, conversation: { kind: "group", id: peer }, sender: { id: "owner", name: "控制台" }, parts: [{ type: "text", text: input }], replyHandle: {}, receivedAt: Date.now() });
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
  publicGroup(g: BotGroup) {
    const last = this.o.app.store.listGroupMessages(g.id, 5).filter((m) => m.role !== "system").at(-1);
    return { ...g, running: this.groups.isRunning(g.id), current: this.groups.current(g.id), currentIds: this.groups.currentIds(g.id), queued: this.groups.queued(g.id), concurrency: this.groups.concurrency, last: last ? { id: last.id, botId: last.botId, text: last.content.slice(0, 120), at: last.createdAt } : null };
  }
  private members(input: unknown): string[] {
    const ids = [...new Set(Array.isArray(input) ? input.map(String) : [])].filter((id) => this.o.app.store.getBot(id));
    if (ids.length < 2) throw new GroupHttpError(400, t("web.groupTooFew"));
    return ids;
  }
  stop(groupId: string, botId?: string): string[] {
    const ids = this.groups.stop(groupId, botId);
    for (const id of ids) this.o.stopConversation(`${id}:web:${groupPeer(groupId)}`);
    return ids;
  }
  stopAll(): void { for (const g of this.o.app.store.listGroups()) this.stop(g.id); }

  async api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const seg = url.pathname.slice("/amb/api/".length).split("/");
    const method = req.method;
    const { app } = this.o;
    if (seg.length === 1) {
      if (method === "GET") return send(res, { groups: app.store.listGroups().map((g) => this.publicGroup(g)) });
      if (method === "POST") {
        const b = await readJson(req), members = this.members(b.members);
        const name = String(b.name ?? "").trim() || members.map((id) => app.store.getBot(id)!.name).join("、");
        return send(res, { group: this.publicGroup(app.store.createGroup(name, members)) });
      }
    }
    const id = decodeURIComponent(seg[1] ?? ""), group = app.store.getGroup(id);
    if (!group) throw new GroupHttpError(404, t("web.groupNotFound"));
    if (seg.length === 2) {
      if (method === "GET") {
        const turns = [...(this.turns.get(id)?.values() ?? [])];
        const messages = app.store.listGroupMessages(id).filter((m) => !turns.some((turn) => m.conversationId === turn.conversationId && m.id > turn.afterMessageId));
        const lives = turns.map((turn) => this.snapshot(turn));
        return send(res, { group: this.publicGroup(group), messages: messages.map(this.o.publicMessage), lives, live: lives[0] ?? null, pending: app.store.groupConversations(id).flatMap((c) => app.store.listApprovals({ status: "pending", conversationId: c.id, limit: 50 }).map((r) => this.o.publicApproval(r, app.store))), canOpen: !!app.desktop?.openPath });
      }
      if (method === "PUT") {
        const b = await readJson(req);
        const members = b.members === undefined ? undefined : this.members(b.members);
        if (members) for (const botId of group.members) if (!members.includes(botId)) this.stop(id, botId);
        app.store.updateGroup(id, { ...(b.name !== undefined && String(b.name).trim() ? { name: String(b.name).trim() } : {}), ...(members ? { members } : {}) });
        return send(res, { group: this.publicGroup(app.store.getGroup(id)!) });
      }
      if (method === "DELETE") {
        this.stop(id);
        for (const c of app.store.groupConversations(id)) { this.o.stopConversation(c.id); app.agent.resetConversation(c.id); app.agent.memory.dropGroup(c.id); }
        app.store.deleteGroup(id);
        return send(res, { ok: true });
      }
    }
    if (seg.length === 3 && seg[2] === "messages" && method === "POST") {
      const text = String((await readJson(req)).text ?? "").trim();
      if (!text) throw new GroupHttpError(400, t("web.emptyText"));
      if (!group.members.some((botId) => app.store.getBot(botId))) throw new GroupHttpError(400, t("web.groupTooFew"));
      this.groups.send(id, text);
      return send(res, { ok: true });
    }
    if (seg.length === 3 && seg[2] === "live" && method === "GET") {
      const out = new SseReply(res);
      if (!this.groups.isRunning(id)) return out.end("done", { idle: true });
      out.send("snapshot", { lives: [...(this.turns.get(id)?.values() ?? [])].map((turn) => this.snapshot(turn)) });
      for (const turn of this.turns.get(id)?.values() ?? []) out.send("turn", this.snapshot(turn));
      out.send("state", { currentIds: this.groups.currentIds(id), queued: this.groups.queued(id), concurrency: this.groups.concurrency, running: true });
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
