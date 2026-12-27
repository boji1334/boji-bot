import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error Browser modules have no TypeScript declarations.
import { publishedEntry, reserveReload } from "../ui/lib/web-release.js";
// @ts-expect-error Browser modules have no TypeScript declarations.
import { configReader, startWebSync, trackWrite } from "../ui/lib/web-sync.js";
// @ts-expect-error Browser modules have no TypeScript declarations.
import { createComposerDrafts, draftAttachment } from "../ui/lib/composer-drafts.js";

const snapshot = {
  "/modelflare": { mode: "managed", custom: true },
  "/status": { gateway: { state: "running" } },
  "/settings": { defaultModel: "first" },
  "/bots": { bots: [{ id: "a" }] },
};

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("web release detection", () => {
  it("requires both published same-origin assets and recognizes template-only revisions", () => {
    const html = '<link rel="stylesheet" href="/amb/static/built/styles-ABC12345.css" />' +
      '<meta name="amb-web-shell" content="0123456789abcdef" />' +
      '<script type="module" src="/amb/static/built/app-ABC12345.js"></script>';
    expect(publishedEntry(html)).toEqual({ script: "/amb/static/built/app-ABC12345.js", style: "/amb/static/built/styles-ABC12345.css", shell: "0123456789abcdef" });
    expect(publishedEntry(html.replace("/amb/", "https://example.org/amb/"))).toBeNull();
    expect(publishedEntry(html.replace("app-ABC12345.js", "main.js"))).toBeNull();
    expect(publishedEntry("<html>Login</html>")).toBeNull();
  });

  it("prevents reload loops on stale proxies, including alternating versions", () => {
    const storage = new Map();
    vi.stubGlobal("sessionStorage", { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
    expect(reserveReload("a", 1)).toBe(true);
    expect(reserveReload("b", 5000)).toBe(false);
    expect(reserveReload("a", 70_000)).toBe(false);
    expect(reserveReload("b", 70_000)).toBe(true);
    vi.stubGlobal("sessionStorage", undefined);
    expect(reserveReload("c", 800_000)).toBe(false);
  });

  it("waits for file persistence and positive acceptance across conversation switches", async () => {
    const drafts = createComposerDrafts({ namespace: "tab", files: { write: async () => {} }, storage: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() } });
    const draft = drafts.update("group", { text: "draft", attachments: [draftAttachment(new File(["content"], "a.txt"))] });
    expect(drafts.canReload()).toBe(false);
    await drafts.flush("group");
    expect(drafts.canReload()).toBe(true);
    const receipt = drafts.submitting("group", draft, { detach: true });
    drafts.update("chat", { text: "new draft" });
    expect(drafts.canReload()).toBe(false);
    drafts.accept("group", receipt);
    await drafts.flush("group");
    expect(drafts.canReload()).toBe(true);
    const broken = createComposerDrafts({ storage: null });
    broken.update("chat", { text: "unsaved" });
    expect(broken.canReload()).toBe(false);
  });
});

describe("live configuration", () => {
  it("detects a provider model change without polling /models or chat history", async () => {
    let model = "a";
    const api = vi.fn(async (path: string) => path === "/bootstrap" ? { version: 1, data: snapshot } : { providers: [{ models: [model] }] });
    const read = configReader(api);
    const initial = await read();
    expect((await read()).sources).toEqual(initial.sources);
    model = "b";
    expect((await read()).sources).not.toEqual(initial.sources);
    expect(new Set(api.mock.calls.map(([path]) => path))).toEqual(new Set(["/bootstrap", "/custom-providers"]));
  });

  it("supports the core server without the entry proxy and retains preferences on a provider read failure", async () => {
    const api = vi.fn(async (path: string) => {
      if (path === "/bootstrap") throw Object.assign(new Error("missing"), { status: 404 });
      if (path === "/custom-providers") throw Error("offline");
      return snapshot[path as keyof typeof snapshot];
    });
    const read = configReader(api);
    expect(await read()).toMatchObject({ sources: null, settings: snapshot["/settings"] });
    await read();
    expect(api.mock.calls.filter(([path]) => path === "/bootstrap")).toHaveLength(1);
    expect(await configReader(async () => ({ version: 1, data: {} }))()).toBeNull();
  });

  it("discards a snapshot racing a local write, pauses while hidden and resumes on visibility", async () => {
    vi.useFakeTimers();
    const doc = Object.assign(new EventTarget(), { hidden: false, querySelector: () => null });
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("BroadcastChannel", undefined);
    let resolve!: (value: unknown) => void;
    const pending = new Promise(done => { resolve = done; });
    const result = { version: 1, data: { ...snapshot, "/modelflare": { mode: "external" } } };
    const api = vi.fn().mockResolvedValue(result).mockReturnValueOnce(pending);
    const apply = vi.fn();
    const stop = startWebSync({ api, apply, canReload: () => true });
    try {
      await vi.advanceTimersByTimeAsync(3000);
      await trackWrite("/settings", Promise.resolve({}));
      resolve(result);
      await vi.advanceTimersByTimeAsync(100);
      expect(apply).not.toHaveBeenCalled();
      doc.hidden = true;
      doc.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(45_000);
      expect(api).toHaveBeenCalledOnce();
      doc.hidden = false;
      doc.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(300);
      expect(apply).toHaveBeenCalledOnce();
    } finally { stop(); }
  });
});
