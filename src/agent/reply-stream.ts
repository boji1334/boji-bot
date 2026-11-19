/** App-server text deltas retain their native item/turn identity all the way to the browser. */
export type AssistantTextUpdate = {
  id: string;
  turnId: string;
  phase: "commentary" | "final_answer";
  at: number;
  updatedAt: number;
  version: number;
  offset: number;
  delta: string;
  status: "streaming" | "complete" | "interrupted";
  /** Authoritative text repairs a dropped prefix; sent once when an item ends. */
  text?: string;
};
export type AssistantTextMessage = Omit<AssistantTextUpdate, "offset" | "delta"> & { text: string };

export function mergeAssistantText(previous: AssistantTextMessage | undefined, update: AssistantTextUpdate): AssistantTextMessage {
  if (previous && update.version <= previous.version) return previous;
  const text = previous?.text ?? "";
  // A missing prefix is never filled with invented content. Reconnection supplies
  // a snapshot; item completion supplies the authoritative text independently.
  if (update.text === undefined && update.offset > text.length) return previous ?? { ...update, text: "", version: 0 };
  const { offset, delta, ...rest } = update;
  return { ...rest, text: update.text ?? text.slice(0, offset) + delta };
}

type PendingText = {
  threadId: string; turnId: string; id: string; phase: AssistantTextUpdate["phase"];
  at: number; text: string; sent: number; version: number; timer?: NodeJS.Timeout;
};
/** Coalescing bounds UI work without truncating model text or replaying history. */
export class CodexTextStream {
  private pending = new Map<string, PendingText>();
  private completed = new Set<string>();
  constructor(private emit: (threadId: string, update: AssistantTextUpdate) => void, private intervalMs = 60) {}
  private key(threadId: string, turnId: string, id: string): string { return JSON.stringify([threadId, turnId, id]); }
  private item(threadId: string, turnId: string, id: string, phase?: string): PendingText | undefined {
    if (!id || !turnId) return;
    const key = this.key(threadId, turnId, id);
    if (this.completed.has(key)) return;
    let item = this.pending.get(key);
    if (!item) {
      item = { threadId, turnId, id, phase: phase === "commentary" ? "commentary" : "final_answer", at: Date.now(), text: "", sent: 0, version: 0 };
      this.pending.set(key, item);
    } else if (phase) item.phase = phase === "commentary" ? "commentary" : "final_answer";
    return item;
  }
  start(threadId: string, turnId: string, id: string, phase?: string): void { this.item(threadId, turnId, id, phase); }
  delta(threadId: string, turnId: string, id: string, delta: string): void {
    const item = this.item(threadId, turnId, id);
    if (!item || !delta) return;
    item.text += delta;
    if (!item.version) this.flush(item, "streaming");
    else if (!item.timer) {
      item.timer = setTimeout(() => this.flush(item, "streaming"), this.intervalMs);
      item.timer.unref();
    }
  }
  complete(threadId: string, turnId: string, id: string, text: string, phase?: string): void {
    const item = this.item(threadId, turnId, id, phase);
    if (!item) return;
    item.text = text;
    this.flush(item, "complete");
    this.retire(item);
  }
  private flush(item: PendingText, status: AssistantTextUpdate["status"]): void {
    clearTimeout(item.timer); item.timer = undefined;
    if (status === "streaming" && item.sent === item.text.length) return;
    // A terminal correction can be shorter than the streamed draft.
    const offset = Math.min(item.sent, item.text.length);
    this.emit(item.threadId, {
      id: item.id, turnId: item.turnId, phase: item.phase, at: item.at, updatedAt: Date.now(),
      version: ++item.version, offset, delta: item.text.slice(offset), status,
      ...(status === "streaming" ? {} : { text: item.text }),
    });
    item.sent = item.text.length;
  }
  private retire(item: PendingText): void {
    const key = this.key(item.threadId, item.turnId, item.id);
    this.pending.delete(key); this.completed.add(key);
    if (this.completed.size > 512) this.completed.delete(this.completed.values().next().value!);
  }
  finishTurn(threadId: string, turnId: string): void {
    for (const item of [...this.pending.values()]) if (item.threadId === threadId && item.turnId === turnId) {
      if (item.text) this.flush(item, "interrupted");
      else clearTimeout(item.timer);
      this.retire(item);
    }
  }
  close(): void {
    for (const item of this.pending.values()) clearTimeout(item.timer);
    this.pending.clear(); this.completed.clear();
  }
}
