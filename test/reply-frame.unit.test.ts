import { describe, expect, it } from "vitest";
// @ts-expect-error Native browser module.
import { createReplyFrameQueue } from "../ui/lib/reply-frame.js";
// @ts-expect-error Native browser module.
import { mergeAssistantText } from "../ui/lib/assistant-stream.js";

function frameFixture(commit: (batch: any[]) => void) {
  const controller = new AbortController();
  const callbacks = new Map<number, () => void>();
  let id = 0, hidden = false;
  const queue = createReplyFrameQueue(commit, controller.signal, {
    request(callback: () => void) { callbacks.set(++id, callback); return id; },
    cancel(frame: number) { callbacks.delete(frame); },
    hidden: () => hidden,
  });
  return {
    controller, queue, callbacks,
    tick() { for (const [id, callback] of [...callbacks]) { callbacks.delete(id); callback(); } },
    hide() { hidden = true; },
  };
}

describe("stream render scheduling", () => {
  it("shows the first packet immediately, then preserves every native UTF-16 delta in one frame", () => {
    let assistant: { text: string } | undefined, commits = 0;
    const { queue, tick, callbacks } = frameFixture(batch => {
      commits++;
      assistant = batch.reduce(mergeAssistantText, assistant);
    });
    const parts = ["先", " reading ", "👩", "\u200d", "🔬", ...Array.from({ length: 300 }, (_, i) => `${i} `)];
    let offset = 0;
    for (const [i, delta] of parts.entries()) {
      queue.push({ version: i + 1, offset, delta }, "native-item");
      if (i === 0) expect(assistant?.text).toBe("先");
      offset += delta.length;
    }
    expect(commits).toBe(1);
    expect(callbacks.size).toBe(1);
    tick();
    expect(commits).toBe(2);
    expect(assistant?.text).toBe(parts.join(""));
    queue.push({ version: parts.length + 1, text: "authoritative final" });
    expect(assistant?.text).toBe("authoritative final");
    queue.close();
  });

  it("uses order barriers for new speakers, tool updates and reconnect snapshots", () => {
    const batches: string[][] = [];
    const { queue, callbacks, tick } = frameFixture(batch => batches.push(batch));
    queue.push("a first", "a");
    queue.push("a more", "a");
    queue.push("b first", "b");
    queue.push("b more", "b");
    queue.push("tool");
    queue.push("a more 2", "a");
    queue.push("snapshot");
    expect(batches).toEqual([["a first"], ["a more", "b first"], ["b more", "tool"], ["a more 2", "snapshot"]]);
    expect(callbacks.size).toBe(0);
    tick();
    expect(batches).toHaveLength(4);
    queue.close();
  });

  it("flushes while hidden and discards frames when leaving the conversation", () => {
    const results: string[] = [];
    const { queue, controller, callbacks, tick, hide } = frameFixture(batch => results.push(...batch));
    queue.push("first", "a");
    queue.push("before hiding", "a");
    hide();
    queue.push("hidden", "a");
    queue.push("another first", "b");
    expect(results).toEqual(["first", "before hiding", "hidden", "another first"]);
    // Schedule on an active view and abort before its first queued frame.
    const visible = frameFixture(batch => results.push(...batch));
    visible.queue.push("new view", "a");
    visible.queue.push("stale", "a");
    expect(visible.callbacks.size).toBe(1);
    visible.controller.abort();
    visible.tick();
    visible.queue.push("late");
    controller.abort();
    tick();
    expect(results.at(-1)).toBe("new view");
    expect(callbacks.size + visible.callbacks.size).toBe(0);
  });
});
