import fs from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { BOT_AVATARS } from "../src/agent/settings.js";
// @ts-expect-error Browser-native JS helper.
import { officeAvatarDescriptor, officeAvatarSource } from "../ui/lib/office-avatars.js";
// @ts-expect-error Browser-native JS helper.
import { createOfficeAvatarCache, composeOfficeAvatar } from "../ui/lib/office-avatar-cache.js";
// @ts-expect-error Browser-native JS helper.
import { officeSceneData } from "../ui/lib/office.js";

// @ts-expect-error Browser-native JS renderer.
import registerTheme from "../ui/vendor/grokbot-visual-office/theme.js";

const src = fs.readFileSync("ui/components/avatar.js", "utf8");
const registry = Object.assign({}, ...["BOT_CHARS", "EXPERT_CHARS", "CUSTOM_CHARS"].map(name => {
  const block = src.match(new RegExp(`export const ${name} = (\\{[\\s\\S]*?\\n\\});`));
  if (!block) throw new Error("Missing avatar registry " + name);
  return runInNewContext("(" + block[1] + ")");
}));
const descriptor = (key = "blue") => officeAvatarDescriptor(key, registry[key]);
const fakeImage = () => ({ naturalWidth: 3584, naturalHeight: 448, src: "", decoding: "", onload: null as null | (() => void), onerror: null as null | (() => void), removeAttribute: vi.fn() });
const makeCanvas = () => {
  const data = new Uint8ClampedArray(96 * 96 * 4);
  for (let y = 5; y < 80; y++) for (let x = 4; x < 84; x++) data[(y * 96 + x) * 4 + 3] = 255;
  const context = { drawImage: vi.fn(), getImageData: () => ({ data }), beginPath: vi.fn(), moveTo: vi.fn(), quadraticCurveTo: vi.fn(), stroke: vi.fn(), arc: vi.fn(), fill: vi.fn() };
  return { width: 0, height: 0, getContext: () => context };
};

