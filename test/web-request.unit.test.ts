import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error Browser module is intentionally exercised directly.
import { requestJson, RequestTimeoutError } from "../ui/lib/json-request.js";
const json = (status = 200, body: unknown = { ok: true }) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const stalled = (_url: unknown, opts: RequestInit) => new Promise((_resolve, reject) => opts.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
describe("bounded UI JSON reads", () => {
  it("preserves body, headers and HTTP errors for the API wrapper", async () => {
    const fetcher = vi.fn().mockResolvedValue(json(401, { error: "sign in" })); vi.stubGlobal("fetch", fetcher);
    const r = await requestJson("/fixture", { headers: { "x-amb-lang": "zh-CN" } });
    expect(r.response.status).toBe(401); expect(r.data).toEqual({ error: "sign in" }); expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1].headers).toEqual({ "x-amb-lang": "zh-CN" });
  });
  it.each([408, 502, 503, 504])("recovers from a transient %s read", async status => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(status)).mockResolvedValueOnce(json()); vi.stubGlobal("fetch", fetcher);
    expect((await requestJson("/fixture", {}, { retryDelays: [1] })).response.status).toBe(200); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("returns a persistent HTTP failure only after five retries", async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(json(503))); vi.stubGlobal("fetch", fetcher);
    vi.useFakeTimers();
    const result = requestJson("/fixture");
    await vi.runAllTimersAsync();
    expect((await result).response.status).toBe(503); expect(fetcher).toHaveBeenCalledTimes(6);
  });
  it.each([400, 401, 403, 404, 409, 429, 500])("does not retry HTTP %s", async status => {
    const fetcher = vi.fn().mockResolvedValue(json(status)); vi.stubGlobal("fetch", fetcher);
    expect((await requestJson("/fixture")).response.status).toBe(status); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("recovers one dropped connection without an unbounded retry loop", async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(json()); vi.stubGlobal("fetch", fetcher);
    expect((await requestJson("/fixture", {}, { retryDelays: [1] })).data).toEqual({ ok: true }); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("stops a stalled GET with a timeout after at most two attempts", async () => {
    vi.useFakeTimers(); const fetcher = vi.fn(stalled); vi.stubGlobal("fetch", fetcher);
    const result = requestJson("/fixture", {}, { timeoutMs: 100, retryDelays: [5] }); const rejected = expect(result).rejects.toBeInstanceOf(RequestTimeoutError);
    await vi.advanceTimersByTimeAsync(205); await rejected; expect(fetcher).toHaveBeenCalledTimes(2); expect(vi.getTimerCount()).toBe(0);
  });
  it("also bounds a response whose JSON body stalls after headers", async () => {
    vi.useFakeTimers(); const fetcher = vi.fn((_url, opts) => Promise.resolve({ status: 200, json: () => stalled(null, opts) })); vi.stubGlobal("fetch", fetcher);
    const result = requestJson("/fixture", {}, { timeoutMs: 100, retryDelays: [5] }); const rejected = expect(result).rejects.toBeInstanceOf(RequestTimeoutError);
    await vi.advanceTimersByTimeAsync(205); await rejected; expect(fetcher).toHaveBeenCalledTimes(2); expect(vi.getTimerCount()).toBe(0);
  });
  it.each(["POST", "PUT", "PATCH", "DELETE"])("never replays %s after a transient HTTP failure", async method => {
    const fetcher = vi.fn().mockResolvedValue(json(503)); vi.stubGlobal("fetch", fetcher);
    expect((await requestJson("/fixture", { method, body: '{"task":"once"}' })).response.status).toBe(503); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("never replays a timed-out mutation", async () => {
    vi.useFakeTimers(); const fetcher = vi.fn(stalled); vi.stubGlobal("fetch", fetcher);
    const result = requestJson("/fixture", { method: "POST" }, { timeoutMs: 100 }); const rejected = expect(result).rejects.toBeInstanceOf(RequestTimeoutError);
    await vi.advanceTimersByTimeAsync(100); await rejected; expect(fetcher).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
  });
  it("honors an already-cancelled request before any network activity", async () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher); const c = new AbortController(); c.abort();
    await expect(requestJson("/fixture", { signal: c.signal })).rejects.toMatchObject({ name: "AbortError" }); expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not retry user cancellation or retain a request timer", async () => {
    vi.useFakeTimers(); const fetcher = vi.fn(stalled); vi.stubGlobal("fetch", fetcher); const c = new AbortController();
    const result = requestJson("/fixture", { signal: c.signal }, { timeoutMs: 100 }); const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" }); c.abort();
    await rejected; expect(fetcher).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
  });
  it("cancels the inter-attempt delay without starting another request", async () => {
    vi.useFakeTimers(); const fetcher = vi.fn().mockRejectedValue(new TypeError("network")); vi.stubGlobal("fetch", fetcher); const c = new AbortController();
    const result = requestJson("/fixture", { signal: c.signal }, { retryDelays: [200] }); const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(1); c.abort(); await rejected; expect(fetcher).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
  });
  it("preserves the existing empty-JSON fallback and cleans up success timers", async () => {
    vi.useFakeTimers(); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not-json")));
    expect((await requestJson("/fixture")).data).toEqual({}); expect(vi.getTimerCount()).toBe(0);
  });
});
