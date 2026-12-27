// 本机后端接口：JSON 请求 + 流式对话（POST + text/event-stream，EventSource 不支持 POST）。
// 每个请求带 x-amb-lang（界面当前语言），服务端的报错和状态文字用同一种语言（src/i18n）。
import { getLang, t } from "./i18n.js";
import { connectionRetryDelays, isTransientConnectionError, requestJson, waitForRetry } from "./json-request.js";
import { followChatEvents } from "./chat-stream.js";
import {takeBootstrap} from "./startup.js";
import { trackWrite } from "./web-sync.js";
export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data || {};
  }
}

const reads=new Map();
export function api(path,opts={}){
  if (opts.method && opts.method !== "GET") return trackWrite(path, readApi(path, opts));
  if (opts.signal || opts.body !== undefined) return readApi(path, opts);
  const key=getLang()+":"+path;
  if(reads.has(key))return reads.get(key);
  const promise=readApi(path,opts);reads.set(key,promise);
  const done=()=>{if(reads.get(key)===promise)reads.delete(key);};promise.then(done,done);return promise;
}
async function readApi(path, opts = {}) {
  if(!opts.method||opts.method==="GET"){const initial=await takeBootstrap(path,opts.signal);if(initial!==undefined)return initial;}
  let res, data;
  try {
    ({ response: res, data } = await requestJson("/amb/api" + path, {
      method: opts.method || "GET",
      headers: { "x-amb-lang": getLang(), ...(opts.body !== undefined ? { "content-type": "application/json" } : {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    }, { timeoutMs: opts.timeoutMs, retryDelays: opts.retryDelays }));
  } catch (error) {
    if (error.name === "RequestTimeoutError") throw new ApiError(t("custom.requestTimeout"), 0, { code: "REQUEST_TIMEOUT" });
    throw error;
  }
  if (!res.ok) throw new ApiError(data.error || `HTTP ${res.status}`, res.status, data);
  return data;
}

/** 按空行切事件；回调 (event, data)。 */
export function sseParser(onEvent) {
  let buf = "";
  let event = "message";
  let data = [];
  const line = (l) => {
    if (l === "") {
      if (data.length) {
        let parsed;
        try {
          parsed = JSON.parse(data.join("\n"));
        } catch {
          parsed = data.join("\n");
        }
        onEvent(event, parsed);
      }
      event = "message";
      data = [];
      return;
    }
    if (l.startsWith(":")) return;
    if (l.startsWith("event:")) event = l.slice(6).trim();
    else if (l.startsWith("data:")) data.push(l.slice(5).replace(/^ /, ""));
  };
  return {
    push(text) {
      buf += text;
      let i;
      while ((i = buf.search(/\r?\n/)) >= 0) {
        const l = buf.slice(0, i);
        buf = buf.slice(i + (buf[i] === "\r" ? 2 : 1));
        line(l);
      }
    },
    end() {
      if (buf) line(buf);
      buf = "";
      line("");
    },
  };
}

/** 读完一个 text/event-stream 响应；中止时安静地返回 */
async function readEvents(req, handlers, progress) {
  let res;
  try {
    res = await req;
  } catch (e) {
    if (e.name === "AbortError") return;
    throw e;
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error || `HTTP ${res.status}`, res.status, data);
  }
  const parser = sseParser((ev, data) => handlers[ev]?.(data));
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      progress?.();
      parser.push(dec.decode(value, { stream: true }));
    }
    parser.push(dec.decode());
    parser.end();
  } catch (e) {
    if (e.name === "AbortError") return;
    throw e;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const chatLive = (botId, turnId, signal) => fetch(`/amb/api/bots/${encodeURIComponent(botId)}/chat/live?turn=${encodeURIComponent(turnId)}&compact=1`, { headers: { "x-amb-lang": getLang() }, signal });

/**
 * 流式对话。返回 Promise（结束或中止时 resolve）。handlers: text/typing/activity/prompt/file/stopping/done/error。
 * 中止只是不再接收：消息在服务端照常处理（停止要调 /conversations/:id/stop），回来时用 attachChat 接上。
 */
export function streamChat(botId, text, handlers, signal, uploads = [], skillSelection = {}) {
  return followChatEvents({ handlers, signal, read: readEvents, waitForWake: !!handlers.connection,
    resume: (id, child) => chatLive(botId, id, child),
    start: child => fetch(`/amb/api/bots/${encodeURIComponent(botId)}/chat/stream?compact=1`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-amb-lang": getLang() },
      body: JSON.stringify({ text, ...(uploads.length ? { uploads } : {}), ...skillSelection }),
      signal: child,
    }),
  });
}

/** 目录 Bot 的 app/ 文件变化：file（{ path }） */
export function watchApp(botId, handlers, signal) {
  return readEvents(fetch(`/amb/api/bots/${encodeURIComponent(botId)}/app/watch`, { headers: { "x-amb-lang": getLang() }, signal }), handlers);
}

/** 接着一个群聊：turn（轮到谁）、同 streamChat 的事件、turnEnd（这一轮答完），都答完了结束 */
export function attachGroup(groupId, handlers, signal) {
  const open = child => fetch(`/amb/api/groups/${encodeURIComponent(groupId)}/live`, { headers: { "x-amb-lang": getLang() }, signal: child });
  return followChatEvents({ start: open, resume: (_id, child) => open(child), read: readEvents, handlers, signal, turnId: groupId,
    delays: connectionRetryDelays, maxRetries: connectionRetryDelays.length });
}

/** 接上进行中的那条消息（切走再切回、刷新后）：先 snapshot（到目前为止的样子），之后的事件同 streamChat，最后 done */
export function attachChat(botId, turnId, handlers, signal) {
  return followChatEvents({ handlers, signal, turnId, read: readEvents, waitForWake: true,
    start: child => chatLive(botId, turnId, child),
    resume: (id, child) => chatLive(botId, id, child),
  });
}

// Consecutive chunks have their own acknowledgements; old clients can still send a raw file.
const UPLOAD_CHUNK_BYTES = 1024 * 1024;
const CHUNK_IDLE_MS = 12_000;
function uploadRequest(url, name, body, signal, progress, headers, idleMs) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const xhr = new XMLHttpRequest();
    let deadline, timedOut = false;
    const abort = () => xhr.abort();
    const finish = () => { clearTimeout(deadline); signal?.removeEventListener("abort", abort); };
    const update = (loaded, confirming = false) => {
      // XHR upload completion only means the browser handed off the body, potentially to a proxy.
      clearTimeout(deadline);
      deadline = setTimeout(() => { timedOut = true; abort(); }, idleMs ?? (confirming ? 255_000 : 90_000));
      progress({loaded, confirming, lastProgressAt: Date.now()});
    };
    xhr.open("POST", url);
    xhr.responseType = "json";
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.setRequestHeader("x-upload-name", encodeURIComponent(name));
    xhr.setRequestHeader("x-amb-lang", getLang());
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
    xhr.upload.onprogress = event => update(Math.min(event.loaded, body.size), event.loaded >= body.size);
    xhr.upload.onload = () => update(body.size, true);
    xhr.onload = () => {
      finish();
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response);
      else reject(new ApiError(xhr.response?.error || `HTTP ${xhr.status}`, xhr.status, xhr.response));
    };
    xhr.onerror = () => { finish(); reject(new TypeError(t("custom.requestTimeout"))); };
    xhr.onabort = () => {
      finish();
      reject(timedOut ? new ApiError(t("custom.requestTimeout"), 0, {code: "REQUEST_TIMEOUT"}) : signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", abort, {once: true});
    update(0);
    try { xhr.send(body); } catch (error) { finish(); reject(error); }
  });
}

