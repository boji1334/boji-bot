import { describe, it, expect, vi } from "vitest";
// @ts-expect-error Browser-native draft store tested without a UI runtime.
import { createComposerDrafts, composerDraftKey, draftAttachment } from "../ui/lib/composer-drafts.js";
// @ts-expect-error Browser-native execution projection.
import { activeExecutionId, activityGroups } from "../ui/lib/reply-process.js";
const a = composerDraftKey("chat", "A"), b = composerDraftKey("chat", "B");
function fixture() {
  const metadata = new Map<string, string>(), rows = new Map<string, any>();
  const storage = { getItem: (k: string) => metadata.get(k) || null, setItem: (k: string, v: string) => metadata.set(k, v), removeItem: (k: string) => metadata.delete(k) };
  const files = { read: vi.fn(async (keys: string[]) => new Map(keys.map(k => [k, rows.get(k)]))), write: vi.fn(async (added: any[], removed: string[]) => { for (const [key, file] of added) rows.set(key, { blob: file, name: file.name, type: file.type, lastModified: file.lastModified }); removed.forEach(k => rows.delete(k)); }) };
  const urls = { createObjectURL: vi.fn(() => "blob:fixture-" + Math.random()), revokeObjectURL: vi.fn() };
  const options = { storage, files, urls, namespace: "test-tab" };
  return { ...options, rows, metadata, make: () => createComposerDrafts(options) };
}
const attach = (name = "研究计划.md", type = "text/markdown") => draftAttachment(new File(["中文文件内容\nline 2"], name, { type, lastModified: 123 }));
describe("conversation-owned unsent drafts", () => {
  it("isolates bot and group identities including punctuation", () => {
    expect(a).not.toBe(b); expect(composerDraftKey("chat", "A")).not.toBe(composerDraftKey("group", "A"));
    expect(composerDraftKey("chat:a", "b")).not.toBe(composerDraftKey("chat", "a:b"));
  });
  it("preserves independent text and actual files while switching conversations", () => {
    const f = fixture(), store = f.make(), file = attach();
    store.update(a, { text: "还没发送\n请保留", attachments: [file] }); store.update(b, { text: "另一会话" });
    expect(store.get(a).text).toBe("还没发送\n请保留"); expect(store.get(a).attachments[0].file).toBe(file.file);
    expect(store.get(b).text).toBe("另一会话"); expect(store.get(b).attachments).toEqual([]);
  });
  it("unsubscribing the mounted input does not discard attachments or URLs", () => {
    const f = fixture(), store = f.make(); store.update(a, { attachments: [attach("image.png", "image/png")] });
    const url = store.get(a).attachments[0].url, off = store.subscribe(a, vi.fn()); off();
    expect(store.get(a).attachments[0].url).toBe(url); expect(f.urls.revokeObjectURL).not.toHaveBeenCalled();
  });
  it("recovers Unicode text, selected skills and cursor selection after refresh", () => {
    const f = fixture(), store = f.make(), value = { text: "未发送草稿 🌏", skills: [{ name: "代码检查", path: "/skills/check.md" }], selection: { start: 2, end: 6, direction: "backward" } };
    store.update(a, value); expect(f.make().get(a)).toMatchObject(value);
  });
  it("restores File bytes and metadata via binary storage, never base64 JSON", async () => {
    const f = fixture(), store = f.make(), item = attach(); store.update(a, { attachments: [item] }); await store.flush(a);
    expect([...f.metadata.values()].join("")).not.toContain("中文文件内容");
    const next = f.make(); expect(next.get(a).restoring).toBe(true); await next.load(a);
    const restored = next.get(a).attachments[0].file;
    expect(restored).toBeInstanceOf(File); expect(await restored.text()).toBe(await item.file.text());
    expect([restored.name, restored.type, restored.lastModified]).toEqual([item.file.name, item.file.type, 123]);
    expect(next.get(a).restoring).toBe(false);
  });
  it("typing does not reserialize or rewrite attachment bytes", async () => {
    const f = fixture(), store = f.make(); store.update(a, { attachments: [attach()] }); await store.flush(a);
    for (let i = 0; i < 80; i++) store.update(a, { text: "typing " + i }); await store.flush(a);
    expect(f.files.write).toHaveBeenCalledTimes(1);
  });
  it("delayed file hydration does not overwrite new typing or selection", async () => {
    const f = fixture(), first = f.make(); first.update(a, { text: "old", attachments: [attach()] }); await first.flush(a);
    const actual = f.files.read; let finish: any;
    f.files.read = vi.fn((keys: string[]) => new Promise(resolve => { finish = async () => resolve(await actual(keys)); })) as any;
    const next = f.make(), pending = next.load(a); next.update(a, { text: "new while restoring", selection: { start: 4, end: 4 } });
    await finish(); await pending; expect(next.get(a)).toMatchObject({ text: "new while restoring", selection: { start: 4, end: 4 }, restoring: false });
    expect(next.get(a).attachments).toHaveLength(1);
  });
  it("a removed file does not reappear after delayed hydration", async () => {
    const f = fixture(), first = f.make(); first.update(a, { attachments: [attach("image.png", "image/png")] }); await first.flush(a);
    let resolveRead: any; const existing = new Map(f.rows); f.files.read = vi.fn(() => new Promise(resolve => { resolveRead = resolve; })) as any;
    const next = f.make(), pending = next.load(a); next.update(a, { attachments: [] }); resolveRead(existing); await pending; await next.flush(a);
    expect(next.get(a).attachments).toEqual([]); expect(f.urls.revokeObjectURL).toHaveBeenCalled();
  });
  it("clears only an acknowledged submission; failed or aborted sends retain the snapshot", () => {
    const f = fixture(), store = f.make(); store.update(a, { text: "send", attachments: [attach()] });
    const sent = store.get(a); expect(store.get(a)).toBe(sent); store.accept(a, sent);
    expect(store.get(a)).toMatchObject({ text: "", attachments: [], skills: [] }); expect(f.make().get(a).text).toBe("");
  });
  it("an old acknowledgement preserves new typing, selected skills and added files", () => {
    const f = fixture(), store = f.make(), first = attach(), second = attach("new.txt"); store.update(a, { text: "submitted", attachments: [first] });
    const sent = store.get(a); store.update(a, { text: "next draft", skills: [{ name: "new", path: "/new" }], attachments: [...sent.attachments, second] }); store.accept(a, sent);
    expect(store.get(a)).toMatchObject({ text: "next draft", skills: [{ name: "new", path: "/new" }] }); expect(store.get(a).attachments.map((f: any) => f.id)).toEqual([second.id]);
  });
  it("acceptance after navigation targets the original conversation, not another input", () => {
    const f = fixture(), store = f.make(); store.update(a, { text: "original" }); const sent = store.get(a); store.update(b, { text: "other" });
    store.accept(a, sent); expect(store.get(a).text).toBe(""); expect(store.get(b).text).toBe("other");
  });
  it("does not erase a new edit that happens to end with the same text", () => {
    const store = fixture().make(); store.update(a, { text: "same" }); const sent = store.get(a); store.update(a, { text: "different" }); store.update(a, { text: "same" }); store.accept(a, sent); expect(store.get(a).text).toBe("same");
  });
  it("attachment removal releases only its URL and deletes its persistent blob", async () => {
    const f = fixture(), store = f.make(), first = attach("1.png", "image/png"), second = attach("2.png", "image/png"); store.update(a, { attachments: [first, second] }); await store.flush(a);
    const value = store.get(a); store.update(a, { attachments: [value.attachments[1]] }); await store.flush(a);
    expect(f.rows.size).toBe(1); expect(f.urls.revokeObjectURL).toHaveBeenCalledWith(value.attachments[0].url); expect(f.make().get(a).attachments).toHaveLength(1);
  });
  it("shows an explicit recoverable warning for missing persisted files without losing text", async () => {
    const f = fixture(), first = f.make(); first.update(a, { text: "keep", attachments: [attach()] }); await first.flush(a); f.rows.clear();
    const next = f.make(); await next.load(a); expect(next.get(a)).toMatchObject({ text: "keep", error: "files", restoring: false }); expect(next.get(a).attachments[0].missing).toBe(true);
    next.update(a, { attachments: [] }); expect(next.get(a).error).toBe(""); expect(next.get(a).text).toBe("keep");
  });
  it("handles full or unavailable browser storage without losing in-memory drafts", async () => {
    const f = fixture(); f.storage.setItem = () => { throw Error("quota"); }; f.files.write = vi.fn(async () => { throw Error("quota"); });
    const store = f.make(); store.update(a, { text: "keep", attachments: [attach()] }); await store.flush(a); expect(store.get(a)).toMatchObject({ text: "keep", error: "storage" }); expect(store.get(a).attachments).toHaveLength(1);
  });
  it("creates collision-resistant restored and new attachment identities", () => { expect(attach().id).not.toBe(attach().id); });
});
describe("latest running execution highlight", () => {
  const groups = activityGroups([{ id: "past", kind: "tool", title: "bash", status: "ok" }, { id: "now", kind: "tool", title: "bash", status: "running" }]);
  it("highlights the actual latest running command", () => expect(activeExecutionId(groups, { live: true })).toBe("now"));
  it.each([{ live: false }, { live: true, stopping: true }, {}])("does not animate history or a stopping turn: %j", flags => expect(activeExecutionId(groups, flags)).toBeUndefined());
  it.each(["ok", "error"])("removes animation when the operation becomes %s", status => expect(activeExecutionId([{ ...groups[1], status }], { live: true })).toBeUndefined());
  it("does not manufacture a running record when none exists", () => expect(activeExecutionId([], { live: true })).toBeUndefined());
});


