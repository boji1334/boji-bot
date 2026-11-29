import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import * as apns from "../src/mobile/apns.js";
import { CompletionAlerts, COMPLETION_DEVICE, COMPLETION_ENROLL, COMPLETION_RESULT, type SavedCompletion } from "../src/mobile/completion.js";
import { Store, groupPeer } from "../src/store/db.js";
import { TaskService } from "../src/tasks/service.js";

const KEY = "ab".repeat(32), OTHER = "cd".repeat(32);
const START = "12".repeat(32), ALERT = "34".repeat(32), UPDATE = "56".repeat(32);
const settings = (island = false, announce = false) => ({ island, announce, modern: true, startToken: START, alertToken: ALERT });
const clean: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const fn of clean.splice(0).reverse()) await fn(); vi.restoreAllMocks(); });

function setup() {
  const store = new Store(":memory:");
  const sent: apns.Push[] = [], warnings: string[] = [];
  const provider = { push: vi.fn(async (p: apns.Push): Promise<apns.PushResult> => { sent.push(p); return { status: 200 }; }) };
  const time = { now: Date.now() };
  const alerts = new CompletionAlerts(store, provider, m => warnings.push(m), () => time.now);
  clean.push(() => store.close(), () => alerts.close());
  store.createBot({ id: "rgb", name: "RGB自监督" });
  store.createBot({ id: "worker", name: "优化模型" });
  const conv = store.ensureConversation("rgb", "web", "console");
  const group = store.createGroup("team", ["rgb", "worker"]);
  const groupConv = store.ensureConversation("worker", "web", groupPeer(group.id), "", "group");
  const finish = (id: string, grouped = false, role: "assistant" | "user" = "assistant"): SavedCompletion => {
    const conversationId = grouped ? groupConv.id : conv.id;
    return { id, conversationId, messageId: store.addMessage(conversationId, role, "secret result body", undefined, { files: ["/private/research.xlsx"] }) };
  };
  return { store, alerts, sent, warnings, provider, time, conv, group, groupConv, finish };
}

it.each([
  [false, false, []], [true, false, ["liveactivity"]], [false, true, ["alert"]], [true, true, ["alert", "liveactivity"]],
] as const)("independent opt-in: island=%s announce=%s", async (island, announce, expected) => {
  const f = setup();
  expect(f.alerts.register(KEY, settings(island, announce), true)).toEqual({ configured: true, islandReady: island, announceReady: announce });
  const receipt = f.finish("run-1");
  f.alerts.saved(receipt);
  f.alerts.saved(receipt);
  await f.alerts.flush();
  expect(f.sent.map(p => p.type)).toEqual(expected);
  // Push data contains only name, status, and the non-secret addressing needed for a tap.
  for (const push of f.sent) {
    expect(JSON.stringify(push.body)).not.toMatch(/secret result body|research.xlsx/);
    if (push.type === "alert") {
      expect(push.body).toEqual({ aps: { alert: { title: "任务完成", body: "RGB自监督 已完成任务。" }, sound: "default" }, bojiCompletion: 1, kind: "chat", routeId: "rgb", messageId: receipt.messageId });
    } else {
      expect(push.body).toMatchObject({ aps: { event: "start", "attributes-type": "CompletionActivityAttributes", "input-push-token": 1,
        "content-state": { botName: "RGB自监督", kind: "chat", routeId: "rgb", messageId: receipt.messageId }, alert: { title: "RGB自监督已完成" } } });
      expect(JSON.stringify(push.body)).not.toContain('"sound"');
    }
  }
});

it("rejects nonexistent, cross-conversation, and non-assistant results; a group link uses the worker's actual group receipt", async () => {
  const f = setup();
  f.alerts.register(KEY, settings(true, true), true);
  const wrong = f.finish("user", false, "user"), valid = f.finish("accepted", true);
  f.alerts.saved(wrong);
  f.alerts.saved({ ...valid, id: "wrong", conversationId: f.conv.id });
  f.alerts.saved({ ...valid, id: "missing", messageId: 99999 });
  f.alerts.saved(valid);
  await f.alerts.flush();
  expect(f.sent).toHaveLength(2);
  expect(f.sent[0].body).toMatchObject({ kind: "group", routeId: f.group.id, messageId: valid.messageId });
  expect(f.alerts.result("chat", "rgb", valid.messageId)).toBeUndefined();
  expect(f.alerts.result("group", f.group.id, valid.messageId)).toMatchObject({ files: ["/private/research.xlsx"] });
});

it("takes account of switches changed while queued; expiry ends only the registered receipt", async () => {
  const f = setup();
  f.alerts.register(KEY, settings(true, true), true);
  f.alerts.saved(f.finish("first"));
  f.alerts.register(KEY, settings(true, false), false);
  await f.alerts.flush();
  expect(f.sent.map(p => p.type)).toEqual(["liveactivity"]);
  const start = f.sent[0].body as { aps: { attributes: { receiptId: string } } };
  const id = start.aps.attributes.receiptId;
  f.alerts.register(OTHER, { ...settings(), live: [{ id, token: ALERT }] }, true);
  f.alerts.register(KEY, { ...settings(true, false), live: [{ id, token: UPDATE }] }, false);
  f.time.now += 121_000;
  await (f.alerts as unknown as { sweep(): Promise<void> }).sweep();
  expect(f.sent).toHaveLength(2);
  expect(f.sent[1]).toMatchObject({ type: "liveactivity", token: UPDATE, body: { aps: { event: "end", "dismissal-date": expect.any(Number) } } });
});

