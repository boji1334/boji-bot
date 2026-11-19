import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MediaService } from "../src/agent/media.js";
import { normalizeSettings } from "../src/agent/settings.js";
import { imageModerationFailure, imagePayload, imageSources } from "../src/agent/image-response.js";

const A = "custom-aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "custom-bbbbbbbbbbbbbbbbbbbbbbbb";
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=";
const dirs: string[] = [];
afterEach(() => { for (const root of dirs.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function service(request: typeof fetch, selected = A + "/gpt-image-1") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "boji-images-")); dirs.push(root);
  const workspace = (id: string) => { const dir = path.join(root, id); fs.mkdirSync(dir, { recursive: true }); return dir; };
  const connections = [
    { id: A, name: "服务 A", baseUrl: "https://service-a.test/custom/v1", key: "key-for-a", imageModels: ["gpt-image-1"] },
    { id: B, name: "服务 B", baseUrl: "https://service-b.test/v1", key: "key-for-b", imageModels: ["gpt-image-1"] },
  ];
  const media = new MediaService({ baseUrl: () => "https://unused-platform.test/v1", keyFor: () => "", headers: () => ({ "X-Modelflare-Skill": "must-not-leak" }), workspace,
    customConnections: () => connections, imageModelFor: () => selected, fetchImpl: request });
  return { root, media, connections, workspace };
}

