import { createHash, randomUUID } from "node:crypto";
import type { Store } from "../store/db.js";
import type { Push, PushProvider, PushResult } from "./apns.js";

export const COMPLETION_DEVICE = "/amb/api/mobile/completion/device";
export const COMPLETION_ENROLL = "/amb/api/mobile/completion/enroll";
export const COMPLETION_RESULT = "/amb/api/mobile/completion/result";
const TOKEN = /^(?:[a-fA-F0-9]{2}){16,256}$/;
const SECRET = /^[a-f0-9]{64}$/;
const ID = /^[0-9a-z_-]{1,80}$/i;
const RECEIPT = /^[a-f0-9-]{36}$/;
const MAX_DEVICES = 32;
const DAY = 86_400_000;
const DISPLAY_MS = 120_000;

type Address = { kind: "chat" | "group"; routeId: string; messageId: number };
type Content = Address & { botName: string; expiresAt: number };
type Device = { id: string; start: string; alert: string; modern: number; updated: number };
type Receipt = { id: string; device: string; token: string; state: string; ends: number };
export type SavedCompletion = { id: string; conversationId: string; messageId: number };
export class CompletionHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const token = (value: unknown) => {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string" || !TOKEN.test(value)) throw new CompletionHttpError(400, "Invalid Apple push token");
  return value.toLowerCase();
};
const staleToken = (r: PushResult | undefined) => r?.status === 410 || r?.reason === "BadDeviceToken" || r?.reason === "DeviceTokenNotForTopic";
const schema = `
  CREATE TABLE IF NOT EXISTS mobile_completion_devices (id TEXT PRIMARY KEY, start TEXT NOT NULL, alert TEXT NOT NULL, modern INTEGER NOT NULL, updated INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS mobile_completion_events (id TEXT PRIMARY KEY, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS mobile_completion_receipts (id TEXT PRIMARY KEY, device TEXT NOT NULL, token TEXT NOT NULL, state TEXT NOT NULL, ends INTEGER NOT NULL);
`;

/** Publishes only an already committed result. No text, attachments, progress or prompts leave the server. */
export class CompletionAlerts {
  private work = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private nextPrune = 0;
  constructor(private store: Store, private provider?: PushProvider, private warn: (message: string) => void = () => {}, private now = Date.now) {
    if (provider) {
      store.db.exec(schema);
      this.timer = setInterval(() => { if (!this.ticking) { this.ticking = true; this.enqueue(async () => { try { await this.sweep(); } finally { this.ticking = false; } }); } }, 15_000);
      this.timer.unref();
    }
  }
  private ticking = false;
  get enabled() { return !!this.provider; }
  private enqueue(fn: () => Promise<void>) {
    this.work = this.work.then(async () => { if (!this.stopped) await fn(); }).catch(() => this.warn("iPhone completion alert processing failed"));
  }
  async flush() { await this.work; }
  async close() {
    this.stopped = true;
    clearInterval(this.timer);
    this.provider?.close?.();
    await this.flush();
  }

