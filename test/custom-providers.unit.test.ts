import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { CustomProviders, customModel, normalizeCustomUrl, type CustomGateway, type CustomProvider } from "../src/custom-providers.js";
import { listen } from "./helpers.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
function fixture() {
  const kv = new Map<string, string>();
  const keys = new Map<string, string>();
  const saved: CustomProvider[] = [];
  const gateway: CustomGateway = {
    providerKey: (id) => keys.get(id) || "",
    connectCustom: async (p, key) => { saved.push(p); keys.set(p.id, key); },
    removeCustom: async (id) => { keys.delete(id); },
  };
  const store = { getKV: (k: string) => kv.get(k), setKV: (k: string, v: string) => { kv.set(k, v); } };
  return { kv, keys, saved, gateway, store, registry: new CustomProviders(store, gateway) };
}
async function vendor(models: Array<string | Record<string, unknown>> = ["chat-model", "gpt-image-1", "text-embedding-3-small"]) {
  const calls: Array<{ path: string; key?: string }> = [];
  const server = await listen((req, res) => {
    calls.push({ path: req.url!, key: req.headers.authorization });
    res.writeHead(req.headers.authorization === "Bearer bad-key" ? 401 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: models.map((id) => typeof id === "string" ? { id } : id) }));
  });
  cleanup.push(server.close);
  return { ...server, calls };
}

