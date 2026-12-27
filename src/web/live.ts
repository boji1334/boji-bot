import crypto from "node:crypto";
import { mergeAssistantText, type AssistantTextMessage } from "../agent/reply-stream.js";
import type { ActivityStep } from "../agent/activity.js";
import type { OutboundOp, ReplySession, ReplyInterruption } from "../core/types.js";
import { opEvent } from "./sse-reply.js";
import { describeFile, type ShownFile } from "./files.js";
import type { Store } from "../store/db.js";
import { logger } from "../log.js";
import type { Message } from "../store/db.js";

const log = logger("web-timeline");

/** The saved input remains in its chronological position. Only the exact live reply is replaced. */
export function visibleChatMessages(messages: Message[], turns: LiveTurn[]): Message[] {
  const activeReplies = new Set(turns.filter(t => !t.steered).map(t => t.messageId));
  return messages.filter(m => m.role !== "assistant" || !activeReplies.has(m.id));
}

export interface LivePrompt {
  kind: string;
  prompt: string;
  requestId?: string;
  code?: string;
}

/** 进行中的一条消息到目前为止的样子：GET /chat 的 live，接上时的第一个 snapshot 事件 */
export interface LiveSnapshot {
  id: string;
  startedAt: number;
  userText: string;
  userMessageId?: number;
  userFiles?: ShownFile[];
  /** 模型在回合中间说的话（按说的顺序），显示在 text 前面 */
  interim: string[];
  interimMarks?: { at: number }[];
  assistantMessages?: AssistantTextMessage[];
  text: string;
  textAt?: number;
  steps: ActivityStep[];
  prompts: LivePrompt[];
  files: ShownFile[];
  /** 已经按了停止，正在收尾 */
  stopping: boolean;
  /** 这条并进了它前面那条正在进行的处理：没有自己的回复，回复在前面那条里 */
  steered: boolean;
  queued?: boolean;
  interruptions: ReplyInterruption[];
}

type Listener = (event: string, data: unknown) => void;
type Positioned<T> = T & { timelineAt: number };

/**
 * 网页控制台的一条消息，从收到到回复结束（排队、等代理启动、流式回复都算）。
 * 代理自己醒来的一轮（后台命令结束）也登记成一条，userText 为空。
 * 运行时把 OutboundOp 写进来：这里记下到目前为止的状态，再原样转给订阅者——发消息的那个请求，
 * 以及切走再切回、刷新之后接上来的界面。
 */
export class LiveTurn implements ReplySession {
  followup?: import("../core/runtime.js").FollowupControl;
  readonly id = crypto.randomUUID();
  readonly startedAt = Date.now();
  text = "";
  private textAt?: number;
  userFiles: ShownFile[] = [];
  readonly interim: string[] = [];
  private readonly interimMarks: { at: number }[] = [];
  readonly assistantMessages = new Map<string, Positioned<AssistantTextMessage>>();
  readonly steps = new Map<string, Positioned<ActivityStep>>();
  readonly prompts: LivePrompt[] = [];
  readonly files: ShownFile[] = [];
  stopping = false;
  /** 并进了正在进行的处理（见 LiveSnapshot.steered） */
  steered = false;
  done = false;
  messageId?: number;
  userMessageId?: number;
  interruptions: ReplyInterruption[] = [];
  /** Captured when a new input arrives, not when its acknowledgement comes back. */
  steerParent?: LiveTurn;
  steerPoint?: Pick<ReplyInterruption, "interimCount" | "text" | "fileCount" | "activityIds">;
  /** 停止按钮：交给 runtime.handle 的 signal（排队中的也能停） */
  readonly abort = new AbortController();
  private subs = new Set<Listener>();
  private lastTimelineAt = 0;

  constructor(
    readonly conversationId: string,
    readonly botId: string,
    readonly userText: string,
    /** 收到时会话里最后一条消息的 id：之后存下的消息属于进行中的回合，由 live 代替显示 */
    public afterMessageId: number,
  ) {}

  markUserStored(messageId: number): void {
    if (this.userMessageId === messageId) return;
    this.userMessageId = messageId;
    this.emit("user-stored", { messageId });
  }

  private nextTimelineAt(at = Date.now()): number {
    // Preserve arrival order when several distinct rows start in the same millisecond.
    this.lastTimelineAt = Math.max(at, this.lastTimelineAt + 0.001);
    return this.lastTimelineAt;
  }

