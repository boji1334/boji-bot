import { afterAll, beforeAll, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { BotRuntime } from "../src/core/runtime.js";
import type { ChatMessage, ModelClient } from "../src/llm/client.js";
import { until } from "./helpers.js";
// @ts-expect-error Browser module is native JS.
import { mergeChatItems } from "../ui/lib/chat-timeline.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "boji-edit-fixture-"));
const bot = "default", conversation = "default:web:console";
const chat = `/bots/${bot}/chat`, edit = `/conversations/${encodeURIComponent(conversation)}/messages/`;
let app: App, base: string;
const calls: { messages: ChatMessage[]; finish: (value: string) => void }[] = [];
const json = (body: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const api = (route: string, init?: RequestInit) => fetch(base + "/amb/api" + route, init);
const get = async () => (await api(chat)).json();
const rename = (id: number, text: string, editedAt = 0) => api(edit + id, json({ text, editedAt }, "PATCH"));

beforeAll(async () => {
  app = new App(loadConfig({ dataDir: root, env: { AMB_AGENT: "off", AMB_UI_PORT: "0", AMB_MAGPIE_BASE_URL: "http://127.0.0.1:9/v1", AMB_MAGPIE_API_KEY: "test", AMB_DEFAULT_MODEL: "test-model" } }), { printQrToTerminal: false });
  const runtime = new BotRuntime({ store: app.store, agent: app.agent, defaultModel: () => "test-model", contextMessages: 30, contextChars: 24_000,
    models: { listModels: async () => ["test-model"], streamChat: ({ messages }: { messages: ChatMessage[] }) => new Promise<string>(finish => { calls.push({ messages, finish }); }) } as unknown as ModelClient });
  Object.assign(app, { runtime });
  await app.start();
  base = app.web!.url.replace(/\/$/, "");
});
afterAll(async () => {
  calls.forEach(call => call.finish("test teardown"));
  await app?.stop();
  if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("boji-edit-fixture-")) throw Error("Not a test directory");
  fs.rmSync(root, { force: true, recursive: true });
});

it("keeps one canonical attachment prompt through reconnect and edits it in place", async () => {
  app.store.ensureConversation(bot, "web", "console");
  const previous = app.store.addMessage(conversation, "user", "资料请求");
  app.store.addMessage(conversation, "assistant", "previous turn");
  const uploaded = await api(chat + "/uploads", { method: "POST", headers: { "content-type": "application/octet-stream", "x-upload-name": "evidence.md" }, body: "attachment evidence" });
  expect(uploaded.status).toBe(201);
  const id = (await uploaded.json()).id;
  const sending = await api(chat + "/stream", json({ text: "资料请求", uploads: [id] }));
  await until(() => calls.length === 1);
  const { messages, live } = await get();
  const users = messages.filter((m: any) => m.role === "user");
  const sent = users.at(-1);
  expect(users.map((m: any) => m.id)).toEqual([previous, sent.id]);
  expect(sent).toMatchObject({ inputText: "资料请求", files: [{ size: 19 }] });
  expect(sent.content).toContain("inbox/");
  expect(live[0].userMessageId).toBe(sent.id);
  expect(live[0].userText).toBe("资料请求");
  expect(await rename(sent.id, "busy edit").then(r => r.status)).toBe(409);
  const reconnected = await api(chat + "/live?turn=" + live[0].id);
  const report = app.store.addMessage(conversation, "assistant", "independent report");
  calls[0].finish("old direct response");
  const [stream, catchup] = await Promise.all([sending.text(), reconnected.text()]);
  expect(stream).toContain('event: user-stored\ndata: {"messageId":' + sent.id + '}');
  expect(catchup).toContain('"userMessageId":' + sent.id);
  expect((await get()).live).toEqual([]);
  const oldAnswerId = (await get()).messages.at(-1).id;
  expect(await rename(previous, "not latest").then(r => r.status)).toBe(409);
  expect(await rename(sent.id, "/reset").then(r => r.status)).toBe(400);

  const attempts = await Promise.all([rename(sent.id, "新问题"), rename(sent.id, "新问题")]);
  expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
  const accepted = await attempts.find(r => r.ok)!.json();
  expect(accepted.message).toMatchObject({ id: sent.id, createdAt: sent.createdAt, inputText: "新问题", files: sent.files });
  await until(() => calls.length === 2);
  const during = await get();
  expect(during.messages.filter((m: any) => m.role === "user").map((m: any) => m.id)).toEqual([previous, sent.id]);
  expect(during.live[0]).toMatchObject({ userText: "", userMessageId: sent.id, userFiles: [] });
  expect(during.messages.some((m: any) => m.id === report)).toBe(true);
  expect(during.messages.some((m: any) => m.id === oldAnswerId)).toBe(false);
  expect(app.store.getMessage(oldAnswerId)?.content).toBe("old direct response");
  const context = JSON.stringify(calls[1].messages);
  expect(context).toContain("previous turn");
  expect(context).toContain("attachment evidence");
  expect(context).not.toContain("old direct response");
  expect(context).not.toContain("independent report");
  calls[1].finish("new direct response");
  await until(async () => !(await get()).live.length);
  const finished = await get();
  expect(finished.messages.at(-1).content).toBe("new direct response");
  expect(finished.messages.filter((m: any) => m.role === "user")).toHaveLength(2);
  expect(await rename(sent.id, "stale edit").then(r => r.status)).toBe(409);
  expect(app.store.latestConversationInput(conversation)?.inputText).toBe("新问题");
  const remove = (text: string, removedFiles: string[]) => api(edit + sent.id, json({text, removedFiles, editedAt: accepted.message.editedAt}, "PATCH"));
  const originalPath = sent.files[0].path;
  expect((await remove("新问题", [originalPath + ".other"])).status).toBe(400);
  expect((await remove("", [originalPath])).status).toBe(400);
  expect((await remove("新问题", [originalPath])).status).toBe(200);
  await until(() => calls.length === 3);
  expect(JSON.stringify(calls[2].messages)).not.toContain("attachment evidence");
  expect(app.store.latestConversationInput(conversation)?.files).toBeUndefined();
  expect(fs.existsSync(originalPath)).toBe(true);
  calls[2].finish("text only");
  await until(async () => !(await get()).live.length);
});

it("merges snapshots and paging by ID and does not remove an identical earlier send", () => {
  const old = { id: "m7", mid: 7, at: 10, role: "user", text: "same" };
  const saved = { id: "m9", mid: 9, at: 30, role: "user", text: "same", files: ["file"] };
  const optimistic = { id: "local", turn: "local-turn", serverTurn: "live-turn", at: 20, role: "user", text: "same" };
  const assistant = { id: "a", turn: "local-turn", serverTurn: "live-turn", at: 20, role: "assistant" };
  expect(mergeChatItems([old, saved], [optimistic, assistant], [{ id: "live-turn", userMessageId: 9 }])).toEqual([old, saved, { ...assistant, at: 30 }]);
  expect(mergeChatItems([old], [{ ...optimistic, mid: 9 }, assistant])).toEqual([old, { ...optimistic, mid: 9 }, assistant]);
  expect(mergeChatItems([old, saved], [{ ...optimistic, mid: 9 }, assistant]).map((it: any) => it.id)).toEqual(["m7", "m9", "a"]);
});

it("archives a real session binding only on the authoritative edit, not on a stale attempt", () => {
  const conv = app.store.ensureConversation(bot, "web", "archive-fixture");
  const id = app.store.addMessage(conv.id, "user", "unchanged");
  app.store.setAgentSession(conv.id, bot, "old-native-thread");
  expect(app.store.editLatestConversationMessage(conv.id, id, 1, "invalid", "invalid", "bad seed")).toBeUndefined();
  expect(app.store.getAgentSession(conv.id)).toBe("old-native-thread");
  expect(app.store.editLatestConversationMessage(conv.id, id, 0, "edited", "edited", "older conversation")?.id).toBe(id);
  expect(app.store.getAgentSession(conv.id)).toBeUndefined();
  expect(app.store.listSegments(conv.id)).toMatchObject([{ reason: "message-edit", sessionId: "old-native-thread", handoff: "older conversation" }]);
  expect(app.store.getKV(`seed:${conv.id}`)).toBe("older conversation");
});
