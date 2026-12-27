/**
 * 模型访问接口。默认实现指向受管 magpie 的 OpenAI 兼容 /v1（流式 SSE）。
 * 运行时只依赖 ModelClient，可替换为任意 OpenAI 兼容端点。
 */
import { readResponseBytes } from "../http-body.js";
import { isGrokBuildModel } from "./grok-build.js";
/** OpenAI 兼容的多模态内容；只有用户刚发来的图片会用到（data URL） */
export type ChatContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ChatContentPart[];
}

/**
 * 能看图的模型。Modelflare 的模型目录不带输入模态，只能按名字判断；不在其中的模型
 * （DeepSeek、GLM 文本版等）收到图片时只拿到它在工作区里的路径。
 */
const IMAGE_INPUT_MODELS = /claude|gpt-4o|gpt-4\.1|gpt-[5-9]|gemini|grok-4|kimi-k3|muse-spark|qvq|-vl\b|-omni\b|glm-[\d.]+v\b/i;
export function acceptsImages(model: string): boolean {
  // agy 1.6.4's stream-json input accepts text blocks only. Antigravity
  // still receives the workspace path in the text context, but it must not
  // be advertised as an inline-vision route until the CLI exposes one.
  if (/^antigravity\//i.test(model.trim()) || isGrokBuildModel(model)) return false;
  return IMAGE_INPUT_MODELS.test(model);
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  signal?: AbortSignal;
  /** 推理强度；没有就不发，用模型默认 */
  reasoningEffort?: string;
  serviceTier?: "priority";
}

export interface ModelClient {
  listModels(): Promise<string[]>;
  /** 流式生成；onDelta 收到增量文本；返回完整文本 */
  streamChat(req: ChatRequest, onDelta: (delta: string) => void): Promise<string>;
}

export interface Endpoint {
  baseUrl: string; // 形如 http://127.0.0.1:1234/v1
  apiKey: string;
}

/** 端点不响应时别一直等：不设的话要等底层默认的 5 分钟，"测试模型"这类等它的操作会一直转圈 */
const LIST_MODELS_TIMEOUT_MS = 30_000;

export class OpenAICompatClient implements ModelClient {
  constructor(
    private endpoint: () => Endpoint,
    private fetchImpl: typeof fetch = fetch,
    private allowModel: (id: string) => boolean = () => true,
    private apiFor: (id: string) => "openai" | "openai-response" | undefined = () => undefined,
  ) {}

  private headers(): Record<string, string> {
    const { apiKey } = this.endpoint();
    return { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
  }

  async listModels(): Promise<string[]> {
    const res = await this.fetchImpl(`${this.endpoint().baseUrl}/models`, { headers: this.headers(), signal: AbortSignal.timeout(LIST_MODELS_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`GET /models -> HTTP ${res.status}`);
    const body = JSON.parse((await readResponseBytes(res, 2 * 1024 * 1024)).toString("utf8")) as { data?: Array<{ id: string }> };
    return (body.data ?? []).map((m) => m.id).filter(this.allowModel).sort();
  }

  async streamChat(req: ChatRequest, onDelta: (delta: string) => void): Promise<string> {
    if (this.apiFor(req.model) === "openai-response") return this.streamResponses(req, onDelta);
    const res = await this.fetchImpl(`${this.endpoint().baseUrl}/chat/completions`, {
      method: "POST",
      headers: { ...this.headers(), Accept: "text/event-stream" },
      body: JSON.stringify({
        model: req.model, messages: req.messages, stream: true,
        ...(req.reasoningEffort ? { reasoning_effort: req.reasoningEffort } : {}),
        ...(req.serviceTier ? { service_tier: req.serviceTier } : {}),
      }),
      signal: req.signal,
    });
    if (!res.ok || !res.body) {
      const detail = await readResponseBytes(res, 64 * 1024).then((b) => b.toString("utf8")).catch(() => "");
      throw new ModelError(`HTTP ${res.status}`, res.status, detail.slice(0, 500));
    }
    let full = "";
    const parser = new SSEParser((data) => {
      if (data === "[DONE]") return;
      let chunk: { choices?: Array<{ delta?: { content?: string | null }; message?: { content?: string } }>; error?: { message?: string } };
      try {
        chunk = JSON.parse(data);
      } catch {
        return;
      }
      if (chunk.error) throw new ModelError(chunk.error.message || "upstream error", 502, "");
      const delta = chunk.choices?.[0]?.delta?.content ?? chunk.choices?.[0]?.message?.content ?? "";
      if (delta) {
        full += delta;
        onDelta(delta);
      }
    });
    const decoder = new TextDecoder();
    for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
      parser.push(decoder.decode(bytes, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
    return full;
  }

  /** Honour the saved service protocol even when the agent is disabled or falls back to plain chat. */
  private async streamResponses(req: ChatRequest, onDelta: (delta: string) => void): Promise<string> {
    const input = req.messages.map((message) => ({
      role: message.role,
      content: typeof message.content === "string" ? message.content : message.content.map((part) =>
        part.type === "image_url" ? { type: "input_image", image_url: part.image_url.url } :
          { type: message.role === "assistant" ? "output_text" : "input_text", text: part.text }),
    }));
    const res = await this.fetchImpl(`${this.endpoint().baseUrl}/responses`, {
      method: "POST", headers: { ...this.headers(), Accept: "text/event-stream" }, signal: req.signal,
      body: JSON.stringify({
        model: req.model, input, stream: true,
        ...(req.reasoningEffort ? { reasoning: { effort: req.reasoningEffort } } : {}),
        ...(req.serviceTier ? { service_tier: req.serviceTier } : {}),
      }),
    });
    if (!res.ok || !res.body) {
      const detail = await readResponseBytes(res, 64 * 1024).then((b) => b.toString("utf8")).catch(() => "");
      throw new ModelError(`HTTP ${res.status}`, res.status, detail.slice(0, 500));
    }
    let full = "";
    const append = (text: unknown) => { if (typeof text === "string" && text) { full += text; onDelta(text); } };
    const result = (response: any) => {
      if (response?.error || ["failed", "incomplete", "cancelled"].includes(response?.status)) {
        throw new ModelError(response.error?.message || "Responses request " + response.status, 502, "");
      }
      // Some compatible services ignore stream:true, or only send the completed event.
      if (!full) for (const item of response?.output ?? []) for (const part of item.content ?? []) {
        if (part.type === "output_text") append(part.text);
        if (part.type === "refusal") append(part.refusal);
      }
    };
    if (/application\/json/i.test(res.headers.get("content-type") || "")) {
      result(JSON.parse((await readResponseBytes(res, 8 * 1024 * 1024)).toString("utf8")));
      return full;
    }
    const parser = new SSEParser((data) => {
      if (data === "[DONE]") return;
      let event: any;
      try { event = JSON.parse(data); } catch { return; }
      if (event.type === "error" || event.type === "response.failed" || event.type === "response.incomplete" || event.error) {
        throw new ModelError(event.error?.message || event.response?.error?.message || event.message || "Responses stream failed", 502, "");
      }
      if (event.type === "response.output_text.delta" || event.type === "response.refusal.delta") append(event.delta);
      if (event.type === "response.completed") result(event.response);
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let done = false;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) { done = true; break; }
        parser.push(decoder.decode(next.value, { stream: true }));
      }
      parser.push(decoder.decode()); parser.end();
      return full;
    } finally {
      if (!done) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
}

export class ModelError extends Error {
  constructor(message: string, readonly status: number, readonly detail: string) {
    super(message);
  }
}

/** 最小 SSE 解析器：按空行切事件，拼接多行 data:。 */
export class SSEParser {
  private buf = "";
  private data: string[] = [];
  constructor(private onData: (data: string) => void) {}

  push(text: string): void {
    this.buf += text;
    let idx: number;
    while ((idx = this.buf.search(/\r?\n/)) >= 0) {
      const line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + (this.buf[idx] === "\r" ? 2 : 1));
      this.line(line);
    }
  }

  end(): void {
    if (this.buf) this.line(this.buf);
    this.buf = "";
    this.line("");
  }

  private line(line: string): void {
    if (line === "") {
      if (this.data.length) {
        const d = this.data.join("\n");
        this.data = [];
        this.onData(d);
      }
      return;
    }
    if (line.startsWith(":")) return;
    if (line.startsWith("data:")) this.data.push(line.slice(5).replace(/^ /, ""));
  }
}