it("a push failure neither rolls back the saved result nor replays it after reopening", async () => {
  const f = setup();
  f.alerts.register(KEY, settings(false, true), true);
  const result = f.finish("run-once");
  f.provider.push.mockRejectedValueOnce(new Error(`provider error ${ALERT}`));
  f.alerts.saved(result);
  await f.alerts.close();
  const reopened = new CompletionAlerts(f.store, f.provider, m => f.warnings.push(m));
  clean.push(() => reopened.close());
  reopened.saved(result);
  await reopened.flush();
  expect(f.provider.push).toHaveBeenCalledTimes(0); // Closing cancels unsent work and does not replay it.
  expect(f.store.getMessage(result.messageId)?.content).toBe("secret result body");
  reopened.saved(f.finish("play-once"));
  await reopened.flush();
  expect(f.provider.push).toHaveBeenCalledTimes(1);
  expect(f.warnings.join("")).not.toContain(ALERT);
  expect(f.warnings.join("")).toContain("transport error");
});

it("the task delivery hook runs after persistence, for done only and at most once per run", () => {
  const f = setup();
  const events: SavedCompletion[] = [];
  const tasks = new TaskService({ store: f.store, host: { workspace: () => os.tmpdir() } as never, onSavedCompletion: event => {
    expect(f.store.getMessage(event.messageId)?.content).toBe("result");
    expect(f.store.getRun("done-run")?.delivery).toBe(event.id);
    events.push(event);
  } });
  const task = { id: "task", conversationId: f.conv.id, botId: f.conv.botId, title: "test", folder: "boji-test" };
  const deliver = (tasks as any).deliver.bind(tasks);
  for (const outcome of ["failed", "done"] as const) {
    const id = `${outcome}-run`;
    f.store.insertRun({ id, botId: f.conv.botId, taskId: "task", sessionId: id, cause: "launch", queuedAt: Date.now() });
    f.store.updateRun(id, { outcome, state: "ended" });
    deliver(task, id, outcome, { message: "result" }, "fixture");
    deliver(task, id, outcome, { message: "result" }, "fixture");
  }
  expect(events).toEqual([{ id: "task:task:result:done-run", conversationId: f.conv.id, messageId: expect.any(Number) }]);
});

it("enrollment uses the real web auth gate; the scoped bearer can only write its device", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "boji-mobile-test-"));
  clean.push(() => {
    const resolved = path.resolve(root);
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith("boji-mobile-test-")) fs.rmSync(resolved, { recursive: true, force: true });
  });
  vi.spyOn(apns, "appleProvider").mockReturnValue({ push: async () => ({ status: 200 }) });
  const app = new App(loadConfig({ dataDir: root, env: { AMB_UI_PORT: "0", AMB_UI_TOKEN: "fixture", AMB_AGENT: "off", AMB_MAGPIE_BASE_URL: "http://127.0.0.1:9/v1", AMB_MAGPIE_API_KEY: "fixture", AMB_DEFAULT_MODEL: "test" } }), { fileLog: false });
  clean.push(() => app.stop());
  await app.start();
  const origin = new URL(app.web!.url).origin;
  const owner = { cookie: "amb_token=fixture" };
  const device = { authorization: "Bearer " + KEY };
  const put = (route: string, headers: Record<string, string>, body: unknown = settings(true, true)) => fetch(origin + route, {
    method: "PUT", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  expect((await put(COMPLETION_ENROLL, {}, { ...settings(), key: KEY })).status).toBe(401);
  expect((await put(COMPLETION_DEVICE, device)).status).toBe(401);
  expect((await put(COMPLETION_ENROLL, { ...owner, origin: "https://example.test" }, { ...settings(), key: KEY })).status).toBe(403);
  expect((await put(COMPLETION_ENROLL, { ...owner, origin: apns.IOS_ORIGIN }, { ...settings(), key: KEY })).status).toBe(200);
  expect((await put(COMPLETION_DEVICE, { ...device, origin: apns.IOS_ORIGIN })).status).toBe(403);
  expect((await put(COMPLETION_DEVICE, device)).status).toBe(200);
  expect((await put(COMPLETION_DEVICE, owner)).status).toBe(401);
  expect((await fetch(origin + "/amb/api/status", { headers: device })).status).toBe(401);
  const chat = app.store.ensureConversation("default", "web", "console");
  const messageId = app.store.addMessage(chat.id, "assistant", "saved result");
  const query = `?kind=chat&routeId=default&messageId=${messageId}`;
  expect((await fetch(origin + COMPLETION_RESULT + query, { headers: device })).status).toBe(401);
  expect(await (await fetch(origin + COMPLETION_RESULT + query, { headers: owner })).json()).toMatchObject({ content: "saved result" });
});

it("an ActivityKit background wake preserves the existing AirPods token until explicit clear", async () => {
  const f = setup();
  f.alerts.register(KEY, settings(true, true), true);
  f.alerts.register(KEY, { island: true, announce: true, modern: true }, false);
  f.alerts.saved(f.finish("background-check"));
  await f.alerts.flush();
  expect(f.sent.map(p => p.token)).toEqual([ALERT, START]);
  f.alerts.register(KEY, { island: true, announce: true, modern: true, alertToken: null }, false);
  expect(f.alerts.register(KEY, { island: true, announce: true, modern: true }, false)).toMatchObject({ islandReady: true, announceReady: false });
});
