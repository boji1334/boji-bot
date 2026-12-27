/** Real bundled gateway + local APIs. No external credentials or paid requests. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { resolveMagpieBinary } from "../src/magpie/supervisor.js";
import { FakeFeishu, listen, readJson } from "./helpers.js";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=";
const suite = resolveMagpieBinary() ? describe : describe.skip;
suite("custom model services with the real gateway", () => {
  let app: App; let dataDir: string; let base: string;
  let vendor: Awaited<ReturnType<typeof listen>>;
  let platform: Awaited<ReturnType<typeof listen>>;
  let platformHits = 0; let A: string; let B: string; let botA: string; let botB: string;
  const seen: Array<{ path: string; auth: string; model?: string; skill?: string; body?: any }> = [];
  const start = async () => {
    app = new App(loadConfig({ dataDir, env: { AMB_UI_PORT: "0", AMB_WEIXIN_API_BASE: "http://127.0.0.1:9", AMB_AGENT: "off" } }), { feishuTransport: () => new FakeFeishu(), printQrToTerminal: false });
    await app.start(); base = app.web!.url.endsWith("/") ? app.web!.url.slice(0, -1) : app.web!.url;
  };
  const api = async (url: string, method = "GET", body?: unknown) => {
    const r = await fetch(base + "/amb/api" + url, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); return { status: r.status, text, data: JSON.parse(text) as any };
  };
  const say = async (botId: string, model: string) => app.models.streamChat({ model: app.routeModel(botId, model), messages: [{ role: "user", content: "hi" }], signal: AbortSignal.timeout(10_000) }, () => {});
  const offerFixtureEfforts = async (efforts: string[]) => {
    const gateway = app.magpie as any;
    const seed = await fetch(gateway.webOrigin + "/api/provider/save", {
      method: "POST", headers: { "Content-Type": "application/json", cookie: gateway.cookieName + "=" + gateway.webKey, origin: gateway.webOrigin },
      body: JSON.stringify({ ...gateway.readProviderRaw(A), from: A, modelPrefs: { "gpt-6.1-sol": { efforts } } }),
    });
    expect(seed.status, await seed.text()).toBe(200);
  };
  beforeAll(async () => {
    vendor = await listen(async (req, res) => {
      const url = req.url!; const auth = req.headers.authorization || "";
      const json = (status: number, data: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
      const body = req.method === "POST" ? await readJson(req) : undefined;
      seen.push({ path: url, auth, model: body?.model, skill: req.headers["x-modelflare-skill"] as string | undefined, body });
      if (!/^Bearer fixture-(a|b|rotated|image|selection)$/.test(auth)) return json(401, { error: { message: "invalid fixture key" } });
      if (url === "/models") return res.writeHead(200, { "Content-Type": "text/html" }).end("<title>Login</title>");
      if (url.startsWith("/v1/models?client_version=")) {
        const service_tiers = auth === "Bearer fixture-b" ? [] : [{ id: "priority", name: "Fast" }];
        return json(200, { data: ["gpt-6.1-sol", "gpt-image-2"].map(id => ({ id, service_tiers })) });
      }
      if (url.endsWith("/models")) return json(200, { data: ["gpt-6.1-sol", "gpt-image-2"].map((id) => ({ id })) });
      if (url.endsWith("/images/generations") && body.prompt === "fixture-image-moderation") return json(400, { error: { code: "moderation_blocked", type: "image_generation_user_error", message: "request ID fixture-integration-123", moderation_details: { moderation_stage: "output", categories: ["other"] } } });
      if (url.endsWith("/images/generations")) return body.prompt === "fixture-image-reject" ? json(400, { error: { message: "fixture-image-rejected" } }) : json(200, { data: [{ b64_json: PIXEL }] });
      if (url.endsWith("/chat/completions")) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        return res.end("data: " + JSON.stringify({ choices: [{ delta: { content: auth.slice(7) } }] }) + "\n\ndata: [DONE]\n\n");
      }
      if (url.endsWith("/responses")) return json(200, { id: "response-fixture", object: "response", model: body.model, output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: auth.slice(7) }] }] });
      return json(404, { error: { message: "no fixture route" } });
    });
    platform = await listen((_req, res) => { platformHits++; res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ data: [] })); });
    process.env.AMB_MODELFLARE_ISSUER = platform.url;
    process.env.AMB_MODELFLARE_BASE_URL = platform.url + "/v1";
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "boji-custom-"));
    await start(); platformHits = 0;
  });
  afterAll(async () => {
    await app?.stop(); await vendor?.close(); await platform?.close();
    delete process.env.AMB_MODELFLARE_ISSUER; delete process.env.AMB_MODELFLARE_BASE_URL;
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });
  it("discovers a root URL, saves two isolated services, and exposes no full key", async () => {
    const first = await api("/custom-providers", "POST", { name: "Service A", baseUrl: vendor.url, apiKey: "fixture-a" });
    expect(first.status).toBe(200); expect(first.text).not.toContain("fixture-a");
    A = first.data.providers[0].id;
    expect(first.data.providers[0].baseUrl).toBe(vendor.url + "/v1");
    const second = await api("/custom-providers", "POST", { name: "Service B", baseUrl: vendor.url + "/v1", apiKey: "fixture-b" });
    expect(second.status).toBe(200); B = second.data.providers[1].id; expect(A).not.toBe(B);
    const models = (await api("/models")).data;
    expect(models.models).toEqual(expect.arrayContaining([A + "/gpt-6.1-sol", B + "/gpt-6.1-sol"]));
    expect(models.models).toEqual(expect.arrayContaining([A + "/gpt-image-2", B + "/gpt-image-2"]));
    expect(models.providers).toEqual(expect.arrayContaining([{ id: A, name: "Service A" }, { id: B, name: "Service B" }]));
    expect((await api("/modelflare")).data).toMatchObject({ connected: false, custom: true });
  });
  it("creates bots with separate chat and image model choices", async () => {
    const a = await api("/bots", "POST", { name: "Bot A", defaultModel: A + "/gpt-6.1-sol" });
    const b = await api("/bots", "POST", { name: "Bot B", defaultModel: B + "/gpt-6.1-sol" });
    expect(a.status).toBe(201); expect(b.status).toBe(201); botA = a.data.bot.id; botB = b.data.bot.id;
    for (const [id, service] of [[botA, B], [botB, A]]) expect((await api("/bots/" + id + "/settings", "PUT", { media: { imageModel: service + "/gpt-image-2" } })).status).toBe(200);
    expect(await say(botA, app.store.getBot(botA)!.defaultModel)).toBe("fixture-a");
    expect(await say(botB, app.store.getBot(botB)!.defaultModel)).toBe("fixture-b");
    const response = await app.agent.media!.run(botA, "image", { prompt: "fixture" });
    expect(response).toContain(B + "/gpt-image-2");
    const image = seen.filter((s) => s.path.endsWith("/images/generations")).at(-1)!;
    expect(image.auth).toBe("Bearer fixture-b"); expect(image.model).toBe("gpt-image-2");
    expect(seen.filter((s) => s.body).every((s) => !s.skill)).toBe(true);
    expect(fs.readdirSync(path.join(dataDir, "workspaces", botA, "media"))).toHaveLength(1);
    const catalog = (await api("/media/models")).data;
    expect(catalog.image).toContain(A + "/gpt-image-2"); expect(catalog.image).toContain(B + "/gpt-image-2");
    expect(catalog.video).toEqual([]); expect(platformHits).toBe(0);
  });
  it("preserves each selected effort through the real app and gateway to a custom upstream", async () => {
    try {
      // This isolated gateway has no network model catalog. Declare the local fixture's real
      // capabilities through the gateway's own provider preferences rather than guessing by name.
      await offerFixtureEfforts(["low", "medium", "high", "xhigh", "max"]);
      const info = await app.modelInfo(true);
      expect(info[A + "/gpt-6.1-sol"]?.reasoning).toBe(true);
      expect(info[A + "/gpt-6.1-sol"]?.effortLevels).toEqual(expect.arrayContaining(["low", "medium", "high", "xhigh", "max"]));
      for (const effort of ["low", "medium", "high", "xhigh", "max", "ultra"] as const) {
        expect((await api("/settings", "PUT", { reasoningEffort: effort })).status).toBe(200);
        const before = seen.length;
        const reply = await api("/bots/" + botA + "/chat", "POST", { text: "effort probe " + effort });
        expect(reply.status, reply.text).toBe(200);
        expect(reply.data.reply).toBe("fixture-a");
        const chat = seen.slice(before).find((s) => s.path.endsWith("/chat/completions"))!;
        expect(chat.body.model).toBe("gpt-6.1-sol");
        expect(chat.body.reasoning_effort).toBe(effort === "ultra" ? "max" : effort);

        const response = await fetch(app.magpie!.baseUrl + "/responses", {
          method: "POST", headers: { Authorization: "Bearer " + app.magpie!.gatewayKey, "Content-Type": "application/json" },
          body: JSON.stringify({ model: A + "/gpt-6.1-sol", input: "effort probe", reasoning: { effort: effort === "ultra" ? "max" : effort } }),
        });
        expect(response.status).toBe(200); await response.text();
        const native = seen.slice(before).find((s) => s.path.endsWith("/responses"))!;
        expect(native.body.reasoning.effort).toBe(effort === "ultra" ? "max" : effort);
      }
    } finally { await api("/settings", "PUT", { reasoningEffort: "auto" }); }
  });

  it("plain chat completes with a visible error for a known unsupported level, without a downgraded request", async () => {
    try {
      await offerFixtureEfforts(["low", "medium", "high"]);
      await app.modelInfo(true);
      await api("/settings", "PUT", { reasoningEffort: "max" });
      const before = seen.length;
      const reply = await api("/bots/" + botA + "/chat", "POST", { text: "unsupported effort probe" });
      expect(reply.status).toBe(200);
      expect(reply.data.reply).toContain('does not offer reasoning effort "max"');
      expect(seen.length).toBe(before);
    } finally {
      await api("/settings", "PUT", { reasoningEffort: "auto" });
      await offerFixtureEfforts(["low", "medium", "high", "xhigh", "max"]);
      await app.modelInfo(true);
    }
  });

  it("uses a relay's Fast capability only for the selected conversation and model", async () => {
    const model = A + "/gpt-6.1-sol";
    const standard = B + "/gpt-6.1-sol";
    const image = A + "/gpt-image-2";
    const route = "/bots/" + botA + "/chat";
    const modelPath = route + "/model";
    const groupId = (await api("/groups", "POST", { name: "Fast test", members: [botA, botB] })).data.group.id;
    const groupPath = "/groups/" + groupId;
    const preference = (fast: boolean, expectedModel = model) => ({ fast, expectedModel });
    const requestTier = async () => {
      const before = seen.length;
      const reply = await api(route, "POST", { text: "fast fixture" });
      expect(reply.status).toBe(200);
      return seen.slice(before).find(s => s.path.endsWith("/chat/completions"))?.body.service_tier;
    };
    try {
      const info = (await api("/models/info?refresh=1")).data.models;
      expect(info[model].fastServiceTier).toBe("priority");
      expect(info[standard]?.fastServiceTier).toBeUndefined();
      expect(info[image]?.fastServiceTier).toBeUndefined();

      expect((await api(modelPath, "PUT", preference(true))).data).toMatchObject({ model: "", fastModels: [model] });
      expect((await api(route)).data.fastModels).toEqual([model]);
      expect(await requestTier()).toBe("priority");

      expect((await api(modelPath, "PUT", { model: standard })).status).toBe(200);
      expect((await api(modelPath, "PUT", preference(true))).status).toBe(409);
      expect((await api(modelPath, "PUT", preference(true, standard))).status).toBe(400);
      expect(await requestTier()).toBeUndefined();
      await api(modelPath, "PUT", { model: image });
      expect((await api(modelPath, "PUT", preference(true, image))).status).toBe(400);
      await api(modelPath, "PUT", { model: "" });
      expect(await requestTier()).toBe("priority");

      await api(groupPath + "/model", "PUT", { botId: botB, model });
      const group = await api(groupPath + "/model", "PUT", { botId: botA, ...preference(true) });
      expect(group.status, group.text).toBe(200);
      const members = (await api(groupPath)).data.memberModels;
      expect(members.find((row: any) => row.botId === botA)).toMatchObject({ model: "", fastModels: [model] });
      expect(members.find((row: any) => row.botId === botB).fastModels).toBeUndefined();
      expect((await api(modelPath, "PUT", preference(false))).status).toBe(200);
      expect(await requestTier()).toBeUndefined();
      expect((await api(groupPath)).data.memberModels.find((row: any) => row.botId === botA).fastModels).toEqual([model]);
    } finally {
      await api(modelPath, "PUT", { model: "" });
      await api(modelPath, "PUT", preference(false));
      await api(groupPath, "DELETE");
    }
  });

  it("dispatches a selected image model directly with its own service key, persists files, and switches back to chat", async () => {
    const route = "/bots/" + botA + "/chat";
    try {
      await api("/settings", "PUT", { reasoningEffort: "ultra" });
      for (const [source, auth] of [[A, "Bearer fixture-a"], [B, "Bearer fixture-b"]]) {
        const model = source + "/gpt-image-2";
        expect((await api(route + "/model", "PUT", { model })).status).toBe(200);
        const before = seen.length;
        const reply = await api(route, "POST", { text: "fixture-direct-image" });
        expect(reply.status, reply.text).toBe(200);
        expect(reply.data.reply).toContain(model); expect(reply.data.files).toHaveLength(1);
        const calls = seen.slice(before).filter((r) => r.body);
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ path: "/v1/images/generations", auth, model: "gpt-image-2", body: { model: "gpt-image-2", prompt: "fixture-direct-image" } });
        expect(calls[0].body.reasoning_effort).toBeUndefined(); expect(calls[0].skill).toBeUndefined();
        const history = (await api(route)).data;
        expect(history.model).toBe(model);
        const last = history.messages.at(-1);
        expect(last.files).toHaveLength(1); expect(last.files[0].image).toBe(true);
        expect(fs.readFileSync(last.files[0].path).toString("base64")).toBe(PIXEL);
      }
      const before = seen.length;
      const rejected = await api(route, "POST", { text: "fixture-image-reject" });
      expect(rejected.data.reply).toContain("fixture-image-rejected");
      expect(seen.slice(before).filter((r) => r.body)).toHaveLength(1);
      const beforeModeration = seen.length;
      const moderated = await api(route, "POST", { text: "fixture-image-moderation" });
      expect(moderated.data.reply).toContain("生成结果未通过上游服务的内容审核");
      expect(moderated.data.reply).toContain("请求 ID：fixture-integration-123");
      expect(moderated.data.files ?? []).toHaveLength(0);
      expect(seen.slice(beforeModeration).filter((r) => r.body)).toHaveLength(1);
      expect((await api(route)).data.model).toBe(B + "/gpt-image-2");
      const stream = await fetch(base + "/amb/api" + route + "/stream", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "fixture-stream-image" }) });
      const output = await stream.text(); expect(output).toContain("event: file"); expect(output).toContain("event: done");
      expect((await api("/models/info")).data.models[B + "/gpt-image-2"]).toMatchObject({ endpoints: ["images"], effort: false, reasoning: false });
    } finally {
      await api("/settings", "PUT", { reasoningEffort: "auto" });
      await api(route + "/model", "PUT", { model: A + "/gpt-6.1-sol" });
    }
    const before = seen.length;
    const chat = await api(route, "POST", { text: "back-to-chat" });
    expect(chat.data.reply).toBe("fixture-a");
    expect(seen.slice(before).filter((r) => r.body).at(-1)?.path).toBe("/v1/chat/completions");
    expect(platformHits).toBe(0);
  });

  it("keeps key updates, URL validation, and Responses metadata consistent", async () => {
    const updated = await api("/custom-providers/" + A, "PUT", { apiKey: "fixture-rotated", api: "openai-response" });
    expect(updated.status, updated.text).toBe(200);
    const before = seen.length;
    expect(await say(botA, A + "/gpt-6.1-sol")).toBe("fixture-rotated");
    expect(seen.slice(before).filter((s) => s.body).map((s) => s.path)).toEqual(["/v1/responses"]);
    const info = (await api("/models/info?refresh=1")).data.models[A + "/gpt-6.1-sol"];
    expect(info.endpoints).toContain("openai-response"); expect(info.rates).toBeUndefined(); expect(info.price).toBeUndefined();
    const r = await fetch(app.magpie!.baseUrl + "/responses", { method: "POST", headers: { Authorization: "Bearer " + app.magpie!.gatewayKey, "Content-Type": "application/json" }, body: JSON.stringify({ model: A + "/gpt-6.1-sol", input: "hi" }) });
    expect(r.status).toBe(200); expect(await r.text()).toContain("fixture-rotated");
    expect((await api("/custom-providers/" + A, "PUT", { baseUrl: vendor.url + "/v4" })).status).toBe(400);
    expect((await api("/custom-providers/" + A, "PUT", { apiKey: "fixture-invalid" })).status).toBe(400);
    expect(app.magpie!.providerKey(A)).toBe("fixture-rotated");
  });
  it("restores saved services and each bot's choices after an app restart", async () => {
    await app.stop(); await start();
    expect(app.customProviders.list()).toHaveLength(2);
    expect(app.store.getBot(botA)!.settings.media.imageModel).toBe(B + "/gpt-image-2");
    expect(await say(botA, app.store.getBot(botA)!.defaultModel)).toBe("fixture-rotated");
    expect(await say(botB, app.store.getBot(botB)!.defaultModel)).toBe("fixture-b");
  });
  it("does not replace deleted sources with another service having the same models", async () => {
    expect((await api("/custom-providers/" + B, "DELETE")).status).toBe(200);
    const before = seen.filter((s) => s.body).length;
    await expect(say(botB, B + "/gpt-6.1-sol")).rejects.toThrow();
    await expect(app.agent.media!.run(botA, "image", { prompt: "fixture" })).rejects.toThrow("重新选择");
    expect(seen.filter((s) => s.body)).toHaveLength(before);
    expect((await api("/models")).data.models).not.toContain(B + "/gpt-6.1-sol");
    expect(platformHits).toBe(0);
  });
  it("lists an image-only service in the unified composer inventory", async () => {
    const r = await api("/custom-providers", "POST", { name: "Images only", baseUrl: vendor.url + "/v1", apiKey: "fixture-image", imageModels: ["gpt-6.1-sol", "gpt-image-2"] });
    expect(r.status).toBe(200);
    const p = r.data.providers.at(-1); expect(p.models).toEqual([]);
    expect((await api("/models")).data.models).toContain(p.id + "/gpt-image-2");
    expect((await api("/media/models")).data.image).toContain(p.id + "/gpt-image-2");
  });
  it("applies explicit single and multiple selections to the gateway and restores them after restart", async () => {
    const created = await api("/custom-providers", "POST", { name: "Selection", baseUrl: vendor.url + "/v1", apiKey: "fixture-selection", selectedModels: ["gpt-6.1-sol"] });
    expect(created.status, created.text).toBe(200);
    const p = created.data.providers.at(-1); const id = p.id;
    expect(p.models).toEqual(["gpt-6.1-sol"]); expect(p.imageModels).toEqual([]);
    expect(p.catalogModels).toEqual(["gpt-6.1-sol", "gpt-image-2"]);
    expect((await api("/models")).data.models).toContain(id + "/gpt-6.1-sol");
    expect((await api("/media/models")).data.image.some((m: string) => m.startsWith(id + "/"))).toBe(false);
    expect((await api("/custom-providers/" + id, "PUT", { selectedModels: ["gpt-6.1-sol", "gpt-image-2"], imageModels: ["gpt-image-2"] })).status).toBe(200);
    expect((await api("/media/models")).data.image).toContain(id + "/gpt-image-2");
    expect((await api("/custom-providers/" + id, "PUT", { selectedModels: ["gpt-image-2"], imageModels: ["gpt-image-2"] })).status).toBe(200);
    expect((await api("/models")).data.models.filter((m: string) => m.startsWith(id + "/"))).toEqual([id + "/gpt-image-2"]);
    await app.stop(); await start();
    const restored = (await api("/custom-providers")).data.providers.find((item: any) => item.id === id);
    expect(restored.models).toEqual([]); expect(restored.imageModels).toEqual(["gpt-image-2"]);
    expect(restored.catalogModels).toEqual(p.catalogModels);
    expect((await api("/media/models")).data.image).toContain(id + "/gpt-image-2");
    const chatRoute = "/bots/" + botA + "/chat";
    expect((await api(chatRoute + "/model", "PUT", { model: id + "/gpt-image-2" })).status).toBe(200);
    await app.stop(); await start();
    expect((await api(chatRoute)).data.model).toBe(id + "/gpt-image-2");
    const before = seen.length;
    expect((await api(chatRoute, "POST", { text: "image-only after restart" })).data.files).toHaveLength(1);
    expect(seen.slice(before).filter((r) => r.body)).toMatchObject([{ path: "/v1/images/generations", auth: "Bearer fixture-selection", model: "gpt-image-2" }]);
  });

});

