import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GroupCollaboration } from "../src/core/group-collaboration.js";
import { GroupChats } from "../src/core/groups.js";
import { DEFAULT_SETTINGS } from "../src/agent/settings.js";
import { Store } from "../src/store/db.js";
import { TaskService, type TaskHost } from "../src/tasks/service.js";
import { collaborationArtifacts } from "../src/web/group-artifacts.js";
import { resolveGroupAttachment, storeGroupAttachments } from "../src/web/group-attachments.js";
import type { WorkspaceService } from "../src/workspaces/service.js";

const TEXT = "对比实验：@审阅 计划并验收；@执行甲 优化；@执行乙 复测；@交付 汇总。";
const roster = [
  { botId: "lead", role: "lead", assignment: "指定一项计划并核对回执" },
  { botId: "worker", role: "worker", assignment: "只运行指定优化" },
  { botId: "verify", role: "worker", assignment: "复测与对比" },
  { botId: "wrap", role: "wrap", assignment: "汇总交付" },
];
const TWO = "@审阅 计划并验收；@执行甲 优化。";
const spec = (participants = roster, requestId = "fixture-request-0001") => ({ requestId, participants });
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); };
const until = (condition: () => unknown) => vi.waitFor(() => expect(condition()).toBeTruthy(), { timeout: 1600, interval: 8 });

class Host implements TaskHost {
  readonly available = true;
  readonly prompts: (Parameters<TaskHost["prompt"]>[1] & { botId: string; id: string })[] = [];
  readonly stops: string[] = [];
  readonly cancels: string[] = [];
  online = true;
  constructor(readonly root: string) {}
  ready() { return this.online; }
  settings() { return DEFAULT_SETTINGS; }
  memoryPrefix() { return ""; }
  workspace(botId: string) { return path.join(this.root, botId); }
  async prompt(botId: string, input: Parameters<TaskHost["prompt"]>[1]) {
    const id = `prompt-${this.prompts.length + 1}`;
    this.prompts.push({ ...input, botId, id });
    return id;
  }
  async steer() { return false; }
  async stop(_botId: string, sessionId: string) { this.stops.push(sessionId); }
  async cancel(_botId: string, sessionId: string) { this.cancels.push(sessionId); }
  async quiet() { return { quiet: true }; }
}

let db: Store, root: string, host: Host, service: TaskService, controller: GroupCollaboration, groupId: string;
const dir = (id: string) => { const p = host.workspace(id); fs.mkdirSync(p, { recursive: true }); return fs.realpathSync(p); };
const revisions = new Map<string, number>();
const savedNotices = vi.fn<(e: {id:string;conversationId:string;messageId:number}) => void>();
let prepareGate: (() => Promise<void>) | undefined;
const mkController = (collaborationOnly = false) => {
  service = new TaskService({ store: db, host, defaultModel: () => "fixture-model", progressPollMs: 15,
    onChange: id => controller.taskChanged(id), allowCollaborationStart: task => controller.allowStart(task),
  });
  const artifacts = collaborationArtifacts({
    preflight: (id: string) => ({ id, revision: revisions.get(id) ?? 1, device: { kind: "local" } }),
    directory: (w: { id: string }) => dir(w.id), assertCurrent() {}, async transferFiles() {},
  } as unknown as WorkspaceService, root);
  controller = new GroupCollaboration({
    onSavedCompletion: savedNotices, store: db, tasks: service, available: () => true, binding: id => `${id}:${revisions.get(id) ?? 1}:test`, ...artifacts,
    prepare: async (...args) => { await prepareGate?.(); return artifacts.prepare(...args); },
  });
  controller.start(); service.start({ collaborationOnly });
};
const database = () => path.join(root, "fixture.sqlite");
const enabled = (value: boolean) => { db.updateGroup(groupId, { collaborationEnabled: value }); controller.groupChanged(groupId); };
const close = () => { controller.close(); service.stop(); db.close(); };
const current = () => db.collaboration.current(db.collaboration.latest(groupId)!.id)!;
const submitTwo = (files: string[] = []) => controller.submit(groupId, TWO, spec(roster.slice(0, 2)), files).job;
const latestStatus = () => controller.view(groupId)?.status;
const sourceFiles = () => storeGroupAttachments(root, groupId, [{ type: "file", name: "baseline.csv", data: Buffer.from("baseline,44.00\n") }]);
const snapshots = () => db.listGroupMessages(groupId).filter(m => m.role === "assistant" && m.groupCollaborationId);

