// Bounded JSON requests only; chat/SSE and uploads deliberately use their own signals.
export class RequestTimeoutError extends Error {
  constructor() { super("Request timed out"); this.name = "RequestTimeoutError"; }
}

export const connectionRetryDelays = [350, 700, 1400, 2800, 5000];
const retryableStatus = status => [408, 502, 503, 504].includes(status);
export const isTransientConnectionError = error => retryableStatus(error?.status) ||
  error?.name === "TypeError" || error?.name === "RequestTimeoutError" || error?.data?.code === "REQUEST_TIMEOUT";

export function waitForRetry(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const cancel = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", cancel); resolve(undefined); }, ms);
    signal?.addEventListener("abort", cancel, {once: true});
  });
}

/** Retry transient reads. Writes are never replayed here. */
export async function requestJson(url, options = {}, config = {}) {
  const timeoutMs = config.timeoutMs ?? 30_000;
  const delays = /^(GET|HEAD)$/i.test(options.method || "GET") ? config.retryDelays ?? connectionRetryDelays : [];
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
      retry = attempt < delays.length && retryableStatus(response.status);
      if (!retry) return { response, data };
    } catch (error) {
      if (outer?.aborted) throw outer.reason ?? error;
      const failure = timedOut ? new RequestTimeoutError() : error;
      retry = attempt < delays.length && isTransientConnectionError(failure);
      if (!retry) throw failure;
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener("abort", abort);
    }
    await waitForRetry(delays[attempt], outer);
  }
}
