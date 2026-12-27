import { officeOwnerName } from "../lib/office.js";
import { useEffect, useState } from "preact/hooks";
import { html, Icon, IconButton, Notice, Skeleton } from "../components/ui.js";
import { BotAvatar } from "../components/avatar.js";
import { OfficeScene } from "../components/office-scene.js";
import { officeIsStale, officeState } from "../lib/office.js";
import { t, useLang } from "../lib/i18n.js";
import {RuntimeUpdate} from '../components/runtime-update.js';

function motionPref() {
  try { return localStorage.getItem("amb-office-motion") !== "off"; } catch { return true; }
}
export function OfficeScreen({ bots, botsError, snapshot, error, previews = {}, onRefresh, onRetryBots, onChat, onNeeds, onNew }) {
  const lang = useLang();
  const [motion, setMotion] = useState(motionPref);
  const [selected, setSelected] = useState(null);
  const [ownerStatus, setOwnerStatus] = useState('owner');
  const [visible, setVisible] = useState(document.visibilityState === "visible");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const change = () => { setVisible(document.visibilityState === "visible"); setNow(Date.now()); };
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [visible]);
  const toggleMotion = () => {
    const next = !motion;
    setMotion(next);
    try { localStorage.setItem("amb-office-motion", next ? "on" : "off"); } catch { /* optional preference */ }
  };
  const stale = officeIsStale(snapshot, error, now);
  const agents = (bots || []).map(bot => ({ bot, info: snapshot?.agents?.[bot.id], state: officeState(snapshot?.agents?.[bot.id], stale) }));
  const chosen = agents.find(a => a.bot.id === selected);
  const count = state => agents.filter(a => a.state === state).length;
  const waiting = !stale && agents.reduce((sum, a) => sum + (a.info?.attention || 0), 0);
  const clock = snapshot?.receivedAt ? new Date(snapshot.receivedAt).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  const connection = info => !info?.workspace ? "" : info.workspace.device.revoked ? t("office.offline") : info.workspace.device.online ? t("office.online") : info.workspace.device.kind === "ssh" ? t("office.onDemand") : t("office.offline");
  const wsName = info => info?.workspace?.name || t("office.notLoaded");
  return html`<section class="office-screen" data-office-motion=${motion && visible && !stale ? "on" : "off"}>
    <div class="office-content">
      <header class="office-header">
        <div><div class="office-title-row"><h1>${t("office.title")}</h1></div><p>${t("office.subtitle")}</p></div>
        <div class="office-actions">
          <${RuntimeUpdate}/>
          <${IconButton} icon=${motion ? "stop" : "spark"} label=${t(motion ? "office.pause" : "office.resume")} aria-pressed=${!motion} onClick=${toggleMotion} />
          <${IconButton} icon="refresh" label=${t("office.refresh")} onClick=${onRefresh} />
        </div>
      </header>
      <div class="office-summary">
        <span>${t("office.members", { count: agents.length })}</span>
        <span class="office-stat working"><i></i>${t("office.working", { count: count("working") })}</span>
        <span class="office-stat waiting"><i></i>${t("office.waiting", { count: count("waiting") })}</span>
        <span class="office-stat idle"><i></i>${t("office.resting", { count: count("idle") })}</span>
        <span role="status" class=${`office-sync${stale ? " stale" : ""}`} title=${clock ? t("office.lastSync", { time: clock }) : ""}><i></i>${!snapshot && !error ? t("office.loading") : t(stale ? "office.stale" : "office.live")}</span>
      </div>
      ${botsError && html`<${Notice} tone="err">${botsError}<button class="btn sm" onClick=${onRetryBots}>${t("common.retry")}</button><//>`}
      ${waiting > 0 && html`<button type="button" class="office-attention" onClick=${onNeeds}><${Icon} name="alert" size="md" /><span>${t("office.needsCount", { count: waiting })}</span><${Icon} name="chevRight" size="sm" /></button>`}
      <div class="office-workspace">
      <div class="office-visual">
      <div class="office-room" role="group" aria-label=${t("office.scene")}>
        <${OfficeScene} agents=${agents} active=${motion && visible && !stale} clockAt=${now} selected=${selected} onSelect=${setSelected} onOwnerChange=${setOwnerStatus} />
      </div>
      <p class="office-hint">${t("office.hint")}</p>
      ${!bots && !botsError && html`<div class="office-loading"><${Skeleton} w="70%" h="44px" /></div>`}
      ${bots && !bots.length && html`<div class="office-empty"><h2>${t("office.emptyTitle")}</h2><p>${t("office.emptyNote")}</p><button type="button" class="btn primary" onClick=${onNew}>${t("office.create")}</button></div>`}
      </div>
      <aside class="office-team-panel">
      <button type="button" class="office-owner" aria-pressed=${selected === 'office:boji'}
        onClick=${() => setSelected(selected === 'office:boji' ? null : 'office:boji')}>
        <img src="/amb/static/design/bots/boji.png" alt="" width="40" height="40" />
        <span>${officeOwnerName}<small>${t(`office.${ownerStatus}`)}</small></span>
        <${Icon} name="chevRight" size="sm" />
      </button>
      <header class="office-team-heading"><h2>${t("office.roster")}</h2><button type="button" class="btn sm" onClick=${onNew}><${Icon} name="plus" size="sm" />${t("office.create")}</button></header>
      <section class="office-members" aria-label=${t("office.roster")}>
        ${agents.map(({ bot, info, state }) => html`<div class=${`office-station ${state}`} key=${bot.id} data-bot-id=${bot.id} data-state=${state}>
          <button type="button" class=${`office-seat${selected === bot.id ? " selected" : ""}`} onClick=${() => setSelected(bot.id)} aria-pressed=${selected === bot.id} aria-label=${t("office.selectBot", { name: bot.name, state: t(`office.states.${state}`) })}>
            <span class="office-robot-mark"><${BotAvatar} bot=${bot} size=${36} /></span><span class="office-member-name">${bot.name}<small class=${`office-status ${state}`}><i></i>${t(`office.states.${state}`)}</small></span>
          </button>
          ${!stale && (info?.attention || 0) > 0 && html`<button type="button" class="office-seat-needs" onClick=${onNeeds} aria-label=${`${bot.name} · ${t("office.needsCount", { count: info.attention })}`}><${Icon} name="alert" size="xs" />${info.attention}</button>`}
        </div>`)}

      </section>
      ${chosen && html`<section class="office-bot-detail" key=${chosen.bot.id} aria-label=${t("office.robotDetails")}>
        <header><div><h2>${chosen.bot.name}</h2><span class=${`office-status ${chosen.state}`}><i></i>${t(`office.states.${chosen.state}`)}</span></div><button class="btn primary office-chat" onClick=${() => onChat(chosen.bot.id)}>${t("office.openConversation")}<${Icon} name="chevRight" size="sm" /></button></header>
        ${previews[chosen.bot.id]?.text && html`<p class="office-latest"><small>${t("office.latestActivity")}</small>${previews[chosen.bot.id].text}</p>`}
        <details class="office-project"><summary>${t("office.workspace")} · ${wsName(chosen.info)}</summary><dl>
          <dt>${t("office.device")}</dt><dd>${chosen.info?.workspace?.device.name || t("office.defaultWorkspace")} · ${stale ? t("office.states.unknown") : connection(chosen.info)}</dd>
          <dt>${t("office.workspace")}</dt><dd>${chosen.info?.workspace?.root || t("office.notLoaded")}</dd>
          <dt>${t("office.permission")}</dt><dd>${chosen.info?.workspace && !stale ? t(`perms.${chosen.info.workspace.permission}`) : "—"}</dd>
        </dl></details>
      </section>`}
      </aside>
      </div>
      <p class="office-source">${t("office.performance")}<span>${t("office.sourceCredit")}</span></p>
      <p class="office-footnote">${t("office.footnote")} ${t("office.positionNote")}</p>
    </div>
  </section>`;
}