describe("saved custom model services", () => {
  it("keeps a slow or temporarily unreachable relay's verified Fast capability scoped to its connection", async () => {
    let advertiseFast = true;
    let catalogUnavailable = false;
    const service = await listen(async (req, res) => {
      if (!req.url?.includes("client_version=")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ data: [{ id: "chat-model" }] }));
      }
      const fastKey = req.headers.authorization === "Bearer fast-key";
      if (catalogUnavailable && req.headers.authorization !== "Bearer standard-key") return res.writeHead(503).end();
      if (fastKey && advertiseFast) await delay(3_000);
      const service_tiers = fastKey && advertiseFast ? [{ id: "priority" }] : [];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ slug: "chat-model", service_tiers }] }));
    });
    cleanup.push(service.close);
    const f = fixture();
    const [provider] = await f.registry.save({ baseUrl: service.url, apiKey: "fast-key" });
    await f.registry.save({ baseUrl: service.url, apiKey: "standard-key" });
    const fast = [provider.id + "/chat-model"];

    expect(await f.registry.fastModels()).toEqual({ models: fast, incomplete: false });
    catalogUnavailable = true;
    expect(await f.registry.fastModels()).toEqual({ models: fast, incomplete: true });
    f.keys.set(provider.id, "rotated-key");
    expect(await f.registry.fastModels()).toEqual({ models: [], incomplete: true });

    f.keys.set(provider.id, "fast-key");
    catalogUnavailable = false;
    advertiseFast = false;
    expect(await f.registry.fastModels()).toEqual({ models: [], incomplete: false });
    catalogUnavailable = true;
    expect(await f.registry.fastModels()).toEqual({ models: [], incomplete: true });
  });

  it("rejects duplicate URL/key connections without changing either existing service", async () => {
    const service = await vendor(); const f = fixture();
    const [first] = await f.registry.save({ name: "First", baseUrl: service.url, apiKey: "fixture-dupe" });
    await expect(f.registry.save({ name: "Duplicate", baseUrl: service.url + "/", apiKey: "fixture-dupe" })).rejects.toThrow("已保存");
    expect(f.saved).toHaveLength(1); expect(f.registry.list()).toHaveLength(1);
    const rows = await f.registry.save({ name: "Different key", baseUrl: service.url, apiKey: "fixture-other" });
    const before = f.kv.get("custom.providers.v1");
    await expect(f.registry.save({ id: rows[1].id, apiKey: "fixture-dupe" })).rejects.toThrow("已保存");
    expect(f.kv.get("custom.providers.v1")).toBe(before);
    expect((await f.registry.save({ id: first.id, name: "Renamed" }))[0].name).toBe("Renamed");
  });
  it("bounds the discovered catalog before buffering it completely", async () => {
    const f = fixture(); let cancelled = false; let pulls = 0;
    const request = (async () => new Response(new ReadableStream({ pull(c) { pulls++; c.enqueue(new Uint8Array(1024 * 1024)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 }))) as typeof fetch;
    const registry = new CustomProviders(f.store, f.gateway, request);
    await expect(registry.discover({ baseUrl: "http://localhost:9/v1", apiKey: "fixture" })).rejects.toThrow("响应过大");
    expect(pulls).toBe(3); expect(cancelled).toBe(true); expect(f.saved).toEqual([]);
  });
  it("uses one enabled inventory and infers image aliases from output capabilities, not vision input", async () => {
    const service = await vendor([
      { id: "vision-chat", input_modalities: ["text", "image"], output_modalities: ["text"] },
      { id: "canvas-alias", output_modalities: ["image"] },
      { id: "render-alias", supported_endpoint_types: ["images"] },
      "gpt-image-2", "not-selected",
    ]);
    const f = fixture();
    const discovered = await f.registry.discover({ baseUrl: service.url, apiKey: "fixture-unified" });
    expect(discovered.imageModels).toEqual(["canvas-alias", "render-alias", "gpt-image-2"]);
    const [p] = await f.registry.save({ baseUrl: service.url, apiKey: "fixture-unified", selectedModels: ["vision-chat", "canvas-alias", "gpt-image-2"] });
    expect(p.models).toEqual(["vision-chat"]);
    expect(p.imageModels).toEqual(["canvas-alias", "gpt-image-2"]);
    expect(p.catalogImageModels).toEqual(discovered.imageModels);
    expect(f.registry.enabledModels()).toEqual(["vision-chat", "canvas-alias", "gpt-image-2"].map((id) => p.id + "/" + id));
    expect(f.registry.modelKind(p.id + "/canvas-alias")).toBe("image");
    expect(f.registry.modelKind(p.id + "/vision-chat")).toBe("chat");
    expect(f.registry.modelKind(p.id + "/not-selected")).toBe("unavailable");
    await f.registry.save({ id: p.id, selectedModels: ["vision-chat"] });
    const [again] = await f.registry.save({ id: p.id, selectedModels: ["render-alias"] });
    expect(again.models).toEqual([]); expect(again.imageModels).toEqual(["render-alias"]);
    const restored = new CustomProviders(f.store, f.gateway);
    expect(restored.enabledModels()).toEqual([p.id + "/render-alias"]);
    f.keys.delete(p.id);
    expect(restored.enabledModels()).toEqual([]);
    expect(restored.modelKind(p.id + "/render-alias")).toBe("unavailable");
  });
  it("resolves a bare service URL to /v1 while keeping root-native APIs intact", async () => {
    const calls: string[] = [];
    const server = await listen((req, res) => {
      calls.push(req.url!);
      if (req.url === "/models") return res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Login</title>");
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "chat-model" }] }));
    }); cleanup.push(server.close);
    const f = fixture();
    const [p] = await f.registry.save({ baseUrl: server.url, apiKey: "root-fixture-key" });
    expect(p.baseUrl).toBe(server.url + "/v1");
    expect(calls).toEqual(["/models", "/v1/models"]);
    const root = await vendor();
    const [native] = await fixture().registry.save({ baseUrl: root.url, apiKey: "root-native-key" });
    expect(native.baseUrl).toBe(root.url); expect(root.calls).toHaveLength(1);
  });
  it("does not mask authentication errors on root URLs with an API path probe", async () => {
    const calls: string[] = [];
    const server = await listen((req, res) => { calls.push(req.url!); res.writeHead(401).end(); }); cleanup.push(server.close);
    await expect(fixture().registry.discover({ baseUrl: server.url, apiKey: "wrong-fixture-key" })).rejects.toThrow("401");
    expect(calls).toEqual(["/models"]);
  });

  it("preserves arbitrary URL paths, separates image models, and keeps keys out of metadata", async () => {
    const service = await vendor();
    const f = fixture();
    const [provider] = await f.registry.save({ name: "自己的模型", baseUrl: service.url + "/gateway/v4/", apiKey: "private-key-alpha" });
    expect(provider.baseUrl).toBe(service.url + "/gateway/v4");
    expect(service.calls).toEqual([{ path: "/gateway/v4/models", key: "Bearer private-key-alpha" }]);
    expect(provider.models).toEqual(["chat-model", "text-embedding-3-small"]);
    expect(provider.catalogModels).toEqual(["chat-model", "gpt-image-1", "text-embedding-3-small"]);
    expect(provider.imageModels).toEqual(["gpt-image-1"]);
    expect(provider.keyTail).toBe("lpha");
    expect(customModel(provider.id + "/openai/chat-model")).toBe(true);
    expect(JSON.stringify([...f.kv.values()])).not.toContain("private-key-alpha");
    expect(JSON.stringify(provider)).not.toContain("private-key-alpha");
    expect(new CustomProviders(f.store, f.gateway).list()).toEqual(f.registry.list());
  });
  it("keeps every discovered model type and dated snapshot in the complete catalog", async () => {
    const models = ["chat-model", "chat-model-2026-11-05", "gpt-image-2", "text-embedding-3-small", "whisper-1", "sora-2", "unfamiliar-model"];
    const service = await vendor(models); const f = fixture();
    expect((await f.registry.discover({ baseUrl: service.url, apiKey: "catalog-key" })).models).toEqual(models);
    const [p] = await f.registry.save({ baseUrl: service.url, apiKey: "catalog-key" });
    expect(p.catalogModels).toEqual(models);
    expect(p.models).toEqual(models.filter((model) => model !== "gpt-image-2"));
    expect(p.imageModels).toEqual(["gpt-image-2"]);
    p.catalogModels!.push("view-only-mutation");
    expect(f.registry.list()[0].catalogModels).toEqual(models);
  });
  it("saves single and multiple selections without losing the unselected catalog or the saved key", async () => {
    const service = await vendor(); const f = fixture();
    const [p] = await f.registry.save({ baseUrl: service.url, apiKey: "selection-key", selectedModels: ["chat-model"] });
    expect(p.models).toEqual(["chat-model"]); expect(p.imageModels).toEqual([]);
    expect(p.catalogModels).toEqual(["chat-model", "gpt-image-1", "text-embedding-3-small"]);
    expect(f.saved.at(-1)!.models).toEqual(["chat-model"]);
    const [renamed] = await f.registry.save({ id: p.id, name: "Rename only" });
    expect(renamed.models).toEqual(["chat-model"]); expect(renamed.imageModels).toEqual([]);
    const [multiple] = await f.registry.save({ id: p.id, selectedModels: ["chat-model", "gpt-image-1"], imageModels: ["gpt-image-1"] });
    expect(multiple.models).toEqual(["chat-model"]); expect(multiple.imageModels).toEqual(["gpt-image-1"]);
    expect(multiple.catalogModels).toEqual(p.catalogModels);
    const [imageOnly] = await f.registry.save({ id: p.id, selectedModels: ["gpt-image-1"], imageModels: ["gpt-image-1"] });
    expect(imageOnly.models).toEqual([]); expect(imageOnly.imageModels).toEqual(["gpt-image-1"]);
    expect(f.keys.get(p.id)).toBe("selection-key");
    expect(new CustomProviders(f.store, f.gateway).list()).toEqual(f.registry.list());
  });
  it("lets the user assign an unfamiliar discovered model to image generation", async () => {
    const service = await vendor(["unfamiliar-model", "chat-model"]); const f = fixture();
    const [p] = await f.registry.save({ baseUrl: service.url, apiKey: "alias-key", selectedModels: ["unfamiliar-model"], imageModels: ["unfamiliar-model"] });
    expect(p.models).toEqual([]); expect(p.imageModels).toEqual(["unfamiliar-model"]);
    expect(f.registry.mediaConnections()[0].imageModels).toEqual(["unfamiliar-model"]);
    expect(p.catalogModels).toEqual(["unfamiliar-model", "chat-model"]);
  });
  it("rejects empty, malformed, and unavailable selections while retaining the previous configuration", async () => {
    const service = await vendor(); const f = fixture();
    const [p] = await f.registry.save({ baseUrl: service.url, apiKey: "retained-key", selectedModels: ["chat-model"] });
    for (const [selectedModels, message] of [[[], "至少选择"], [["missing-model"], "重新读取"], ["chat-model", "有效的模型列表"]] as const) {
      await expect(f.registry.save({ id: p.id, selectedModels: selectedModels as unknown as string[] })).rejects.toThrow(message);
    }
    expect(f.registry.list()).toEqual([p]); expect(f.saved).toHaveLength(1); expect(f.keys.get(p.id)).toBe("retained-key");
  });
  it("keeps two connections with identical model IDs independent and serializes concurrent saves", async () => {
    const a = await vendor(); const b = await vendor(); const f = fixture();
    await Promise.all([
      f.registry.save({ name: "A", baseUrl: a.url + "/v1", apiKey: "service-key-a" }),
      f.registry.save({ name: "B", baseUrl: b.url + "/v1", apiKey: "service-key-b" }),
    ]);
    const all = f.registry.list();
    expect(all).toHaveLength(2); expect(all[0].id).not.toBe(all[1].id);
    expect(f.registry.mediaConnections().map((p) => p.key)).toEqual(["service-key-a", "service-key-b"]);
    const updated = await f.registry.save({ id: all[0].id, name: "改名", apiKey: "rotated-key-a" });
    expect(updated[0].id).toBe(all[0].id);
    expect(f.registry.mediaConnections().map((p) => p.key)).toEqual(["rotated-key-a", "service-key-b"]);
  });
  it("requires a fresh key for a URL change and preserves a working connection after validation errors", async () => {
    const a = await vendor(); const b = await vendor(); const f = fixture();
    const [p] = await f.registry.save({ baseUrl: a.url + "/v1", apiKey: "old-valid-key" });
    await expect(f.registry.save({ id: p.id, baseUrl: b.url + "/v1" })).rejects.toThrow("重新填写");
    expect(b.calls).toHaveLength(0);
    await expect(f.registry.save({ id: p.id, apiKey: "bad-key" })).rejects.toThrow("401");
    expect(f.registry.mediaConnections()[0].key).toBe("old-valid-key");
    expect(f.registry.list()[0].baseUrl).toBe(a.url + "/v1");
  });
  it("supports explicit model IDs when /models is absent, but never hides an authentication failure", async () => {
    const f = fixture();
    let status = 404;
    const server = await listen((_req, res) => res.writeHead(status).end()); cleanup.push(server.close);
    const [p] = await f.registry.save({ baseUrl: server.url + "/v1", apiKey: "manual-valid-key", manualModels: ["my-chat"], imageModels: ["my-image-alias"] });
    expect(p.models).toEqual(["my-chat"]); expect(p.imageModels).toEqual(["my-image-alias"]);
    status = 401;
    await expect(f.registry.save({ id: p.id, manualModels: ["my-chat"] })).rejects.toThrow("401");
    expect(f.registry.list()).toHaveLength(1);
  });
  it("rejects credential-bearing and non-HTTP URLs without rewriting API version paths", () => {
    expect(normalizeCustomUrl(" https://example.test/api/v4/ ")).toBe("https://example.test/api/v4");
    for (const bad of ["file:///tmp/x", "https://user:pass@example.test/v1", "https://example.test/v1?key=secret", "https://example.test/v1#x"]) expect(() => normalizeCustomUrl(bad)).toThrow();
  });
  it("does not follow authenticated redirects and leaves failed writes unregistered", async () => {
    const f = fixture(); const service = await vendor();
    f.gateway.connectCustom = async () => { throw new Error("save failed"); };
    await expect(f.registry.save({ baseUrl: service.url, apiKey: "new-key-value" })).rejects.toThrow("save failed");
    expect(f.registry.list()).toEqual([]);
    const redirected = await listen((_req, res) => res.writeHead(302, { location: service.url + "/models" }).end()); cleanup.push(redirected.close);
    const before = service.calls.length;
    await expect(f.registry.discover({ baseUrl: redirected.url, apiKey: "redirect-key" })).rejects.toThrow();
    expect(service.calls).toHaveLength(before);
  });
});