describe("group collaboration draft and exact delivery", () => {
  const group = composerDraftKey("group", "fixture");
  const collaboration = { assignments: { lead: { role: "lead", assignment: "Review" }, worker: { role: "worker", assignment: "Run" } } };
  const payload = { requestId: "fixture-request-0001", participants: Object.entries(collaboration.assignments).map(([botId, work]) => ({ botId, ...work })) };
  const text = "@Lead Review; @Worker Run";

  it("survives navigation and restores the exact payload and files after delivery is uncertain", async () => {
    const f = fixture(), store = f.make();
    store.update(group, { text, collaboration, attachments: [attach("fixture.csv")] });
    expect(f.make().get(group).collaboration).toEqual(collaboration);
    const id = store.submitting(group, store.get(group), { detach: true, collaboration: payload, afterId: 100 });
    store.reject(group, id, { uncertain: true }); await store.flush(group);
    const reload = f.make(); await reload.load(group);
    expect(reload.get(group).recoveries).toMatchObject([{ id, collaboration: true, uncertain: true }]);
    expect(reload.restore(group, id)).toBe(false);
    reload.reconcile(group, { messages: [{ id: 101, role: "user", content: text, groupCollaborationId: "another" }] });
    const receipt = reload.collaborationReceipt(group, id);
    expect(receipt).toMatchObject({ collaboration: payload, draft: { text, collaboration } });
    expect(await receipt.draft.attachments[0].file.text()).toContain("line 2");
    reload.update(group, { text: "another draft" }); reload.accept(group, id);
    expect(reload.get(group)).toMatchObject({ text: "another draft", collaboration: null, recoveries: [] });
  });

  it("restores definite failures as collaboration, never merges them with ordinary chat", () => {
    const store = fixture().make(); store.update(group, { text, collaboration });
    const id = store.submitting(group, store.get(group), { detach: true, collaboration: payload });
    store.update(group, { text: "fresh" }); store.reject(group, id);
    expect(store.restore(group, id)).toBe(false);
    store.update(group, { text: "" }); expect(store.restore(group, id)).toBe(true);
    expect(store.get(group)).toMatchObject({ text, collaboration });
    const another = store.submitting(group, store.get(group), { detach: true, collaboration: payload });
    store.reject(group, another); expect(store.get(group)).toMatchObject({ text, collaboration, recoveries: [] });
  });

  it("does not reconcile a normal send against an identically worded collaboration message", () => {
    const store = fixture().make(); store.update(group, { text });
    const id = store.submitting(group, store.get(group), { detach: true, afterId: 0 });
    store.reject(group, id, { uncertain: true });
    store.reconcile(group, { messages: [{ id: 1, role: "user", content: text, groupCollaborationId: "other" }] });
    expect(store.get(group).recoveries).toHaveLength(1);
    store.reconcile(group, { messages: [{ id: 2, role: "user", content: text }] });
    expect(store.get(group).recoveries).toHaveLength(0);
  });
});
