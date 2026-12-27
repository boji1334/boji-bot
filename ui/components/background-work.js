import { html, Icon, IconButton } from "./ui.js";
import { BotAvatar } from "./avatar.js";
import { fmtAgo, fmtSep, fmtTime } from "../lib/format.js";
import { t } from "../lib/i18n.js";

function WorkRow({ item, members, role, onTask }) {
  const bot = members.find(b => b.id === item.botId);
  const label = item.reason || t(`group.monitor.${item.signal || item.state}`);
  return html`<div class="work-row" data-state=${item.state}>
    <div class="work-owner">
      <${BotAvatar} bot=${bot} id=${item.botId} size=${20}/>
      <strong>${bot?.name || t("group.removedBot")}</strong>
      ${role && html`<small>${t(`group.monitor.${role}`)}</small>`}
      <span class="work-state">${label}</span>
    </div>
    ${item.kind === "task" ? html`<button type="button" class="work-task" onClick=${() => onTask(item.id)}>
      <span>${item.title}</span><${Icon} name="chevRight" size="xs"/>
    </button>` : html`<div class="work-title">${item.title}</div>`}
    ${item.message && html`<p>${item.message}</p>`}
    ${item.gap && html`<p class="work-warning">${item.gap}</p>`}
    ${item.resource && html`<p class="work-resource">${item.resource}</p>`}
    <time title=${fmtTime(item.nextRunAt || item.updatedAt)}>
      ${item.nextRunAt ? t("group.monitor.nextRun", { time: fmtSep(item.nextRunAt) }) : fmtAgo(item.updatedAt)}
    </time>
  </div>`;
}

export function BackgroundWork({ work, members, unavailable, onRefresh, onTask, onSettings, children }) {
  const items = work?.items || [];
  const goals = items.filter(item => item.goal);
  const linked = goal => goal.workers || (goal.worker ? [goal.worker] : []);
  const workers = new Set(goals.flatMap(item => linked(item.goal)));
  const rest = items.filter(item => !item.goal && !workers.has(item.id));
  const ended = item => ["completed", "stopped", "failed"].includes(item.state);
  const active = rest.filter(item => !ended(item));
  const history = rest.filter(ended);
  const row = (item, role) => html`<${WorkRow} key=${item.id} item=${item} members=${members} role=${role} onTask=${onTask}/>`;
  return html`<article class="work-inspector">
    <div class="work-bar"><strong>${t("group.monitor.title")}</strong>
      <${IconButton} icon="refresh" label=${t("common.refresh")} onClick=${onRefresh}/>
      <${IconButton} icon="gear" label=${t("group.monitor.settings")} onClick=${onSettings}/>
    </div>
    ${children}
    ${unavailable ? html`<p role="status" class="desk-empty">${t("group.work.backgroundUnknown")}</p>`
      : !work?.items ? html`<p class="desk-empty">${t("common.loading")}</p>`
      : !items.length ? !children && html`<p class="desk-empty">${t("group.monitor.empty")}</p>` : html`
      ${goals.map(owner => {
        const { goal } = owner;
        const assigned = linked(goal).map(id => items.find(item => item.id === id)).filter(Boolean);
        return html`<section class="work-goal" key=${owner.id}>
          <details>
            <summary><span>${t("group.monitor.goal")} · #${goal.source}${goal.revision ? " · v" + goal.revision : ""}</span>
              <${Icon} name="chevDown" size="xs"/>
              <strong>${goal.objective}</strong>
            </summary>
            ${goal.history?.map(h => html`<p class="work-revision" key=${h.revision}>v${h.revision} · ${h.objective}</p>`)}
          </details>
          ${goal.reviews > 0 && html`<p class="work-warning">${t("group.monitor.review", { count: goal.reviews })}</p>`}
          ${row(owner, "owner")}
          ${assigned.map(worker => html`<div key=${worker.id}>
            ${row(worker, "worker")}
            ${goal.unconfirmed?.includes(worker.id) && html`<p class="work-warning">${t("group.monitor.pendingGoal")}</p>`}
          </div>`)}
          ${(goal.missing || goal.worker === "") && html`<p class="work-warning">${t("group.monitor.noWorker")}</p>`}
          ${goal.action && html`<p class="work-action"><b>${t("group.monitor.action")}</b>${goal.action}</p>`}
        </section>`;
      })}
      ${active.map(item => row(item))}
      ${history.length > 0 && html`<details class="work-history">
        <summary>${t("group.monitor.history", { count: history.length })}</summary>
        ${history.map(item => row(item))}
      </details>`}
    `}
  </article>`;
}
