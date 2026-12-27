import { api } from "./api.js";

// A bot can work in multiple groups and in its own chat. Only count this group's jobs.
export function backgroundStatuses(state) {
  const job = state?.collaboration;
  const active = job?.status === "active";
  const tasks = state?.work?.tasks ?? {};
  const stage = job?.stage?.task?.stage;
  const waiting = active && (stage?.group === "needs" || job.runtime?.status === "waiting");
  const queued = active && (stage?.key === "working/queued" || job.runtime?.status === "queued");
  const statuses = [];
  if (tasks.working || state?.liveBackground || (active && !waiting && !queued)) {
    statuses.push(["backgroundWorking", "working"]);
  }
  if (tasks.waiting || state?.waitingBackground || waiting) statuses.push(["backgroundWaiting", "waiting"]);
  if (tasks.external) statuses.push(["backgroundExternal", "idle"]);
  if (tasks.paused) statuses.push(["backgroundPaused", "paused"]);
  if (tasks.queued || queued) statuses.push(["backgroundQueued", "idle"]);
  if (tasks.scheduled) statuses.push(["backgroundScheduled", "idle"]);
  if (statuses.length) return statuses;
  // A failed check from a previous turn should not mask a newer successful result.
  if (!state?.work && !job) return [["backgroundUnknown", "idle"]];
  const latest = state.work?.latestResult;
  const outcome = latest && (!job || latest.at >= job.updatedAt) ? latest.state : job?.status;
  if (outcome === "failed" || outcome === "blocked" || (!outcome && tasks.failed)) return [["backgroundFailed", "failed"]];
  if (outcome === "stopped" || (!outcome && tasks.stopped)) return [["backgroundStopped", "idle"]];
  if (outcome === "completed" || tasks.completed) return [["backgroundDone", "done"]];
  return [["backgroundIdle", "idle"]];
}

async function readWork(group, signal, mode) {
  const options = { signal, timeoutMs: 5500, retryDelays: [] };
  const query = mode === "open" ? "" : "?work=" + mode;
  const state = await api(`/groups/${encodeURIComponent(group.id)}/collaboration${query}`, options);
  if (typeof state.enabled !== "boolean") throw new Error("Invalid collaboration status");
  if (mode === "detail" && !Array.isArray(state.work?.items)) state.detailsUnavailable = true;
  if (state.work) return state;
  // Older servers only expose per-conversation task lists.
  const results = await Promise.all(group.members.map(bot => {
    const conversation = encodeURIComponent(`${bot}:web:group:${group.id}`);
    return api(`/tasks?conversation=${conversation}&group=working,needs`, options);
  }));
  const tasks = results.flatMap(result => result.tasks ?? []);
  state.liveBackground = tasks.some(task => task.live && task.stage?.group === "working");
  state.waitingBackground = tasks.some(task => (task.live || task.question) && task.stage?.group === "needs");
  return state;
}

// The sidebar and the open chat share a single request and timer for each group.
const watches = new Map();
function createWatch(group) {
  const listeners = new Map();
  let current, currentMode, timer, request, pendingMode;
  const mode = () => {
    const levels = [...listeners.values()];
    if (levels.includes("detail")) return "detail";
    return levels.includes("open") ? "open" : "summary";
  };
  const suspend = () => {
    clearTimeout(timer);
    request?.abort();
    request = null;
  };
  const poll = async () => {
    if (document.visibilityState === "hidden" || navigator.onLine === false) return suspend();
    if (request || !listeners.size) return;
    clearTimeout(timer);
    const controller = new AbortController();
    request = controller;
    pendingMode = mode();
    let delay = 12000;
    try {
      const data = await readWork(group, controller.signal, pendingMode);
      if (controller.signal.aborted) return;
      current = data;
      currentMode = pendingMode;
      if (data.collaboration?.status === "active" || data.work?.tasks?.working ||
          data.work?.tasks?.queued || data.work?.tasks?.external || data.work?.checks?.watching) {
        delay = currentMode === "summary" ? 5000 : 2500;
      } else if (data.liveBackground) delay = 5500;
    } catch {
      if (controller.signal.aborted) return;
      current = null;
      delay = 5500;
    }
    request = null;
    timer = setTimeout(poll, delay);
    for (const notify of listeners.keys()) notify(current);
  };
  window.addEventListener("online", poll);
  window.addEventListener("offline", suspend);
  document.addEventListener("visibilitychange", poll);
  return {
    listeners,
    subscribe(notify, { open, refresh, details }) {
      const level = details ? "detail" : open ? "open" : "summary";
      listeners.set(notify, level);
      const usable = level === "summary" || level === currentMode || currentMode === "detail";
      if (current !== undefined && usable && !refresh) notify(current);
      if (refresh || (request && pendingMode !== mode())) suspend();
      if (listeners.size === 1 || open || refresh || details) {
        clearTimeout(timer);
        // Coalesce sidebar and conversation subscriptions from the same render.
        timer = setTimeout(poll, 0);
      }
    },
    close() {
      suspend();
      window.removeEventListener("online", poll);
      window.removeEventListener("offline", suspend);
      document.removeEventListener("visibilitychange", poll);
    },
  };
}

export function watchGroupWork(group, notify, options = {}) {
  if (typeof group.collaborationEnabled !== "boolean") return;
  const key = JSON.stringify([group.id, group.collaborationEnabled, group.members]);
  if (!watches.has(key)) watches.set(key, createWatch(group));
  const watch = watches.get(key);
  watch.subscribe(notify, options);
  return () => {
    watch.listeners.delete(notify);
    if (!watch.listeners.size) {
      watch.close();
      watches.delete(key);
    }
  };
}
