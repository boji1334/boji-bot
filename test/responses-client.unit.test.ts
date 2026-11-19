import { describe, expect, it } from "vitest";
import { OpenAICompatClient } from "../src/llm/client.js";
const response = (text: string) => ({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }] });
const sse = (...events: unknown[]) => new Response(events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""), { headers: { "content-type": "text/event-stream" } });
function fixture(send: typeof fetch) {
  return new OpenAICompatClient(() => ({ baseUrl: "http://localhost:9/v1", apiKey: "fixture" }), send, () => true, () => "openai-response");
}
describe("plain chat using the saved Responses protocol", () => {
  it("maps multimodal messages and reasoning once without a chat request", async () => {
    let calls = 0;
    const signal = new AbortController().signal;
    const client = fixture(async (url, init) => {
      calls++; expect(url).toBe("http://localhost:9/v1/responses"); expect(init?.signal).toBe(signal);
      expect(JSON.parse(String(init?.body))).toEqual({ model: "source/model", stream: true, reasoning: { effort: "xhigh" }, input: [
        { role: "system", content: "system" }, { role: "assistant", content: "prior" },
        { role: "user", content: [{ type: "input_text", text: "describe" }, { type: "input_image", image_url: "data:image/png;base64,fixture" }] },
      ] });
      return sse({ type: "response.output_text.delta", delta: "你" }, { type: "response.output_text.delta", delta: "好" }, { type: "response.completed", response: response("你好") });
    });
    const deltas: string[] = [];
    expect(await client.streamChat({ model: "source/model", signal, reasoningEffort: "xhigh", messages: [
      { role: "system", content: "system" }, { role: "assistant", content: "prior" },
      { role: "user", content: [{ type: "text", text: "describe" }, { type: "image_url", image_url: { url: "data:image/png;base64,fixture" } }] },
    ] }, (d) => deltas.push(d))).toBe("你好");
    expect(deltas).toEqual(["你", "好"]); expect(calls).toBe(1);
  });
  it.each(["json", "completed-only"])("accepts %s output without duplicate text", async (kind) => {
    const client = fixture(async (_url, init) => {
      expect(JSON.parse(String(init?.body))).not.toHaveProperty("reasoning");
      return kind === "json" ? Response.json(response("ok")) : sse({ type: "response.completed", response: response("ok") });
    });
    expect(await client.streamChat({ model: "m", messages: [] }, () => {})).toBe("ok");
  });
  it.each(["error", "response.failed", "response.incomplete"])("propagates %s without retrying and cancels the stream", async (type) => {
    let calls = 0; let cancelled = false;
    const client = fixture(async () => {
      calls++;
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("data: " + JSON.stringify({ type, message: "fixture failure" }) + "\n\n")); }, cancel() { cancelled = true; } }));
    });
    await expect(client.streamChat({ model: "m", messages: [] }, () => {})).rejects.toThrow();
    expect(calls).toBe(1); expect(cancelled).toBe(true);
  });
  it("keeps an HTTP error visible and never attempts the other protocol", async () => {
    let calls = 0;
    const client = fixture(async () => { calls++; return Response.json({ error: { message: "fixture denied" } }, { status: 403 }); });
    await expect(client.streamChat({ model: "m", messages: [] }, () => {})).rejects.toMatchObject({ status: 403 }); expect(calls).toBe(1);
  });
});