describe("custom GPT image service", () => {
  it.each(["input", "output", "unknown"])("explains an upstream moderation block (%s) with a request id and exactly one request", async (stage) => {
    let calls = 0;
    const f = service(async () => { calls++; return Response.json({ error: { code: "moderation_blocked", type: "image_generation_user_error", message: "Your request was rejected by the safety system. include the request ID fixture-image-123.", moderation_details: { moderation_stage: stage, categories: ["other"] } } }, { status: 400 }); });
    const error = await f.media.generateSelected("bot-a", A + "/gpt-image-1", "fixture").catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(stage === "output" ? "生成结果未通过" : stage === "input" ? "输入内容未通过" : "本次生图未通过");
    expect((error as Error).message).toContain("moderation_blocked");
    expect((error as Error).message).toContain("请求 ID：fixture-image-123");
    expect((error as Error).message).not.toContain("key-for-");
    expect(calls).toBe(1);
    expect(fs.existsSync(path.join(f.workspace("bot-a"), "media"))).toBe(false);
  });
  it.each(["json", "sse"])("also explains moderation errors in successful HTTP envelopes (%s)", async (kind) => {
    let calls = 0;
    const payload = { type: "error", error: { code: "content_policy_violation", message: "provider rejection" } };
    const f = service(async () => { calls++; return new Response(kind === "json" ? JSON.stringify(payload) : "data: " + JSON.stringify(payload) + "\n\n", { headers: { "x-request-id": "fixture-header-123" } }); });
    await expect(f.media.generateSelected("bot-a", A + "/gpt-image-1", "fixture")).rejects.toThrow("请求 ID：fixture-header-123");
    expect(calls).toBe(1);
  });
  it("does not invent moderation causes or classify unrelated failures as moderation", () => {
    expect(imageModerationFailure({ error: { code: "insufficient_quota", message: "quota exhausted" } })).toBeUndefined();
    expect(imageModerationFailure({ error: { code: "moderation_blocked", message: "unspecified", moderation_details: { moderation_stage: "unrecognized" } } })?.message).toBe("本次生图未通过上游服务的内容审核，未返回图片。未自动重试或切换模型。错误码：moderation_blocked。");
  });
  it("redacts API keys inside JSON and SSE errors returned with HTTP 200", async () => {
    for (const body of [JSON.stringify({ error: { message: "upstream rejected key-for-a" } }), "data: " + JSON.stringify({ type: "error", error: { message: "upstream rejected key-for-a" } }) + "\n\n"]) {
      const f = service(async () => new Response(body, { headers: { "content-type": "text/plain" } }));
      await expect(f.media.run("bot-a", "image", { prompt: "fixture" })).rejects.toThrow("upstream rejected ***");
    }
  });

  it("uses the selected bot service and model, saves base64 output in that bot's workspace", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const f = service(async (url, init) => { calls.push({ url: String(url), init }); return Response.json({ data: [{ b64_json: PIXEL }] }); }, B + "/gpt-image-1");
    const result = await f.media.run("bot-b", "image", { prompt: "画一只猫" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://service-b.test/v1/images/generations");
    expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer key-for-b");
    expect(new Headers(calls[0].init?.headers).has("X-Modelflare-Skill")).toBe(false);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ model: "gpt-image-1", prompt: "画一只猫" });
    expect(calls[0].init?.redirect).toBe("error");
    const files = fs.readdirSync(path.join(f.workspace("bot-b"), "media"));
    expect(fs.readFileSync(path.join(f.workspace("bot-b"), "media", files[0])).toString("base64")).toBe(PIXEL);
    expect(fs.existsSync(path.join(f.workspace("bot-a"), "media"))).toBe(false);
    expect(result).toContain("media/image-"); expect(result).not.toContain("key-for-");
    expect(JSON.stringify(await f.media.prepare("bot-b", "image", { prompt: "猫" }))).not.toContain("key-for-");
  });
  it("decodes completed SSE image output and discards partial previews without repeating a paid request", async () => {
    let calls = 0;
    const stream = [
      { type: "image_generation.partial_image", b64_json: "cHJldmlldw==" },
      { type: "image_generation.completed", b64_json: PIXEL },
    ].map((event) => "data: " + JSON.stringify(event) + "\n\n").join("") + "data: [DONE]\n\n";
    const f = service(async () => { calls++; return new Response(stream, { headers: { "content-type": "text/event-stream" } }); });
    await f.media.run("bot-a", "image", { prompt: "猫", body: { stream: true } });
    expect(calls).toBe(1);
    const files = fs.readdirSync(path.join(f.workspace("bot-a"), "media"));
    expect(files).toHaveLength(1);
    expect(fs.readFileSync(path.join(f.workspace("bot-a"), "media", files[0])).toString("base64")).toBe(PIXEL);
  });
  it.each(["inline", "download"])("rejects an HTML document disguised as an image (%s), without a paid retry", async (kind) => {
    let calls = 0;
    const html = Buffer.from("<html>fixture upstream error</html>");
    const f = service(async (url) => {
      calls++;
      if (String(url).includes("images/generations")) return Response.json({ data: [kind === "inline" ? { b64_json: html.toString("base64") } : { url: "https://assets.test/error.png" }] });
      return new Response(html, { headers: { "content-type": "image/png" } });
    });
    await expect(f.media.run("bot-a", "image", { prompt: "fixture" })).rejects.toThrow("不是有效");
    expect(calls).toBe(kind === "inline" ? 1 : 2);
    expect(fs.existsSync(path.join(f.workspace("bot-a"), "media"))).toBe(false);
  });
  it("uses the actual image format when output_format and MIME disagree", async () => {
    const f = service(async () => Response.json({ data: [{ b64_json: PIXEL, mime_type: "image/jpeg" }] }));
    await f.media.run("bot-a", "image", { prompt: "fixture", body: { output_format: "webp" } });
    expect(fs.readdirSync(path.join(f.workspace("bot-a"), "media"))[0]).toMatch(/\.png$/);
  });
  it("downloads signed image URLs without forwarding API credentials", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const f = service(async (url, init) => {
      calls.push({ url: String(url), init });
      return String(url).includes("images/generations") ? Response.json({ data: [{ url: "https://assets.test/result.png?signature=fixture" }] }) : new Response(Buffer.from(PIXEL, "base64"), { headers: { "content-type": "image/png" } });
    });
    await f.media.run("bot-a", "image", { prompt: "猫" });
    expect(calls).toHaveLength(2);
    expect(new Headers(calls[1].init?.headers).has("authorization")).toBe(false);
  });
  it("sends workspace reference images as multipart edits with a raw upstream model name", async () => {
    let seen: RequestInit | undefined;
    const f = service(async (url, init) => { expect(String(url)).toMatch(/\/images\/edits$/); seen = init; return Response.json({ data: [{ b64_json: PIXEL }] }); });
    fs.writeFileSync(path.join(f.workspace("bot-a"), "reference.png"), Buffer.from(PIXEL, "base64"));
    await f.media.run("bot-a", "image", { prompt: "换成蓝色", endpoint: "edits", body: { image: "workspace:reference.png", n: 1 } });
    expect(seen?.body).toBeInstanceOf(FormData);
    const form = seen!.body as FormData;
    expect(form.get("model")).toBe("gpt-image-1"); expect(form.get("prompt")).toBe("换成蓝色");
    expect(form.get("image")).toBeInstanceOf(Blob);
    expect(new Headers(seen?.headers).has("content-type")).toBe(false);
  });
  it("does not retry errors or switch a removed model to another service", async () => {
    let calls = 0;
    const f = service(async () => { calls++; return Response.json({ error: { message: "invalid key-for-a" } }, { status: 401 }); });
    await expect(f.media.run("bot-a", "image", { prompt: "猫" })).rejects.toThrow("invalid ***");
    expect(calls).toBe(1);
    f.connections.shift();
    await expect(f.media.run("bot-a", "image", { prompt: "猫" })).rejects.toThrow("重新选择");
    expect(calls).toBe(1);
  });
  it("provides custom model docs locally and preserves per-bot image settings", async () => {
    const f = service(async () => { throw new Error("unexpected request"); });
    expect(await f.media.docs(A + "/gpt-image-1")).toContain("/images/generations");
    expect(normalizeSettings({ media: { imageModel: B + "/gpt-image-1", confirm: "always" } }).media).toEqual({ imageModel: B + "/gpt-image-1", confirm: "always" });
    expect(await f.media.models("bot-a", "video")).toEqual([]);
  });
  it("only extracts output images, not echoed input references", () => {
    const output = imagePayload(JSON.stringify({ request: { image: "data:image/png;base64,aW5wdXQ=" }, data: [{ b64_json: PIXEL }] }));
    expect(imageSources(output)).toEqual(["data:image/png;base64," + PIXEL]);
  });
});

