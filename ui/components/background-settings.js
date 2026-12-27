import { useState } from "preact/hooks";
import { html, IconButton, MenuButton, Button } from "./ui.js";
import { BotAvatar } from "./avatar.js";
import { api } from "../lib/api.js";
import { t } from "../lib/i18n.js";
import { failed, saved } from "../lib/store.js";

const slots = Array.from({ length: 8 }, (_, i) => [i + 1, String(i + 1)]);
const total = counts => Object.values(counts).reduce((sum, n) => sum + n, 0);

function BotControls({ bot, stats, onChanged, onOpenBotSettings }) {
  const [saving, setSaving] = useState(false);
  const { id, name, settings } = bot;
  const paused = settings.paused;
  const active = stats?.running[id] || 0;
  const queued = stats?.queued[id] || 0;
  const waiting = stats?.waiting[id] || 0;
  const status = [];
  if (paused) status.push(t("group.monitor.paused"));
  if (active) status.push(t("group.monitor.runCount", { count: active }));
  if (queued) status.push(t("group.monitor.queueCount", { count: queued }));
  if (waiting) status.push(t("group.monitor.waitCount", { count: waiting }));
  if (!stats) status.push(t("group.work.backgroundUnknown"));
  const save = async patch => {
    if (saving) return;
    setSaving(true);
    try {
      const result = await api(`/bots/${encodeURIComponent(id)}/settings`, {
        method: "PUT", body: { ...patch, backgroundRevision: bot.updatedAt },
      });
      if (Object.entries(patch).some(([key, value]) => result.settings?.[key] !== value)) {
        throw new Error(t("group.monitor.saveError"));
      }
      saved();
    } catch (error) {
      failed(error.status === 409 ? new Error(t("group.monitor.conflict")) : error);
    } finally {
      try { await onChanged(); } finally { setSaving(false); }
    }
  };
  const action = paused ? t("tasks.resume") : t("group.monitor.pause");
  return html`<div class="bg-control" data-paused=${paused} data-running=${active > 0}>
    <${BotAvatar} bot=${bot} size=${30}/>
    <div class="bg-identity">
      <strong title=${name}>${name}</strong>
      <small>${status.join(" · ") || t("group.work.backgroundIdle")}</small>
    </div>
    <${MenuButton} value=${settings.taskSlots} options=${slots} width=${120}
      label=${name + " · " + t("group.monitor.slots")} disabled=${saving || !stats}
      onChange=${taskSlots => save({ taskSlots })}/>
    <${Button} size="sm" disabled=${saving || !stats} aria-label=${name + " · " + action}
      onClick=${() => save({ paused: !paused })}>${action}<//>
    <${IconButton} icon="gear" label=${t("app.cmd.botSettings", { name })} onClick=${() => onOpenBotSettings(id, "pause")}/>
  </div>`;
}

export function BackgroundSettings({ bots, stats, onChanged, onOpenBotSettings }) {
  if (!bots) return html`<p class="set-note">${t("common.loading")}</p>`;
  const waiting = stats && total(stats.waiting);
  return html`<section class="background-settings">
    <div class="bg-summary">
      <strong>${stats ? t("group.monitor.capacity", { count: total(stats.running), limit: stats.limit }) : t("group.work.backgroundUnknown")}</strong>
      ${stats && html`<span>${t("group.monitor.queueCount", { count: total(stats.queued) })}</span>`}
      ${waiting > 0 && html`<span>${t("group.monitor.waitCount", { count: waiting })}</span>`}
      <span>${t("group.monitor.pauseCount", { count: bots.filter(bot => bot.settings.paused).length })}</span>
    </div>
    <p class="set-note">${t("group.monitor.hint")}</p>
    ${bots.length > 0 && html`<div class="bg-head">
      <span>${t("group.monitor.bot")}</span><span>${t("group.monitor.slots")}</span>
    </div>
    <div class="list">${bots.map(bot => html`<${BotControls} key=${bot.id} bot=${bot} stats=${stats}
      onChanged=${onChanged} onOpenBotSettings=${onOpenBotSettings}/>`)}</div>`}
  </section>`;
}