  async apply(op: OutboundOp): Promise<void> {
    if (this.done) return;
    if (op.type === "assistant.stream") {
      const key = JSON.stringify([op.update.turnId, op.update.id]);
      const previous = this.assistantMessages.get(key);
      const message = mergeAssistantText(previous, op.update);
      if (message === previous) return;
      const timelineAt = previous?.timelineAt ?? this.nextTimelineAt(message.at);
      this.assistantMessages.set(key, { ...message, timelineAt });
      // Completed commentary is already present in interim. Keep live state
      // proportional to recent final replies rather than a multi-hour goal.
      if (this.assistantMessages.size > 128) this.assistantMessages.delete(this.assistantMessages.keys().next().value!);
      return this.emit("assistant", { ...op.update, timelineAt });
    }
    if (op.type === "text" && op.ack) {
      this.steered = true;
      this.messageId = op.messageId;
      if (op.messageId) this.markUserStored(op.messageId);
      this.steerParent?.acceptInterruption(this);
      this.text = op.text;
      return this.emit("text", { text: op.text, final: true, ack: true, messageId: op.messageId });
    }
    if (op.type === "stream.finish" && op.messageId) this.messageId = op.messageId;
    if (op.type === "stream.update" || op.type === "stream.finish" || op.type === "text") {
      const matching = [...this.assistantMessages.values()].findLast(message => message.phase === "final_answer" && message.text.trim() === op.text.trim());
      const lastInterim = this.interim.at(-1) === op.text ? this.interimMarks.at(-1)?.at : undefined;
      this.textAt = op.text ? matching?.timelineAt ?? lastInterim ?? this.textAt ?? this.nextTimelineAt() : undefined;
      this.text = op.text;
      if (op.type === "stream.finish") this.assistantMessages.clear();
    }
    else if (op.type === "interim") {
      const matching = [...this.assistantMessages.entries()].findLast(([, message]) =>
        message.phase === "commentary" && message.status === "complete" && message.text.trim() === op.text.trim());
      const mark = { at: matching?.[1].timelineAt ?? this.nextTimelineAt() };
      this.interim.push(op.text);
      this.interimMarks.push(mark);
      if (matching) this.assistantMessages.delete(matching[0]);
      return this.emit("interim", { text: op.text, at: mark.at });
    }
    else if (op.type === "activity") {
      const timelineAt = this.steps.get(op.step.id)?.timelineAt ?? this.nextTimelineAt(op.step.at);
      const step = { ...op.step, timelineAt };
      this.steps.set(step.id, step);
      return this.emit("activity", step);
    }
    else if (op.type === "file" || op.type === "presented") {
      // 回合中已经显示过的（presented），结束时的 file 不再显示一遍
      if (this.files.some((f) => f.path === op.path)) return;
      const f = describeFile(op.path, op.name);
      this.files.push(f);
      return this.emit("file", f);
    } else if (op.type === "interactive" && !this.prompts.some((p) => p.requestId && p.requestId === op.requestId)) {
      this.prompts.push({ kind: op.kind, prompt: op.prompt, requestId: op.requestId, code: op.code });
    }
    const ev = opEvent(op);
    if (ev) this.emit(ev[0], ev[0] === "text" ? { ...ev[1] as object, at: this.textAt } : ev[1]);
  }

  acceptInterruption(input: LiveTurn): void {
    if (!input.steerPoint || !input.steered) return;
    const markers = this.interruptions ??= [];
    if (markers.some((m) => m.id === input.id)) return;
    const marker: ReplyInterruption = {
      id: input.id, startedAt: input.startedAt, userText: input.userText,
      ...(input.messageId ? { messageId: input.messageId } : {}), ...input.steerPoint,
      ...(input.userFiles.length ? { userFiles: [...input.userFiles] } : {}),
    };
    markers.push(marker);
    this.emit("interruption", marker);
  }

  snapshot(): LiveSnapshot {
    return {
      id: this.id,
      startedAt: this.startedAt,
      userText: this.userText,
      ...(this.userMessageId === undefined ? {} : { userMessageId: this.userMessageId }),
      userFiles: [...this.userFiles],
      interim: [...this.interim],
      ...(this.interimMarks.length ? { interimMarks: [...this.interimMarks] } : {}),
      ...(this.assistantMessages.size ? { assistantMessages: [...this.assistantMessages.values()] } : {}),
      text: this.text,
      ...(this.textAt === undefined ? {} : { textAt: this.textAt }),
      steps: [...this.steps.values()],
      prompts: [...this.prompts],
      files: [...this.files],
      stopping: this.stopping,
      steered: this.steered,
      ...(this.followup?.promote && !this.steered ? { queued: true } : {}),
      interruptions: [...(this.interruptions ?? [])],
    };
  }

  /** 订阅之后的事件（含最后的 done / error）；返回取消函数 */
  subscribe(fn: Listener): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  emit(event: string, data: unknown): void {
    for (const fn of [...this.subs]) {
      try {
        fn(event, data);
      } catch {
        /* 某个连接写失败不影响其它订阅者 */
      }
    }
  }

  stop(): void {
    if (this.done) return;
    if (!this.stopping) {
      this.stopping = true;
      this.emit("stopping", {});
    }
    this.abort.abort();
  }

  finish(event: "done" | "error", data: unknown): void {
    if (this.done) return;
    this.done = true;
    this.emit(event, data);
    this.subs.clear();
  }
}

