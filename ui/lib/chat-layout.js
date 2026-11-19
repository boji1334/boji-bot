// ResizeObserver and native scroll events can arrive in either order during reflow.
// Remember viewport height so a resize-induced scroll event does not unpin the reader.
const heights = new WeakMap();
export function syncChatViewport(el, isPinned) {
  const previous = heights.get(el), height = el.clientHeight;
  heights.set(el, height);
  if (previous !== undefined && previous !== height && isPinned()) el.scrollTop = el.scrollHeight;
}
export function observeChatViewport(el, isPinned) {
  if (!el) return () => {};
  heights.set(el, el.clientHeight);
  if (typeof ResizeObserver === "undefined") return () => heights.delete(el);
  const observer = new ResizeObserver(() => {
    if (isPinned()) el.scrollTop = el.scrollHeight;
    heights.set(el, el.clientHeight);
  });
  observer.observe(el);
  return () => { observer.disconnect(); heights.delete(el); };
}
