import { describe, expect, it, vi } from "vitest";
// @ts-expect-error Browser-native draft transaction store.
import { createComposerDrafts, composerDraftKey, draftAttachment } from "../ui/lib/composer-drafts.js";
// @ts-expect-error Browser-native delivery classifier.
import { isChatDeliveryUncertain } from "../ui/lib/composer-delivery.js";
const a = composerDraftKey("chat", "A"), b = composerDraftKey("chat", "B");
function fixture() {
  const data = new Map<string, string>(), rows = new Map<string, any>();
  const storage = { getItem: (key: string) => data.get(key) || null, setItem: (key: string, value: string) => data.set(key, value), removeItem: (key: string) => data.delete(key) };
  const files = { read: vi.fn(async (keys: string[]) => new Map(keys.map(k => [k, rows.get(k)]))), write: vi.fn(async (added: any[], removed: string[]) => { for (const [key, file] of added) rows.set(key, { blob: file, name: file.name, type: file.type, lastModified: file.lastModified }); removed.forEach(key => rows.delete(key)); }) };
  const urls = { createObjectURL: vi.fn(() => "blob:fixture-" + Math.random()), revokeObjectURL: vi.fn() };
  const make = () => createComposerDrafts({ storage, files, urls, namespace: "submit-fixture" }), store = make();
  const begin = (text = "我发现数据好像都下降了，没错吧。", attachments: any[] = [], skills: any[] = []) => {
    const snapshot = store.update(a, { text, attachments, skills, selection: { start: 2, end: 3, direction: "backward" } });
    const id = store.submitting(a, snapshot, { detach: true, afterId: 20, at: 3000 }); return { id, snapshot };
  };
  return { data, rows, storage, files, urls, make, store, begin };
}
const attachment = (name = "中文计划.md", type = "text/markdown") => draftAttachment(new File(["真实文件字节\nfixture"], name, { type, lastModified: 123 }));
describe("immediate transactional composer submission", () => {
  it("detaches text, skills, files and selection synchronously, before any acknowledgement", () => {
    const f = fixture(); f.begin("发送内容", [attachment()], [{ name: "check", path: "/check" }]);
    expect(f.store.get(a)).toMatchObject({ text: "", skills: [], attachments: [], selection: null, recoveries: [] });
  });
  it("keeps in-flight file bytes and object URLs until acceptance", async () => {
    const f = fixture(), file = attachment("图.png", "image/png"); const { id } = f.begin("发送", [file]); await f.store.flush(a);
    expect(f.rows.size).toBe(1); expect(f.urls.revokeObjectURL).not.toHaveBeenCalled();
    f.store.accept(a, id); await f.store.flush(a); expect(f.rows.size).toBe(0); expect(f.urls.revokeObjectURL).toHaveBeenCalledTimes(1);
  });
  it("restores the exact original draft on a definite rejection", () => {
    const f = fixture(), skills = [{ name: "audit", path: "/audit" }], file = attachment(); const { id } = f.begin("  原始内容\n第二行  ", [file], skills);
    f.store.reject(a, id); expect(f.store.get(a)).toMatchObject({ text: "  原始内容\n第二行  ", skills, selection: { start: 2, end: 3, direction: "backward" }, recoveries: [] });
    expect(f.store.get(a).attachments[0].file).toBe(file.file);
  });
  it("does not overwrite newer typing on rejection and explicitly recovers by appending", () => {
    const f = fixture(), { id } = f.begin("发送失败的内容"); f.store.update(a, { text: "下一条新草稿" }); f.store.reject(a, id);
    expect(f.store.get(a).text).toBe("下一条新草稿"); expect(f.store.get(a).recoveries).toEqual([{ id, text: "发送失败的内容", attachments: 0, uncertain: false }]);
    expect(f.store.restore(a, id)).toBe(true); expect(f.store.get(a).text).toBe("下一条新草稿\n\n发送失败的内容");
  });
  it("keeps newer skills and files on failure; recovery merges without overwriting", () => {
    const f = fixture(), old = attachment(), next = attachment("next.md"), { id } = f.begin("old", [old], [{ name: "old", path: "/old" }]);
    f.store.update(a, { text: "next", skills: [{ name: "next", path: "/next" }], attachments: [next] }); f.store.reject(a, id);
    expect(f.store.get(a).attachments.map((x: any) => x.id)).toEqual([next.id]); f.store.restore(a, id);
    expect(f.store.get(a).attachments.map((x: any) => x.id)).toEqual([next.id, old.id]); expect(f.store.get(a).skills.map((s: any) => s.path)).toEqual(["/next", "/old"]);
  });
  it("does not resurrect failed text after a deliberate newer edit followed by clearing", () => {
    const f = fixture(), { id } = f.begin(); f.store.update(a, { text: "new" }); f.store.update(a, { text: "" }); f.store.reject(a, id);
    expect(f.store.get(a).text).toBe(""); expect(f.store.get(a).recoveries).toHaveLength(1);
  });
  it("retains an uncertain send as a backup, never automatically prefilling or replaying it", () => {
    const f = fixture(), { id } = f.begin(); f.store.reject(a, id, { uncertain: true });
    expect(f.store.get(a).text).toBe(""); expect(f.store.get(a).recoveries[0].uncertain).toBe(true); expect(f.make().get(a).recoveries[0].id).toBe(id);
  });
  it("refresh preserves an in-flight backup but not the sent text in the active input", () => {
    const f = fixture(), { id } = f.begin(); const next = f.make();
    expect(next.get(a).text).toBe(""); expect(next.get(a).recoveries).toMatchObject([{ id, uncertain: true }]); next.accept(a, id); expect(next.get(a).recoveries).toEqual([]);
  });
  it("restores File bytes and Unicode metadata from an in-flight backup after refresh", async () => {
    const f = fixture(), original = attachment("截图.png", "image/png"), { id } = f.begin("备份", [original]); await f.store.flush(a);
    expect([...f.data.values()].join()).not.toContain("真实文件字节"); const next = f.make(); await next.load(a); next.restore(a, id);
    const restored = next.get(a).attachments[0]; expect(restored.file).toBeInstanceOf(File); expect(restored.file.name).toBe(original.file.name); expect(await restored.file.text()).toBe(await original.file.text()); expect(restored.url).toMatch(/^blob:/);
  });
  it("can restore before hydration without duplicating or losing the attachment", async () => {
    const f = fixture(), { id } = f.begin("待恢复", [attachment()]); await f.store.flush(a); const next = f.make(); next.restore(a, id); expect(next.get(a).restoring).toBe(true); await next.load(a);
    expect(next.get(a).attachments).toHaveLength(1); expect(next.get(a).attachments[0].file).toBeInstanceOf(File); expect(next.get(a).restoring).toBe(false);
  });
  it("late acceptance preserves a new draft including an identical retyped sentence", () => {
    const f = fixture(), { id, snapshot } = f.begin(); f.store.update(a, { text: snapshot.text }); f.store.accept(a, id); expect(f.store.get(a).text).toBe(snapshot.text);
  });
  it("late rejection after acceptance is harmless", () => {
    const f = fixture(), { id } = f.begin(); f.store.accept(a, id); f.store.update(a, { text: "next" }); f.store.reject(a, id); expect(f.store.get(a)).toMatchObject({ text: "next", recoveries: [] });
  });
  it("history delivery proof retires only the matching backup after navigation", () => {
    const f = fixture(), { snapshot } = f.begin(); f.store.update(a, { text: "new" }); f.store.update(b, { text: "other bot" });
    const next = f.make(); next.reconcile(a, { messages: [{ id: 21, role: "user", content: snapshot.text }] });
    expect(next.get(a)).toMatchObject({ text: "new", recoveries: [] }); expect(next.get(b).text).toBe("other bot");
  });
  it("does not assume attachments were delivered from matching prose alone", () => {
    const f = fixture(), file = attachment(); const { snapshot, id } = f.begin("附上报告", [file]);
    f.store.reject(a, id, { uncertain: true });
    const user = { id: 21, role: "user", content: snapshot.text };
    f.store.reconcile(a, { messages: [user, { ...user, id: 22, files: [{ name: "another.md", size: file.file.size }] }] });
    expect(f.store.get(a).recoveries).toHaveLength(1);
    f.store.reconcile(a, { messages: [{ ...user, id: 23, files: [{ name: file.file.name, size: file.file.size }] }] });
    expect(f.store.get(a).recoveries).toHaveLength(0);
  });
  it("recognizes a new acknowledged user interruption without relying on the parent text", () => {
    const f = fixture(), { snapshot, id } = f.begin("插入一条问题");
    f.store.reject(a, id, { uncertain: true });
    f.store.reconcile(a, { live: [{ id: "parent", startedAt: 1, userText: "前一轮", interruptions: [{ id: "child", startedAt: 3001, userText: snapshot.text }] }] });
    expect(f.store.get(a).recoveries).toHaveLength(0);
  });
  it("does not discard a definite failure backup when an unrelated matching message appears", () => {
    const f = fixture(), { snapshot, id } = f.begin(); f.store.update(a, { text: "new" }); f.store.reject(a, id);
    f.store.reconcile(a, { messages: [{ id: 21, role: "user", content: snapshot.text }] });
    expect(f.store.get(a).recoveries).toHaveLength(1);
  });
  it.each([undefined, 408, 499, 500, 502, 503, 504])("leaves the backup detached when HTTP %s could follow acceptance", status => {
    expect(isChatDeliveryUncertain({ status })).toBe(true);
  });
  it.each([400, 403, 413, 422, 429])("can restore on definite HTTP %s rejection", status => {
    expect(isChatDeliveryUncertain({ status })).toBe(false);
  });
  it("absent or old history never discards the in-flight backup", () => {
    const f = fixture(), { snapshot } = f.begin(); f.store.reject(a, f.store.get(a).recoveries[0]?.id, { uncertain: true }); const next = f.make();
    next.reconcile(a, { messages: [{ id: 20, role: "user", content: snapshot.text }] }); expect(next.get(a).recoveries).toHaveLength(1); expect(next.get(a).text).toBe("");
  });
  it("out-of-order acknowledgements retire exact receipts, not another draft", () => {
    const f = fixture(), first = f.begin("one"), second = f.begin("two"); f.store.update(a, { text: "three" }); f.store.accept(a, first.id);
    expect(f.make().get(a).recoveries.map((r: any) => r.id)).toEqual([second.id]); f.store.accept(a, second.id); expect(f.store.get(a).text).toBe("three");
  });
  it("acceptance after explicit recovery does not erase the recovered draft", () => {
    const f = fixture(), { id } = f.begin("recover"); f.store.reject(a, id, { uncertain: true }); f.store.restore(a, id); f.store.accept(a, id); expect(f.store.get(a).text).toBe("recover");
  });
  it("refuses an over-limit recovery without deleting its backup or current files", async () => {
    const f = fixture(), { id } = f.begin("old", [attachment()]); f.store.update(a, { attachments: Array.from({ length: 8 }, (_, i) => attachment(i + ".md")) }); f.store.reject(a, id);
    expect(f.store.restore(a, id)).toBe(false); await f.store.flush(a); expect(f.rows.size).toBe(9); expect(f.store.get(a).attachments).toHaveLength(8); expect(f.store.get(a).recoveries).toHaveLength(1);
  });
  it("does not delete an accepted file still referenced by a newer draft", async () => {
    const f = fixture(), file = attachment("image.png", "image/png"), { id, snapshot } = f.begin("old", [file]); f.store.update(a, { attachments: snapshot.attachments }); f.store.accept(a, id); await f.store.flush(a);
    expect(f.rows.size).toBe(1); expect(f.urls.revokeObjectURL).not.toHaveBeenCalled(); f.store.update(a, { attachments: [] }); await f.store.flush(a); expect(f.rows.size).toBe(0);
  });
  it("does not resurrect an accepted backup after delayed binary hydration", async () => {
    const f = fixture(), { id } = f.begin("old", [attachment("pic.png", "image/png")]); await f.store.flush(a);
    let finish: any; const read = f.files.read; f.files.read = vi.fn((keys: string[]) => new Promise(resolve => { finish = async () => resolve(await read(keys)); })) as any;
    const next = f.make(), pending = next.load(a); next.accept(a, id); await finish(); await pending; await next.flush(a);
    expect(next.get(a)).toMatchObject({ text: "", attachments: [], recoveries: [] }); expect(f.rows.size).toBe(0);
  });
  it("still retains in-memory content when local metadata storage is full", () => {
    const f = fixture(); f.storage.setItem = () => { throw Error("quota"); }; const { id } = f.begin("keep"); f.store.reject(a, id); expect(f.store.get(a)).toMatchObject({ text: "keep", error: "storage" });
  });
});
