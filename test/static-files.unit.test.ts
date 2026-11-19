import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { createStaticFileHandler } from "../src/web/static-files.js";

describe("static UI delivery", () => {
  let root: string;
  let server: http.Server;
  let port: number;
  const source = "export const fixture = true;\n".repeat(300);
  async function request(file: string, headers: Record<string, string> = {}, method = "GET") {
    return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/" + file, method, headers }, res => {
        const chunks: Buffer[] = [];
        res.on("data", chunk => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on("error", reject);
      req.end();
    });
  }
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "boji-static-"));
    fs.mkdirSync(path.join(root, "built/chunks"), { recursive: true });
    fs.writeFileSync(path.join(root, "main.js"), source);
    fs.writeFileSync(path.join(root, "built/app-ABCDEFGH.js"), source);
    for (const name of ["chunk-1234ABCD.js", "office-scene-engine-ABCDEFGH.js", "original.js"]) fs.writeFileSync(path.join(root, "built/chunks", name), source);
    fs.writeFileSync(path.join(root, "index.html"), "<!doctype html><title>fixture</title>");
    fs.writeFileSync(path.join(root, "logo.png"), Buffer.from([137, 80, 78, 71, ...Array(2000).fill(0)]));
    const serve = createStaticFileHandler();
    server = http.createServer((req, res) => serve(req, res, path.join(root, req.url!.slice(1))));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as import("node:net").AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (root && path.dirname(root) === path.resolve(os.tmpdir())) fs.rmSync(root, { recursive: true, force: true });
  });
  it("compresses scripts for gzip clients and preserves the exact source", async () => {
    const r = await request("main.js", { "accept-encoding": "gzip" });
    expect(r.status).toBe(200);
    expect(r.headers["content-encoding"]).toBe("gzip");
    expect(r.headers.vary).toBe("Accept-Encoding");
    expect(r.headers["content-type"]).toContain("javascript");
    expect(gunzipSync(r.body).toString()).toBe(source);
    expect(r.body.length).toBeLessThan(Buffer.byteLength(source) / 4);
    expect(Number(r.headers["content-length"])).toBe(r.body.length);
  });
  it("honors explicit gzip rejection even with a wildcard", async () => {
    for (const encoding of ["identity", "gzip;q=0, *;q=1", "br, gzip;q=invalid"]) {
      const r = await request("main.js", { "accept-encoding": encoding });
      expect(r.headers["content-encoding"]).toBeUndefined();
      expect(r.body.toString()).toBe(source);
    }
  });
  it("uses representation-specific ETags and returns a bodyless 304", async () => {
    const raw = await request("main.js");
    const zipped = await request("main.js", { "accept-encoding": "gzip" });
    expect(raw.headers.etag).not.toBe(zipped.headers.etag);
    const cached = await request("main.js", { "if-none-match": '"other", W/' + raw.headers.etag });
    expect(cached.status).toBe(304);
    expect(cached.body.length).toBe(0);
    expect(cached.headers.etag).toBe(raw.headers.etag);
    const differentRepresentation = await request("main.js", { "accept-encoding": "gzip", "if-none-match": raw.headers.etag! });
    expect(differentRepresentation.status).toBe(200);
  });
  it("only gives long-lived private caching to content-addressed bundles", async () => {
    const bundle = await request("built/app-ABCDEFGH.js");
    expect(bundle.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
    for (const name of ["chunk-1234ABCD.js", "office-scene-engine-ABCDEFGH.js"]) {
      const chunk = await request("built/chunks/" + name);
      expect(chunk.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
    }
    const unversioned = await request("built/chunks/original.js");
    expect(unversioned.headers["cache-control"]).toBe("private, no-cache");
    const original = await request("main.js");
    expect(original.headers["cache-control"]).toBe("private, no-cache");
    const html = await request("index.html");
    expect(html.headers["cache-control"]).toBe("no-store");
  });
  it("returns HEAD headers without a body and leaves binary bytes intact", async () => {
    const get = await request("main.js", { "accept-encoding": "gzip" });
    const head = await request("main.js", { "accept-encoding": "gzip" }, "HEAD");
    expect(head.body.length).toBe(0);
    expect(head.headers.etag).toBe(get.headers.etag);
    expect(head.headers["content-length"]).toBe(get.headers["content-length"]);
    const image = await request("logo.png", { "accept-encoding": "gzip" });
    expect(image.headers["content-encoding"]).toBeUndefined();
    expect(image.body).toEqual(fs.readFileSync(path.join(root, "logo.png")));
  });
  it("invalidates cached content and validators when a source asset changes", async () => {
    fs.writeFileSync(path.join(root, "editable.js"), source);
    const initial = await request("editable.js", { "accept-encoding": "gzip" });
    fs.writeFileSync(path.join(root, "editable.js"), source + "// updated\n");
    const updated = await request("editable.js", { "accept-encoding": "gzip", "if-none-match": initial.headers.etag! });
    expect(updated.status).toBe(200);
    expect(updated.headers.etag).not.toBe(initial.headers.etag);
    expect(gunzipSync(updated.body).toString()).toBe(source + "// updated\n");
  });
  it("keeps missing files as non-cacheable 404s", async () => {
    const r = await request("missing.js");
    expect(r.status).toBe(404);
    expect(r.headers["cache-control"]).toBe("no-store");
  });
});
