/** Read decoded response bytes with a hard streaming limit, including chunked/gzip bodies. */
export class ResponseTooLargeError extends Error {
  constructor(readonly limit: number) { super("Response body exceeds " + limit + " bytes"); }
}
export async function readResponseBytes(response: Response, limit: number): Promise<Buffer> {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("Invalid response body limit");
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel().catch(() => undefined);
    throw new ResponseTooLargeError(limit);
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0; let done = false;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) { done = true; break; }
      size += next.value.byteLength;
      if (size > limit) throw new ResponseTooLargeError(limit);
      chunks.push(Buffer.from(next.value));
    }
    return Buffer.concat(chunks, size);
  } finally {
    if (!done) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
