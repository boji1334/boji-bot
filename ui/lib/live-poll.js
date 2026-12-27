// One in-flight read per resource, at the fastest visible consumer's cadence.
const channels = new Map();

function visible() {
  return document.visibilityState !== "hidden" && navigator.onLine !== false;
}

function createChannel(key, load) {
  const listeners = new Map();
  let timer, request, lastValue, lastError, receivedAt = 0;

  function schedule() {
    clearTimeout(timer);
    if (!visible() || request || !listeners.size) return;
    const interval = Math.min(...listeners.values());
    const remaining = receivedAt ? Math.max(0, receivedAt + interval - Date.now()) : 0;
    timer = setTimeout(refresh, remaining);
  }

  function suspend() {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
  }

  function wake() {
    if (!visible()) suspend();
    else void refresh();
  }

  async function refresh() {
    if (request || !listeners.size || !visible()) return;
    clearTimeout(timer);
    const controller = new AbortController();
    request = controller;
    let value, error;
    try {
      value = await load(controller.signal);
    } catch (cause) {
      error = cause;
    }
    if (controller.signal.aborted) return;
    request = undefined;
    receivedAt = Date.now();
    if (!error) lastValue = value;
    lastError = error;
    schedule();
    for (const notify of [...listeners.keys()]) {
      if (listeners.has(notify)) notify(lastValue, error);
    }
  }

  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  window.addEventListener("offline", wake);
  window.addEventListener("pageshow", wake);
  return {
    refresh,
    subscribe(listener, interval) {
      listeners.set(listener, interval);
      if (receivedAt) listener(lastValue, lastError);
      if (!receivedAt || Date.now() - receivedAt >= interval) void refresh();
      else schedule();
      return () => {
        if (!listeners.delete(listener)) return;
        if (listeners.size) return schedule();
        suspend();
        channels.delete(key);
        document.removeEventListener("visibilitychange", wake);
        window.removeEventListener("online", wake);
        window.removeEventListener("offline", wake);
        window.removeEventListener("pageshow", wake);
      };
    },
  };
}

export function subscribeLivePoll(key, loader, listener, { interval = 5000 } = {}) {
  if (!channels.has(key)) channels.set(key, createChannel(key, loader));
  return channels.get(key).subscribe(listener, interval);
}

export function refreshLivePoll(key) {
  void channels.get(key)?.refresh();
}
