import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { html, Icon, IconButton, Sheet, Splitter } from "./ui.js";
import { prefs, setPrefs } from "../lib/prefs.js";
import { useStore } from "../lib/store.js";
import { TaskDetail } from "./tasks.js";
import { BackgroundWork } from "./background-work.js";
import { api } from "../lib/api.js";
import { BotAvatar } from "./avatar.js";
import { t, useLang } from "../lib/i18n.js";
import { compactModel } from "../lib/models.js";
import { previewFile } from "../lib/file-preview.js";

// Persist route identifiers in this browser tab. Titles and permissions come from the live catalog.
const tabsKey = "boji.workspace.tabs.v1";
const maxTabs = 12;

export function WorkspaceTabs({route, bot, bots, groups, onChoose, onBot, onGroup, go}) {
  useLang();
  const [opened, setOpened] = useState(() => {
    try {
      const value = JSON.parse(sessionStorage.getItem(tabsKey) || "[]");
      return Array.isArray(value) ? value.filter(x => typeof x === "string").slice(-maxTabs) : [];
    } catch { return []; }
  });
  const activeLink = useRef(null);
  const entries = new Map();
  for (const b of bots || []) entries.set("chat/" + b.id, {name: b.name, icon: "chat", open: () => onBot(b.id)});
  for (const g of groups || []) entries.set("group/" + g.id, {name: g.name, icon: "users", open: () => onGroup(g.id)});
  entries.set("office", {name: t("office.title"), icon: "monitor", open: () => go("/office")});
  entries.set("terminal", {name: t("custom.terminal.title"), icon: "code", open: () => go("/terminal")});
  const active = route.view === "group" ? "group/" + route.groupId :
    ["chat", "app"].includes(route.view) ? "chat/" + (bot?.id || "") : route.view;
  const known = entries.has(active);
  const visible = opened.filter(id => entries.has(id));
  if (known && !visible.includes(active)) visible.push(active);
  useEffect(() => {
    if (known) setOpened(prev => prev.includes(active) ? prev : [...prev, active].slice(-maxTabs));
  }, [active, known]);
  useEffect(() => {
    try { sessionStorage.setItem(tabsKey, JSON.stringify(opened)); } catch {}
    activeLink.current?.scrollIntoView({block:"nearest", inline:"nearest"});
  }, [active, opened]);
  if (!known) return null;
  const close = (id) => {
    if (id === active) {
      const i = visible.indexOf(id);
      const next = visible[i - 1] || visible[i + 1];
      if (!next) return;
      entries.get(next).open();
    }
    setOpened(prev => prev.filter(x => x !== id));
  };
  return html`<nav class="desk-tabs" aria-label=${t("custom.desk.tabs")}>
    <div class="desk-tabs-scroll">${visible.map(id => {
      const tab = entries.get(id);
      return html`<div key=${id} class=${"desk-tab" + (id === active ? " current" : "")}>
        <button type="button" ref=${id === active ? activeLink : undefined} aria-current=${id === active ? "page" : undefined}
          title=${tab.name} onClick=${tab.open}><${Icon} name=${tab.icon} size="sm"/><span>${tab.name}</span></button>
        ${visible.length > 1 && html`<button class="desk-tab-close" type="button" title=${t("common.close")} aria-label=${t("common.close") + " · " + tab.name} onClick=${() => close(id)}><${Icon} name="close" size="xs"/></button>`}
      </div>`;
    })}</div>
    <${IconButton} icon="plus" label=${t("app.palette.title")} onClick=${onChoose}/>
  </nav>`;
}

