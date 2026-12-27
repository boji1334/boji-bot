import { releaseChecker } from "./web-release.js";

let revision = 0;
let writes = 0;
let channel;
const configPath = /^\/(settings|modelflare|official|custom-providers)(\/|$)|^\/(bots|groups)(\/[^/]+(\/(settings|budget|model|chat\/model))?)?$/;

// Ignore any read that straddled a local save, including a failed optimistic save.
export async function trackWrite(path, request) {
  writes++;
  try {
    const result = await request;
    if (configPath.test(path)) channel?.postMessage(path);
    return result;
  } finally {
    revision++;
    writes--;
  }
}

const options = { timeoutMs: 8000, retryDelays: [] };
const paths = ["/modelflare", "/status", "/settings", "/bots"];
export function configReader(api) {
  let useBootstrap = true;
  return async () => {
    let data;
    if (useBootstrap) {
      try {
        const snapshot = await api("/bootstrap", options);
        if (snapshot.version === 1) data = snapshot.data;
        else useBootstrap = false;
      } catch (error) {
        if (error.status !== 404) throw error;
        useBootstrap = false;
      }
    }
    if (!useBootstrap) {
      const rows = await Promise.all(paths.map(async path => [path, await api(path, options)]));
      data = Object.fromEntries(rows);
    }
    const mf = data?.["/modelflare"], settings = data?.["/settings"], bots = data?.["/bots"], status = data?.["/status"];
    if (!mf?.mode || !status?.gateway || typeof settings?.defaultModel !== "string" || !Array.isArray(bots?.bots)) return null;
    // /models forces a gateway refresh. Compare the local provider lists first.
    const providers = async (enabled, path) => {
      if (!enabled) return [];
      const result = await api(path, options).catch(() => null);
      return Array.isArray(result?.providers) ? result.providers : null;
    };
    const [custom, official] = await Promise.all([
      providers(mf.custom, "/custom-providers"), providers(mf.official, "/official"),
    ]);
    // A failed provider read must not delay an independent bot or preference change.
    const sources = custom && official ? JSON.stringify([status.version, status.gateway.state, mf, custom, official]) : null;
    return { mf, settings, bots, status, sources };
  };
}

export function startWebSync({ api, apply, canReload }) {
  let stopped = false, checking = false, queued = false, composing = false;
  let timer, idleTimer, lastInput = Date.now();
  const visible = () => !stopped && !document.hidden && navigator.onLine !== false;
  const idle = () => visible() && !writes && !composing && Date.now() - lastInput >= 5000 && canReload();
  const release = releaseChecker(idle);
  const read = configReader(api);
  const syncConfig = async () => {
    if (writes) return;
    const before = revision;
    const snapshot = await read();
    if (snapshot && !stopped && !writes && before === revision) apply(snapshot);
  };
  const schedule = delay => {
    clearTimeout(timer);
    if (visible()) timer = setTimeout(check, delay);
  };
  async function check() {
    if (!visible()) return;
    if (checking) { queued = true; return; }
    checking = true;
    clearTimeout(idleTimer);
    // A temporary network error leaves both last-known good states in place.
    await Promise.allSettled([syncConfig(), release.check()]);
    checking = false;
    schedule(queued ? 250 : 20_000);
    queued = false;
    if (visible() && release.waiting() && !idle()) {
      const waitForIdle = () => {
        if (!visible()) return;
        if (idle()) schedule(0); // Revalidate the published entry after a long wait.
        else idleTimer = setTimeout(waitForIdle, 2000);
      };
      idleTimer = setTimeout(waitForIdle, 2000);
    }
  }
  const wake = () => schedule(150);
  const activity = event => {
    lastInput = Date.now();
    if (event.type === "compositionstart") composing = true;
    if (event.type === "compositionend") composing = false;
  };
  const events = ["keydown", "pointerdown", "input", "compositionstart", "compositionend", "wheel"];
  for (const event of events) document.addEventListener(event, activity, { capture: true, passive: true });
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  window.addEventListener("pageshow", wake);
  window.addEventListener("amb-web-update", wake);
  try {
    channel = new BroadcastChannel("boji.config");
    channel.onmessage = ({ data }) => {
      if (typeof data !== "string" || !configPath.test(data)) return;
      revision++;
      if (data.endsWith("/model")) window.dispatchEvent(new CustomEvent("amb-model-changed", { detail: data }));
      wake();
    };
  } catch { /* Periodic reads also cover other devices and older browsers. */ }
  schedule(2500);
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(idleTimer);
    channel?.close();
    channel = undefined;
    for (const event of events) document.removeEventListener(event, activity, true);
    document.removeEventListener("visibilitychange", wake);
    window.removeEventListener("online", wake);
    window.removeEventListener("pageshow", wake);
    window.removeEventListener("amb-web-update", wake);
  };
}
