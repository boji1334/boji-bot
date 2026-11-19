import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { gzip } from "node:zlib";
import { promisify } from "node:util";

const compress = promisify(gzip);
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp",
  ".json": "application/json", ".woff2": "font/woff2",
};
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
type Asset = { stamp: string; body: Buffer; zipped?: Promise<Buffer>; charge: number; lastUsed: number };

function acceptsGzip(header: string | undefined): boolean {
  const qualities = new Map<string, number>();
  for (const item of (header || "").toLowerCase().split(",")) {
    const [encoding, ...params] = item.trim().split(";");
    const quality = params.find(param => param.trim().startsWith("q="));
    const q = quality === undefined ? 1 : Number(quality.trim().slice(2));
    qualities.set(encoding, Number.isFinite(q) && q >= 0 && q <= 1 ? q : 0);
  }
  return (qualities.get("gzip") ?? qualities.get("*") ?? 0) > 0;
}

/** UI/vendor assets only. Call after authentication; API and event streams bypass this handler. */
export function createStaticFileHandler(options: { now?: () => number; ttlMs?: number; intervalMs?: number } = {}) {
  const now = options.now ?? Date.now;
  let disposed = false;
  const cache = new Map<string, Asset>();
  let cacheBytes = 0;
  function prune() {
    for (const [file, asset] of cache) if (now() - asset.lastUsed >= (options.ttlMs ?? 15 * 60 * 1000)) { cache.delete(file); cacheBytes -= asset.charge; }
  }
  const timer = setInterval(prune, options.intervalMs ?? 5 * 60 * 1000);
  timer.unref();
  async function read(file: string): Promise<Asset> {
    const stat = await fs.stat(file);
    const stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
    const previous = cache.get(file);
    if (previous?.stamp === stamp) {
      cache.delete(file);
      previous.lastUsed = now();
      cache.set(file, previous);
      return previous;
    }
    if (previous) { cacheBytes -= previous.charge; cache.delete(file); }
    const body = await fs.readFile(file);
    const raced = cache.get(file);
    if (raced?.stamp === stamp) { raced.lastUsed = now(); return raced; }
    if (raced) { cacheBytes -= raced.charge; cache.delete(file); }
    // Account for both representations and keep a bounded per-server LRU cache.
    const asset: Asset = { stamp, body, charge: body.length * 2 + 1024, lastUsed: now() };
    if (!disposed && asset.charge <= MAX_CACHE_BYTES) {
      for (const [oldPath, old] of cache) {
        if (cacheBytes + asset.charge <= MAX_CACHE_BYTES) break;
        cache.delete(oldPath);
        cacheBytes -= old.charge;
      }
      cache.set(file, asset);
      cacheBytes += asset.charge;
    }
    return asset;
  }
  async function serve(req: IncomingMessage, res: ServerResponse, file: string): Promise<void> {
    const asset = await read(file);
    const ext = path.extname(file);
    const mime = MIME[ext] ?? "application/octet-stream";
    const compressed = asset.body.length >= 1024 && /^(text\/|application\/json|image\/svg)/.test(mime) && acceptsGzip(req.headers["accept-encoding"]);
    const data = compressed ? await (asset.zipped ??= compress(asset.body)) : asset.body;
    const etag = '"' + createHash("sha256").update(data).digest("base64url").slice(0, 24) + '"';
    const immutable = /[/\\]built[/\\](?:chunks[/\\])?[a-z0-9_-]+-[a-z0-9]{8}\.(?:js|css)$/i.test(file);
    const headers: Record<string, string> = {
      "content-type": mime,
      "cache-control": ext === ".html" ? "no-store" : immutable ? "private, max-age=31536000, immutable" : "private, no-cache",
      "vary": "Accept-Encoding",
      "etag": etag,
      "x-content-type-options": "nosniff",
      ...(compressed ? { "content-encoding": "gzip" } : {}),
    };
    const matches = req.headers["if-none-match"]?.split(",").some(value => value.trim() === "*" || value.trim().replace(/^W\//, "") === etag);
    if ((req.method === "GET" || req.method === "HEAD") && matches) {
      res.writeHead(304, headers).end();
      return;
    }
    res.writeHead(200, { ...headers, "content-length": String(data.length) });
    res.end(req.method === "HEAD" ? undefined : data);
  }
  const handle = (req: IncomingMessage, res: ServerResponse, file: string): void => {
    void serve(req, res, file).catch(() => {
      if (!res.headersSent) res.writeHead(404, { "cache-control": "no-store" }).end("not found");
      else res.destroy();
    });
  };
  return Object.assign(handle, {
    prune,
    stats: () => ({ entries: cache.size, bytes: cacheBytes }),
    dispose: () => { disposed = true; clearInterval(timer); cache.clear(); cacheBytes = 0; },
  });
}