  /** Browser enrollment requires the existing authenticated UI; native refresh only has this installation's key. */
  register(secret: unknown, payload: unknown, enroll: boolean) {
    if (typeof secret !== "string" || !SECRET.test(secret)) throw new CompletionHttpError(enroll ? 400 : 401, "Invalid iPhone device credential");
    if (!payload || typeof payload !== "object") throw new CompletionHttpError(400, "Invalid iPhone settings");
    const b = payload as Record<string, unknown>;
    if (typeof b.island !== "boolean" || typeof b.announce !== "boolean" || typeof b.modern !== "boolean") throw new CompletionHttpError(400, "Invalid iPhone settings");
    // A background ActivityKit wake knows its activity token, but may not yet know the other channel's token.
    // Missing means retain; explicit null (permission revoked) or a disabled switch means clear.
    const requestedStart = !b.island ? "" : Object.hasOwn(b, "startToken") ? token(b.startToken) : undefined;
    const requestedAlert = !b.announce ? "" : Object.hasOwn(b, "alertToken") ? token(b.alertToken) : undefined;
    const live = b.live ?? [];
    if (!Array.isArray(live) || live.length > 16) throw new CompletionHttpError(400, "Invalid Live Activity list");
    const updates = live.map(v => {
      if (!v || typeof v.id !== "string" || !RECEIPT.test(v.id)) throw new CompletionHttpError(400, "Invalid Live Activity ID");
      return { id: v.id as string, token: token(v.token) };
    });
    if (!this.enabled) return { configured: false, islandReady: false, announceReady: false };
    const db = this.store.db, id = hash(secret), now = this.now();
    this.prune(now);
    const row = db.prepare("SELECT * FROM mobile_completion_devices WHERE id = ?").get(id) as Device | undefined;
    const start = requestedStart ?? row?.start ?? "", alert = requestedAlert ?? row?.alert ?? "";
    if (!row && !enroll) throw new CompletionHttpError(401, "iPhone enrollment expired");
    if (!row && Number(db.prepare("SELECT COUNT(*) n FROM mobile_completion_devices").get()?.n) >= MAX_DEVICES) throw new CompletionHttpError(409, "iPhone registration limit reached");
    // Reinstalling with the same current APNs token migrates that channel to the current installation.
    if (start) db.prepare("UPDATE mobile_completion_devices SET start = '' WHERE id <> ? AND start = ?").run(id, start);
    if (alert) db.prepare("UPDATE mobile_completion_devices SET alert = '' WHERE id <> ? AND alert = ?").run(id, alert);
    db.prepare(`INSERT INTO mobile_completion_devices VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET start=excluded.start, alert=excluded.alert, modern=excluded.modern, updated=excluded.updated`)
      .run(id, start, alert, Number(b.modern), now);
    for (const update of updates) if (update.token) db.prepare("UPDATE mobile_completion_receipts SET token = ? WHERE id = ? AND device = ?").run(update.token, update.id, id);
    if (!b.island) db.prepare("UPDATE mobile_completion_receipts SET ends = 0 WHERE device = ?").run(id);
    return { configured: true, islandReady: !!start, announceReady: !!alert };
  }

  result(kind: string, routeId: string, messageId: number) {
    if (!ID.test(routeId) || !Number.isSafeInteger(messageId) || messageId < 1 || (kind !== "chat" && kind !== "group")) return;
    const message = this.store.messageDetails(messageId);
    const conv = message?.role === "assistant" ? this.store.getConversation(message.conversationId) : undefined;
    if (conv?.channel !== "web") return;
    if (kind === "chat" && conv.botId === routeId && conv.peerId === "console" && conv.kind === "dm" && this.store.getBot(routeId)) return message;
    if (kind === "group" && conv.peerId === `group:${routeId}` && conv.kind === "group" && this.store.getGroup(routeId)) return message;
  }

  saved(event: SavedCompletion): void {
    if (!this.enabled || this.stopped) return;
    try {
      const conv = this.store.getConversation(event.conversationId), message = this.store.getMessage(event.messageId);
      if (!conv || conv.channel !== "web" || message?.role !== "assistant" || message.conversationId !== conv.id) return;
      const kind = conv.kind === "group" ? "group" : "chat";
      const routeId = kind === "group" && conv.peerId.startsWith("group:") ? conv.peerId.slice(6) : kind === "chat" && conv.peerId === "console" ? conv.botId : "";
      const botName = this.store.getBot(conv.botId)?.name?.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
      if (!ID.test(routeId) || !botName || (kind === "group" && !this.store.getGroup(routeId))) return;
      const now = this.now(), key = hash(event.id), db = this.store.db;
      if (!db.prepare("INSERT OR IGNORE INTO mobile_completion_events VALUES (?, ?)").run(key, now).changes) return;
      const devices = db.prepare("SELECT * FROM mobile_completion_devices WHERE (start <> '' OR alert <> '') AND updated >= ?").all(now - 90 * DAY) as unknown as Device[];
      if (!devices.length) return;
      const route: Address = { kind, routeId, messageId: message.id };
      const name = Array.from(botName).slice(0, 64).join("");
      this.enqueue(async () => {
        if (this.now() - now >= DISPLAY_MS) return;
        await Promise.all(devices.map(d => this.deliver(d, route, name, key, now)));
      });
    } catch { this.warn("Could not queue a saved iPhone completion alert"); }
  }