function GroupTaskDetail({id, onClose}) {
  const [task,setTask] = useState(null);
  const [error,setError] = useState("");
  const [attempt,setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    api("/tasks/" + encodeURIComponent(id), {signal:controller.signal}).then(result => {
      if (!controller.signal.aborted) setTask(result.task);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  },[id,attempt]);
  return html`<${Sheet} wide title=${task?.title || t("custom.finish.taskDetails")} onClose=${onClose}>
    ${task ? html`<${TaskDetail} task=${task} showStage/>` : error ? html`<p role="alert">${error} <button class="text" onClick=${()=>setAttempt(n=>n+1)}>${t("common.retry")}</button></p>` : t("common.loading")}
  <//>`;
}

export function GroupContext({job, members, models, defaultModel, items, cacheKey, liveCount, onMention, onJump, onClose,
  section, onSection, work, unavailable, onRefresh, onSettings}) {
  useLang();
  const panel = useRef(null);
  const { groupPanelW } = useStore(prefs);
  const [openedTask,setOpenedTask] = useState("");
  const sections = [
    ["activity", t("group.collaboration.timeline")],
    ["background", t("group.monitor.tab")],
    ["members", t("custom.desk.members"), members.length],
    ["files", t("custom.desk.files")],
  ];
  if (job) sections.splice(1, 0, ["task", t("group.collaboration.compose")]);
  useEffect(() => {
    panel.current?.querySelector(".desk-segments [aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [section]);
  const nameOf = id => members.find(b => b.id === id)?.name || t("group.removedBot");
  const activity = useMemo(() => (items || []).filter(item => !item.supersededBy && item.mid &&
    (item.kind === "note" || item.role === "assistant")).slice(-40).reverse(), [items]);
  const lead = job?.participants?.find(p => p.role === "lead");
  const goal = job?.goal?.trim() || "";
  const mentioned = members.find(b => goal.startsWith("@" + b.name + " "));
  const subject = mentioned ? goal.slice(mentioned.name.length + 1).trimStart() : goal;
  const title = subject.split(/[\n，。；！？]|[.!?;]\s/u, 1)[0].trim() || subject; // i18n-ignore: input language
  const phaseKeys = {plan:"phasePlan",execute:"phaseExecute",review:"phaseReview",wrap:"phaseWrap"};
  const stateKeys = {active:"statusActive", completed:"statusCompleted", stopped:"statusStopped", blocked:"statusBlocked", failed:"statusFailed",
    done:"statusCompleted", running:"running", settling:"running", ended:"statusStopped", pending:"waiting", ready:"preparing", queued:"queued", budget:"statusBlocked", needs_you:"statusBlocked", interrupted:"statusBlocked"};
  const statusText = state => stateKeys[state] ? t(`group.collaboration.${stateKeys[state]}`) : state;
  const files = useMemo(() => {
    const seen = new Set(), result = [];
    for (const item of [...(items || [])].reverse()) {
      if (item.supersededBy) continue;
      const conv = item.collaborationId ? cacheKey : item.conv;
      for (const file of item.files || []) {
        const key = JSON.stringify([conv, file.path]);
        if (conv && !file.gone && !seen.has(key)) {
          seen.add(key); result.push({key, file, conv});
        }
      }
    }
    return result;
  }, [items, cacheKey]);
  return html`<aside ref=${panel} class="desk-context" aria-label=${t("custom.desk.context")}>
    <${Splitter} class="split-group" size="--group-panel-w" edge="end" label=${t("app.resizePanel")} value=${groupPanelW}
      room=${() => (panel.current?.parentElement?.clientWidth || window.innerWidth) - 360} constrainToRoom
      onCommit=${width => setPrefs({groupPanelW:width})} />
    <header><strong>${t("custom.desk.context")}</strong><${IconButton} icon="close" label=${t("common.close")} onClick=${onClose}/></header>
    <div class="desk-segments">${sections.map(([id, label, count]) => html`<button key=${id} type="button"
      aria-pressed=${section === id} onClick=${() => onSection(id)}>${label}
      ${(id === "files" || count != null) && html`<small>${id === "files" ? files.length : count}</small>`}</button>`)}</div>
    <div class="desk-context-list" key=${section}>${section === "background" ? html`<${BackgroundWork} work=${work}
      members=${members} unavailable=${unavailable} onTask=${setOpenedTask} onRefresh=${onRefresh} onSettings=${onSettings}>
      ${job && !unavailable && html`<button type="button" class="work-task" onClick=${() => onSection("task")}>
        <span>${t("group.collaboration.compose")} · ${statusText(job.status)}</span><${Icon} name="chevRight" size="xs"/>
      </button>`}
    <//>`
    : section === "activity" ? html`<div class="group-activity-feed">
      ${activity.map(it => {
        const bot = members.find(b => b.id === it.botId);
        return html`<button type="button" key=${it.mid} onClick=${()=>onJump(it.mid)}>
          ${it.kind === "note" ? html`<${Icon} name="pulse" size="sm"/>` : html`<${BotAvatar} bot=${bot} id=${it.botId} size=${20}/>`}
          <span><span class="task-event-header"><span class="task-event-name">${it.kind === "note" ? it.text : nameOf(it.botId)}</span>
            <time dateTime=${new Date(it.at).toISOString()}>${new Date(it.at).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})}</time></span>
          ${it.kind !== "note" && html`<span class="feed-preview">${it.text || t("info.emptyMessage")}</span>`}</span>
        </button>`;
      })}
      ${!activity.length && html`<p class="desk-empty">${t(items ? "group.noMessages" : "common.loading")}</p>`}
    </div>` : section === "task" && job ? html`<article class="group-task-sheet" key=${job.id}>
      <h3>${title || t("group.collaboration.compose")}</h3>
      <div class="task-state" data-state=${job.status} role="status">${statusText(job.status)}</div>
      ${job.reason && html`<p class="task-reason">${job.reason}</p>`}
      ${goal && html`<details class="task-request"><summary>${t("group.collaboration.request")}</summary><p>${goal}</p></details>`}
      ${job.activity?.length > 0 && html`<h4>${t("group.collaboration.timeline")}</h4>
      <ol class="task-events">${job.activity.map(s => {
        const bot = members.find(b => b.id === s.botId);
        const at = s.endedAt || s.startedAt;
        const content = html`<span class="task-event-header">
          <span class="task-event-name">${s.phase === "execute" && lead ? nameOf(lead.botId) + " → " : ""}${nameOf(s.botId)}</span>
          ${at > 0 && html`<time dateTime=${new Date(at).toISOString()} title=${new Date(at).toLocaleString()}>${new Date(at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}</time>`}
        </span><span class="task-event-meta">${!job.participants?.[0]?.dependsOn && t("group.collaboration.round",{n:s.round}) + " · " + t(`group.collaboration.${phaseKeys[s.phase]}`) + " · "}${statusText(s.state)}</span>`;
        return html`<li key=${s.taskId}><span class="task-event-avatar"><${BotAvatar} bot=${bot} id=${s.botId} size=${18}/></span>
          ${s.summary || s.verification ? html`<details><summary>${content}</summary>
            ${s.summary && html`<p>${s.summary}</p>`}
            ${s.verification && html`<details class="task-evidence"><summary>${t("group.collaboration.verification")}</summary><p>${s.verification}</p></details>`}
          </details>` : html`<div>${content}</div>`}
          ${s.startedAt > 0 && html`<button class="task-detail-link text" type="button" onClick=${()=>setOpenedTask(s.taskId)}>${t("custom.finish.taskDetails")} <${Icon} name="chevRight" size="xs"/></button>`}
        </li>`;
      })}</ol>`}
    </article>` : section === "members" ? members.map(b => {
      const model = models.get(b.id) || b.defaultModel || defaultModel;
      return html`<button type="button" key=${b.id} class="desk-member" title=${"@" + b.name} onClick=${() => onMention(b.name)}>
        <${BotAvatar} bot=${b} size=${30}/><span><b>${b.name}</b><small>${model ? compactModel(model) : t("group.defaultModel")}</small></span><i aria-hidden="true">@</i>
      </button>`;
    }) : files.length ? files.map(({key, file, conv}) => html`<button type="button" key=${key} class="desk-file" title=${file.name}
      onClick=${e => previewFile(file, conv, e.currentTarget)}><${Icon} name="file" size="md"/><span>${file.name}</span></button>`)
    : html`<p class="desk-empty">${t("custom.desk.noFiles")}</p>`}</div>
    ${liveCount > 0 && html`<div class="desk-live"><${Icon} name="pulse" size="sm"/>${t("custom.desk.running", {count:liveCount})}</div>`}
    ${openedTask && html`<${GroupTaskDetail} key=${openedTask} id=${openedTask} onClose=${()=>setOpenedTask("")}/>`}
  </aside>`;
}
