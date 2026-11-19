import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../src/store/db.js";
import { LiveTurns } from "../src/web/live.js";
import { opEvent } from "../src/web/sse-reply.js";
// @ts-expect-error Browser module is deliberately native JavaScript.
import { activityInRange, chronologicalItems, collapseRepeatedErrors, shownText, upsertInterruption } from "../ui/lib/chat-timeline.js";

const roots: string[] = [], stores: Store[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); for (const p of roots.splice(0)) { if (path.dirname(p) !== path.resolve(os.tmpdir())) throw new Error("Bad fixture path"); fs.rmSync(p, { recursive: true, force: true }); } });
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "boji-timeline-")); roots.push(root);
  const file = path.join(root, "db.sqlite"), store = new Store(file); stores.push(store);
  store.createBot({ id: "b", name: "Bot" }); const conv = store.ensureConversation("b", "web", "console");
  return { store, file, conv: conv.id, live: new LiveTurns(store) };
}
const marker = (id: string, n: number, extra = {}) => ({ id, startedAt: 200, userText: "hint-" + id, interimCount: n, text: "", fileCount: 0, ...extra });
const assistant = (extra = {}) => ({ kind: "msg", id: "a1", role: "assistant", text: "final", interim: ["red", "yellow"], at: 100, live: true, turn: "turn", ...extra });
const texts = (a: any[]) => a.filter(x => x.kind === "msg").map(x => [x.role, shownText(x)]);

describe('tool ownership across accepted input boundaries', () => {
  const step = (id: string, at: number, status = 'ok') => ({ id, at, status, kind: 'tool', title: 'bash' });
  it('keeps tool-only earlier work before the input and later work after it without mutating canonical activity', () => {
    const activity = [step('before', 100), step('after', 300)], a = assistant({ text: '', interim: [], activity, interruptions: [marker('1', 0)] });
    const original = JSON.stringify(a), rows = chronologicalItems([a]);
    expect(rows.map((r: any) => r.role)).toEqual(['assistant', 'user', 'assistant']);
    expect(rows[0].activity).toEqual([activity[0]]); expect(rows[2].activity).toEqual([activity[1]]);
    expect(rows[2].startedAt).toBe(200); expect(JSON.stringify(a)).toBe(original);
  });
  it('uses captured identities for same-millisecond calls and late tool results, across multiple prompts', () => {
    const activity = [step('old-running', 200, 'error'), step('between', 200), step('new', 200)];
    const markers = [marker('1', 0, { activityIds: ['old-running'] }), marker('2', 0, { activityIds: ['old-running', 'between'] })];
    const rows = chronologicalItems([assistant({ activity, interim: [], text: '', interruptions: markers })]);
    expect(rows.filter((r: any) => r.role === 'assistant').map((r: any) => r.activity.map((s: any) => s.id))).toEqual([['old-running'], ['between'], ['new']]);
    expect(rows[0].activity[0].status).toBe('error');
  });
  it('supports legacy persisted anchors using original tool start times, keeping every record exactly once', () => {
    const activity = [step('old', 150, 'error'), step('new', 250)], m = marker('legacy', 0);
    expect(activityInRange(activity, undefined, m).map((s: any) => s.id)).toEqual(['old']);
    expect(activityInRange(activity, m).map((s: any) => s.id)).toEqual(['new']);
  });
  it('does not replay pre-input work in a new, still-empty response', () => {
    const rows = chronologicalItems([assistant({ activity: [step('old', 100)], interim: [], text: '', interruptions: [marker('1', 0, { activityIds: ['old'] })] })]);
    expect(rows.at(-1).activity).toEqual([]); expect(rows.at(-1).steps).toBe(0); expect(rows.at(-1).live).toBe(true);
  });
  it('keeps the final error after the input while its earlier failed tool stays in its original segment', () => {
    const rows = chronologicalItems([assistant({ kind: 'error', text: 'connection lost', activity: [step('old', 100, 'error'), step('new', 300)], interim: [], interruptions: [marker('1', 0)] })]);
    expect(rows[0].activity[0].id).toBe('old'); expect(rows[1].role).toBe('user'); expect(rows[2].kind).toBe('error'); expect(rows[2].activity[0].id).toBe('new');
  });
});

