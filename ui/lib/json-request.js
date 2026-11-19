// Bounded JSON requests only; chat/SSE and uploads deliberately use their own signals.
export class RequestTimeoutError extends Error {
  constructor() { super("Request timed out"); this.name = "RequestTimeoutError"; }
}

/** Retry a read once after a transient failure. Writes are never replayed. */
export async function requestJson(url, options = {}, config = {}) {
  const timeoutMs = config.timeoutMs ?? 30_000;
  const retryDelayMs = config.retryDelayMs ?? 200;
  const retries = /^(GET|HEAD)$/i.test(options.method || "GET") ? 1 : 0;
  const outer = options.signal;
  for (let attempt = 0; ; attempt++) {
    if (outer?.aborted) throw outer.reason ?? new DOMException("Aborted", "AbortError");
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort(outer.reason);
    outer?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    let retry = false;
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      const data = await response.json().catch(error => {
        if (controller.signal.aborted) throw error;
        return {};
      });
      retry = attempt < retries && [502, 503, 504].includes(response.status);
      if (!retry) return { response, data };
    } catch (error) {
      if (outer?.aborted) throw outer.reason ?? error;
      const failure = timedOut ? new RequestTimeoutError() : error;
      retry = attempt < retries && (timedOut || error.name === "TypeError");
      if (!retry) throw failure;
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener("abort", abort);
    }
    // The small delay is also cancellable (including user cancellation between attempts).
    await new Promise((resolve, reject) => {
      if (outer?.aborted) { reject(outer.reason ?? new DOMException("Aborted", "AbortError")); return; }
      const cancel = () => { clearTimeout(delay); reject(outer.reason ?? new DOMException("Aborted", "AbortError")); };
      const delay = setTimeout(() => { outer?.removeEventListener("abort", cancel); resolve(); }, retryDelayMs);
      outer?.addEventListener("abort", cancel, { once: true });
    });
  }
}
