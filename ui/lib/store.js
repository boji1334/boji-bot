// 极小的全局状态：toast、确认框、主题。toast 的文字在调用时就按当前语言取好。组件用 useStore 订阅。
import { useEffect, useState } from "preact/hooks";
import { ms } from "../design/motion.js";
import { t } from "./i18n.js";

export function createStore(initial) {
  let value = initial;
  const subs = new Set();
  return {
    get: () => value,
    set(next) {
      value = typeof next === "function" ? next(value) : next;
      for (const fn of subs) fn(value);
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

export function useStore(store) {
  const [v, setV] = useState(store.get());
  useEffect(() => store.subscribe(setV), [store]);
  return v;
}

// —— toasts ——
export const toasts = createStore([]);
let toastSeq = 0;
const removeExpiredToasts = () => {
  const now = Date.now();
  toasts.set(list => list.filter(item => item.expiresAt > now));
};
globalThis.document?.addEventListener("visibilitychange", removeExpiredToasts);
/** 错误提示最多显示 10 秒，相同提示合并且不延长。 */
export function toast(text, kind = "ok") {
  removeExpiredToasts();
  const existing = toasts.get().find(item => item.kind === kind && item.text === text);
  if (kind === "err" && existing) return existing.id;
  const id = ++toastSeq;
  const duration = kind === "err" ? 10_000 : 1_600;
  toasts.set((l) => [...l.filter((t) => !(t.kind === kind && t.text === text)), { id, text, kind, expiresAt: Date.now() + duration }]);
  setTimeout(() => kind === "err" ? removeExpiredToasts() : dismissToast(id), duration);
  return id;
}
export function dismissToast(id) {
  toasts.set((l) => l.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
  setTimeout(() => toasts.set((l) => l.filter((t) => t.id !== id)), ms("--dur-base", 180));
}
export const saved = () => toast(t("common.saved"));
export const failed = (e) => toast(typeof e === "string" ? e : e?.message || t("common.error"), "err");

// —— confirm sheet ——
export const dialog = createStore(null);
/** confirm({ title, body, confirmLabel, danger, check }) → Promise<boolean>。check：{ label, value }，框里多一个勾选项，选择写回 check.value */
export function confirmSheet(opts) {
  return new Promise((resolve) => dialog.set({ ...opts, resolve }));
}