  private async deliver(snapshot: Device, route: Address, botName: string, key: string, at: number) {
    const db = this.store.db;
    // A switch turned off before dispatch wins over the enqueue snapshot.
    const d = db.prepare("SELECT * FROM mobile_completion_devices WHERE id = ?").get(snapshot.id) as Device | undefined;
    if (!d || this.stopped) return;
    const jobs: Promise<unknown>[] = [];
    if (d.alert && d.alert === snapshot.alert) jobs.push(this.send({ type: "alert", token: d.alert, id: key, expiresAt: Math.floor((at + 600_000) / 1000), body: {
      aps: { alert: { title: "任务完成", body: `${botName} 已完成任务。` }, sound: "default" }, bojiCompletion: 1, ...route,
    } }).then(result => { if (staleToken(result)) db.prepare("UPDATE mobile_completion_devices SET alert = '' WHERE id = ? AND alert = ?").run(d.id, d.alert); }));
    if (d.start && d.start === snapshot.start) {
      const id = randomUUID(), ends = at + DISPLAY_MS;
      const state: Content = { ...route, botName, expiresAt: Math.floor(ends / 1000) };
      db.prepare("INSERT INTO mobile_completion_receipts VALUES (?, ?, '', ?, ?)").run(id, d.id, JSON.stringify(state), ends);
      jobs.push(this.send({ type: "liveactivity", token: d.start, id: key, expiresAt: state.expiresAt, body: { aps: {
        timestamp: Math.floor(this.now() / 1000), event: "start", "attributes-type": "CompletionActivityAttributes", attributes: { receiptId: id },
        "content-state": state, "stale-date": state.expiresAt,
        ...(d.modern ? { "input-push-token": 1 } : {}),
        // Apple requires this alert on a remote start. Only the normal alert intentionally has sound.
        alert: { title: `${botName}已完成`, body: "轻点查看结果" },
      } } }).then(result => {
        if (result && result.status !== 200) db.prepare("DELETE FROM mobile_completion_receipts WHERE id = ?").run(id);
        if (staleToken(result)) db.prepare("UPDATE mobile_completion_devices SET start = '' WHERE id = ? AND start = ?").run(d.id, d.start);
      }));
    }
    await Promise.all(jobs);
  }

  private async send(data: Push): Promise<PushResult | undefined> {
    try {
      const result = await this.provider!.push(data);
      if (result.status !== 200) this.warn(`APNs did not accept iPhone ${data.type} push (HTTP ${result.status})`);
      return result;
    } catch {
      // A timeout is ambiguous: do not replay a completion push and risk a second spoken alert.
      this.warn(`APNs transport error for iPhone ${data.type} push`);
    }
  }

  private prune(now: number) {
    if (this.nextPrune > now) return;
    const db = this.store.db;
    this.nextPrune = now + 60 * 60_000;
    db.prepare("DELETE FROM mobile_completion_devices WHERE updated < ?").run(now - 90 * DAY);
    db.prepare("DELETE FROM mobile_completion_receipts WHERE ends <> 0 AND ends < ? OR device NOT IN (SELECT id FROM mobile_completion_devices)").run(now - DAY);
    db.prepare("DELETE FROM mobile_completion_events WHERE created < ?").run(now - 90 * DAY);
  }

  private async sweep() {
    const db = this.store.db, now = this.now();
    this.prune(now);
    const ended = db.prepare("SELECT * FROM mobile_completion_receipts WHERE ends <= ? ORDER BY ends LIMIT 32").all(now) as unknown as Receipt[];
    await Promise.all(ended.map(async r => {
      if (!r.token) {
        // Keep a little time for the ActivityKit wake-up to supply its end token (including after a switch-off).
        const expires = (JSON.parse(r.state) as Content).expiresAt * 1000;
        if (expires + 15 * 60_000 <= now) db.prepare("DELETE FROM mobile_completion_receipts WHERE id = ?").run(r.id);
        return;
      }
      const seconds = Math.floor(now / 1000);
      const result = await this.send({ type: "liveactivity", token: r.token, id: r.id, expiresAt: seconds + 300, body: { aps: {
        timestamp: seconds, event: "end", "content-state": JSON.parse(r.state), "dismissal-date": seconds,
      } } });
      if (result?.status === 200 || staleToken(result) || (JSON.parse(r.state) as Content).expiresAt * 1000 + DAY < now) db.prepare("DELETE FROM mobile_completion_receipts WHERE id = ?").run(r.id);
    }));
  }
}