/** Simulate the actual DSH event + tool bridge, without an agent or model. */
async function turn(n: number, args: object | undefined, options: { fixtures?: string[]; reason?: object; prior?: (p: Host["prompts"][number]) => void } = {}) {
  await until(() => host.prompts[n]);
  const p = host.prompts[n];
  const event = (type: string, data: object) => service.onEvent(p.botId, p.sessionId,
    { method: "session.event", params: { sessionId: p.sessionId, event: { type, time: Date.now(), data } } });
  service.onEvent(p.botId, p.sessionId, { method: "session.status", params: { sessionId: p.sessionId, status: "running" } });
  event("turn/start", { turn: n + 1 });
  event("user/message", { id: p.id, role: "user", content: [{ type: "text", text: p.text }] });
  for (const file of options.fixtures ?? []) fs.writeFileSync(path.join(p.folder, file), `${file}: verified fixture\n`);
  options.prior?.(p);
  if (args) expect(service.report({ state: "done", summary: `第${n + 1}份回执`, verification: `证据${n + 1}`, ...args, sessionId: p.sessionId, botId: p.botId }).error).toBeUndefined();
  event("turn/end", { turn: n + 1, reason: options.reason ?? { kind: "completed" } });
  service.onEvent(p.botId, p.sessionId, { method: "session.status", params: { sessionId: p.sessionId, status: "idle" } });
  await flush();
  return p;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "amb-group-collab-"));
  savedNotices.mockReset(); db = new Store(database()); host = new Host(root); revisions.clear(); prepareGate = undefined;
  for (const [id, name] of [["lead", "审阅"], ["worker", "执行甲"], ["verify", "执行乙"], ["wrap", "交付"], ["spectator", "旁观"]]) db.createBot({ id, name });
  groupId = db.createGroup("协作验收", ["lead", "worker", "verify", "wrap", "spectator"]).id;
  mkController();
});
afterEach(async () => {
  await flush(); close();
  if (path.dirname(fs.realpathSync(root)) !== fs.realpathSync(os.tmpdir()) || !path.basename(root).startsWith("amb-group-collab-")) throw Error("Unsafe fixture cleanup path");
  fs.rmSync(root, { recursive: true, force: true });
});

