import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error Native UI helper has no TypeScript declaration.
import { observeChatViewport, syncChatViewport } from "../ui/lib/chat-layout.js";
import fs from "node:fs";
afterEach(() => vi.unstubAllGlobals());
describe("chat dock layout", () => {
  it("tracks the actual viewport, follows only pinned readers and disconnects", () => {
    let changed: () => void = () => {};
    const observe = vi.fn(), disconnect = vi.fn();
    vi.stubGlobal("ResizeObserver", class { constructor(fn: () => void) { changed = fn; } observe = observe; disconnect = disconnect; });
    const transcript = {};
    const viewport = { clientHeight: 400, scrollTop: 100, scrollHeight: 500, firstElementChild: transcript }; let pinned = true;
    const stop = observeChatViewport(viewport, () => pinned);
    expect(observe).toHaveBeenCalledWith(viewport); expect(observe).toHaveBeenCalledWith(transcript);
    viewport.scrollHeight = 600; changed(); expect(viewport.scrollTop).toBe(600);
    pinned = false; viewport.scrollTop = 100; viewport.scrollHeight = 700; changed(); expect(viewport.scrollTop).toBe(100);
    pinned = true; viewport.scrollTop = 300; viewport.scrollHeight = 800; changed(); expect(viewport.scrollTop).toBe(800);
    stop(); expect(disconnect).toHaveBeenCalledTimes(1);
  });
  it("handles native scroll before resize delivery without losing a pinned reader", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const el = { clientHeight: 500, scrollHeight: 1000, scrollTop: 500 };
    let pinned = true; const stop = observeChatViewport(el, () => pinned);
    el.clientHeight = 350; syncChatViewport(el, () => pinned); expect(el.scrollTop).toBe(1000);
    el.scrollTop = 120; el.scrollHeight = 900; syncChatViewport(el, () => pinned); expect(el.scrollTop).toBe(120);
    pinned = false; el.scrollTop = 120; el.clientHeight = 450; syncChatViewport(el, () => pinned); expect(el.scrollTop).toBe(120);
    stop();
  });
  it("gracefully skips missing elements and older ResizeObserver implementations", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    expect(() => observeChatViewport(null, () => true)()).not.toThrow();
    expect(() => observeChatViewport({}, () => true)()).not.toThrow();
  });
  it("uses normal-flow docks for chat and group; isolates scroll controls from the dock", () => {
    for (const path of ["ui/screens/chat.js", "ui/screens/group.js"]) {
      const source = fs.readFileSync(path, "utf8");
      expect(source).toContain('<div class="chat-thread">');
      expect(source).toContain('observeChatViewport(scroller.current, () => stick.current)');
      expect(source.indexOf('class="chat-thread"')).toBeLessThan(source.indexOf('class="chat-scroll"'));
      expect(source.indexOf('class="chat-scroll"')).toBeLessThan(source.indexOf('class="composer-dock"'));
    }
    const css = fs.readFileSync("ui/css/chat.css", "utf8");
    expect(css).toMatch(/\.chat > \.composer-dock\s*\{[^}]*position: relative;[^}]*flex: none;/);
    expect(css).toContain('.chat-thread > .to-bottom { bottom: var(--space-3); }');
    expect(css).toContain('display: flex; flex-wrap: wrap; align-items: center;');
    const helper = fs.readFileSync("ui/lib/chat-layout.js", "utf8");
    expect(helper).not.toMatch(/setInterval|setTimeout|fetch\(/);
  });
});