const MIN_COMPRESS_BYTES = 64 * 1024;
async function compressUploadChunk(blob) {
  if (blob.size < MIN_COMPRESS_BYTES || typeof CompressionStream !== "function" || !blob.stream) return blob;
  const gzip = part => new Response(part.stream().pipeThrough(new CompressionStream("gzip"))).blob();
  try {
    const sample = blob.slice(0, 16 * 1024);
    if ((await gzip(sample)).size > sample.size * 0.9) return blob;
    const packed = await gzip(blob);
    return packed.size < blob.size * 0.9 ? packed : blob;
  } catch { return blob; }
}

async function uploadIngress(url, session, file, signal) {
  if (!session || location.protocol !== "https:") return null;
  const controller = new AbortController(), abort = () => controller.abort();
  const timer = setTimeout(abort, 8000);
  signal?.addEventListener("abort", abort, {once: true});
  try {
    if (signal?.aborted) return null;
    const response = await fetch(url + "/ticket", {method:"POST", signal:controller.signal, redirect:"error",
      headers:{"x-upload-session":session,"x-upload-name":encodeURIComponent(file.name),"x-upload-size":String(file.size)}});
    if (!response.ok) return null;
    const {origin,ticket} = await response.json();
    const endpoint = new URL(origin);
    if (endpoint.protocol === "https:" && endpoint.origin === origin && typeof ticket === "string")
      return {url:origin + url, ticket};
  } catch { /* Older or unavailable entry proxy: use the ordinary same-origin route. */ }
  finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
  return null;
}