describe("explicit image selection in the unified composer", () => {
  it("uses the exact selected service/model and returns structured files without changing the configured default", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const f = service(async (url, init) => { calls.push({ url: String(url), init }); return Response.json({ data: [{ b64_json: PIXEL }] }); }, A + "/gpt-image-1");
    const result = await f.media.generateSelected("bot-a", B + "/gpt-image-1", "cat");
    expect(result.model).toBe(B + "/gpt-image-1"); expect(result.files).toHaveLength(1);
    expect(calls).toHaveLength(1); expect(calls[0].url).toBe("https://service-b.test/v1/images/generations");
    expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer key-for-b");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ model: "gpt-image-1", prompt: "cat" });
    expect(fs.existsSync(path.join(f.workspace("bot-a"), result.files[0]))).toBe(true);
  });
  it("uses reference images as multipart edits with the explicitly selected model", async () => {
    let request: RequestInit | undefined;
    const f = service(async (url, init) => { expect(String(url)).toBe("https://service-b.test/v1/images/edits"); request = init; return Response.json({ data: [{ b64_json: PIXEL }] }); });
    await f.media.generateSelected("bot-a", B + "/gpt-image-1", "make it blue", ["data:image/png;base64," + PIXEL]);
    const form = request?.body as FormData; expect(form).toBeInstanceOf(FormData);
    expect(form.get("model")).toBe("gpt-image-1"); expect(form.get("image")).toBeInstanceOf(Blob);
    expect(form.get("prompt")).toBe("make it blue");
  });
  it("aborts the billable request instead of finishing or retrying it after Stop", async () => {
    let began!: () => void; const started = new Promise<void>((r) => { began = r; }); let calls = 0;
    const f = service(async (_url, init) => new Promise((_resolve, reject) => { calls++; init!.signal!.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")), { once: true }); began(); }));
    const ac = new AbortController(); const result = f.media.generateSelected("bot-a", A + "/gpt-image-1", "cat", [], ac.signal);
    await started; ac.abort(); await expect(result).rejects.toThrow("Stopped"); expect(calls).toBe(1);
  });
});
