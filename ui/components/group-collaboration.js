import { useState } from "preact/hooks";
import { html, IconButton } from "./ui.js";
import { BotAvatar } from "./avatar.js";
import { currentStep } from "./activity.js";
import { t } from "../lib/i18n.js";

export function CollaborationAssignments({ plan, draft, members, issue, onAssignment, disabled }) {
  return html`<fieldset class="collaboration-assignments" disabled=${disabled}>
    <legend>${t("group.collaboration.assignments")}</legend>
    <p>${t("group.collaboration.instructions")}</p>
    ${plan.participants.map(({ botId }, index) => {
      const earlier = plan.participants.slice(0, index);
      const entry = draft.assignments?.[botId];
      const after = entry?.after ?? (entry?.role ? "?" : "");
      const invalid = after && !(after === "*" && index) && !earlier.some(p => p.botId === after);
      const bot = members.find(b => b.id === botId);
      const tag = `@${bot.name}`;
      return html`<div class="collaboration-assignment" key=${botId}>
        <span class="collaboration-person"><${BotAvatar} bot=${bot} size=${20} /><strong title=${tag}>${tag}</strong></span>
        <select class="field" value=${after} disabled=${!index && !invalid} aria-label=${tag + " · " + t("group.collaboration.startWhen")}
          onChange=${e => onAssignment(botId, "after", e.currentTarget.value)}>
          ${invalid && html`<option disabled value=${after}>${t("group.collaboration.reselect")}</option>`}
          <option value="">${t("group.collaboration.immediate")}</option>
          ${(index > 1 || after === "*" && index > 0) && html`<option value="*">${t("group.collaboration.afterAll")}</option>`}
          ${earlier.map(p => html`<option value=${p.botId}>${t("group.collaboration.afterMember", { name: members.find(m => m.id === p.botId).name })}</option>`)}
        </select>
        <input class="field" maxlength="1000" value=${draft.assignments?.[botId]?.assignment || ""}
          placeholder=${t("group.collaboration.assignment")} aria-label=${`${tag} · ${t("group.collaboration.assignment")}`}
          onInput=${e => onAssignment(botId, "assignment", e.currentTarget.value)} />
      </div>`;
    })}
    ${issue && html`<p class="collaboration-draft-issue" role="status">${issue}</p>`}
  </fieldset>`;
}

function dependencyLabel(member, nameOf) {
  if (!member.dependsOn.length) return t("group.collaboration.immediate");
  return t("group.collaboration.afterMember", { name: member.dependsOn.map(id => nameOf(id)).join(", @") });
}

const phaseKey = { plan: "phasePlan", execute: "phaseExecute", review: "phaseReview", wrap: "phaseWrap" };
const statusKey = { active: "statusActive", completed: "statusCompleted", stopped: "statusStopped", blocked: "statusBlocked", failed: "statusFailed" };
const roleKey = { lead: "roleLead", worker: "roleWorker", wrap: "roleWrap" };

export function CollaborationStatus({ groupId, job, nameOf, onStop, stopping, stale, onRefresh, onKeyboardDismiss }) {
  // The screen is keyed by group ID. Remember only the last dismissed job in
  // that group; never hide a different job or a job that is still active.
  const dismissalKey = `amb-group-collaboration-dismissed:${groupId}`;
  const [dismissedId, setDismissedId] = useState(() => {
    try { return localStorage.getItem(dismissalKey); } catch { return null; }
  });
  if (!job) return null;
  const stage = job.stage, active = job.status === "active", task = stage?.task, runtime = job.runtime;
  const status = statusKey[job.status];
  const dismissible = !active && !!status && !!job.id;
  if (dismissible && dismissedId === job.id) return null;
  const dismiss = event => {
    setDismissedId(job.id);
    try { localStorage.setItem(dismissalKey, job.id); } catch { /* Keep the current view dismissed. */ }
    if (event.detail === 0) onKeyboardDismiss?.();
  };
  const graph = !!job.participants?.[0]?.dependsOn;
  const phase = phaseKey[stage?.phase ?? runtime?.currentPhase];
  const round = stage?.round ?? runtime?.currentRound;
  const botId = stage?.botId ?? runtime?.currentBotId;
  const operation = active && task?.live?.current ? currentStep([task.live.current]) : "";
  const waiting = task?.stage?.group === "needs" || runtime?.status === "waiting";
  const queued = task?.stage?.key === "working/queued" || runtime?.status === "queued";
  const working = active && !stale && !waiting && !queued;
  const labels = {
    recovering: "recovering", dispatching: "dispatching", reconciling: "reconciling", running: "running", queued: "queued",
  };
  const runtimeLabel = waiting ? t("group.work.backgroundWaiting")
    : t(`group.collaboration.${labels[runtime?.status] || "preparing"}`);
  const otherBots = (job.activity || []).filter(s => !s.settled && s.state === "running" && s.botId !== botId);
  return html`<section class="collaboration-status" data-collaboration-state=${job.status}
    data-signal=${stale ? "stale" : working ? "working" : active ? "pending" : job.status} aria-label=${t("group.collaboration.title")}>
    <div class="collaboration-status-row">
      <div class="collaboration-status-line" role="status">
        <strong>${t("group.collaboration.title")}</strong>
        ${active && html`<span class=${`collaboration-runtime-indicator${working ? " is-working" : ""}`} aria-hidden="true"></span>`}
        ${status && html`<span class=${active ? "collaboration-active" : "muted"}>${t(`group.collaboration.${status}`)}</span>`}
        ${phase && botId && html`<span class="collaboration-focus">${!graph && t("group.collaboration.round", { n: round }) + " · " + t(`group.collaboration.${phase}`) + " · "}${nameOf(botId)}</span>`}
        ${working && otherBots.map(s => html`<span key=${s.taskId}>${nameOf(s.botId)}</span>`)}
        ${active && !stale && html`<span class="muted">${runtime?.status === "recovering" ? runtimeLabel : task?.stage?.label || runtimeLabel}</span>`}
      </div>
      ${active && html`<button type="button" class="btn collaboration-stop" disabled=${stopping} onClick=${() => onStop(job.id)}>${t("group.collaboration.stop")}</button>`}
      ${dismissible && html`<${IconButton} icon="close" label=${t("group.collaboration.dismissStatus")} onClick=${dismiss} />`}
    </div>
    ${job.reason && html`<p>${job.reason}</p>`}
    ${operation && !stale && html`<p class="collaboration-operation" title=${operation}>${operation}</p>`}
    ${stale && html`<p role="status">${t("group.collaboration.stale")} <button class="text" type="button" onClick=${onRefresh}>${t("common.retry")}</button></p>`}
    <details>
      <summary>${t("group.collaboration.assignments")}</summary>
      ${runtime?.restartCount > 0 && html`<p class="muted">${t("group.collaboration.restores", { count: runtime.restartCount })}</p>`}
      ${active && task?.latest && html`<p>${task.latest}</p>`}
      ${active && task?.question?.text && html`<p>${task.question.text}</p>`}
      <ol>${(job.participants || []).map(p => html`<li key=${p.botId}><strong>${nameOf(p.botId)}</strong> · ${p.dependsOn ? dependencyLabel(p, nameOf) : roleKey[p.role] && t(`group.collaboration.${roleKey[p.role]}`)} — ${p.assignment}</li>`)}</ol>
      ${active && html`<p class="muted">${t("group.collaboration.stopHint")}</p>`}
    </details>
  </section>`;
}