async function uploadFile(path, file, signal, onProgress = _progress => {}) {
  const startedAt = Date.now(), size = file.size;
  const session = size >= MIN_COMPRESS_BYTES ? Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("") : null;
  const invalidReceipt = () => new ApiError(t("custom.requestTimeout"), 409, {code: "UPLOAD_RECEIPT_MISMATCH"});
  let offset = 0;
  let lastAckMs = 0;
  const url = `/amb/api${path}`;
  // Use the upload ingress for larger transfers and avoid ticket overhead for small attachments.
  let alternate = size >= UPLOAD_CHUNK_BYTES ? await uploadIngress(url, session, file, signal) : null;
  let ingress = alternate;
  let triedAlternate = Boolean(alternate);
  let allowCompression = true;
  try {
    for (;;) {
      const end = session ? Math.min(size, offset + UPLOAD_CHUNK_BYTES) : size;
      const raw = session ? file.slice(offset, end) : file;
      let body = session && allowCompression ? await compressUploadChunk(raw) : raw;
      const headers = session ? { "x-upload-session": session, "x-upload-chunk-bytes": String(UPLOAD_CHUNK_BYTES), "content-range": `bytes ${offset}-${end - 1}/${size}` } : {};
      let receipt;
      const attempts = {primary: 0, alternate: 0};
      for (let attempt = 0; ; attempt++) {
        try {
          const wireHeaders = {...headers,
            ...(body === raw ? {} : {"x-upload-encoding": "gzip"}),
            ...(ingress ? {"x-boji-upload-ticket": ingress.ticket} : {})};
          // The server deduplicates session ranges if the response is lost in transit.
          // Give a slow route more time on its next try without extending the other route's first attempt.
          const retries = attempts[ingress ? "alternate" : "primary"]++;
          const idleMs = session ? Math.min(90_000, Math.max(CHUNK_IDLE_MS, lastAckMs * 2) * 2 ** retries) : undefined;
          const sentAt = performance.now();
          receipt = await uploadRequest(ingress?.url ?? url, file.name, body, signal, p => onProgress({
            ...p, loaded: offset + Math.round(p.loaded * raw.size / (body.size || 1)),
            confirming: end === size && p.confirming, size, startedAt, retrying: attempt,
          }), wireHeaders, idleMs);
          lastAckMs = performance.now() - sentAt;
          break;
        } catch (error) {
          if (signal?.aborted) throw error;
          if (body !== raw && [400, 415].includes(error?.status)) {
            allowCompression = false;
            body = raw;
            continue;
          }
          const connectionFailed = isTransientConnectionError(error) || (error?.status >= 520 && error.status <= 526);
          const retryable = connectionFailed || error?.status === 429 || (session && error?.status === 500);
          if (attempt >= connectionRetryDelays.length || !(ingress || retryable)) throw error;
          onProgress({retrying: attempt + 1, confirming: false, loaded: offset, size, startedAt, lastProgressAt: Date.now()});
          // Both routes use the same session and range, including when the previous receipt was lost.
          if (ingress) {
            if (!retryable) alternate = null;
            ingress = null;
          } else if (session && connectionFailed) {
            if (!alternate && !triedAlternate) {
              triedAlternate = true;
              alternate = await uploadIngress(url, session, file, signal);
            }
            ingress = alternate;
          }
          await waitForRetry(connectionRetryDelays[attempt], signal);
        }
      }
      if (!session) { if (!receipt?.id) throw invalidReceipt(); return receipt; }
      if (receipt?.offset !== end || receipt.complete !== (end === size)) throw invalidReceipt();
      offset = end;
      if (offset === size) {
        if (!receipt.id || receipt.size !== size) throw invalidReceipt();
        onProgress({loaded: size, size, startedAt, lastProgressAt: Date.now(), confirming: true});
        return receipt;
      }
    }
  } catch (error) {
    // Best-effort cleanup. A closed tab or an offline device is also covered by server TTL.
    if (session) void fetch(`/amb/api${path}`, {method: "POST", keepalive: true, headers: {"content-type": "application/octet-stream", "x-upload-session": session, "x-upload-name": encodeURIComponent(file.name), "x-upload-cancel": "1"}}).catch(() => {});
    throw error;
  }
}
export const uploadChatFile = (botId, file, signal, onProgress) =>
  uploadFile(`/bots/${encodeURIComponent(botId)}/chat/uploads`, file, signal, onProgress);
export const uploadGroupFile = (groupId, file, signal, onProgress) =>
  uploadFile(`/groups/${encodeURIComponent(groupId)}/uploads`, file, signal, onProgress);
