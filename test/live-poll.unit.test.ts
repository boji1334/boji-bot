import { afterEach, expect, it, vi } from "vitest";
// @ts-expect-error Browser-native module
import { subscribeLivePoll } from "../ui/lib/live-poll.js";
// @ts-expect-error Browser-native module
import { backgroundStatuses } from "../ui/lib/group-work.js";

vi.mock("../ui/lib/api.js", () => ({ api: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shares task reads, respects the fastest watcher and ignores aborted results on resume", async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", { onLine: true });
  let finish!: (value: number) => void;
  const load = vi.fn((signal: AbortSignal) => new Promise<number>(resolve => { finish = resolve; }));
  const first = vi.fn(), second = vi.fn();
  const off = subscribeLivePoll("shared", load, first, { interval: 5000 });
  const stop = subscribeLivePoll("shared", load, second, { interval: 3000 });
  await vi.advanceTimersByTimeAsync(8000);
  expect(load).toHaveBeenCalledTimes(1);
  finish(1);
  await vi.advanceTimersByTimeAsync(3000);
  expect(first).toHaveBeenCalledWith(1, undefined);
  expect(second).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(2);
  const late = finish;
  page.visibilityState = "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
  expect(load.mock.calls[1][0].aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(30000);
  expect(load).toHaveBeenCalledTimes(2);
  page.visibilityState = "visible";
  page.dispatchEvent(new Event("visibilitychange"));
  finish(3);
  late(2);
  stop();
  await vi.advanceTimersByTimeAsync(4999);
  expect(load).toHaveBeenCalledTimes(3);
  expect(first.mock.calls.map(([v]) => v)).toEqual([1, 3]);
  expect(second).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(load).toHaveBeenCalledTimes(4);
  off();
  expect(load.mock.calls[3][0].aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps handoffs visible without implying that queued or stopped jobs are running", () => {
  const work = { tasks: {} };
  const state = (status: string) => backgroundStatuses({ work, collaboration: { status: "active", runtime: { status } } });
  expect(state("reconciling")).toEqual([["backgroundWorking", "working"]]);
  expect(state("recovering")).toEqual([["backgroundWorking", "working"]]);
  expect(state("queued")).toEqual([["backgroundQueued", "idle"]]);
  expect(backgroundStatuses({work:{tasks:{external:1}}})).toEqual([["backgroundExternal","idle"]]);
  expect(state("waiting")).toEqual([["backgroundWaiting", "waiting"]]);
  expect(backgroundStatuses({ work, collaboration: { status: "stopped", stage: { settled: false } } }))
    .toEqual([["backgroundStopped", "idle"]]);
});
