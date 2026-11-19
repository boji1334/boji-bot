import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { Store } from "../src/store/db.js";
import { WorkspaceService } from "../src/workspaces/service.js";
import { officeSnapshot, type OfficeRuntime } from "../src/web/office.js";
import type { AttentionItem } from "../src/tasks/attention.js";
// @ts-expect-error Native browser helper deliberately has no TS build step.
import { officePalette, officeState, officeIsStale, officeSceneData } from "../ui/lib/office.js";

let dir: string, store: Store, w: WorkspaceService;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "boji-office-"));
  store = new Store(path.join(dir, "state.db"));
  store.createBot({ id: "a", name: "A" }); store.createBot({ id: "b", name: "B" });
  w = new WorkspaceService(store, dir, process.cwd());
});
afterEach(async () => { await w.close(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const runtime = (extra: Partial<OfficeRuntime> = {}): OfficeRuntime => ({ busy: [], background: {}, ...extra });
const item = (kind: AttentionItem["kind"], botId = "a"): AttentionItem => ({ id: kind + botId, kind, botId, botName: botId, subject: "fixture", status: "", head: "fixture", line: "fixture", since: 1, severity: "warn", actions: [] });
const snapshot = (r = runtime(), items: AttentionItem[] = []) => officeSnapshot(store, w, r, items, 1234);

describe("office facts, not simulated activity", () => {
  it("shows one entry per real bot, including never-used idle bots", () => {
    store.createBot({ id: "c", name: "Late bot" });
    expect(snapshot()).toMatchObject({ at: 1234, agents: { a: { state: "idle" }, b: { state: "idle" }, c: { state: "idle", workspace: null } } });
    expect(Object.keys(snapshot().agents)).toHaveLength(3);
  });
  it.each([runtime({ busy: ["a"] }), runtime({ hosts: { a: { activeTurns: 1 } } }), runtime({ background: { a: 2 } })])("uses real busy, active-turn or background activity", r => {
    expect(snapshot(r).agents.a.state).toBe("working"); expect(snapshot(r).agents.b.state).toBe("idle");
  });
  it("waiting for approval takes precedence over a blocked active turn", () => {
    expect(snapshot(runtime({ busy: ["a"] }), [item("approval"), item("question")]).agents.a).toMatchObject({ state: "waiting", waiting: 2, attention: 2 });
  });
  it.each(["failed", "login", "delivery", "budget", "rule", "suggest"] as const)("does not pretend %s is an approval", kind => {
    expect(snapshot(runtime(), [item(kind)]).agents.a).toMatchObject({ state: "attention", waiting: 0 });
  });
  it("keeps other-bot requests isolated and ignores removed bot IDs", () => {
    const s = snapshot(runtime(), [item("approval", "b"), item("approval", "deleted")]);
    expect(s.agents.a.state).toBe("idle"); expect(s.agents.b.state).toBe("waiting"); expect(s.agents.deleted).toBeUndefined();
  });
  it("read-only snapshots never create a workspace directory or conversation", () => {
    store.createBot({ id: "c", name: "Late bot" });
    const before = store.db.prepare("SELECT count(*) AS n FROM bot_workspaces").get();
    const ensure = vi.spyOn(w, "ensure");
    for (let n = 0; n < 4; n++) snapshot();
    expect(ensure).not.toHaveBeenCalled();
    expect(store.db.prepare("SELECT count(*) AS n FROM bot_workspaces").get()).toEqual(before);
    expect(store.listConversations()).toHaveLength(0);
    expect(fs.existsSync(path.join(dir, "workspaces", "c"))).toBe(false);
  });
  it("preserves workspace identity, permissions and chat sessions", () => {
    const ws = w.active("a"), conv = store.ensureConversation("a", "web", "console");
    store.setAgentSession(conv.id, "a", "fixture-session");
    const s = snapshot();
    expect(s.agents.a.workspace).toMatchObject({ id: ws.id, root: ws.root, permission: ws.permission, device: { kind: "local", online: true } });
    expect(w.active("a").id).toBe(ws.id); expect(store.getAgentSession(conv.id)).toBe("fixture-session");
  });
  it("shows disconnected PCs as offline, even with stale runtime activity", () => {
    const ws = w.active("a");
    store.db.prepare("INSERT INTO execution_devices(id,name,kind) VALUES('pc','Office PC','connector')").run();
    store.db.prepare("UPDATE bot_workspaces SET device_id='pc' WHERE id=?").run(ws.id);
    expect(snapshot(runtime({ busy: ["a"] })).agents.a.state).toBe("offline");
  });
  it("reports SSH as on-demand and never probes or exposes SSH credentials", () => {
    const ws = w.active("a");
    store.db.prepare("INSERT INTO execution_devices(id,name,kind,config,secret) VALUES('ssh','Training','ssh',?,?)").run('{"host":"fixture","username":"root","privateKey":"private-fixture"}', "secret-fixture");
    store.db.prepare("UPDATE bot_workspaces SET device_id='ssh' WHERE id=?").run(ws.id);
    const s = snapshot(); expect(s.agents.a.state).toBe("idle");
    expect(s.agents.a.workspace?.device).toEqual({ id: "ssh", name: "Training", kind: "ssh", online: false, revoked: false });
    expect(JSON.stringify(s)).not.toMatch(/private-fixture|secret-fixture|username|config/);
  });
  it("isolates an invalid workspace from the rest of the room", () => {
    const original = w.peekActive.bind(w);
    vi.spyOn(w, "peekActive").mockImplementation(id => { if (id === "a") throw new Error("internal secret"); return original(id); });
    const s = snapshot(); expect(s.agents.a.state).toBe("unknown"); expect(s.agents.b.state).toBe("idle"); expect(JSON.stringify(s)).not.toContain("internal secret");
  });
});
describe("conservative office display and stable identity", () => {
  it("does not display cached work or approval as current when disconnected", () => {
    expect(officeState({ state: "working" }, true)).toBe("unknown");
    expect(officeState({ state: "waiting" }, true)).toBe("unknown");
    expect(officeState(undefined, false)).toBe("unknown");
    expect(officeState({ state: "invented" }, false)).toBe("unknown");
  });
  it("expires snapshots after 12s using local receipt time, not server clock", () => {
    expect(officeIsStale({ at: 999999999, receivedAt: 1000 }, "", 13000)).toBe(false);
    expect(officeIsStale({ receivedAt: 1000 }, "", 13001)).toBe(true);
    expect(officeIsStale({ receivedAt: 1000 }, "network", 2000)).toBe(true);
    expect(officeIsStale(null, "", 1000)).toBe(true);
  });
  it("uses a deterministic small palette, including Unicode bot IDs", () => {
    for (const id of ["a", "b", "office-bot", "机器人"]) {
      expect(officePalette(id)).toBe(officePalette(id)); expect(officePalette(id)).toBeGreaterThanOrEqual(0); expect(officePalette(id)).toBeLessThan(4);
    }
  });
});


describe("robot scene data boundary", () => {
  it("does not invent demo bots or require a workspace", () => {
    expect(officeSceneData([]).agents).toEqual([]);
    expect(officeSceneData([{bot:{id:"a",name:"Boji"},info:null,state:"idle"}]).agents[0]).toMatchObject({id:"a",name:"Boji",kind:"robot",status:"idle",pending:0,isBoss:false});
  });
  it("preserves Bot identity across workspace switches", () => {
    const map = (workspace: string) => officeSceneData([{bot:{id:"a",name:"Boji"},info:{workspace:{id:workspace}},state:"working"}]).agents[0];
    expect(map("pc")).toEqual(map("server"));
  });
  it("shows real pending questions without inventing a task title", () => {
    const a=officeSceneData([{bot:{id:"a",name:"A"},info:{waiting:3},state:"waiting"}]).agents[0];
    expect(a.pending).toBe(3); expect(a.currentTask).toBe("");
  });
  it("hides stale approvals and uses an unknown rather than idle state", () => {
    const a=officeSceneData([{bot:{id:"a",name:"A"},info:{waiting:3},state:"unknown"}]).agents[0];
    expect(a.pending).toBe(0); expect(a.status).toBe("unknown");
  });
  it("does not turn nonblocking attention into approval", () => {
    const a=officeSceneData([{bot:{id:"a",name:"A"},info:{attention:4},state:"attention"}]).agents[0];
    expect(a.pending).toBe(0); expect(a.status).toBe("attention");
  });
  it("keeps all Bots, including offices larger than the desk count", () => {
    const input=Array.from({length:60},(_,i)=>({bot:{id:String(i),name:String(i)},info:null,state:"idle"}));
    expect(officeSceneData(input).agents).toHaveLength(60);
  });
});


describe("visual position checkpoints", () => {
  it("preserves bounded break and pool cooldown time across refresh", async () => {
    // @ts-expect-error Browser module is JavaScript.
    const { decodeOfficePositions, OFFICE_LAYOUT_ID } = await import("../ui/lib/office-positions.js");
    const base={id:'idle',mode:'idle',home:[0,0],x:20,y:16,spot:[4,0],breakRemaining:7.5,poolCooldown:245};
    const decode=(a:unknown)=>decodeOfficePositions(JSON.stringify({layout:OFFICE_LAYOUT_ID,at:10,agents:[a]}),20).idle;
    expect(decode(base)).toMatchObject({breakRemaining:7.5,poolCooldown:245});
    expect(decode({...base,breakRemaining:1e6,poolCooldown:-20})).toMatchObject({breakRemaining:60,poolCooldown:0});
  });
  it("round-trips only display positions", async () => {
    // @ts-expect-error Browser module is JavaScript.
    const { decodeOfficePositions, OFFICE_LAYOUT_ID } = await import("../ui/lib/office-positions.js");
    const a={id:"idle",mode:"idle",home:[3,2],x:16.5,y:15.5,spot:[16,15],until:10000};
    expect(decodeOfficePositions(JSON.stringify({layout:OFFICE_LAYOUT_ID,at:1000,agents:[a]}),2000)).toMatchObject({idle:a});
  });
  it("rejects stale, wrong-layout, oversized or malformed snapshots", async () => {
    // @ts-expect-error Browser module is JavaScript.
    const { decodeOfficePositions, OFFICE_LAYOUT_ID } = await import("../ui/lib/office-positions.js");
    for (const value of ["bad",JSON.stringify({layout:"old",at:1,agents:[]}),JSON.stringify({layout:OFFICE_LAYOUT_ID,at:1,agents:[]}),JSON.stringify({layout:OFFICE_LAYOUT_ID,at:1e9,agents:Array(257).fill({})})]) expect(decodeOfficePositions(value,1e9)).toEqual({});
  });
  it("drops untrusted coordinates and never restores task facts", async () => {
    // @ts-expect-error Browser module is JavaScript.
    const { decodeOfficePositions, OFFICE_LAYOUT_ID } = await import("../ui/lib/office-positions.js");
    const base={id:"a",mode:"idle",home:[3,2],x:1,y:1};
    const value=decodeOfficePositions(JSON.stringify({layout:OFFICE_LAYOUT_ID,at:10,agents:[{...base,x:-1},{...base,id:"b",mode:"execute"},{...base,id:"good",password:"fixture"}]}),20);
    expect(Object.keys(value)).toEqual(["good"]); expect(JSON.stringify(value)).not.toContain("password");
  });
});
