// Recover the display connection only. A submitted prompt is never replayed.
export async function followChatEvents({ start, resume, read, handlers = {}, signal, turnId,
  idleMs = 45_000, delays = [1000, 2000, 4000, 8000, 15000, 30000],
  window: win = globalThis.window, document: doc = globalThis.document }) {
  let current, wakeDelay, terminal = false, first = true, attempt = 0, wake = false;
  const abort = () => { current?.abort(); wakeDelay?.(); };
  const reconnect = () => {
    // Before input.id, cancelling a POST makes delivery ambiguous. Let its
    // acknowledgement arrive (or its transport deadline expire) first.
    if (!turnId || doc?.visibilityState === 'hidden') return;
    wake = true; current?.abort(); wakeDelay?.();
  };
  signal?.addEventListener('abort', abort, { once: true });
  win?.addEventListener('online', reconnect);
  doc?.addEventListener('visibilitychange', reconnect);
  try {
    while (!signal?.aborted) {
      current = new AbortController(); wake = false;
      let timer, healthy = false, expired = false;
      const began = Date.now();
      const progress = () => {
        clearTimeout(timer);
        timer = setTimeout(() => { expired = true; current.abort(); }, idleMs);
      };
      const connected = () => { healthy = true; handlers.connection?.({ state: 'connected' }); };
      const events = new Proxy(handlers, { get(target, key) {
        return data => {
          if (signal?.aborted || terminal) return;
          if (key === 'input' && data?.id) turnId = data.id;
          if (key === 'snapshot' && data?.id) turnId = data.id;
          if (key === 'done' || key === 'error') terminal = true;
          connected();
          target[key]?.(data);
          if (terminal) current.abort();
        };
      } });
      progress();
      let failure;
      try {
        const open = first ? start : child => resume(turnId, child);
        first = false;
        await read(open(current.signal), events, progress);
      } catch (error) { failure = error; }
      finally { clearTimeout(timer); current = null; }
      if (signal?.aborted || terminal) return;
      // No input acknowledgement means delivery is unknown; leave the draft for
      // inspection instead of risking another POST or following a different turn.
      if (!turnId) {
        if (failure?.status) throw failure;
        throw Object.assign(new Error(failure?.message || 'Chat input acknowledgement missing'), { name: 'ChatDeliveryUnknownError' });
      }
      if (failure?.status && failure.status < 500 && ![408, 429].includes(failure.status)) throw failure;
      if (wake) { handlers.connection?.({ state: 'retrying', attempt: Math.max(1, attempt) }); continue; }
      if (healthy && Date.now() - began >= 15_000) attempt = 0;
      const delayMs = delays[Math.min(attempt++, delays.length - 1)];
      handlers.connection?.({ state: 'retrying', attempt, delayMs, reason: expired ? 'timeout' : 'disconnect' });
      await new Promise(resolve => {
        const finish = () => { clearTimeout(wait); wakeDelay = null; resolve(); };
        const wait = setTimeout(finish, delayMs); wakeDelay = finish;
        if (signal?.aborted) finish();
      });
    }
  } finally {
    current?.abort(); wakeDelay?.();
    signal?.removeEventListener('abort', abort);
    win?.removeEventListener('online', reconnect);
    doc?.removeEventListener('visibilitychange', reconnect);
  }
}
