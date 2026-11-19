/** Native HTTP transport for user-configured APIs. Some relays require canonical Host casing. */
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

/** Fetch-shaped, streaming response; a single request, with no redirects or automatic retries. */
export const customFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (!["http:", "https:"].includes(url.protocol)) throw new TypeError("Expected an HTTP(S) API URL");
  request.signal.throwIfAborted();
  const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
  request.signal.throwIfAborted();
  const headers: Record<string, string> = Object.fromEntries(request.headers);
  // Header names are case-insensitive by HTTP specification, but some reverse proxies copy them case-sensitively.
  delete headers.host;
  delete headers["transfer-encoding"];
  headers.Host = url.host;
  headers["accept-encoding"] = "identity";
  if (body) headers["content-length"] = String(body.byteLength);
  return new Promise<Response>((resolve, reject) => {
    const req = (url.protocol === "https:" ? https : http).request(url, {
      method: request.method, headers, signal: request.signal,
    }, (incoming) => {
      const status = incoming.statusCode ?? 502;
      if (status >= 300 && status < 400 && incoming.headers.location && request.redirect !== "manual") {
        incoming.resume();
        reject(new TypeError("API redirect rejected; use the final API Base URL"));
        return;
      }
      const responseHeaders = new Headers();
      for (let i = 0; i < incoming.rawHeaders.length; i += 2) responseHeaders.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
      const encoding = incoming.headers["content-encoding"];
      const decoder = encoding === "gzip" ? createGunzip() : encoding === "deflate" ? createInflate() : encoding === "br" ? createBrotliDecompress() : undefined;
      const stream = decoder ? incoming.pipe(decoder) : incoming;
      if (decoder) {
        incoming.on("error", (e) => decoder.destroy(e));
        // Readable.pipe does not propagate destination cancellation upstream. A model-list
        // size limit or Stop must also close the network response, not just the decoder.
        decoder.on("close", () => { if (!incoming.complete) incoming.destroy(); });
        responseHeaders.delete("content-encoding");
        responseHeaders.delete("content-length");
      }
      const empty = request.method === "HEAD" || [204, 205, 304].includes(status);
      if (empty) incoming.resume();
      const response = new Response(empty ? null : Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
        status, statusText: incoming.statusMessage, headers: responseHeaders,
      });
      // Consumers use url only for diagnostics; redirects are never followed.
      Object.defineProperty(response, "url", { value: request.url });
      resolve(response);
    });
    req.on("error", reject);
    req.end(body);
  });
};
