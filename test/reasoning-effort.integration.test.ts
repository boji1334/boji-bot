/** No shell tools are invoked: real DSH transport coverage on Windows/macOS as well as Linux. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentBridge } from "../src/agent/bridge.js";
import { AgentHost, locateDshRuntime } from "../src/agent/host.js";
import type { ReasoningEffort } from "../src/config.js";
import { findAppRoot } from "../src/magpie/supervisor.js";
import { Store } from "../src/store/db.js";
import { listen } from "./helpers.js";

const runtime = locateDshRuntime(findAppRoot());
describe.skipIf(!runtime)("six effort selections through the real DSH child and bridge", () => {
  let upstream: Awaited<ReturnType<typeof listen>>;
  let bridge: AgentBridge;
  let host: AgentHost;
  let store: Store;
  let dataDir: string;
  let effort: ReasoningEffort = "high";
  let rejectMax = false;
  const calls: Array<{ path: string; body: any }> = [];
  beforeAll(async () => {
    upstream = await listen(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      calls.push({ path: req.url!, body });
      if (rejectMax && body.reasoning_effort === "max") {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "fixture does not support reasoning_effort max", type: "invalid_request_error", param: "reasoning_effort" } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (req.url === "/v1/chat/completions") {
        const chunk = (delta: any, finish_reason: string | null = null) => res.write(`data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
        chunk({ role: "assistant", content: "effort-ok" });
        chunk({}, "stop");
        res.end("data: [DONE]\n\n");
      } else if (req.url === "/v1/responses") {
        const ev = (type: string, obj: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`);
        const id = "resp_" + randomUUID();
        const item = { type: "message", id: "msg_" + randomUUID(), role: "assistant", status: "completed", content: [{ type: "output_text", text: "effort-ok", annotations: [] }] };
        ev("response.created", { response: { id, object: "response", status: "in_progress", model: body.model, output: [] } });
        ev("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", content: [] } });
        ev("response.output_text.delta", { output_index: 0, item_id: item.id, content_index: 0, delta: "effort-ok" });
        ev("response.output_item.done", { output_index: 0, item });
        ev("response.completed", { response: { id, object: "response", status: "completed", model: body.model, output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } });
        res.end();
      } else res.end();
    });
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-effort-dsh-"));
    store = new Store(":memory:");
    store.createBot({ id: "effort-fixture", name: "Fixture" });
    bridge = new AgentBridge({
      upstream: () => ({ baseUrl: upstream.url + "/v1", apiKey: "fixture-upstream-key" }),
      ask: async () => ({ id: "fixture" }), wait: async () => ({}), cancel: async () => {},
      control: { poll: (b, signal) => host.control.poll(b, signal), result: (b) => host.control.result(b) },
    });
    await bridge.start();
    host = new AgentHost({ botId: "effort-fixture", dataDir, store, bridge, runtimeDir: runtime!, effort: () => effort, turnTimeoutMs: 30_000,
      apiInfo: async (model) => ({ endpoints: model === "fixture-responses" ? ["openai-response"] : ["openai"], reasoning: true, ...(model === "fixture-low-only" ? { effortLevels: ["low"] } : {}) }),
    });
  }, 60_000);
  afterAll(async () => {
    await host?.stop();
    await bridge?.stop();
    await upstream?.close();
    store?.close();
    // Validate the exact generated directory before recursively deleting this isolated fixture.
    if (dataDir && path.dirname(path.resolve(dataDir)) === path.resolve(os.tmpdir()) && path.basename(dataDir).startsWith("amb-effort-dsh-")) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("Low/Medium/High/Xhigh/Max pass unchanged on both APIs; disclosed Ultra sends Max and Auto resets", async () => {
    let pid: number | undefined;
    const conversations = new Map(["fixture-chat", "fixture-responses"].map((model) => [model, store.ensureConversation("effort-fixture", "web", model).id]));
    for (const selected of ["low", "medium", "high", "xhigh", "max", "ultra", "auto"] as const) {
      effort = selected;
      for (const model of ["fixture-chat", "fixture-responses"]) {
        const from = calls.length;
        const result = await host.runTurn({ conversationId: conversations.get(model)!, model, text: `Reply effort-ok. Selection: ${selected}` });
        expect(result.text).toBe("effort-ok");
        const mine = calls.slice(from).filter((call) => call.body.model === model);
        expect(mine).toHaveLength(1);
        const call = mine[0];
        const wire = selected === "ultra" ? "max" : selected;
        if (model === "fixture-chat") {
          expect(call.path).toBe("/v1/chat/completions");
          expect(call.body.reasoning_effort).toBe(selected === "auto" ? undefined : wire);
        } else {
          expect(call.path).toBe("/v1/responses");
          expect(call.body.reasoning.effort).toBe(selected === "auto" ? "medium" : wire);
        }
        pid ??= host.pid;
        expect(host.pid).toBe(pid);
      }
    }
  }, 240_000);

  it("rejects a known unsupported level before the gateway can normalize it to a lower one", async () => {
    effort = "max";
    const from = calls.length;
    const conv = store.ensureConversation("effort-fixture", "web", "known-low-only");
    await expect(host.runTurn({ conversationId: conv.id, model: "fixture-low-only", text: "Reply effort-ok" })).rejects.toThrow(/does not offer reasoning effort "max"/);
    expect(calls.length).toBe(from);
  }, 60_000);

  it("an unsupported explicit level surfaces an error instead of retrying at High", async () => {
    effort = "max";
    rejectMax = true;
    const from = calls.length;
    try {
      const conv = store.ensureConversation("effort-fixture", "web", "rejected-max");
      await expect(host.runTurn({ conversationId: conv.id, model: "fixture-chat", text: "Reply effort-ok" })).rejects.toThrow(/reasoning_effort max/);
      const mine = calls.slice(from).filter((call) => call.body.model === "fixture-chat");
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every((call) => call.body.reasoning_effort === "max")).toBe(true);
    } finally { rejectMax = false; }
  }, 60_000);
});
