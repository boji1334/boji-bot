// 本机后端接口：JSON 请求 + 流式对话（POST + text/event-stream，EventSource 不支持 POST）。
// 每个请求带 x-amb-lang（界面当前语言），服务端的报错和状态文字用同一种语言（src/i18n）。
import { getLang, t } from "./i18n.js";
import { requestJson } from "./json-request.js";
import { followChatEvents } from "./chat-stream.js";
import {takeBootstrap} from "./startup.js";
export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data || {};
  }
}

const reads=new Map();
export function api(path,opts={}){
  if((opts.method&&opts.method!=="GET")||opts.signal||opts.body!==undefined)return readApi(path,opts);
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
    }, { timeoutMs: opts.timeoutMs }));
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
  return followChatEvents({ handlers, signal, read: readEvents,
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
  return readEvents(fetch(`/amb/api/groups/${encodeURIComponent(groupId)}/live`, { headers: { "x-amb-lang": getLang() }, signal }), handlers);
}

/** 接上进行中的那条消息（切走再切回、刷新后）：先 snapshot（到目前为止的样子），之后的事件同 streamChat，最后 done */
export function attachChat(botId, turnId, handlers, signal) {
  return followChatEvents({ handlers, signal, turnId, read: readEvents,
    start: child => chatLive(botId, turnId, child),
    resume: (id, child) => chatLive(botId, id, child),
  });
}

/** Raw, bounded upload: never expands binary attachments into a large JSON/base64 body. */
export async function uploadChatFile(botId, file, signal) {
  const res = await fetch(`/amb/api/bots/${encodeURIComponent(botId)}/chat/uploads`, {
    method: "POST", headers: { "content-type": "application/octet-stream", "x-upload-name": encodeURIComponent(file.name), "x-amb-lang": getLang() }, body: file, signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `HTTP ${res.status}`, res.status, data);
  return data;
}