describe('repeated error history projection',()=>{
 const error=(id:number,extra={})=>({kind:'error',id:'e'+id,text:'agent process exited',at:id*1000,...extra});
 it('folds identical adjacent errors while retaining all original records untouched',()=>{
  const input=Array.from({length:30},(_,i)=>error(i)),before=JSON.stringify(input),rows=collapseRepeatedErrors(input);
  expect(rows).toHaveLength(1);expect(rows[0].items).toEqual(input);expect(JSON.stringify(input)).toBe(before);
 });
 it.each([{kind:'msg',role:'user',id:'u',text:'continue'},error(2,{text:'different error'}),error(2,{interim:['real progress']}),error(2,{files:[{path:'report.md'}]}),error(2,{retry:'original request'})])('does not fold across meaningful output or actions: %j',middle=>{
  expect(collapseRepeatedErrors([error(1),middle,error(3)])).toHaveLength(3);
 });
 it('keeps distant errors and protected input anchors separate',()=>{
  expect(collapseRepeatedErrors([error(1),error(2,{at:600000})])).toHaveLength(2);expect(collapseRepeatedErrors([error(1),error(2)],new Set(['e1']))).toHaveLength(2);
 });
});

describe("chronological interrupted replies", () => {
  it("places earlier output, user hint and subsequent output in order without changing canonical input", () => {
    const a = assistant({ interruptions: [marker("hint", 1)] }); const json = JSON.stringify(a);
    const rows = chronologicalItems([a]);
    expect(texts(rows)).toEqual([["assistant", "red"], ["user", "hint-hint"], ["assistant", "yellow\n\nfinal"]]);
    expect(rows[0].live).not.toBe(true); expect(rows.at(-1).live).toBe(true); expect(rows.at(-1).id).toBe(a.id);
    expect(JSON.stringify(a)).toBe(json);
  });
  it("handles successive and identical hints, including empty gaps", () => {
    const m = [marker("1", 1, { userText: "same" }), marker("2", 1, { userText: "same" }), marker("3", 2)];
    expect(texts(chronologicalItems([assistant({ interruptions: m })]))).toEqual([["assistant", "red"], ["user", "same"], ["user", "same"], ["assistant", "yellow"], ["user", "hint-3"], ["assistant", "final"]]);
  });
  it("deduplicates live child inputs even when a database ID has already been assigned", () => {
    const m = marker("child", 1, { messageId: 7 });
    const rows = chronologicalItems([assistant({ interruptions: [m] }), { kind: "msg", id: "uchild", turn: "child", role: "user", text: m.userText }]);
    expect(texts(rows).filter(x => x[0] === "user")).toHaveLength(1);
  });
  it("replays saved history identically after refresh and keeps actual attachments", () => {
    const m = marker("child", 1, { messageId: 7 }); const files = [{ name: "notes.txt" }];
    const rows = chronologicalItems([{ kind: "msg", id: "m7", mid: 7, role: "user", text: m.userText, files }, assistant({ id: "m8", live: false, interruptions: [m] })]);
    expect(texts(rows)).toEqual([["assistant", "red"], ["user", m.userText], ["assistant", "yellow\n\nfinal"]]); expect(rows[1].files).toBe(files);
  });
  it('shows accepted attachment-only input directly from its anchor without duplicating files on a live child', () => {
    const files = [{ path: '/workspace/inbox/gpu.md', name: 'gpu.md' }], m = marker('file', 1, { userText: '', userFiles: files });
    const rows = chronologicalItems([assistant({ interruptions: [m] })]);
    expect(rows[1].role).toBe('user'); expect(rows[1].text).toBe(''); expect(rows[1].files).toEqual(files);
    const withChild = chronologicalItems([assistant({ interruptions: [m] }), { kind: 'msg', id: 'ufile', role: 'user', turn: 'file', text: '', files }]);
    expect(withChild.filter((r: any) => r.role === 'user')).toHaveLength(1); expect(withChild[1].files).toEqual(files);
  });
  it("splits cumulative streamed text once and tolerates a replaced startup placeholder", () => {
    expect(texts(chronologicalItems([assistant({ interim: [], text: "before after", interruptions: [marker("1", 0, { text: "before" })] })]))).toEqual([["assistant", "before"], ["user", "hint-1"], ["assistant", " after"]]);
    expect(texts(chronologicalItems([assistant({ interim: [], interruptions: [marker("1", 0, { text: "Starting agent..." })] })]))).toEqual([["user", "hint-1"], ["assistant", "final"]]);
  });
  it("does not repeat the final response when it equals the last interim", () => {
    expect(texts(chronologicalItems([assistant({ text: "yellow", interruptions: [marker("1", 1)] })]))).toEqual([["assistant", "red"], ["user", "hint-1"], ["assistant", "yellow"]]);
  });
  it("keeps delivered files on the correct side and errors after the latest input", () => {
    const rows = chronologicalItems([assistant({ kind: "error", text: "stopped", files: ["old", "new"], interruptions: [marker("1", 1, { fileCount: 1 })] })]);
    expect(rows[0].files).toEqual(["old"]); expect(rows.at(-1)).toMatchObject({ kind: "error", text: "stopped", interim: ["\n\nyellow"], files: ["new"] });
  });
  it("reconciles optimistic inputs across streams, including ACK arriving before the parent event", () => {
    let list = [{ ...marker("local", 1), userText: "same", optimisticId: "local", pending: false }];
    list = upsertInterruption(list, marker("server", 2, { userText: "same", messageId: 9 }));
    expect(list).toHaveLength(1); expect(list[0]).toMatchObject({ id: "server", interimCount: 2, messageId: 9, pending: false, confirmed: true });
    expect(upsertInterruption(list, marker("server2", 2, { userText: "same" }))).toHaveLength(2);
  });
  it("leaves ordinary history, unsteered queues and approvals in their original order", () => {
    const a = [assistant(), { kind: "prompt", id: "p" }, { kind: "msg", id: "u", role: "user", text: "queued" }];
    expect(chronologicalItems(a)).toEqual(a);
  });
});

