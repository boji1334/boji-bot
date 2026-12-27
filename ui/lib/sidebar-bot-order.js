import { useEffect, useMemo, useRef, useState } from "preact/hooks";

const ORDER_KEY = "amb-sidebar-bot-order";
const HOLD_MS = 170;
const MOVE_PX = 5;

function savedOrder() {
  try {
    const order = JSON.parse(localStorage.getItem(ORDER_KEY));
    if (Array.isArray(order)) return order.filter(id => typeof id === "string");
  } catch { /* The list remains usable without browser storage. */ }
  return [];
}

function orderedBots(bots, order) {
  if (!bots || !order.length) return bots;
  const remaining = new Map(bots.map(bot => [bot.id, bot]));
  const result = [];
  for (const id of order) {
    if (remaining.has(id)) {
      result.push(remaining.get(id));
      remaining.delete(id);
    }
  }
  return result.concat([...remaining.values()]);
}

export function useBotOrder(bots) {
  const [order, setOrder] = useState(savedOrder);
  const ordered = useMemo(() => orderedBots(bots, order), [bots, order]);
  const move = (id, target, after) => {
    if (!ordered || id === target) return;
    const ids = ordered.map(bot => bot.id);
    const from = ids.indexOf(id), to = ids.indexOf(target);
    if (from < 0 || to < 0) return;
    const index = to + Number(after) - Number(from < to);
    if (index === from) return;
    ids.splice(from, 1);
    ids.splice(index, 0, id);
    setOrder(ids);
    try { localStorage.setItem(ORDER_KEY, JSON.stringify(ids)); } catch { /* Session-only order. */ }
  };
  return { ordered, move };
}

function inside(rect, x, y) {
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

function dropAt(list, id, x, y) {
  if (!inside(list.getBoundingClientRect(), x, y)) return null;
  const rows = Array.from(list.querySelectorAll("[data-sort-bot]"), row => ({ id: row.dataset.sortBot, rect: row.getBoundingClientRect() }));
  if (!rows.length || y < rows[0].rect.top || y >= rows[rows.length - 1].rect.bottom) return null;
  const row = rows.find(({ rect }) => y < rect.bottom);
  return row && row.id !== id ? { id: row.id, after: y >= (row.rect.top + row.rect.bottom) / 2 } : null;
}

// Only a held, moving left mouse button starts a drag. Keep normal navigation
// and the browser's ordinary pointer behavior until that threshold is met.
export function useBotAvatarDrag(list, enabled, move) {
  const [drag, setDrag] = useState(null);
  const latest = useRef(null), cancelGesture = useRef(null), ignoreClick = useRef(false);
  latest.current = { enabled, move };
  useEffect(() => () => cancelGesture.current?.(false), []);
  useEffect(() => { if (!enabled) cancelGesture.current?.(); }, [enabled]);

  const start = (event, id) => {
    if (!latest.current.enabled || event.pointerType !== "mouse" || event.button !== 0 || !event.isPrimary || cancelGesture.current) return;
    const { pointerId, clientX: startX, clientY: startY, currentTarget: handle } = event;
    const started = performance.now();
    const nav = list.current;
    if (!nav) return;
    let x = startX, y = startY, active = false, frame = 0, target = null;

    function showTarget() {
      const next = dropAt(nav, id, x, y);
      if (next?.id !== target?.id || next?.after !== target?.after) {
        target = next;
        setDrag({ id, target });
      }
    }
    function scrollEdge() {
      frame = 0;
      const rect = nav.getBoundingClientRect();
      if (!inside(rect, x, y)) return;
      const delta = y - rect.top < 24 ? -8 : rect.bottom - y < 24 ? 8 : 0;
      if (!delta) return;
      const before = nav.scrollTop;
      nav.scrollTop += delta;
      if (nav.scrollTop !== before) {
        showTarget();
        frame = requestAnimationFrame(scrollEdge);
      }
    }
    function update(e) {
      if (e.pointerId !== pointerId) return;
      if (!(e.buttons & 1) || !latest.current.enabled) return finish();
      x = e.clientX;
      y = e.clientY;
      if (!active) {
        if (performance.now() - started < HOLD_MS || Math.hypot(x - startX, y - startY) < MOVE_PX) return;
        active = true;
        try { handle.setPointerCapture(pointerId); } catch { /* Window listeners still track the drag. */ }
        setDrag({ id, target: null });
      }
      e.preventDefault();
      showTarget();
      if (!frame) frame = requestAnimationFrame(scrollEdge);
    }
    function finish(render = true) {
      if (cancelGesture.current !== finish) return;
      cancelGesture.current = null;
      window.removeEventListener("pointermove", update, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", cancelPointer, true);
      handle.removeEventListener("lostpointercapture", cancelPointer);
      window.removeEventListener("keydown", cancelKey, true);
      window.removeEventListener("blur", blur);
      if (frame) cancelAnimationFrame(frame);
      if (!active) return;
      ignoreClick.current = true;
      if (render) setDrag(null);
      // On pointerup, implicit release keeps any synthesized click directed at
      // the list, where the capture handler below consumes it.
    }
    function release(e) {
      if (e.pointerId !== pointerId || e.button !== 0) return;
      const drop = active && latest.current.enabled ? dropAt(nav, id, e.clientX, e.clientY) : null;
      finish();
      if (drop) latest.current.move(id, drop.id, drop.after);
    }
    function cancelPointer(e) {
      if (e.pointerId === pointerId) finish();
    }
    function cancelKey(e) {
      if (e.key !== "Escape") return;
      if (active) { e.preventDefault(); e.stopPropagation(); }
      finish();
    }
    function blur() { finish(); }

    cancelGesture.current = finish;
    window.addEventListener("pointermove", update, { capture: true, passive: false });
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", cancelPointer, true);
    handle.addEventListener("lostpointercapture", cancelPointer);
    window.addEventListener("keydown", cancelKey, true);
    window.addEventListener("blur", blur);
  };

  return {
    drag, start,
    pointerDownCapture: () => { if (!cancelGesture.current) ignoreClick.current = false; },
    clickCapture: (e) => {
      if (!e.detail || !ignoreClick.current || !e.target.closest?.("[data-sort-bot]")) return;
      ignoreClick.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
