/**
 * 应用内群聊的接口：真实 App / Web 服务 + mock 模型（外部模型端点模式，走纯对话）。
 * 建群 → 发消息 → 接着事件流看每一轮 → 时间线 → 改名、改成员 → 删除。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { storeGroupAttachments } from "../src/web/group-attachments.js";
import { mockOpenAI, until } from "./helpers.js";

let llm: Awaited<ReturnType<typeof mockOpenAI>>;
let app: App;
let base: string;
let dataDir: string;

async function api(p: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(base + "/amb/api" + p, {
    method: init.method ?? "GET",
    headers: init.body !== undefined ? { "content-type": "application/json" } : {},
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
const bot = async (name: string) => (await api("/bots", { method: "POST", body: { name } })).json.bot.id as string;

beforeAll(async () => {
  llm = await mockOpenAI({ key: "gw-key", reply: () => "收到" });
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "amb-groups-e2e-"));
  const config = loadConfig({ dataDir, env: { AMB_MAGPIE_BASE_URL: llm.url + "/v1", AMB_MAGPIE_API_KEY: "gw-key", AMB_UI_PORT: "0", AMB_AGENT: "off" } });
  app = new App(config, { printQrToTerminal: false });
  await app.start();
  base = app.web!.url.replace(/\/$/, "");
});
afterAll(async () => {
  await app?.stop();
  await llm?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("群聊接口", () => {
  it("saves the Orca audience, overrides it for one message, and rejects stale group changes", async () => {
    const a = await bot("甲组"), b = await bot("乙组"), c = await bot("丙组");
    const fixed = { kind: "bot", botId: a };
    const created = await api("/groups", { method: "POST", body: { members: [a, b], replyMode: fixed } });
    const { id, orcaView, revision } = created.json.group;
    const route = "/groups/" + id;
    const view = await fetch(base + "/amb/api/groups/view.mjs?v=" + orcaView);
    expect(view.headers.get("content-type")).toMatch(/javascript/);
    expect(await view.text()).toContain("export function bindGroupView");
    expect((await api("/groups/view.mjs?v=old")).status).toBe(409);
    const update = (body: object) => api(route, { method: "PUT", body });
    const post = (text: string, revision: number) => api(route + "/messages", { method: "POST", body: { text, revision } });
    async function check(replyMode: object, text: string, recipients: string[]) {
      const before = (await api(route)).json;
      expect(before.group.replyMode).toEqual(replyMode);
      const count = llm.calls.length;
      expect((await post(text, before.group.revision)).status).toBe(200);
      await until(async () => !(await api(route)).json.group.running);
      const added = (await api(route)).json.messages.slice(before.messages.length);
      expect(added[0]).toMatchObject({ role: "user", content: text });
      expect(added.slice(1).map((m: { botId: string }) => m.botId).sort()).toEqual([...recipients].sort());
      expect(llm.calls.length - count).toBe(recipients.length);
    }
    await check(fixed, "请@乙组，核对", [b]);
    await check(fixed, "核对", [a]);
    const all = { kind: "all" }, mentions = { kind: "mentions" };
    expect((await update({ replyMode: all, revision })).status).toBe(200);
    expect((await update({ replyMode: fixed, revision })).status).toBe(409);
    expect((await post("过期消息", revision)).status).toBe(409);
    expect((await update({ replyMode: { kind: "bot", botId: c } })).status).toBe(400);
    await check(all, "核对", [a, b]);
    await check(all, "@乙组 核对", [b]);
    expect((await update({ replyMode: mentions })).status).toBe(200);
    await check(mentions, "核对", []);
    await check(mentions, "@甲组 核对", [a]);
    await update({ replyMode: fixed });
    expect((await update({ members: [b, c] })).json.group.replyMode).toEqual(mentions);
    await check(mentions, "核对", []);
  });

  it("resends the same text with only the retained attachments", async () => {
    const members = [await bot("资料员"), await bot("核对员")];
    const group = (await api("/groups", {method:"POST", body:{members}})).json.group.id;
    const files = storeGroupAttachments(dataDir, group, ["kept", "removed"].map(name => ({
      type:"file", name:name+".txt", data:Buffer.from(name+" fixture evidence"),
    })));
    const text = "@资料员 核对资料";
    const mid = app.store.addMessage("group:"+group, "user", text, undefined, {files});
    const edit = (removedFiles: string[], value = text) => api(`/groups/${group}/messages/${mid}`, {
      method:"PATCH", body:{text:value, removedFiles, editedAt:0},
    });
    expect((await edit([files[1]+".other"])).status).toBe(400);
    expect((await edit(files, "")).status).toBe(400);
    expect((await edit([files[1]])).status).toBe(200);
    await until(async () => !(await api("/groups/"+group)).json.group.running);
    expect((await edit([files[0]])).status).toBe(409);
    expect(app.store.latestConversationInput("group:"+group)?.files).toEqual([files[0]]);
    const prompt = JSON.stringify(llm.calls.at(-1)?.messages);
    expect(prompt).toContain("kept fixture evidence");
    expect(prompt).not.toContain("removed fixture evidence");
    expect(fs.existsSync(files[1])).toBe(true);
  });
  it("至少两个机器人才能建群", async () => {
    const a = await bot("一号");
    expect((await api("/groups", { method: "POST", body: { members: [a] } })).status).toBe(400);
    expect((await api("/groups", { method: "POST", body: { members: [a, "不存在"] } })).status).toBe(400);
  });

  it("建群、@ 两个机器人、事件流、时间线、单聊不受影响", async () => {
    const red = await bot("小红");
    const blue = await bot("小蓝");
    const created = await api("/groups", { method: "POST", body: { members: [red, blue] } });
    expect(created.json.group.name).toBe("小红、小蓝");
    const id = created.json.group.id;

    expect((await api(`/groups/${id}/messages`, { method: "POST", body: { text: "" } })).status).toBe(400);
    expect((await api(`/groups/${id}/messages`, { method: "POST", body: { text: "@小红 @小蓝 你们好" } })).status).toBe(200);

    const res = await fetch(`${base}/amb/api/groups/${id}/live`);
    const stream = await res.text();
    expect(stream).toContain("event: done");

    await until(async () => !(await api(`/groups/${id}`)).json.group.running);
    const d = (await api(`/groups/${id}`)).json;
    expect(d.messages.map((m: any) => [m.role, m.botId])).toEqual([
      ["user", ""],
      ["assistant", red],
      ["assistant", blue],
    ]);
    expect(d.messages[1].content).toBe("收到");
    expect(d.live).toBeNull();
    expect(d.group.last.botId).toBe(blue);
    expect(d.group.lastBot).toBe(blue);

    // 模型收到的是带群聊说明的那段话
    expect(JSON.stringify(llm.calls.at(-1)!.messages)).toContain("群聊「小红、小蓝」");
    // 单聊的会话里没有群里的话
    expect((await api(`/bots/${red}/chat`)).json.messages).toEqual([]);

    // 没 @：上一个回答的接着答
    await api(`/groups/${id}/messages`, { method: "POST", body: { text: "继续" } });
    await until(async () => !(await api(`/groups/${id}`)).json.group.running);
    expect((await api(`/groups/${id}`)).json.messages.at(-1).botId).toBe(blue);

    // 改名、改成员
    const third = await bot("小绿");
    const put = await api(`/groups/${id}`, { method: "PUT", body: { name: "新名字", members: [red, third] } });
    expect(put.json.group.name).toBe("新名字");
    expect(put.json.group.members).toEqual([red, third]);
    expect((await api(`/groups/${id}`, { method: "PUT", body: { members: [red] } })).status).toBe(400);
    expect((await api("/groups")).json.groups.map((g: any) => g.id)).toContain(id);

    // 删除：成员在这个群的记忆跟着删
    const scope = { kind: "group" as const, id: `${red}:web:group:${id}` };
    app.agent.memory.remember(scope, "这个群在写周报", { source: "test", by: "test" });
    expect(app.agent.memory.entries(scope)).toHaveLength(1);
    expect((await api(`/groups/${id}`, { method: "DELETE" })).status).toBe(200);
    expect(app.agent.memory.entries(scope)).toEqual([]);
    expect((await api(`/groups/${id}`)).status).toBe(404);
    expect(app.store.getConversation(`${red}:web:group:${id}`)).toBeUndefined();
  });

  it("没在答的时候接事件流，马上结束", async () => {
    const a = await bot("甲");
    const b = await bot("乙");
    const id = (await api("/groups", { method: "POST", body: { members: [a, b] } })).json.group.id;
    const stream = await (await fetch(`${base}/amb/api/groups/${id}/live`)).text();
    expect(stream).toContain("event: done");
  });
});
