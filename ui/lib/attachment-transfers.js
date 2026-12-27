// A submitted attachment belongs to its conversation, not the screen displaying it.
// Deliberately page-scoped: navigation is harmless, a reload never replays a message POST.
const jobs = new Map();
const listeners = new Map();
export const hasActiveTransfers = () => jobs.size > 0;
export const transferProgress = key => jobs.get(key)?.progress ?? null;
export function observeTransfer(key, fn) {
  const set = listeners.get(key) || new Set();
  listeners.set(key, set); set.add(fn);
  return () => { set.delete(fn); if (!set.size) listeners.delete(key); };
}
function notify(key, refresh = false) {
  for (const fn of listeners.get(key) || []) fn(transferProgress(key), refresh);
}

// Two independent files can overlap; keep headroom under the server's four-request
// cap, even when a user starts another batch in a different conversation.
const queue = []; let active = 0;
function drain() {
  while (active < 2 && queue.length) {
    const {signal, work, resolve, reject} = queue.shift();
    if (signal.aborted) { reject(signal.reason); continue; }
    active++;
    Promise.resolve().then(work).then(resolve, reject).finally(() => { active--; drain(); });
  }
}
function scheduled(signal, work) {
  return new Promise((resolve, reject) => { queue.push({signal, work, resolve, reject}); drain(); });
}

export function beginTransfer(key, attachments) {
  if (jobs.has(key) || !attachments.length) return null;
  const files = attachments.map(item => item.file), startedAt = Date.now();
  const size = files.reduce((n, f) => n + f.size, 0);
  const states = files.map(() => ({loaded: 0})), controller = new AbortController();
  const job = {
    progress: {total: files.length, index: 1, done: 0, name: files[0].name, size, startedAt, lastProgressAt: startedAt},
    async upload(uploadOne) {
      // Promise.all preserves selection order, even if the second file finishes first.
      const requests = files.map((file, i) => scheduled(controller.signal, async () => {
        const update = patch => {
          if (controller.signal.aborted || jobs.get(key) !== job) return;
          states[i] = {...states[i], retrying: 0, ...patch};
          const pending = states.findIndex(s => !s.done);
          job.progress = {...job.progress, index: (pending < 0 ? i : pending) + 1, name: files[pending < 0 ? i : pending].name,
            loaded: states.reduce((n, s) => n + s.loaded, 0), done: states.filter(s => s.done).length,
            confirming: states.every(s => s.done || s.confirming), retrying: Math.max(...states.map(s => s.retrying || 0)), lastProgressAt: Date.now()};
          notify(key);
        };
        const receipt = await uploadOne(file, controller.signal, update);
        update({loaded: file.size, done: true});
        return receipt.id;
      }));
      try { return await Promise.all(requests); }
      catch (error) { controller.abort(error); throw error; }
    },
    // Hold the per-conversation lock THROUGH message acceptance, not just upload.
    finish(refresh = false) {
      if (jobs.get(key) !== job) return;
      jobs.delete(key); notify(key, refresh);
    },
  };
  jobs.set(key, job); notify(key); return job;
}
