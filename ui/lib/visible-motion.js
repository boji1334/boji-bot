// Keep decorative animations out of hidden tabs and off-screen message history.
import {reducedMotion} from '../design/motion.js';
const targets = new Map();
let observer,preferences;const mq=matchMedia('(prefers-reduced-motion: reduce)');
const publish = () => {
  for (const [el, entry] of targets) entry.change(entry.visible && document.visibilityState !== "hidden"&&!reducedMotion());
};
export function watchVisibleMotion(el, change) {
  if (!targets.size){document.addEventListener("visibilitychange", publish);mq.addEventListener('change',publish);preferences=new MutationObserver(publish);preferences.observe(document.documentElement,{attributes:true,attributeFilter:['data-motion']});}
  if (!observer && typeof IntersectionObserver !== "undefined") observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const target = targets.get(entry.target);
      if (target) target.visible = entry.isIntersecting;
    }
    publish();
  });
  targets.set(el, { visible: !observer, change });
  if (observer) observer.observe(el);
  publish();
  return () => {
    observer?.unobserve(el);
    targets.delete(el);
    if (!targets.size) {
      observer?.disconnect();
      observer = undefined;
      document.removeEventListener("visibilitychange", publish);
      mq.removeEventListener('change',publish);preferences?.disconnect();preferences=undefined;
    }
  };
}
