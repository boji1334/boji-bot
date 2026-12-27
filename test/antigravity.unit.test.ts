import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, ModelClient } from "../src/llm/client.js";
import {
  UnifiedModelClient,
  bareAntigravityModel,
  formatAntigravityPrompt,
  isAntigravityModel,
  parseAntigravityAccount,
  parseAntigravityModels,
  parseAntigravityStreamLine,
} from "../src/llm/antigravity.js";

describe("Antigravity CLI adapters", () => {
  it("parses the model catalog while ignoring CLI headings and duplicates", () => {
    const models = parseAntigravityModels([
      "Fetching available models...",
      "gemini-4-neon-low\tGemini Neon (Low)",
      "gemini-4-neon-low\tDuplicate",
      "claude-opus-5-5-high Claude Opus 5.5 (High)",
      "not-a-model Some other line",
      "",
    ].join("\n"));

    expect(models).toEqual([
      { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
      { id: "gemini-4-neon-low", label: "Gemini Neon (Low)" },
    ]);
  });

  it("extracts the signed-in Google account", () => {
    expect(parseAntigravityAccount("Signed in as researcher@example.com (Google OAuth).\n")).toBe("researcher@example.com");
    expect(parseAntigravityAccount("not signed in")).toBeUndefined();
  });

  it("parses incremental stream events and terminal failures", () => {
    expect(parseAntigravityStreamLine('{"event":"step_update","step_update":{"text_delta":"hello"}}')).toEqual({ delta: "hello" });
    expect(parseAntigravityStreamLine('{"event":"result","result":{"status":"SUCCESS","response":"hello world"}}')).toEqual({ result: "hello world", done: true });
    expect(parseAntigravityStreamLine('{"event":"result","result":{"status":"FAILED","error":"upstream failed"}}')).toEqual({ error: "upstream failed" });
    expect(parseAntigravityStreamLine("not json")).toEqual({});
  });

  it("formats text and image context into a stable model-specific prompt", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "Follow the project rules." },
      { role: "user", content: [
        { type: "text", text: "Inspect this screenshot." },
        { type: "image_url", image_url: { url: "data:image/png;base64,fixture" } },
      ] },
    ];
    const prompt = formatAntigravityPrompt(messages);
    expect(prompt).toContain("[SYSTEM]");
    expect(prompt).toContain("You are the Antigravity model inside Boji Bot.");
    expect(prompt).toContain("Follow the project rules.");
    expect(prompt).toContain("Inspect this screenshot.");
    expect(prompt).toContain("Image attachment omitted by the text-only Antigravity CLI adapter.");
    expect(prompt).toContain("[ASSISTANT]");

    expect(formatAntigravityPrompt(messages, "antigravity/claude-opus-5-5-high")).toContain("You are the Claude model inside Boji Bot.");
    expect(formatAntigravityPrompt(messages, "antigravity/gemini-4-neon-low")).toContain("You are the Gemini model inside Boji Bot.");
  });

  it("recognizes and unwraps the provider prefix", () => {
    expect(isAntigravityModel("antigravity/gemini-4-neon-low")).toBe(true);
    expect(isAntigravityModel("ANTIGRAVITY/claude-opus-5-5-high")).toBe(true);
    expect(bareAntigravityModel("antigravity/gemini-4-neon-low")).toBe("gemini-4-neon-low");
    expect(bareAntigravityModel("gemini-4-neon-low")).toBe("gemini-4-neon-low");
  });
});

describe("UnifiedModelClient", () => {
  const fake = (models: string[]): ModelClient => ({
    listModels: vi.fn(async () => models),
    streamChat: vi.fn(async (_req, onDelta) => {
      onDelta("reply");
      return "reply";
    }),
  });

  it("merges local Antigravity models with the primary catalog", async () => {
    const primary = fake(["gpt-6.3-sol"]);
    const antigravity = fake(["antigravity/gemini-4-neon-low"]);
    const client = new UnifiedModelClient(primary, antigravity as any);
    expect(await client.listModels()).toEqual(["gpt-6.3-sol", "antigravity/gemini-4-neon-low"]);
  });

  it("keeps Antigravity visible when the primary catalog is offline", async () => {
    const primary: ModelClient = {
      listModels: vi.fn(async () => { throw new Error("gateway offline"); }),
      streamChat: vi.fn(),
    };
    const antigravity = fake(["antigravity/gemini-4-neon-low"]);
    const client = new UnifiedModelClient(primary, antigravity as any);
    expect(await client.listModels()).toEqual(["antigravity/gemini-4-neon-low"]);
  });

  it("routes Antigravity and ordinary models to their own clients", async () => {
    const primary = fake(["gpt-6.3-sol"]);
    const antigravity = fake(["antigravity/gemini-4-neon-low"]);
    const client = new UnifiedModelClient(primary, antigravity as any);
    const deltas: string[] = [];

    await client.streamChat({ model: "antigravity/gemini-4-neon-low", messages: [] }, (delta) => deltas.push(delta));
    await client.streamChat({ model: "gpt-6.3-sol", messages: [] }, (delta) => deltas.push(delta));

    expect(antigravity.streamChat).toHaveBeenCalledOnce();
    expect(primary.streamChat).toHaveBeenCalledOnce();
    expect(deltas).toEqual(["reply", "reply"]);
  });
});
