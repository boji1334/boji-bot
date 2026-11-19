import { afterEach, describe, expect, it } from "vitest";
import { gzipSync, createGzip, constants } from "node:zlib";
import { customFetch } from "../src/custom-fetch.js";
import { readResponseBytes } from "../src/http-body.js";
import { listen, readJson } from "./helpers.js";
const closes: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closes.splice(0)) await close(); });
describe("custom API HTTP transport", () => {
  it("cancelling a bounded compressed response closes its upstream socket", async () => {
    let closed = false;
    const server = await listen((_req, res) => {
      const gzip = createGzip(); gzip.pipe(res);
      res.writeHead(200, { "content-encoding": "gzip" });
      const timer = setInterval(() => { gzip.write(Buffer.alloc(8192)); gzip.flush(constants.Z_SYNC_FLUSH); }, 5);
      res.on("close", () => { closed = true; clearInterval(timer); gzip.destroy(); });
    }); closes.push(server.close);
    const response = await customFetch(server.url);
    await expect(readResponseBytes(response, 100)).rejects.toThrow();
    for (let i = 0; !closed && i < 50; i++) await new Promise((r) => setTimeout(r, 10));
    expect(closed).toBe(true);
  });
  it("uses a canonical Host header and sends JSON once", async () => {
    let hits = 0;
    const server = await listen(async (req, res) => {
      hits++;
      expect(req.rawHeaders).toContain("Host");
      expect(req.headers.authorization).toBe("Bearer fixture-key");
      expect(await readJson(req)).toEqual({ model: "chat-model" });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
    }); closes.push(server.close);
    const r = await customFetch(server.url + "/chat/completions", { method: "POST", headers: { Authorization: "Bearer fixture-key", "Content-Type": "application/json" }, body: JSON.stringify({ model: "chat-model" }) });
    expect(await r.json()).toEqual({ ok: true }); expect(hits).toBe(1);
  });
  it("streams SSE and encodes multipart files with a fixed content length", async () => {
    const bodies: Buffer[] = [];
    const server = await listen(async (req, res) => {
      expect(req.headers["content-type"]).toContain("multipart/form-data; boundary=");
      for await (const b of req) bodies.push(b);
      expect(Number(req.headers["content-length"])).toBe(Buffer.concat(bodies).length);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: first\n\n"); setTimeout(() => res.end("data: second\n\n"), 10);
    }); closes.push(server.close);
    const form = new FormData(); form.append("image", new Blob(["fixture-pixel"], { type: "image/png" }), "image.png");
    const r = await customFetch(server.url, { method: "POST", body: form });
    expect(await r.text()).toBe("data: first\n\ndata: second\n\n");
    expect(Buffer.concat(bodies).toString()).toContain("fixture-pixel");
  });
  it("rejects redirects without sending credentials to their destination", async () => {
    let destinationHits = 0;
    const destination = await listen((_req, res) => { destinationHits++; res.end("leak"); }); closes.push(destination.close);
    const source = await listen((_req, res) => res.writeHead(307, { location: destination.url }).end()); closes.push(source.close);
    await expect(customFetch(source.url, { headers: { Authorization: "Bearer fixture" }, redirect: "error" })).rejects.toThrow("redirect");
    expect(destinationHits).toBe(0);
  });
  it("decodes compressed responses and aborts pending requests", async () => {
    const server = await listen((req, res) => {
      if (req.url === "/wait") return;
      res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" }).end(gzipSync(JSON.stringify({ ok: true })));
    }); closes.push(server.close);
    expect(await (await customFetch(server.url)).json()).toEqual({ ok: true });
    await expect(customFetch(server.url + "/wait", { signal: AbortSignal.timeout(30) })).rejects.toThrow();
  });
});