describe("group collaboration (actual store, task service and local attachments)", () => {
  it("dispatches the owner's graph directly and passes only the requested receipts and attachments", async () => {
    enabled(true);
    const participants = roster.map((p, i) => ({ ...p, role: "worker", dependsOn: [[], [], ["worker"], ["lead", "worker", "verify"]][i] }));
    const input = spec(participants);
    const { job } = controller.submit(groupId, TEXT, input, sourceFiles());
    await until(() => host.prompts.length === 2);
    expect(controller.submit(groupId, TEXT, input, [])).toMatchObject({ created: false, job: { id: job.id } });
    expect(host.prompts.map(p => p.botId)).toEqual(["lead", "worker"]);
    expect(controller.view(groupId)?.activity.filter(p => p.state === "pending").map(p => p.botId)).toEqual(["verify", "wrap"]);
    await turn(1, { summary: "B-result", files: ["b.csv"] }, { fixtures: ["b.csv"] });
    await until(() => host.prompts[2]);
    expect(host.prompts[2].botId).toBe("verify");
    expect(host.prompts[2].text).toContain("B-result");
    expect(host.prompts[2].text).toContain("b.csv");
    await turn(2, { summary: "C-verified" });
    expect(host.prompts).toHaveLength(3);
    await turn(0, { summary: "A-result" });
    const last = await turn(3, { summary: "summary-D" });
    expect(last.botId).toBe("wrap");
    for (const text of ["A-result", "B-result", "C-verified"]) expect(last.text).toContain(text);
    await until(() => latestStatus() === "completed");
    expect(snapshots()).toHaveLength(4);
    expect(savedNotices.mock.calls.filter(([e]) => e.id === "collaboration:" + job.id)).toHaveLength(1);
    expect(db.collaboration.steps(job.id).every(s => s.phase === "execute")).toBe(true);
  });

  it("rejects invalid dependencies before creating work and blocks successors after a failed worker", async () => {
    enabled(true);
    const input = (deps: string[]) => spec(roster.slice(0, 2).map((p, i) => ({ ...p, role: "worker", dependsOn: i ? deps : [] })));
    for (const deps of [["worker"], ["spectator"], ["lead", "lead"]]) {
      expect(() => controller.submit(groupId, TWO, input(deps), [])).toThrow("依赖");
    }
    expect(db.collaboration.latest(groupId)).toBeUndefined();
    controller.submit(groupId, TWO, input(["lead"]), []);
    await turn(0, { state: "failed", message: "failure" });
    await until(() => latestStatus() === "failed");
    expect(host.prompts).toHaveLength(1);
  });

  it("lets Orca finish an independent branch after failure and keeps the failed branch locked", async () => {
    enabled(true);
    const input = spec(roster.map((p, i) => ({ ...p, role: "worker", dependsOn: [[], [], ["worker"], ["lead"]][i] })));
    controller.submit(groupId, TEXT, input, []);
    await until(() => host.prompts.length === 2);
    const failed = host.prompts.findIndex(p => p.botId === "lead");
    await turn(failed, { state: "failed", message: "bad data" });
    expect(latestStatus()).toBe("active");
    await turn(1 - failed, { summary: "other result" });
    const last = await turn(2, { summary: "other checked" });
    expect(last.botId).toBe("verify");
    expect(last.text).toContain("other result");
    await until(() => latestStatus() === "failed");
    expect(host.prompts.some(p => p.botId === "wrap")).toBe(false);
    expect(controller.view(groupId)?.reason).toContain("bad data");
  });

  it("rehydrates a completed prerequisite and a queued dependent without repeating either", async () => {
    enabled(true);
    const input = spec(roster.slice(0, 2).map((p, i) => ({ ...p, role: "worker", dependsOn: i ? ["lead"] : [] })));
    const { job } = controller.submit(groupId, TWO, input, []);
    await until(() => host.prompts[0]);
    host.online = false;
    await turn(0, { summary: "already verified" });
    await until(() => db.collaboration.steps(job.id).length === 2 && db.latestRun(current().taskId)?.state === "queued");
    const predecessor = db.collaboration.steps(job.id)[0];
    close();
    db = new Store(database()); host = new Host(root); mkController();
    const next = await turn(0, { summary: "all finished" });
    expect(next.botId).toBe("worker");
    expect(next.text).toContain("already verified");
    await until(() => latestStatus() === "completed");
    expect(db.listRuns({ taskId: predecessor.taskId })).toHaveLength(1);
    expect(snapshots()).toHaveLength(2);
  });

  it("defaults off, starts nothing by toggling, and rejects invalid explicit @ assignments", async () => {
    expect(db.getGroup(groupId)?.collaborationEnabled).toBe(false);
    expect(() => submitTwo()).toThrow("打开");
    enabled(true); await flush();
    expect(host.prompts).toEqual([]);
    expect(controller.view(groupId)).toBeNull();
    expect(() => controller.submit(groupId, "@所有人", spec(), [])).toThrow("逐个");
    expect(() => controller.submit(groupId, TWO, spec(), [])).toThrow("两");
    expect(() => controller.submit(groupId, TWO, spec([roster[0], { ...roster[1], botId: "spectator" }]), [])).toThrow("只给已 @");
    expect(() => controller.submit(groupId, TWO, spec([roster[0], { ...roster[1], role: "wrap" }]), [])).toThrow("至少一位");
    db.updateBot("spectator", { name: "执行甲" });
    expect(() => submitTwo()).toThrow("同名");
    expect(db.listGroupMessages(groupId)).toEqual([]);
  });

  it("dispatches independent members together and wakes the lead once after out-of-order receipts", async () => {
    enabled(true);
    const { job } = controller.submit(groupId, TEXT, { ...spec(), parallel: true }, []);
    expect(controller.summary(groupId)?.runtime).toMatchObject({ status: "starting", restartCount: 0 });
    await turn(0, { handoff: "plan", next_action: "compare independent proposals" });
    await until(() => host.prompts.length === 3);
    expect(host.prompts.slice(1).map(p => p.botId).sort()).toEqual(["verify", "worker"]);
    await turn(2, { handoff: "result", summary: "second member arrived first" });
    const summary = controller.summary(groupId);
    expect(summary).not.toHaveProperty("activity");
    expect(summary).not.toHaveProperty("goal");
    expect(summary?.runtime).toMatchObject({
      status: "running", currentBotId: host.prompts[1].botId, currentRound: 1, currentPhase: "execute",
    });
    expect(controller.view(groupId)?.stage?.botId).toBe(summary?.runtime?.currentBotId);
    expect(host.prompts).toHaveLength(3);
    await turn(1, { handoff: "result", summary: "first member arrived last" });
    await until(() => host.prompts.length === 4);
    expect(host.prompts[3].botId).toBe("lead");
    expect(host.prompts[3].text).toContain("first member arrived last");
    expect(host.prompts[3].text).toContain("second member arrived first");
    for (const step of db.collaboration.steps(job.id)) controller.taskChanged(step.taskId);
    await turn(3, { handoff: "complete" });
    await turn(4, { handoff: "complete" });
    await until(() => latestStatus() === "completed");
    expect(controller.view(groupId)?.activity.map(s => s.state)).toEqual(Array(5).fill("done"));
    controller.stop(groupId, job.id);
    expect(controller.summary(groupId)?.runtime).toMatchObject({ status: "completed", lastError: "" });
    expect(host.prompts).toHaveLength(5);
  });

  it("notifies once per committed Bot handoff, with just one completion on the final receipt", async () => {
    enabled(true); const job = submitTwo();
    const notices: Array<{ id: string; conversationId: string; messageId: number; kind?: string; status?: string }> = [];
    savedNotices.mockImplementation(e => {
      expect(db.db.isTransaction).toBe(false);
      expect(db.getMessage(e.messageId)?.conversationId).toBe(e.conversationId);
      notices.push({ ...e, status: db.collaboration.get(job.id)?.status });
    });
    await turn(0, { handoff: "plan", next_action: "fixture plan" });
    await turn(1, { handoff: "result" });
    await turn(2, { handoff: "complete" }); await until(() => latestStatus() === "completed");
    // A repeated task change must not deliver any of the same receipts again.
    controller.taskChanged(current().taskId); await flush();
    const messages = snapshots();
    expect(notices.map(e => [e.status, e.kind])).toEqual([["active", "reply"], ["active", "reply"], ["completed", undefined]]);
    expect(notices.map(e => e.messageId)).toEqual(messages.map(m => m.id));
    expect(notices.map(e => e.conversationId)).toEqual(messages.map(m => m.conversationId));
    expect(new Set(notices.map(e => e.id)).size).toBe(3);
    expect(notices.at(-1)?.id).toBe(`collaboration:${job.id}`);
  });

  it("plans, serially executes in @ order, feeds verified files to review, loops beyond ordinary relay limits, then wraps once", async () => {
    enabled(true);
    const files = sourceFiles();
    const accepted = controller.submit(groupId, TEXT, spec([...roster].reverse()), files);
    const { job } = accepted;
    // Stage bookkeeping can advance updatedAt before an identical request is retried.
    expect(controller.preflight(groupId, TEXT, spec())).toMatchObject({ id: job.id, sourceId: job.sourceId, requestId: job.requestId });
    expect(controller.submit(groupId, TEXT, spec(), files)).toMatchObject({ created: false, job: { id: job.id } });
    expect(() => controller.submit(groupId, TEXT, spec(roster, "fixture-request-another"), [])).toThrow("已有");
    expect(db.listGroupMessages(groupId).filter(m => m.role === "user")).toHaveLength(1);
    expect(db.latestGroupCollaborationMessageId(groupId)).toBe(job.sourceId);
    const plan = await turn(0, { handoff: "plan", next_action: "训练方案 1，固定数据集" }, { prior: p => {
      expect(service.report({ botId: "worker", sessionId: p.sessionId, state: "done", summary: "伪造", handoff: "plan", verification: "x", next_action: "new" }).error).toBeTruthy();
      expect(service.report({ botId: p.botId, sessionId: p.sessionId, state: "done", summary: "只有一句话" }).error).toBeTruthy();
      expect(host.prompts).toHaveLength(1);
    } });
    expect(fs.readFileSync(path.join(plan.folder, "inputs", "01-baseline.csv"), "utf8")).toBe("baseline,44.00\n");
    let i = 1;
    for (let round = 1; round <= 4; round++) {
      const evidence = `round-${round}.csv`;
      const first = await turn(i++, { handoff: "result", files: [evidence] }, { fixtures: [evidence] });
      const second = await turn(i++, { handoff: "result" });
      expect(second.text).toContain(evidence);
      const review = await turn(i++, round === 4 ? { handoff: "complete" } : { handoff: "continue", next_action: `训练方案 ${round + 1}，固定数据集` });
      expect([first.botId, second.botId, review.botId]).toEqual(["worker", "verify", "lead"]);
      expect(review.text).toContain(evidence);
      expect(review.text).toContain("复测与对比");
      const published = snapshots().flatMap(m => m.files ?? []).find(f => path.basename(f) === evidence)!;
      expect(db.hasGroupAttachment(groupId, published)).toBe(true);
      expect(resolveGroupAttachment(root, groupId, published)?.path).toBe(published);
      const copy = fs.readdirSync(path.join(review.folder, "inputs")).find(f => f.endsWith(evidence))!;
      expect(fs.readFileSync(path.join(review.folder, "inputs", copy), "utf8")).toBe(`${evidence}: verified fixture\n`);
      // Subsequent edits to the executing bot's file cannot change the receipt.
      fs.writeFileSync(path.join(first.folder, evidence), "changed after delivery");
      expect(fs.readFileSync(published, "utf8")).toBe(`${evidence}: verified fixture\n`);
    }
    const wrap = await turn(i, { handoff: "complete" });
    expect(wrap.botId).toBe("wrap");
    expect(wrap.text).toContain("round-4.csv");
    await until(() => latestStatus() === "completed");
    expect(host.prompts).toHaveLength(14);
    expect(host.prompts.some(p => p.botId === "spectator")).toBe(false);
    expect(snapshots()).toHaveLength(14);
    expect(db.latestGroupCollaborationMessageId(groupId)).toBe(snapshots().at(-1)?.id);
    controller.taskChanged(current().taskId); await flush();
    expect(snapshots()).toHaveLength(14);
  });

  it("only considers a genuinely new proposal for the next round", async () => {
    enabled(true); submitTwo();
    await turn(0, { handoff: "plan", next_action: "固定 Seed - A1。" });
    await turn(1, { handoff: "result" });
    await turn(2, { handoff: "continue", next_action: "固定seed a1" });
    await until(() => latestStatus() === "blocked");
    expect(controller.view(groupId)?.reason).toContain("重复");
    expect(host.prompts).toHaveLength(3);
  });

  it("does not forward incomplete or unverifiable evidence", async () => {
    enabled(true); submitTwo();
    await turn(0, { handoff: "plan", next_action: "试验 A" });
    await turn(1, { handoff: "result", files: ["missing.csv"] });
    await until(() => latestStatus() === "blocked");
    expect(controller.view(groupId)?.reason).toContain("附件");
    expect(snapshots().at(-1)?.files).toBeUndefined();
    expect(savedNotices).toHaveBeenCalledTimes(1); // the accepted plan, not the missing delivery
    expect(host.prompts).toHaveLength(2);
  });

  it.each(["failed", "no receipt", "permission", "needs compute"])("stops without moving to the next stage: %s", async reason => {
    enabled(true); submitTwo();
    if (reason === "permission") revisions.set("worker", 2);
    await turn(0, reason === "failed" ? { state: "failed", message: "执行出错" } : reason === "no receipt" ? undefined
      : reason === "needs compute" ? { state: "needs_you", question: "要使用新算力吗？" } : { handoff: "plan", next_action: "试验 A" });
    await until(() => latestStatus() !== "active");
    expect(latestStatus()).toBe(reason === "failed" || reason === "no receipt" ? "failed" : "blocked");
    expect(controller.summary(groupId)?.runtime).toMatchObject({ status: latestStatus(), lastError: expect.any(String) });
    expect(controller.summary(groupId)?.runtime?.lastError).toBeTruthy();
    expect(host.prompts).toHaveLength(1);
  });

  it.each(["toggle", "stop", "member"])("stop via %s: keep running work alone and file a late receipt without relaying", async cause => {
    enabled(true); const job = submitTwo();
    await turn(0, { handoff: "plan", next_action: "试验 A" });
    await until(() => host.prompts[1]);
    if (cause === "toggle") enabled(false);
    else if (cause === "member") { db.updateGroup(groupId, { members: ["lead", "verify"] }); controller.groupChanged(groupId); }
    else expect(controller.stop(groupId, job.id)).toBe(true);
    expect(latestStatus()).toBe("stopped");
    const stopped = controller.summary(groupId)?.runtime;
    expect(stopped?.status).toBe("stopped");
    await turn(1, { handoff: "result", files: ["late.csv"] }, { fixtures: ["late.csv"] });
    await until(() => current().settled);
    expect(controller.summary(groupId)?.runtime).toEqual(stopped);
    expect(snapshots()).toHaveLength(2);
    expect(snapshots().at(-1)?.files?.[0]).toContain("late.csv");
    expect(savedNotices).toHaveBeenCalledTimes(1); // stopped/removed members cannot notify from a late receipt
    expect(host.stops).toHaveLength(0); expect(host.cancels).toHaveLength(0);
    expect(host.prompts).toHaveLength(2);
  });

  it("does not ask a stopped stage to poll its external job again", async () => {
    enabled(true); const job = submitTwo();
    await turn(0, { handoff: "plan", next_action: "试验 A" });
    await turn(1, { state: "progress", summary: "外部作业正在跑" }, { prior: () => controller.stop(groupId, job.id) });
    await until(() => current().settled);
    expect(latestStatus()).toBe("stopped");
    expect(host.prompts).toHaveLength(2);
    expect(host.stops).toEqual([]); expect(host.cancels).toEqual([]);
    expect(db.latestRun(current().taskId)?.outcome).toBe("stopped");
  });

  it("checks the group flag again after asynchronous attachment preparation", async () => {
    let release!: () => void, preparing = false;
    prepareGate = () => { preparing = true; return new Promise(resolve => { release = resolve; }); };
    enabled(true); submitTwo(sourceFiles());
    await until(() => preparing);
    enabled(false); release();
    await until(() => current().settled);
    expect(latestStatus()).toBe("stopped");
    expect(host.prompts).toEqual([]);
    expect(db.getTask(current().taskId)).toBeUndefined();
  });

  it("settles a stopped stage after its running bot and task are actually deleted", async () => {
    enabled(true); submitTwo(); await until(() => host.prompts[0]);
    controller.botRemoving("lead"); service.dropBot("lead"); await flush();
    expect(current().settled).toBe(false);
    db.deleteBot("lead"); controller.botRemoved("lead"); controller.groupChanged(groupId);
    await until(() => current().settled);
    expect(db.collaboration.pending()).toEqual([]);
    expect(host.prompts).toHaveLength(1);
  });

  it.each(["queued", "running"])("restarts safely with a %s stage persisted in SQLite", async state => {
    host.online = state !== "queued";
    enabled(true); const job = submitTwo();
    await until(() => db.latestRun(current().taskId)?.state === state);
    const taskId = current().taskId;
    await flush(); close();
    savedNotices.mockReset(); db = new Store(database()); host = new Host(root); mkController();
    controller.start();
    expect(controller.summary(groupId)?.runtime).toMatchObject({ status: "recovering", restartCount: 1, currentTaskId: taskId });
    expect(controller.preflight(groupId, TWO, spec(roster.slice(0, 2)))?.id).toBe(job.id);
    if (state === "queued") {
      await until(() => host.prompts[0]);
      expect(host.prompts[0].sessionId).toBe(`task-${taskId}`);
      expect(db.listRuns({ taskId })).toHaveLength(1);
    } else {
      await until(() => latestStatus() === "blocked");
      expect(host.prompts).toHaveLength(0);
      expect(db.listRuns({ taskId }).map(r => r.outcome)).toEqual(["interrupted"]);
    }
  });

  it("on a cold restore starts collaboration only, preserving archived tasks and rule scheduling", async () => {
    host.online = false;
    const conv = db.ensureConversation("lead", "web", "archived");
    const archive = (title: string) => service.create({ botId: "lead", conversationId: conv.id, title, brief: title }).task!;
    const running = archive("archived running task"), queued = archive("archived queued task");
    db.updateRun(db.latestRun(running.id)!.id, { state: "running", startedAt: 123 });
    const before = [running, queued].map(t => db.latestRun(t.id));
    await flush(); close();
    savedNotices.mockReset(); db = new Store(database()); host = new Host(root); mkController(true);
    const schedule = vi.spyOn(db, "dueRules");
    service.fireDue();
    expect(schedule).not.toHaveBeenCalled();
    expect(before).toEqual([running, queued].map(t => db.latestRun(t.id)));
    expect(host.prompts).toEqual([]);
    enabled(true); submitTwo();
    await turn(0, { handoff: "plan", next_action: "fixture plan" });
    await turn(1, { handoff: "result" });
    await turn(2, { handoff: "complete" });
    await until(() => latestStatus() === "completed");
    expect(host.prompts).toHaveLength(3);
    expect([running, queued].map(t => db.latestRun(t.id))).toEqual(before);
  });

  it("keeps a normal @ conversation separate while a collaboration is progressing", async () => {
    enabled(true); submitTwo(); await turn(0, { handoff: "plan", next_action: "试验 A" });
    const addressed: string[] = [];
    const ordinary = new GroupChats({ store: db, runTurn: async (botId, _group, input) => {
      expect(input).toContain("普通问题");
      expect(input).not.toContain("第1份回执");
      expect(input).not.toContain(TWO);
      addressed.push(botId); return "普通回复";
    } });
    ordinary.send(groupId, "@旁观 普通问题");
    await until(() => addressed.length === 1);
    expect(addressed).toEqual(["spectator"]);
    expect(controller.view(groupId)).toMatchObject({ status: "active", stage: { botId: "worker", phase: "execute" } });
    expect(db.listGroupMessages(groupId).some(m => m.content.includes("普通问题") && !m.groupCollaborationId)).toBe(true);
  });
});
