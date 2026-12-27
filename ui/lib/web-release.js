// Only the published HTML is authoritative. Assets and the manifest can arrive earlier.
const modulePattern = /<script\s+type="module"\s+src="(\/amb\/static\/built\/app-[a-z0-9]{8}\.js)"/i;
const stylePattern = /<link\s+rel="stylesheet"\s+href="(\/amb\/static\/built\/styles-[a-z0-9]{8}\.css)"/i;
const reloadKey = "boji.webReload";

export function publishedEntry(html) {
  const script = modulePattern.exec(html)?.[1];
  const style = stylePattern.exec(html)?.[1];
  const shell = /<meta name="amb-web-shell" content="([0-9a-f]{16})"/i.exec(html)?.[1];
  return script && style ? { script, style, shell } : null;
}

// A stale proxy can keep returning the previous HTML after navigation.
export function reserveReload(target, now = Date.now()) {
  try {
    const previous = JSON.parse(sessionStorage.getItem(reloadKey) || "null");
    if (previous && now - previous.at < (previous.target === target ? 300_000 : 60_000)) return false;
    sessionStorage.setItem(reloadKey, JSON.stringify({ target, at: now }));
    return true;
  } catch { return false; }
}

function swapStyle(old, href) {
  return new Promise(resolve => {
    const next = document.createElement("link");
    const finish = ok => {
      clearTimeout(timeout);
      next.onload = next.onerror = null;
      if (ok) { next.media = "all"; old.remove(); }
      else next.remove();
      resolve(ok);
    };
    const timeout = setTimeout(() => finish(false), 12_000);
    next.rel = "stylesheet";
    next.media = "not all";
    next.href = href;
    next.onload = () => finish(true);
    next.onerror = () => finish(false);
    old.after(next);
  });
}

async function warmAsset(url, mime, signal) {
  const response = await fetch(url, { signal, mode: "same-origin", redirect: "error" });
  if (!response.ok || !mime.test(response.headers.get("content-type") || "")) return false;
  return (await response.arrayBuffer()).byteLength > 0;
}

export function releaseChecker(canReload) {
  const script = document.querySelector('script[type="module"][src^="/amb/static/built/app-"]')?.getAttribute("src");
  const shell = document.querySelector('meta[name="amb-web-shell"]')?.getAttribute("content") ?? undefined;
  const stylesheet = () => document.querySelector('link[rel="stylesheet"][href^="/amb/static/built/styles-"]');
  let etag, entry;
  const waiting = () => !!entry && (entry.script !== script || entry.shell !== shell);
  const check = async () => {
    if (!script || !stylesheet() || document.hidden || navigator.onLine === false) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch("/", { cache: "no-store", mode: "same-origin", redirect: "error",
        signal: controller.signal, headers: etag ? { "If-None-Match": etag } : {} });
      if (response.status !== 304) {
        if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return;
        entry = publishedEntry(await response.text());
        etag = entry && response.headers.get("etag");
      }
      if (!entry || document.hidden) return;
      const old = stylesheet();
      const changeStyle = old.getAttribute("href") !== entry.style;
      if (!waiting()) {
        if (changeStyle) await swapStyle(old, entry.style);
        return;
      }
      // A mixed CSS/JS release switches together. Recheck activity after the downloads.
      if (!canReload()) return;
      const ready = await Promise.all([
        entry.script === script || warmAsset(entry.script, /javascript|ecmascript/i, controller.signal),
        !changeStyle || warmAsset(entry.style, /^text\/css/i, controller.signal),
      ]);
      if (ready.every(Boolean) && canReload() && reserveReload(entry.script + ":" + entry.shell)) location.reload();
    } finally { clearTimeout(timeout); }
  };
  return { check, waiting };
}