/** 会话 → 进行中的网页消息（按收到的顺序；同一会话串行处理，第一条是正在处理的，后面的在排队） */
export class LiveTurns {
  private byConv = new Map<string, LiveTurn[]>();

  constructor(private store?: Store) {}

  /** Also allows a verified in-process upgrade to bind existing live turns without a restart. */
  bindStore(store: Store): void { this.store = store; }

  start(conversationId: string, botId: string, userText: string, afterMessageId: number): LiveTurn {
    const t = new LiveTurn(conversationId, botId, userText, afterMessageId);
    const parent = this.list(conversationId).find((x) => !x.steered && !x.done);
    // File-only input receives its files just after start(). Only an ACK
    // commits this candidate boundary; background wakes never commit one.
    if (parent && !userText.startsWith("/")) {
      t.steerParent = parent;
      t.steerPoint = { interimCount: parent.interim.length, text: parent.text, fileCount: parent.files.length, activityIds: [...parent.steps.keys()] };
    }
    this.byConv.set(conversationId, [...(this.byConv.get(conversationId) ?? []), t]);
    return t;
  }

  list(conversationId: string): LiveTurn[] {
    return this.byConv.get(conversationId) ?? [];
  }

  /** 指定 id 的那条；不给 id 就是正在处理的那条 */
  get(conversationId: string, id?: string | null): LiveTurn | undefined {
    const l = this.list(conversationId);
    return id ? l.find((t) => t.id === id) : l[0];
  }

  /** Persist anchors on the exact completed assistant message before clients reload history. */
  persist(t: LiveTurn): void {
    if (!this.store || !t.interruptions?.length || t.steered) return;
    const messages = this.store.listMessages(t.conversationId, 500);
    let messageId = t.messageId;
    // Compatibility for a turn which was already running when this version was loaded.
    if (!messageId) {
      const interim = t.interim.at(-1) === t.text ? t.interim.slice(0, -1) : t.interim;
      const candidates = messages.filter((m) => m.id > t.afterMessageId && m.role === "assistant" && m.content === t.text &&
        [t.interim, interim].some((a) => JSON.stringify(a) === JSON.stringify(m.interim ?? [])));
      if (candidates.length !== 1) throw new Error("No unique saved reply for live timeline");
      messageId = candidates[0].id;
    }
    const used = new Set<number>();
    const markers = t.interruptions.map((marker) => {
      const user = marker.messageId
        ? messages.find((m) => m.id === marker.messageId && m.role === "user")
        : messages.find((m) => m.role === "user" && m.id > t.afterMessageId && m.createdAt >= marker.startedAt && m.content === marker.userText && !used.has(m.id));
      if (!user) throw new Error("No saved user input for live timeline");
      used.add(user.id);
      return { ...marker, messageId: user.id, userText: user.inputText ?? user.content };
    });
    this.store.setReplyInterruptions(t.conversationId, messageId, markers);
    t.messageId = messageId;
    t.interruptions = markers;
  }

  /** Remove the live registration before notifying clients to reload saved history. */
  end(t: LiveTurn, event: "done" | "error", data: unknown): void {
    try {
      this.persist(t);
      if (t.steered && t.steerParent?.done) this.persist(t.steerParent);
    }
    catch (e) { log.warn("reply timeline save failed", { turn: t.id, message: (e as Error).message }); }
    const rest = this.list(t.conversationId).filter((x) => x !== t);
    // A background wake can register just before the previous reply is saved.
    // Its cutoff must include that now-completed reply, or refreshing hides it.
    let completedId = t.steered ? (t.steerParent?.done ? t.steerParent.messageId : undefined) : t.messageId;
    // The currently running pre-upgrade promise does not yet send messageId.
    if (!completedId && !t.steered && rest[0] && !rest[0].userText && this.store) {
      const interim = t.interim.at(-1) === t.text ? t.interim.slice(0, -1) : t.interim;
      const matches = this.store.listMessages(t.conversationId, 500).filter(m =>
        m.id > t.afterMessageId && m.role === "assistant" && m.content === t.text &&
        [t.interim, interim].some(a => JSON.stringify(a) === JSON.stringify(m.interim ?? [])));
      if (matches.length === 1) completedId = matches[0].id;
    }
    if (completedId && rest[0] && !rest[0].userText) {
      rest[0].afterMessageId = Math.max(rest[0].afterMessageId, completedId);
    }
    if (rest.length) this.byConv.set(t.conversationId, rest);
    else this.byConv.delete(t.conversationId);
    t.finish(event, data);
  }

  /** 停止会话里所有进行中的网页消息（正在处理的和排队的）；返回停了几条 */
  stop(conversationId: string): number {
    const l = this.list(conversationId);
    for (const t of l) t.stop();
    return l.length;
  }

  /** 有网页消息在处理的机器人 */
  bots(): string[] {
    return [...new Set([...this.byConv.values()].flat().map((t) => t.botId))];
  }
}
