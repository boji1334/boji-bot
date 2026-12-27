import { describe, it, expect, vi } from "vitest";
// @ts-expect-error Browser-native UI projection.
import { composerDraftPreview, sameDraftPreview } from "../ui/lib/composer-draft-preview.js";
// @ts-expect-error Browser-native draft store.
import { composerDraftKey, createComposerDrafts, draftAttachment } from "../ui/lib/composer-drafts.js";
const key = composerDraftKey("chat", "fixture");
function fixture() {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) || null, setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k) };
  const files = { read: vi.fn(async () => new Map()), write: vi.fn(async () => {}) };
  const make = () => createComposerDrafts({ storage, files, namespace: "fixture", urls: {} });
  const store = make();
  const submit = (text = "已发送的问题", attachments: any[] = []) => { const sent = store.update(key, { text, attachments }); store.submitting(key, sent, { afterId: 20, texts: [text.trim()], at: 3000 }); return sent; };
  return { store, make, data, files, submit };
}
const user = (id: number, text = "已发送的问题", files: any[] = []) => ({ id, role: "user", content: text, files });
const file = (name = "draft.md") => draftAttachment(new File(["file contents"], name, { type: "text/markdown" }));
describe("lightweight sidebar draft summaries", () => {
  it.each([undefined, {}, { text: " \n\t " }, { attachments: [], skills: [] }])("hides truly empty drafts: %j", value => expect(composerDraftPreview(value)).toBeNull());
  it("normalizes multiline text without mutating the actual draft", () => { const value = { text: "  第一行\n\t第二行  ", attachments: [] }; expect(composerDraftPreview(value)).toEqual({ text: "第一行 第二行", attachments: 0, skills: 0 }); expect(value.text).toBe("  第一行\n\t第二行  "); });
  it("counts metadata-only attachments without hydrating files", () => expect(composerDraftPreview({ text: "", attachments: [{ pending: true, file: { name: "a.md" } }, { missing: true, file: { name: "b.png" } }] })).toEqual({ text: "", attachments: 2, skills: 0 }));
  it("covers file-only and skill-only drafts", () => { expect(composerDraftPreview({ attachments: [file()] })?.attachments).toBe(1); expect(composerDraftPreview({ skills: [{ path: "a" }] })?.skills).toBe(1); });
  it("bounds summaries without splitting Unicode characters", () => { const preview = composerDraftPreview({ text: "🌏".repeat(200) }); expect(Array.from(preview.text)).toHaveLength(140); expect(preview.text).toBe("🌏".repeat(140)); });
  it("ignores selection/restore bookkeeping when checking summary changes", () => { const a = composerDraftPreview({ text: "草稿", selection: null }), b = composerDraftPreview({ text: "草稿", selection: { start: 1 }, restoring: true }); expect(sameDraftPreview(a, b)).toBe(true); expect(sameDraftPreview(a, { ...b, attachments: 1 })).toBe(false); expect(sameDraftPreview(a, null)).toBe(false); });
});
describe("clearing only genuinely delivered draft attempts", () => {
  it("does not delete an unsent draft matching an existing message", () => { const f = fixture(); f.store.update(key, { text: "已发送的问题" }); f.store.reconcile(key, { messages: [user(21)] }); expect(f.store.get(key).text).toBe("已发送的问题"); });
  it("does not guess delivery from history when its pre-send baseline was not loaded", () => { const f = fixture(), sent = f.store.update(key, { text: "已发送的问题" }); f.store.submitting(key, sent); f.store.reconcile(key, { messages: [user(21)] }); expect(f.store.get(key).text).toBe("已发送的问题"); });
  it("ignores earlier identical messages and assistant output", () => { const f = fixture(); f.submit(); f.store.reconcile(key, { messages: [user(20), { ...user(22), role: "assistant" }] }); expect(f.store.get(key).text).toBe("已发送的问题"); });
  it("reconciles an acknowledgement lost during chat navigation", () => { const f = fixture(); f.submit(); f.store.reconcile(key, { messages: [user(21)] }); expect(f.store.get(key).text).toBe(""); });
  it("reconciles across refresh with persisted revision numbers", () => { const f = fixture(); for (const text of ["一", "二", "三"]) f.store.update(key, { text }); f.submit(); const restored = f.make(); restored.reconcile(key, { messages: [user(21)] }); expect(restored.get(key).text).toBe(""); });
  it("keeps next-message typing after a lost acknowledgement", () => { const f = fixture(); f.submit(); f.store.update(key, { text: "下一条新草稿" }); f.make().reconcile(key, { messages: [user(21)] }); expect(f.make().get(key).text).toBe("下一条新草稿"); });
  it("does not erase a deliberately retyped identical draft", () => { const f = fixture(); f.submit(); f.store.update(key, { text: "" }); f.store.update(key, { text: "已发送的问题" }); f.store.reconcile(key, { messages: [user(21)] }); expect(f.store.get(key).text).toBe("已发送的问题"); });
  it("removes only submitted file identities and keeps a new attachment", () => { const f = fixture(), old = file(), next = file("new.md"); f.submit("已发送的问题", [old]); f.store.update(key, { text: "下一条", attachments: [old, next] }); f.store.reconcile(key, { messages: [user(21, "已发送的问题", [{ name: old.file.name, size: old.file.size }])] }); expect(f.store.get(key).text).toBe("下一条"); expect(f.store.get(key).attachments.map((x: any) => x.id)).toEqual([next.id]); });
  it("requires a real matching file record for attachment-only delivery", () => { const f = fixture(), attached = file(); f.submit("", [attached]); f.store.reconcile(key, { messages: [user(21, "")] }); expect(f.store.get(key).attachments).toHaveLength(1); f.store.reconcile(key, { messages: [user(22, "", [{ name: attached.file.name, size: attached.file.size }])] }); expect(f.store.get(key).attachments).toHaveLength(0); });
  it.each(["", "已发送的问题"])("recognizes saved inbound file references after refresh: %s", text => {
    const f = fixture(), attached = file("draft.md"); f.submit(text, [attached]);
    const restored = f.make(), actual = { name: "20261118-150000-abcdef-draft.md", path: "/workspace/inbox/20261118-150000-abcdef-draft.md", size: attached.file.size };
    restored.reconcile(key, { messages: [user(21, (text ? text + "\n" : "") + "[file draft.md -> inbox/20261118-150000-abcdef-draft.md]", [actual])] });
    expect(restored.get(key).text).toBe(""); expect(restored.get(key).attachments).toHaveLength(0);
  });
  it("rejects a similar prefix with arbitrary extra prose", () => { const f = fixture(), attached = file(); f.submit("已发送的问题", [attached]); f.store.reconcile(key, { messages: [user(21, "已发送的问题\nNot the same message", [{ name: attached.file.name, path: "/workspace/x", size: attached.file.size }])] }); expect(f.store.get(key).text).toBe("已发送的问题"); });
  it("keeps draft and sidebar marker if delivery failed", () => { const f = fixture(); f.submit(); f.store.reconcile(key, { messages: [] }); expect(composerDraftPreview(f.store.get(key))?.text).toBe("已发送的问题"); });
  it("accepts a genuine new live turn but rejects the previous live turn", () => { const f = fixture(), sent = f.store.update(key, { text: "已发送的问题" }); f.store.submitting(key, sent, { afterId: 20, liveIds: ["old"], at: 3000 }); f.store.reconcile(key, { live: [{ id: "old", startedAt: 3000, userText: "已发送的问题" }] }); expect(f.store.get(key).text).toBe("已发送的问题"); f.store.reconcile(key, { live: [{ id: "new", startedAt: 3001, userText: "已发送的问题" }] }); expect(f.store.get(key).text).toBe(""); });
  it("explicit acceptance retires receipts so a new identical draft survives", () => { const f = fixture(), sent = f.submit(); f.store.accept(key, sent); f.store.update(key, { text: "已发送的问题" }); f.store.reconcile(key, { messages: [user(21)] }); expect(f.store.get(key).text).toBe("已发送的问题"); });
  it("reading/subscribing to sidebar metadata never reads file bytes", () => { const f = fixture(); f.submit("", [file()]); const restored = f.make(); composerDraftPreview(restored.get(key)); restored.subscribe(key, () => {}); expect(f.files.read).not.toHaveBeenCalled(); });
});