describe("accepted input anchors in live and durable messages", () => {
  it('persists file-only accepted input by its exact message ID even when canonical text includes an inbox path', async () => {
    const { store, conv, live } = setup(), parent = live.start(conv, 'b', 'initial', 0);
    store.addMessage(conv, 'user', 'initial');
    const child = live.start(conv, 'b', '', 0); child.userFiles = [{ path: '/workspace/inbox/gpu.md', name: 'gpu.md', size: 26000 }];
    const uid = store.addMessage(conv, 'user', '[文件：inbox/gpu.md]', [], { files: ['/workspace/inbox/gpu.md'] });
    await child.apply({ type: 'text', text: 'accepted', ack: true, messageId: uid });
    expect(parent.snapshot().interruptions[0].userFiles).toEqual(child.userFiles);
    const mid = store.addMessage(conv, 'assistant', 'done'); await parent.apply({ type: 'stream.finish', text: 'done', messageId: mid });
    live.end(parent, 'done', {}); live.end(child, 'done', {});
    expect(store.listMessages(conv).at(-1)?.interruptions?.[0]).toMatchObject({ messageId: uid, userText: '[文件：inbox/gpu.md]', userFiles: child.userFiles });
    expect(live.list(conv)).toEqual([]);
  });
  it("captures the boundary at receipt, broadcasts it and retains it in reconnect snapshots", async () => {
    const { store, conv, live } = setup(); const t = live.start(conv, "b", "request", 0);
    store.addMessage(conv, "user", "request"); await t.apply({ type: "interim", text: "red" });
    await t.apply({ type: 'activity', step: { id: 'before', kind: 'tool', title: 'bash', status: 'running', at: Date.now() } });
    const child = live.start(conv, "b", "hint", 1), events: any[] = []; t.subscribe((e, d) => events.push([e, d]));
    await t.apply({ type: 'activity', step: { id: 'after', kind: 'tool', title: 'bash', status: 'ok', at: Date.now() } });
    await t.apply({ type: "interim", text: "yellow arrived while steering" });
    const uid = store.addMessage(conv, "user", "hint"); await child.apply({ type: "text", text: "ack", ack: true, messageId: uid });
    expect(t.snapshot().interruptions).toEqual([expect.objectContaining({ id: child.id, interimCount: 1, messageId: uid, activityIds: ['before'] })]);
    expect(events.filter(([e]) => e === "interruption")).toHaveLength(1);
    await child.apply({ type: "text", text: "ack", ack: true, messageId: uid }); expect(t.interruptions).toHaveLength(1);
    const mid = store.addMessage(conv, "assistant", "final", [], { interim: t.interim }); await t.apply({ type: "stream.finish", text: "final", messageId: mid });
    live.end(t, "done", {}); live.end(child, "done", {});
    expect(store.listMessages(conv).at(-1)?.interruptions?.[0].messageId).toBe(uid);
    expect(store.listMessages(conv).at(-1)?.interruptions?.[0].activityIds).toEqual(['before']);
    expect(live.list(conv)).toEqual([]);
  });
  it("adds no timeline entry for a rejected steer or slash command", async () => {
    const { conv, live } = setup(); const t = live.start(conv, "b", "request", 0);
    const child = live.start(conv, "b", "queued", 0); await child.apply({ type: "stream.finish", text: "ordinary reply" });
    expect(t.snapshot().interruptions).toEqual([]); expect(live.start(conv, "b", "/status", 0).steerParent).toBeUndefined();
  });
  it("persists an already-running pre-upgrade turn with exact reply/content matching", async () => {
    const { conv, store, live } = setup(); const t = live.start(conv, "b", "", 0);
    await t.apply({ type: "interim", text: "red" }); const child = live.start(conv, "b", "hint", 0); store.addMessage(conv, "user", "hint");
    await child.apply({ type: "text", text: "ack", ack: true }); await t.apply({ type: "interim", text: "yellow" });
    store.addMessage(conv, "assistant", "final", [], { interim: t.interim }); await t.apply({ type: "stream.finish", text: "final" });
    live.end(t, "done", {}); expect(store.listMessages(conv).at(-1)?.interruptions).toHaveLength(1);
  });
  it("writes late accepted inputs even if completion raced their ACK", async () => {
    const { conv, store, live } = setup(); const t = live.start(conv, "b", "", 0);
    await t.apply({ type: "interim", text: "red" }); const child = live.start(conv, "b", "hint", 0); const uid = store.addMessage(conv, "user", "hint");
    const mid = store.addMessage(conv, "assistant", "final", [], { interim: t.interim }); await t.apply({ type: "stream.finish", text: "final", messageId: mid }); live.end(t, "done", {});
    await child.apply({ type: "text", text: "ack", ack: true, messageId: uid }); live.end(child, "done", {});
    expect(store.listMessages(conv).at(-1)?.interruptions?.[0].messageId).toBe(uid);
  });
  it("retains canonical rows and timestamps across reopen; rejects a target from another conversation", () => {
    const { conv, store, file } = setup(); const uid = store.addMessage(conv, "user", "hint"); const mid = store.addMessage(conv, "assistant", "answer");
    const before = store.listMessages(conv); store.setReplyInterruptions(conv, mid, [marker("1", 0, { messageId: uid })]);
    expect(() => store.setReplyInterruptions("other", mid, [])).toThrow(); store.close(); stores.splice(stores.indexOf(store), 1);
    const reopened = new Store(file); stores.push(reopened); const after = reopened.listMessages(conv);
    expect(after.map(({ interruptions, ...m }) => m)).toEqual(before); expect(after.at(-1)?.interruptions).toHaveLength(1);
  });
  it("keeps a just-completed reply visible when the next background wake registered before it was saved", async () => {
    const { conv, store, live } = setup();
    const first = live.start(conv, "b", "", 0), wake = live.start(conv, "b", "", 0);
    const mid = store.addMessage(conv, "assistant", "completed before this wake");
    await first.apply({ type: "stream.finish", text: "completed before this wake", messageId: mid });
    live.end(first, "done", {});
    expect(live.list(conv)).toEqual([wake]); expect(wake.afterMessageId).toBe(mid);
    expect(store.listMessages(conv).filter(m => m.id <= wake.afterMessageId)).toHaveLength(1);
  });
  it("advances the next wake cutoff for a pre-upgrade promise with no explicit reply ID or interruptions", async () => {
    const { conv, store, live } = setup();
    const first = live.start(conv, "b", "", 0), wake = live.start(conv, "b", "", 0);
    const mid = store.addMessage(conv, "assistant", "old completed", [], { interim: ["old progress"] });
    await first.apply({ type: "interim", text: "old progress" });
    await first.apply({ type: "stream.finish", text: "old completed" }); live.end(first, "done", {});
    expect(wake.afterMessageId).toBe(mid);
  });
  it("does not reveal queued user messages while advancing a completed reply's history cutoff", async () => {
    const { conv, store, live } = setup();
    const first = live.start(conv, "b", "request", 0), queued = live.start(conv, "b", "queued request", 0);
    const mid = store.addMessage(conv, "assistant", "previous result");
    await first.apply({ type: "stream.finish", text: "previous result", messageId: mid });
    live.end(first, "done", {}); expect(queued.afterMessageId).toBe(0);
  });
  it("marks ACKs on SSE without exposing internal IDs on ordinary text events", () => {
    expect(opEvent({ type: "text", text: "ack", ack: true, messageId: 3 })).toEqual(["text", { text: "ack", final: true, ack: true, messageId: 3 }]);
    expect(opEvent({ type: "stream.finish", text: "reply", messageId: 4 })).toEqual(["text", { text: "reply", final: true }]);
  });
});
