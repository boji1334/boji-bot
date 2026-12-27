// Keep decorative animations out of hidden tabs and off-screen message history.
import {motionPreference, reducedMotion} from '../design/motion.js';
const targets = new Map();
let observer, preferences;
function notify(entry) {
  const enabled = entry.visible && document.visibilityState !== "hidden" && (entry.staticContent || !reducedMotion());
  if (entry.enabled === enabled) return;
  entry.enabled = enabled;
  entry.change(enabled);
}
const publish = () => { for (const entry of targets.values()) notify(entry); };
export function watchVisibleMotion(el, change, { staticContent = false } = {}) {
  if (!targets.size) {
    document.addEventListener("visibilitychange", publish);
    motionPreference?.addEventListener?.("change", publish);
    if (typeof MutationObserver !== "undefined" && document.documentElement) {
      preferences = new MutationObserver(publish);
      preferences.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
    }
  }
  if (!observer && typeof IntersectionObserver !== "undefined") observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const target = targets.get(entry.target);
      if (target) { target.visible = entry.isIntersecting; notify(target); }
    }
  });
  targets.set(el, { visible: !observer, change, staticContent });
  if (observer) observer.observe(el);
  notify(targets.get(el));
  return () => {
    observer?.unobserve(el);
    targets.delete(el);
    if (!targets.size) {
      observer?.disconnect();
      observer = undefined;
      document.removeEventListener("visibilitychange", publish);
      motionPreference?.removeEventListener?.("change", publish);
      preferences?.disconnect();
      preferences = undefined;
    }
  };
}
