import { describe, expect, it, vi } from "vitest";
// @ts-expect-error The lazy Canvas engine is a browser-only JavaScript module.
import registerIso from "../ui/vendor/grokbot-visual-office/iso.js";
// @ts-expect-error The lazy Canvas engine is a browser-only JavaScript module.
import registerEngine from "../ui/vendor/grokbot-visual-office/engine.js";
// @ts-expect-error Browser layout has no separate TypeScript build.
import layout from "../ui/vendor/grokbot-visual-office/layout.js";

function fixture(initialPositions: Record<string, unknown> = {}) {
  const scene: any = {};
  registerIso(scene); registerEngine(scene);
  const engine = Object.create(scene.Engine.prototype);
  const block = new Uint8Array(layout.cols * layout.rows);
  for (let y = 0; y < layout.rows; y++) for (let x = 0; x < layout.cols; x++) if (layout.floor[y][x] === ".") block[y * layout.cols + x] = 1;
  for (const o of layout.objects) if (!o.seat) for (let y = o.y; y < o.y + (o.h || 1); y++) for (let x = o.x; x < o.x + (o.w || 1); x++) block[y * layout.cols + x] = 1;
  Object.assign(engine, { L: layout, block, hooks: { initialPositions, onPersist: vi.fn() }, chars: {}, _timers: new Set(), particles: [], t: 0, _active: false, openTiles: [], restSpots: [{ at: [20, 12], kind: "tea", face: [0, -1] }] });
  return engine;
}
const agent = (status: string) => ({ agents: [{ id: "checkpoint", name: "Checkpoint", status, pending: 0, seat: 1 }] });
const position = { id: "checkpoint", mode: "idle", home: [3, 2], x: 20.23, y: 12.39, spot: [20, 12], until: Date.now() + 15000 };

describe("paused scene position restoration", () => {
  it.each([false, true])("preserves sub-tile coordinates when live state arrives after unknown=%s", pending => {
    const e = fixture({ checkpoint: position });
    if (pending) e.setData(agent("unknown"), null);
    e.setData(agent("idle"), null);
    const c = e.chars.checkpoint;
    expect([c.x, c.y]).toEqual([position.x, position.y]);
    expect(c.path).toEqual([[20, 12]]);
    e._update(0);
    expect([c.x, c.y]).toEqual([position.x, position.y]);
    e.persist();
    expect(e.hooks.onPersist).toHaveBeenLastCalledWith([expect.objectContaining({ x: position.x, y: position.y, mode: "idle" })]);
    e._update(1);
    expect([c.x, c.y]).toEqual([20.5, 12.5]);
    expect(c.path).toEqual([]);
    expect(c.act).toBe("cup");
  });
  it("arrives immediately only when already at the destination centre", () => {
    const e = fixture();
    const c = { x: 20.5, y: 12.5, path: [] };
    const arrived = vi.fn();
    e._goto(c, [20, 12], arrived);
    expect(c.path).toEqual([]); expect(arrived).toHaveBeenCalledOnce();
  });
  it("does not restore obsolete work or a different desk as idle", () => {
    for (const saved of [{ ...position, mode: "work" }, { ...position, home: [3, 4] }]) {
      const e = fixture({ checkpoint: saved });
      e.setData(agent("unknown"), null); e.setData(agent("idle"), null);
      expect([e.chars.checkpoint.x, e.chars.checkpoint.y]).toEqual([20.5, 12.5]);
    }
  });
});
