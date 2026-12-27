import crypto from "node:crypto";
import type http from "node:http";

const LOGIN_PATH = "/__amb/login";
const MAX_BODY = 4096;
const MAX_FAILURES = 8;
const FAILURE_WINDOW = 5 * 60_000;

export function tokenLoginPage(res: http.ServerResponse, status = 200, message = "", head = false): void {
  // Messages are fixed server strings. Never include the submitted token in the page.
  const error = message ? `<p class="error" role="alert">${message}</p>` : "";
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    // Keep the same-site Origin on native browser form posts for the CSRF check.
    "referrer-policy": "same-origin",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; manifest-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(head ? undefined : `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="manifest" href="/boji-manifest.json" />
  <link rel="apple-touch-icon" sizes="180x180" type="image/png" href="/amb/botapp/kit/design/boji-cat-home-180-v1.png" />
<title>访问验证 · boji1334yd-bot</title><style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;background:#0f1216;color:#e6e8eb;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}.card{width:min(92vw,380px);background:#161a20;border:1px solid #242a33;border-radius:14px;padding:30px 28px 26px;box-shadow:0 18px 50px #0007}.logo{width:40px;height:40px;border-radius:11px;margin-bottom:16px;background:#17b26a;display:grid;place-items:center;font-weight:700;font-size:19px;color:#04140c}h1{margin:0 0 6px;font-size:19px;font-weight:650}.sub{margin:0 0 22px;color:#8b93a1;font-size:13px}label{display:block;font-size:13px;color:#a7aebc;margin-bottom:8px}input{width:100%;padding:12px 13px;border-radius:10px;border:1px solid #2b323c;background:#0e1218;color:#e6e8eb;font-size:16px;outline:none}input:focus{border-color:#17b26a;box-shadow:0 0 0 3px #17b26a29}button{width:100%;margin-top:18px;padding:12px;border:0;border-radius:10px;cursor:pointer;background:#17b26a;color:#04140c;font-weight:700;font-size:15px}.error{margin:14px 0 0;padding:9px 11px;border-radius:9px;font-size:13px;background:#e5484d1f;color:#ff8b8f;border:1px solid #e5484d4d}
</style></head><body><form class="card" method="post" action="${LOGIN_PATH}">
<div class="logo" aria-hidden="true">B</div><h1>访问验证</h1><p class="sub">boji1334yd-bot · 请输入访问令牌</p>
<label for="token">访问令牌</label><input id="token" name="token" type="password" autocomplete="current-password" placeholder="输入访问令牌" maxlength="1024" autofocus required>
<button type="submit">进入</button>${error}</form></body></html>`);
}

/** A browser form for the existing UI token; API/header authentication stays intact. */
export function createTokenLogin(token: string): (req: http.IncomingMessage, url: URL, res: http.ServerResponse) => boolean {
  const expected = crypto.createHash("sha256").update(token).digest();
  const failures = new Map<string, { count: number; until: number }>();
  return (req, url, res) => {
    if (url.pathname !== LOGIN_PATH) return false;
    if (req.method === "GET" || req.method === "HEAD") {
      tokenLoginPage(res, 200, "", req.method === "HEAD");
      return true;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "GET, HEAD, POST" }).end();
      return true;
    }
    const reject = (status: number, message: string) => {
      req.resume();
      tokenLoginPage(res, status, message);
      return true;
    };
    // Do not accept another website's form submission. No forwarded headers are trusted.
    if (req.headers.origin) {
      let sameOrigin = false;
      try {
        const origin = new URL(req.headers.origin);
        const scheme = "encrypted" in req.socket && req.socket.encrypted ? "https:" : "http:";
        sameOrigin = origin.protocol === scheme && origin.host === req.headers.host;
      } catch { /* An invalid Origin is rejected. */ }
      if (!sameOrigin) return reject(403, "请从本站登录页面输入访问令牌。");
    }
    if (String(req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase() !== "application/x-www-form-urlencoded") {
      return reject(415, "请通过登录表单输入访问令牌。");
    }
    if (Number(req.headers["content-length"]) > MAX_BODY) return reject(413, "输入内容过长，请重新输入。");
    const now = Date.now();
    for (const [ip, item] of failures) if (item.until <= now) failures.delete(ip);
    const ip = req.socket.remoteAddress || "unknown";
    if ((failures.get(ip)?.count ?? 0) >= MAX_FAILURES || (!failures.has(ip) && failures.size >= 10_000)) {
      res.setHeader("retry-after", String(Math.ceil(FAILURE_WINDOW / 1000)));
      return reject(429, "尝试次数过多，请稍后再试。");
    }
    let bytes = 0;
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      if (!res.writableEnded) tokenLoginPage(res, 408, "登录请求超时，请重新输入。");
      req.destroy();
    }, 15_000);
    timer.unref();
    const cleanup = () => clearTimeout(timer);
    req.once("aborted", cleanup);
    req.once("error", cleanup);
    req.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes <= MAX_BODY) chunks.push(chunk);
      else chunks.length = 0;
    });
    req.once("end", () => {
      cleanup();
      if (res.writableEnded) return;
      if (bytes > MAX_BODY) return tokenLoginPage(res, 413, "输入内容过长，请重新输入。");
      const submitted = new URLSearchParams(Buffer.concat(chunks).toString("utf8")).get("token") || "";
      const actual = crypto.createHash("sha256").update(submitted).digest();
      if (!crypto.timingSafeEqual(actual, expected)) {
        const entry = failures.get(ip) ?? { count: 0, until: Date.now() + FAILURE_WINDOW };
        entry.count++;
        failures.set(ip, entry);
        tokenLoginPage(res, 401, "访问令牌错误，请重新输入。");
        return;
      }
      failures.delete(ip);
      const secure = "encrypted" in req.socket && req.socket.encrypted ? "; Secure" : "";
      res.writeHead(303, {
        "set-cookie": `amb_token=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secure}`,
        location: "/",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      }).end();
    });
    return true;
  };
}
