// Batch presentation work, not the stream itself. Every delta still reaches
// the reducer in arrival order. First text and non-stream events are barriers.
export function createReplyFrameQueue(commit, signal, {
  request = callback => requestAnimationFrame(callback),
  cancel = frame => cancelAnimationFrame(frame),
  hidden = () => document.hidden,
} = {}) {
  let pending = [], frame = null, closed = false;
  const seen = new Set();
  const flush = () => {
    if (frame !== null) cancel(frame);
    frame = null;
    const batch = pending;
    pending = [];
    if (!closed && !signal.aborted && batch.length) commit(batch);
  };
  const close = () => {
    closed = true;
    flush();
    seen.clear();
    signal.removeEventListener("abort", close);
  };
  signal.addEventListener("abort", close, { once: true });
  return {
    push(update, streamKey) {
      if (closed || signal.aborted) return;
      const first = !seen.has(streamKey);
      if (streamKey !== undefined) seen.add(streamKey);
      pending.push(update);
      if (streamKey === undefined || first || hidden()) flush();
      else if (frame === null) frame = request(() => { frame = null; flush(); });
    },
    flush,
    close,
  };
}
