import { useEffect, useRef, useState } from "preact/hooks";
import { html, IconButton, Notice } from "./ui.js";
import { officeSceneData } from "../lib/office.js";
import { BOT_CHARS, charOf } from "./avatar.js";
import { officeAvatarDescriptor } from "../lib/office-avatars.js";
const avatarForBot = bot => { const key = charOf(bot); return officeAvatarDescriptor(key, BOT_CHARS[key]); };
import { t } from "../lib/i18n.js";
import { reducedMotion } from "../design/motion.js";
import {toast} from '../lib/store.js';
import { loadOfficePositions, loadOfficeBilliards, saveOfficePositions } from "../lib/office-positions.js";

export function OfficeScene({ agents, active, clockAt, selected, onSelect, onOwnerChange }) {
  const canvas = useRef(null), engine = useRef(null), latest = useRef(null);
  const [floor, setFloor] = useState(0);
  const [pages, setPages] = useState({ index: 0, count: 1 });
  const [ready, setReady] = useState(false), [error, setError] = useState(false), [attempt, setAttempt] = useState(0);
  const data = officeSceneData(agents, avatarForBot), key = JSON.stringify(data);
  latest.current = { data, active, selected, onSelect };
  useEffect(() => {
    let stopped = false, observer, resize, visible = true, instance;
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      instance?.setVisible(visible && !document.hidden);
      instance?.setActive(!!latest.current.active && visible && !reducedMotion() && !document.hidden);
    };
    const change = () => { if (document.hidden) instance?.persist(); apply(); };
    const checkpoint = () => instance?.persist();
    setReady(false); setError(false);
    import("../lib/office-scene-engine.js").then(({ createOfficeScene }) => {
      const target = canvas.current;
      if (stopped || !target || !target.isConnected) return;
      instance = createOfficeScene(target, { title: t("office.title"), onOwnerChange, describeAgent: a => t("office.selectBot", {name:a.name,state:t(`office.states.${a.pending>0?'waiting':a.status}`)}), onError: () => { setError(true); setReady(false); }, onPreferenceChange: apply, onFloorChange: (level, index, count) => { setFloor(level); setPages({ index, count }); }, initialPositions: loadOfficePositions(), initialBilliards: loadOfficeBilliards(), onPersist: saveOfficePositions, onSelect: h => latest.current.onSelect(h?.type === "agent" ? h.id : null) });
      engine.current = instance; instance.updateActivity = apply; target.__officeScene = instance;
      instance.setData(latest.current.data, null); apply(); instance.invalidate();
      preference.addEventListener("change", change);
      document.addEventListener("visibilitychange", change); window.addEventListener("pagehide", checkpoint);
      if (typeof IntersectionObserver !== "undefined") {
        observer = new IntersectionObserver(entries => { visible = entries.some(e => e.isIntersecting); apply(); });
        observer.observe(target);
      }
      let previousWidth = target.clientWidth;
      resize = new ResizeObserver(() => { if (!stopped && target.isConnected) { const width = target.clientWidth; instance.resize(Math.abs(width - previousWidth) > previousWidth * 0.1); previousWidth = width; instance.invalidate(); } });
      resize.observe(target);
      setReady(true);
    }).catch(() => { if (!stopped) { instance?.destroy(); engine.current = null; setError(true); } });
    return () => {
      stopped = true; observer?.disconnect(); resize?.disconnect();
      preference.removeEventListener("change", change); document.removeEventListener("visibilitychange", change); window.removeEventListener("pagehide", checkpoint);
      instance?.destroy(); if (canvas.current) delete canvas.current.__officeScene; engine.current = null;
    };
  }, [attempt]);
  useEffect(() => { if (ready && engine.current) { engine.current.setData(latest.current.data, null); engine.current.invalidate(); } }, [key, ready]);
  useEffect(() => { if (ready && engine.current) { engine.current.updateActivity(); } }, [active, ready]);
  // Reuse the screen's existing one-second clock. Pausing character motion does
  // not freeze the wall clock, and hidden/offscreen scenes do no clock drawing.
  useEffect(() => { if (ready && engine.current) engine.current.updateClock(clockAt); }, [clockAt, ready]);
  useEffect(() => { if (ready && engine.current) { engine.current.select(selected ? { type: "agent", id: selected } : null); engine.current.invalidate(); } }, [selected, ready]);
  const camera = action => {
    const e = engine.current; if (!e) return;
    if (!action) e.fit(); else e.zoomAt(action, e.cv.width / 2, e.cv.height / 2);
    e.invalidate();
  };
  return html`<div class="office-stage" data-ready=${ready}>
    <canvas ref=${canvas} class="office-canvas" tabIndex="0" role="img" aria-label=${t("office.scene")+' · '+t('office.keyboardHint')} aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight + - Home Escape" />
    ${!ready && !error && html`<div class="office-scene-message" role="status">${t("office.sceneLoading")}</div>`}
    ${error && html`<div class="office-scene-message"><${Notice} tone="err">${t("office.sceneError")}<button class="btn sm" onClick=${() => setAttempt(n => n + 1)}>${t("common.retry")}</button><//></div>`}
    <div class="office-floor-select" role="group" aria-label=${t("office.floor")}>
      ${['workFloor', 'restFloor'].map((name, level) => html`<button type="button" disabled=${!ready} aria-pressed=${floor === level}
        onClick=${() => { onSelect(null); engine.current?.setFloor(level); engine.current?.fit(); }}>${t(`office.${name}`)}</button>`)}
      ${pages.count > 1 && html`<select aria-label=${t('office.teamPage')} value=${pages.index}
        onChange=${e => { onSelect(null); engine.current?.setPage(Number(e.target.value)); }}>
        ${Array.from({ length: pages.count }, (_, i) => html`<option value=${i}>${i + 1} / ${pages.count}</option>`)}
      </select>`}
    </div>
    <div class="office-camera" aria-label=${t("office.camera")}>
      ${floor === 1 && html`<button class="btn sm office-pool" type="button" disabled=${!ready} onClick=${()=>{if(!engine.current?.active){toast(t('office.resume'));return;}if(!engine.current.invitePool())toast(t('office.poolUnavailable'));}}>${t('office.playPool')}</button>`}
      <button class="btn sm" aria-label=${t("office.zoomOut")} disabled=${!ready} onClick=${() => camera(-1)}>−</button>
      <button class="btn sm" disabled=${!ready} onClick=${() => camera(0)}>${t("office.fit")}</button>
      <${IconButton} icon="plus" label=${t("office.zoomIn")} disabled=${!ready} onClick=${() => camera(1)} />
    </div>
  </div>`;
}
