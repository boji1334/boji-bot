import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { gatewayModelInfo } from "../src/account/model-info.js";
import { loadConfig, REASONING_EFFORTS } from "../src/config.js";
import { Store, groupPeer } from "../src/store/db.js";
import { UnsupportedReasoningEffort, wireReasoningEffort } from "../src/llm/effort.js";
import { OpenAICompatClient } from "../src/llm/client.js";
import { AgentHost, modelLimits, providerFor, providerProfiles, type ModelRoute } from "../src/agent/host.js";

const route: ModelRoute = { model: "gpt-6.1-sol", provider: "magpie", api: "openai-completions", reasoning: true, limits: modelLimits("gpt-6.1-sol") };

describe("reasoning effort: UI choice is persisted and explicit wire levels are never clamped", () => {
  it("keeps Persistent scoped to one chat, member and provider across restarts", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-persistent-"));
    const file = path.join(dir, "test.db");
    const model = "custom-a/gpt-6.3-astra";
    let store = new Store(file);
    try {
      for (const id of ["a", "b"]) store.createBot({ id, name: id, defaultModel: model });
      const dm = store.ensureConversation("a", "web", "console", "dm").id;
      const member = (bot: string) => store.ensureConversation(bot, "web", groupPeer("g"), "g", "group").id;
      const first = member("a"), second = member("b");
      store.setConversationEffort(first, model, "high");
      store.setConversationPersistent(first, model, true);
      store.close();
      store = new Store(file);
      expect(store.conversationPersistent(first, model)).toBe(true);
      expect(store.conversationPersistent(first, "custom-b/gpt-6.3-astra")).toBe(false);
      expect(store.conversationPersistent(second, model)).toBe(false);
      expect(store.conversationPersistent(dm, model)).toBe(false);
      store.setConversationPersistent(dm, model, true);
      const host = new AgentHost({store, effort: () => "ultra", serviceTier: async () => "priority"} as any);
      vi.spyOn(host, "engine", "get").mockReturnValue("codex");
      const send = vi.spyOn(host.control, "send").mockResolvedValue({});
      for (const conv of [first, dm, second, first]) {
        await (host as any).useRoute("fixture", { ...route, model, effortLevels: ["high", "max"] }, conv);
        store.setConversationPersistent(conv, model, false);
      }
      expect(send.mock.calls.map(([, args]) => args.effort)).toEqual(["persistent", "persistent", "max", "high"]);
      expect(send.mock.calls.every(([, args]) => args.serviceTier === "priority")).toBe(true);
    } finally {
      store.close();
      fs.rmSync(dir, {recursive: true, force: true});
    }
  });
  it.each(REASONING_EFFORTS)("config reload and plain chat payload: %s", async (effort) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-effort-"));
    try {
      fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ llm: { reasoningEffort: effort } }));
      const config = loadConfig({ dataDir: dir, env: {} });
      expect(config.llm.reasoningEffort).toBe(effort);
      const bodies: any[] = [];
      const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
      });
      const client = new OpenAICompatClient(() => ({ baseUrl: "http://127.0.0.1:9/v1", apiKey: "fixture" }), request as typeof fetch);
      await client.streamChat({ model: route.model, messages: [], reasoningEffort: wireReasoningEffort(config.llm.reasoningEffort) }, () => {});
      expect(bodies[0].model).toBe(route.model);
      if (effort === "auto") expect(bodies[0]).not.toHaveProperty("reasoning_effort");
      else expect(bodies[0].reasoning_effort).toBe(effort === "ultra" ? "max" : effort);
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      fs.unlinkSync(path.join(dir, "config.json"));
      fs.rmdirSync(dir);
    }
  });

  it("gateway-advertised effort lists survive model info without inventing support", () => {
    const models = gatewayModelInfo([
      { id: "custom-flat", reasoning: true, reasoning_levels: ["low", "high", "max"] },
      { id: "custom-objects", reasoning: true, supported_reasoning_levels: [{ effort: "low" }, { effort: "xhigh" }] },
      { id: "custom-none", reasoning: true, reasoning_levels: [] },
    ], () => "openai", (id) => id);
    expect(models["custom-flat"].effortLevels).toEqual(["low", "high", "max"]);
    expect(models["custom-objects"].effortLevels).toEqual(["low", "xhigh"]);
    expect(models["custom-none"].effortLevels).toEqual([]);
    expect(() => wireReasoningEffort("medium", { model: "custom-flat", levels: models["custom-flat"].effortLevels })).toThrow(UnsupportedReasoningEffort);
    expect(wireReasoningEffort("ultra", { model: "custom-flat", levels: models["custom-flat"].effortLevels })).toBe("max");
    expect(wireReasoningEffort("auto", { model: "custom-none", levels: [] })).toBeUndefined();
  });

  it("OpenAI provider profiles advertise exact Low through Max wire values; Ultra stays a disclosed client choice", () => {
    for (const api of ["openai-completions", "openai-responses"] as const) {
      const r = { ...route, api, provider: providerFor(api, true) };
      const profiles = providerProfiles([r], "http://127.0.0.1:9", "fixture");
      expect(profiles[r.provider].models[0].reasoningEfforts).toEqual({ low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
    }
  });

  it.each(REASONING_EFFORTS.filter((e) => e !== "auto"))("explicit %s waits for the first-turn control channel and reaches select", async (effort) => {
    const send = vi.fn(async () => ({}));
    const ready = vi.fn(async () => true);
    const host = Object.create(AgentHost.prototype) as any;
    Object.assign(host, {
      o: { effort: () => effort }, initRoute: route,
      childRoutes: new Map([[`${route.provider}|${route.model}`, route]]),
      control: { connected: false, ready, send },
    });
    expect(await host.useRoute("fixture-session", route)).toBe(true);
    expect(ready).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith("select", { sessionId: "fixture-session", provider: route.provider, model: route.model, effort: effort === "ultra" ? "max" : effort }, 10_000);
    host.control.ready = vi.fn(async () => false);
    expect(await host.useRoute("fixture-session", route)).toBe(false);
  });
});
