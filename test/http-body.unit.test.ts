import { describe, expect, it } from "vitest";
import { readResponseBytes, ResponseTooLargeError } from "../src/http-body.js";

describe("bounded response bodies", () => {
  it("reads multi-chunk UTF-8 by bytes, not character count", async () => {
    const bytes = new TextEncoder().encode("中文"); let index = 0;
    const response = new Response(new ReadableStream({ pull(c) { if (index < bytes.length) c.enqueue(bytes.slice(index, ++index)); else c.close(); } }));
    expect((await readResponseBytes(response, 6)).toString("utf8")).toBe("中文");
  });
  it.each([undefined, "1"])("cancels chunked oversized data even with Content-Length %s", async (length) => {
    let cancelled = false; let pulls = 0;
    const stream = new ReadableStream({ pull(c) { pulls++; c.enqueue(new Uint8Array(4)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
    await expect(readResponseBytes(new Response(stream, { headers: length ? { "content-length": length } : {} }), 5)).rejects.toBeInstanceOf(ResponseTooLargeError);
    expect(cancelled).toBe(true); expect(pulls).toBe(2);
  });
  it("rejects oversized declared length without consuming a chunk", async () => {
    let cancelled = false; let pulls = 0;
    const stream = new ReadableStream({ pull(c) { pulls++; c.enqueue(new Uint8Array(4)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
    await expect(readResponseBytes(new Response(stream, { headers: { "content-length": "100" } }), 5)).rejects.toThrow();
    expect(cancelled).toBe(true); expect(pulls).toBe(0);
  });
  it("propagates source errors and accepts an empty body", async () => {
    const response = new Response(new ReadableStream({ start(c) { c.error(new Error("fixture disconnect")); } }));
    await expect(readResponseBytes(response, 5)).rejects.toThrow("fixture disconnect");
    expect(await readResponseBytes(new Response(null), 0)).toEqual(Buffer.alloc(0));
  });
});