describe("workbench appearance uses existing Bot identities", () => {
  it.each(BOT_AVATARS)("uses existing %s artwork and a matching uniform", key => {
    const d = descriptor(key);
    expect(d.key).toBe(key); expect(d.color).toMatch(/^#[a-f0-9]{6}$/);
    expect(fs.existsSync("ui/" + d.src.slice("/amb/static/".length))).toBe(true);
    expect(d.portrait).toBe(key === "boji");
    expect(d.eyes).toEqual(registry[key].eyes || []);
    expect(d.r).toBe(registry[key].r || 0);
  });
  it("rejects unknown keys and arbitrary local or remote sources", () => {
    for (const key of ["../secret", "__proto__", "constructor", "https://fixture", "unknown"]) {
      expect(officeAvatarSource(key)).toBeNull(); expect(officeAvatarDescriptor(key, {})).toBeNull();
    }
  });
  it("keeps identity colours across state and workspace changes", () => {
    const appearance = () => descriptor("yellow");
    const map = (state: string, workspace: string) => officeSceneData([{ bot: { id: "same", name: "Same" }, info: { workspace }, state }], appearance).agents[0];
    for (const state of ["idle", "working", "waiting", "offline", "unknown"]) expect(map(state, "pc").avatar).toEqual(descriptor("yellow"));
    expect(map("offline", "server").color).toBe(map("working", "pc").color);
  });
  it("changing an avatar changes appearance without changing Bot or task facts", () => {
    const agents = [{ bot: { id: "a", name: "Boji" }, info: { waiting: 2 }, state: "waiting" }];
    const a = officeSceneData(agents, () => descriptor("blue")).agents[0];
    const b = officeSceneData(agents, () => descriptor("boji")).agents[0];
    expect(a.avatar.key).not.toBe(b.avatar.key);
    expect({ ...a, avatar: null, color: "" }).toEqual({ ...b, avatar: null, color: "" });
  });
});

describe("bounded lazy portrait cache", () => {
  it("shares one image request across Bots and animation frames", () => {
    const makeImage = vi.fn(fakeImage), cache = createOfficeAvatarCache({ makeImage });
    for (let i = 0; i < 600; i++) expect(cache.get(descriptor())).toBeNull();
    expect(makeImage).toHaveBeenCalledTimes(1); expect(cache.stats()).toMatchObject({ requests: 1, entries: 1, ready: 0 });
    cache.dispose();
  });
  it("composites layers and eyes once, trims transparency, and reuses two frames", () => {
    const image = fakeImage(), ready = vi.fn(), cache = createOfficeAvatarCache({ makeImage: () => image, makeCanvas, onReady: ready });
    cache.get(descriptor()); image.onload!();
    const texture = cache.get(descriptor());
    expect(texture).toMatchObject({ key: "blue", width: 80, height: 75 });
    expect(texture.open).not.toBe(texture.closed); expect(cache.stats().ready).toBe(1); expect(ready).toHaveBeenCalledOnce();
    expect(image.onload).toBeNull(); expect(image.onerror).toBeNull();
    cache.dispose(); expect(texture.open.width).toBe(1); expect(texture.closed.height).toBe(1);
  });
  it("reuses one unchanged frame for a custom portrait", () => {
    const texture = composeOfficeAvatar({ naturalWidth: 1280, naturalHeight: 1280 }, descriptor("boji"), makeCanvas);
    expect(texture.open).toBe(texture.closed);
  });
  it("failed assets fall back without a per-frame retry storm", () => {
    const image = fakeImage(), cache = createOfficeAvatarCache({ makeImage: () => image });
    cache.get(descriptor()); image.onerror!();
    for (let i = 0; i < 120; i++) expect(cache.get(descriptor())).toBeNull();
    expect(cache.stats()).toMatchObject({ failed: 1, requests: 1 }); cache.dispose();
  });
  it("rejects arbitrary URLs before making a request", () => {
    const makeImage = vi.fn(fakeImage), cache = createOfficeAvatarCache({ makeImage });
    expect(cache.get({ ...descriptor(), src: "https://fixture/portrait.png" })).toBeNull();
    expect(cache.get({ ...descriptor(), key: "../secret" })).toBeNull(); expect(makeImage).not.toHaveBeenCalled(); cache.dispose();
  });
  it("cancels pending loads and tolerates late callbacks and repeated disposal", () => {
    const image = fakeImage(), ready = vi.fn(), cache = createOfficeAvatarCache({ makeImage: () => image, onReady: ready });
    cache.get(descriptor()); const late = image.onload!; cache.dispose(); cache.dispose(); late();
    expect(image.removeAttribute).toHaveBeenCalledWith("src"); expect(ready).not.toHaveBeenCalled();
    expect(cache.stats()).toMatchObject({ disposed: true, entries: 0 }); expect(cache.get(descriptor())).toBeNull();
  });
  it("rejects malformed sprite dimensions before allocating textures", () => {
    for (const [naturalWidth, naturalHeight] of [[0, 0], [300, 400], [9000, 1125], [3584, 5000]]) expect(() => composeOfficeAvatar({ naturalWidth, naturalHeight }, descriptor(), makeCanvas)).toThrow("Invalid avatar texture");
  });
});

// A tiny raster recorder checks the actual garment layers, not just descriptors.
function dressedFrame(key: string, state: Record<string, unknown> = {}) {
  const pixels = new Map<string, string>();
  const calls: { color: string; x: number; y: number; w: number; h: number }[] = [];
  const c = {
    fillStyle: "", save: vi.fn(), restore: vi.fn(), translate: vi.fn(), scale: vi.fn(), drawImage: vi.fn(),
    fillRect(x: number, y: number, w: number, h: number) {
      calls.push({ color: this.fillStyle, x, y, w, h });
      for (let py = y; py < y + h; py++) for (let px = x; px < x + w; px++) pixels.set(`${px},${py}`, this.fillStyle);
    },
  };
  const appearance = descriptor(key), frame = { width: 80, height: 75, open: {}, closed: {} };
  const po = { themes: {} as Record<string, { drawCharacter: (...args: unknown[]) => { top: number; halfWidth: number } }> };
  registerTheme(po);
  const bounds = po.themes.default.drawCharacter(c, 32, 40, { kind: "robot", appearance, avatar: frame, color: appearance.color, pose: "stand", act: "", t: 2000, frame: 0, ...state });
  return { appearance, calls, c, bounds, pixel: (x: number, y: number) => pixels.get(`${32 + x},${40 + y}`) };
}

describe("dressed bodies preserve skin and robot shell separately", () => {
  it.each(BOT_AVATARS)("gives %s distinct fabric, trousers, footwear and exposed material", key => {
    const { material, clothes } = descriptor(key);
    expect(material.kind).toBe(key === "boji" ? "skin" : "shell");
    expect(["jacket", "knit", "coat", "apron"]).toContain(clothes.style);
    for (const color of [material.color, material.shade, ...Object.values(clothes).filter(v => typeof v === "string" && v.startsWith("#"))]) expect(color).toMatch(/^#[a-f0-9]{6}$/);
    expect(new Set([material.color, clothes.top, clothes.trousers, clothes.shoes]).size).toBe(4);
    expect(Object.isFrozen(material)).toBe(true); expect(Object.isFrozen(clothes)).toBe(true);
    const f = dressedFrame(key);
    // The same robot kind is used for Boji in the live engine; skin must still be peach.
    expect(f.pixel(-7, -7)).toBe(material.color);
    expect(f.pixel(-7, -8)).toBe(clothes.shirt);
    expect(f.pixel(-3, -10)).toBe(clothes.style === "apron" ? clothes.trim : clothes.top);
    expect(f.pixel(-3, -4)).toBe(clothes.trousers);
    expect(f.pixel(-4, -2)).toBe(clothes.shoes);
    expect(f.pixel(-4, -1)).toBe(clothes.sole);
    expect(f.c.drawImage).toHaveBeenCalledWith(expect.anything(), expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number));
    expect(f.bounds.halfWidth).toBeGreaterThanOrEqual(9);
  });
  it("matches expert shells instead of reusing accessory or UI accent colours", () => {
    for (const [key, color] of [["health", "#d2d9d4"], ["finance", "#29633e"], ["law", "#344361"], ["marketing", "#d9367a"]]) {
      const d = descriptor(key);
      expect(d.material.color).toBe(color); expect(d.material.color).not.toBe(d.color);
      expect(dressedFrame(key).pixel(-7, -7)).toBe(color);
    }
  });
  it("uses Boji's portrait skin, not his crown/identity gold, for hands and neck", () => {
    const f = dressedFrame("boji");
    expect(f.appearance.material.color).toBe("#f3c8a7");
    expect(f.appearance.material.color).not.toBe(f.appearance.color);
    expect(f.pixel(0, -12)).toBe(f.appearance.material.color);
    expect(f.pixel(5, -7)).toBe(f.appearance.material.color);
    expect(f.appearance.clothes.top).not.toBe(f.appearance.color);
  });
  it.each(BOT_AVATARS)("keeps %s fully dressed through every pose, action and direction", key => {
    const states = [
      { pose: "stand", act: "" }, { pose: "walk", act: "", frame: 1 },
      { pose: "sit", act: "type" }, { pose: "sit", act: "play" },
      { pose: "stand", act: "hand" }, { pose: "stand", act: "cheer" },
      { pose: "stand", act: "talk" }, { pose: "sit", act: "cup" },
      { pose: "sit", act: "read" }, { pose: "sleep", act: "" },
    ];
    for (const state of states) for (const flip of [false, true]) for (const back of [false, true]) {
      const f = dressedFrame(key, { ...state, flip, back }), colors = f.calls.map(call => call.color);
      for (const color of [f.appearance.clothes.top, f.appearance.clothes.trousers, f.appearance.clothes.shoes, f.appearance.material.color]) expect(colors).toContain(color);
      expect(f.calls.every(call => call.w > 0 && call.h > 0)).toBe(true);
      expect(f.calls.length).toBeLessThan(100);
    }
  });
  it("keeps raised hands as skin while the raised forearm stays clothed", () => {
    const f = dressedFrame("boji", { act: "hand" });
    expect(f.pixel(5, -20)).toBe(f.appearance.material.color);
    expect(f.pixel(5, -18)).toBe(f.appearance.clothes.shirt);
    expect(f.pixel(5, -15)).toBe(f.appearance.clothes.top);
  });
  it("mirrors skin, cuffs and shoes without changing the chosen outfit", () => {
    const a = dressedFrame("boji"), b = dressedFrame("boji", { flip: true });
    for (const [x, y] of [[-7, -7], [-7, -8], [-3, -4], [-4, -2]]) expect(b.pixel(-x - 1, y)).toBe(a.pixel(x, y));
  });
});
