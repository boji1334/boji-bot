/** Opt-in live smoke test. Supply {baseUrl, apiKey, chatModel, imageModel} as JSON on stdin. Never saves credentials. */
import fs from "node:fs/promises";
import path from "node:path";
import { CustomProviders } from "../dist/src/custom-providers.js";
import { customFetch } from "../dist/src/custom-fetch.js";
import { OpenAICompatClient } from "../dist/src/llm/client.js";
import { MediaService } from "../dist/src/agent/media.js";

let inputText = "";
for await (const chunk of process.stdin) inputText += chunk;
const input = JSON.parse(inputText);
inputText = "";
const { baseUrl, apiKey, chatModel, imageModel } = input;
if (!baseUrl || !apiKey || !chatModel || !imageModel) throw new Error("Provide baseUrl, apiKey, chatModel, imageModel on stdin");
const outputDir = path.resolve(input.outputDir || "test-results/live-api-" + new Date().toISOString().slice(0, 10));
const clean = (value) => String(value).split(apiKey).join("***");
const report = { date: new Date().toISOString(), baseUrl, credentialsStored: false, requests: [], checks: {} };
const request = async (url, init) => {
  const start = Date.now();
  const row = { method: init?.method || "GET", path: new URL(url).pathname };
  report.requests.push(row);
  try { const r = await customFetch(url, init); row.status = r.status; row.headersMs = Date.now() - start; return r; }
  catch (e) { row.error = clean(e.message); throw e; }
};
const metadata = new Map(); const keys = new Map();
const registry = new CustomProviders({ getKV: (k) => metadata.get(k), setKV: (k, v) => metadata.set(k, v) }, {
  providerKey: (id) => keys.get(id) || "",
  connectCustom: async (p, k) => { keys.set(p.id, k); }, removeCustom: async (id) => { keys.delete(id); },
}, request);
await fs.mkdir(outputDir, { recursive: true });
try {
  const start = Date.now();
  const [provider] = await registry.save({ name: "Live test service", baseUrl, apiKey });
  report.checks.models = { ok: true, resolvedBase: provider.baseUrl, chatCount: provider.models.length, imageModels: provider.imageModels, durationMs: Date.now() - start };
  console.log(JSON.stringify({ check: "models", ...report.checks.models }));
  if (!provider.models.includes(chatModel)) throw new Error("Chat model is absent from this API: " + chatModel);
  if (!provider.imageModels.includes(imageModel)) throw new Error("Image model is absent from this API: " + imageModel);
  const client = new OpenAICompatClient(() => ({ baseUrl: provider.baseUrl, apiKey }), request);
  const media = new MediaService({ baseUrl: () => "", keyFor: () => "", headers: () => ({}),
    workspace: (id) => path.join(outputDir, "workspaces", id),
    customConnections: () => registry.mediaConnections(), imageModelFor: () => provider.id + "/" + imageModel,
    fetchImpl: request,
  });
  const chat = async () => {
    const at = Date.now();
    const text = await client.streamChat({ model: chatModel, messages: [{ role: "user", content: "这是 Boji Bot 的连通性测试。请只回复 BOJI_CHAT_OK" }], reasoningEffort: "low", signal: AbortSignal.timeout(120_000) }, () => {});
    if (!text.includes("BOJI_CHAT_OK")) throw new Error("Unexpected chat reply: " + text);
    return { ok: true, model: chatModel, text, durationMs: Date.now() - at };
  };
  const image = async () => {
    const at = Date.now();
    const result = await media.run("live-test", "image", { prompt: input.imagePrompt || "A friendly small blue robot mascot holding a green check mark, clean white background, flat illustration, simple shapes, no text.", size: "1024x1024", body: { n: 1, size: "1024x1024", ...input.imageBody } });
    const dir = path.join(outputDir, "workspaces", "live-test", "media");
    const names = await fs.readdir(dir); const files = [];
    for (const name of names) {
      const file = path.join(dir, name); const data = await fs.readFile(file);
      const png = data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const jpeg = data[0] === 255 && data[1] === 216;
      const webp = data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP";
      if (!png && !jpeg && !webp) throw new Error("Result is not a recognized image file");
      files.push({ path: file, bytes: data.length, format: png ? "png" : jpeg ? "jpeg" : "webp", ...(png ? { width: data.readUInt32BE(16), height: data.readUInt32BE(20) } : {}) });
    }
    if (files.length !== 1) throw new Error("Expected exactly one test image");
    return { ok: true, model: imageModel, durationMs: Date.now() - at, files, result: clean(result) };
  };
  if (input.skipChat) report.checks.chat = { skipped: true, reason: "Already tested separately" };
  await Promise.all((input.skipChat ? [["image", image]] : [["chat", chat], ["image", image]]).map(async ([name, run]) => {
    try { report.checks[name] = await run(); } catch (e) { report.checks[name] = { ok: false, error: clean(e.message) }; }
    console.log(JSON.stringify({ check: name, ...report.checks[name] }));
  }));
} catch (e) { report.error = clean(e.message); }
finally {
  keys.clear(); metadata.clear();
  report.ok = !report.error && (report.checks.chat?.ok === true || report.checks.chat?.skipped === true) && report.checks.image?.ok === true;
  await fs.writeFile(path.join(outputDir, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ ok: report.ok, report: path.join(outputDir, "report.json"), error: report.error }));
  if (!report.ok) process.exitCode = 1;
}
