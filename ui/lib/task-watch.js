import { api } from "./api.js";
import { refreshLivePoll, subscribeLivePoll } from "./live-poll.js";

// The transcript and the inspector share both endpoints independently. Changing
// the active run cancels only the previous run's activity, not the whole task.
export function watchTask(id, listener) {
  const path = `/tasks/${encodeURIComponent(id)}`;
  return subscribeLivePoll(path, signal => api(path, { signal, retryDelays: [] }), listener, { interval: 3000 });
}

export function refreshTask(id) {
  refreshLivePoll(`/tasks/${encodeURIComponent(id)}`);
}
