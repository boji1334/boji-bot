// Resize and native scroll events can arrive in either order. Follow changes to
// both the viewport and the transcript, including late math, images and tool details.
export const NEAR_BOTTOM = 80;
const sizes = new WeakMap();
export function syncChatViewport(el, isPinned) {
  const previous = sizes.get(el), viewport = el.clientHeight, content = el.scrollHeight;
  sizes.set(el, {viewport, content});
  if (!previous || (previous.viewport === viewport && previous.content === content) || !isPinned()) return;
  // A resize can clamp the scroll position. Preserve an upward scroll past that position.
  const oldBottom = Math.max(0, Math.min(previous.content - previous.viewport, content - viewport));
  if (oldBottom - el.scrollTop < NEAR_BOTTOM) el.scrollTop = content;
}
export function observeChatViewport(el, isPinned) {
  if (!el) return () => {};
  syncChatViewport(el, isPinned);
  if (typeof ResizeObserver === "undefined") return () => sizes.delete(el);
  const observer = new ResizeObserver(() => syncChatViewport(el, isPinned));
  observer.observe(el);
  if (el.firstElementChild) observer.observe(el.firstElementChild);
  return () => { observer.disconnect(); sizes.delete(el); };
}
