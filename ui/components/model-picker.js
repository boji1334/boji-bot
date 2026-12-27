// 模型选择器（magpie picker 的样式；数据来自内置网关的 /v1/models：Modelflare 和官方 API 的模型都在里面）。按模型族分组，组头可以展开收起。
// 不做厂商图标栏：各厂商 logo 是第三方商标，未取得授权前不用。
// 对话和机器人设置里只展示一个推理强度滑块；固定当前模型，点模型名再打开完整列表。
// 账户路由策略仍在设置页，和模型的推理强度分开。
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { html, Popover, Icon, Stops } from "./ui.js";
import { api } from "../lib/api.js";
import { createStore, useStore, failed } from "../lib/store.js";
import { t } from "../lib/i18n.js";
import { OTHER_FAMILY, compactModel, modelSource, groupModels, modelFamily, normModel, sameModel, shortModel } from "../lib/models.js";
import { DEFAULT_STRATEGY, STRATEGIES } from "../lib/frontier.js";
import { structuredModelEfforts, serviceTierOption, isFastServiceTier, effectiveServiceTier } from "../lib/orca-catalog.js";

export { groupModels, normModel, sameModel, shortModel } from "../lib/models.js";

// —— 模型能力与参考价（/models/info，后端缓存一小时；界面第一次打开选择器时取一次）——
const infoStore = createStore(null);
let infoLoading = false;
/** 先取一次（对话页挂上时就取，打开选择器时滑块不用等） */
export function prefetchModelInfo(force = false) {
  if ((!force && infoStore.get()) || infoLoading) return;
  infoLoading = true;
  api("/models/info")
    .then((d) => infoStore.set(d.models || {}))
    .catch(() => { if (!infoStore.get()) infoStore.set({}); })
    .finally(() => (infoLoading = false));
}
/** 模型资料；还没取到时 null */
export function useModelInfoRaw() {
  const info = useStore(infoStore);
  useEffect(prefetchModelInfo, []);
  return info;
}

/** 模型资料按完整 id 查，查不到再按去掉前缀的名字查 */
function infoFor(info, id) {
  const n = normModel(id);
  return info[n] || info[n.slice(n.lastIndexOf("/") + 1)];
}

export function modelSupportsFast(info, id) {
  const tier = info?.[id]?.fastServiceTier;
  if (tier !== "priority") return false;
  const available = serviceTierOption([{ value: tier, label: "Fast" }]).kind.choices;
  const modelTiers = available.filter(isFastServiceTier).map(choice => choice.value);
  return effectiveServiceTier({ tier, modelTiers, listedTiers: modelTiers, reported: false }) === tier;
}

// —— 推理强度：全局一个（/settings 的 reasoningEffort），选择器和设置页共用这份状态 ——
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max", "ultra"];
const EFFORTS = ["auto", ...EFFORT_LEVELS];
const effortStore = createStore(null);
let effortLoading = false;
let effortRevision = 0;
let savedEffort = null;
let effortSave = Promise.resolve(true);
let savingEffort = false;
export function adoptServerEffort(effort) {
  const next = effort || "auto";
  if (next === savedEffort && effortStore.get() === next) return;
  // An optimistic local edit takes precedence until its write settles.
  if (savingEffort) return;
  effortRevision++;
  savedEffort = next;
  effortStore.set(next);
}
function loadEffort() {
  if (effortStore.get() || effortLoading) return;
  effortLoading = true;
  const revision = effortRevision;
  api("/settings")
    .then((d) => {
      if (revision !== effortRevision) return;
      savedEffort = d.reasoningEffort || "auto";
      effortStore.set(savedEffort);
    })
    .catch(() => {})
    .finally(() => (effortLoading = false));
}
export function useEffort(fallback = "auto") {
  const v = useStore(effortStore);
  useEffect(loadEffort, []);
  return v ?? fallback;
}
export const effortOptions = () => EFFORTS.map((e) => [e, t(`models.effort.${e}`)]);
/** 先显示再保存，失败时退回去；返回是否保存成功 */
export function setEffort(v) {
  const revision = ++effortRevision;
  savingEffort = true;
  effortStore.set(v);
  // Serialize keyboard / pointer commits: the last visible choice must win on the server too.
  effortSave = effortSave.then(async () => {
    try {
      await api("/settings", { method: "PUT", body: { reasoningEffort: v } });
      savedEffort = v;
      return true;
    } catch (e) {
      if (revision === effortRevision) effortStore.set(savedEffort ?? "auto");
      failed(e);
      return false;
    } finally {
      if (revision === effortRevision) savingEffort = false;
    }
  });
  return effortSave;
}

const num = (n) => String(+Number(n).toFixed(n < 1 ? 3 : 2));
/** 一行说明：上下文 · 视觉 工具 推理 · 每百万 tokens 输入/输出参考价（按次计费的模型是每次） */
export function modelNote(info, id) {
  const i = infoFor(info, id);
  if (!i) return "";
  const parts = [];
  if (i.context) parts.push(i.context >= 1e6 ? `${num(i.context / 1e6)}M` : `${Math.round(i.context / 1000)}K`);
  const caps = [i.endpoints?.includes("images") && t("models.caps.image"), i.vision && t("models.caps.vision"), i.tools && t("models.caps.tools"), i.reasoning && t("models.caps.reasoning")].filter(Boolean).join(" ");
  if (caps) parts.push(caps);
  if (i.price) parts.push(i.price.perCall !== undefined ? t("models.perCall", { price: `$${num(i.price.perCall)}` }) : `$${num(i.price.input)}/${i.price.output !== undefined ? num(i.price.output) : "—"}`);
  return parts.join(" · ");
}

/** 族名的显示：认不出的族（OTHER_FAMILY）按当前语言显示，其余是品牌名原样 */
export const familyName = (g) => (g === OTHER_FAMILY ? t("models.otherFamily") : g);

// —— 模型族的开合：当前模型所在的族默认展开（没有当前模型时展开第一个）；用户点过的按点的算，本次运行内记住 ——
const famOpen = new Map();
export function useFamilies(groups, current) {
  const [, redraw] = useState(0);
  const curFam = current ? modelFamily(current) : groups[0]?.[0];
  const isOpen = (g) => famOpen.get(g) ?? g === curFam;
  const toggle = (g) => {
    famOpen.set(g, !isOpen(g));
    redraw((n) => n + 1);
  };
  return { isOpen, toggle };
}

/** 组头的内容：族名、收起时里面的当前模型、数量、箭头（展开时转向下） */
export function FamilyHead({ name, count, current }) {
  return html`<span class="v">${familyName(name)}</span><span class="n">${current || ""}</span><span class="cnt">${count}</span><${Icon} name="chevRight" size="xs" class="chev" />`;
}

/** 账户路由设置留在设置页，不和推理强度叠在同一个弹层里。 */
export const showsStrategy = (account) => !!(account && account.state === "signed_in" && account.keyQuality && account.keyQuality.supported);
export const strategyOf = (account) => (showsStrategy(account) ? account.keyQuality.strategy : DEFAULT_STRATEGY);
export const strategyLabel = (s) => t(`models.tiers.strategy.${s}`);
export const strategyOptions = () => STRATEGIES.map((s) => [s, strategyLabel(s)]);

/** OpenAI-compatible wire levels are forwarded, not guessed from a quality/cost ranking.
 * Anthropic retains its existing three-level contract. A missing capability is not proof of support.
 */
export function modelEffortLevels(info) {
  if (!info?.effort) return [];
  const choices = info.endpoints?.includes("anthropic") && !info.endpoints?.includes("openai-response") ? EFFORT_LEVELS.slice(0, 3) : EFFORT_LEVELS;
  if (!Array.isArray(info.effortLevels)) return choices;
  const levels = structuredModelEfforts({
    efforts: info.effortLevels.filter(level => level !== "ultra"),
    chatEfforts: info.effortLevels.includes("max") ? ["ultra"] : [],
  });
  return choices.filter(level => levels.includes(level));
}

/** Fixed model + one effort slider. Reset changes effort only, never the chosen model. */
export function TierPanel({ model, effort = "auto", choices = EFFORT_LEVELS, showEffort = true, canReset, onEffort, onList, onReset, compact = false, preview = null, onPreview }) {
  const index = choices.indexOf(effort);
  const unsupported = showEffort && effort !== "auto" && index < 0;
  const shownEffort = preview === null ? effort : choices[preview];
  const label = t(`models.effort.${shownEffort}`);
  const note = t(showEffort ? "models.effort.scope" : "models.effort.unavailable") + (effort === "ultra" ? " " + t("models.effort.ultraNote") : "");
  return html`<div class=${`tiers reasoning-panel${compact ? " compact" : ""}`}>
    ${canReset && html`<button type="button" class="icon-btn tiers-reset" title=${t("models.effort.reset")} aria-label=${t("models.effort.reset")} onClick=${onReset}><${Icon} name="reset" size="sm" /></button>`}
    <section class="tier">
      <div class="tier-head"><span class=${compact ? "sr-only" : "tier-name"}>${t("models.effort.name")}</span><span class="tier-val" title=${compact ? note : undefined}>${showEffort ? label : "—"}</span></div>
      <button type="button" class="tier-model" title=${t("models.tiers.allModels")} onClick=${onList}><span class="v">${model ? (compact ? compactModel(model) : shortModel(model)) : t("models.choose")}</span><${Icon} name="chevRight" size="xs" /></button>
      ${showEffort && html`<${Stops} count=${choices.length} value=${index} fallback=${Math.max(0, choices.indexOf("medium"))} autoFocus
        label=${t("models.effort.name")} valueText=${compact ? (i) => t(`models.effort.${choices[i] || effort}`) : label} describedBy=${compact ? "effort-detail" : undefined}
        onChange=${(i) => onEffort(choices[i])} onPreview=${onPreview} class=${compact ? "effort-stops" : undefined} sparkles=${compact} />
        ${!compact && html`<div class="effort-ticks">${choices.map((e) => html`<button type="button" key=${e} aria-pressed=${e === effort} class=${e === effort ? "on" : ""} onClick=${() => onEffort(e)}>${t(`models.effort.${e}`)}</button>`)}</div>`}`}
    </section>
    <p class=${compact ? "sr-only" : "tier-foot"} id=${compact ? "effort-detail" : undefined}>${t(showEffort ? "models.effort.scope" : "models.effort.unavailable")}</p>
    ${unsupported && html`<p class="effort-note" role="status">${t("models.effort.unsupported", { effort: t(`models.effort.${effort}`) })}</p>`}
    ${showEffort && effort === "ultra" && html`<p class=${compact ? "sr-only" : "effort-note"} role="note">${t("models.effort.ultraNote")}</p>`}
  </div>`;
}

/** Preview stays local while dragging; only release commits a settings request. */
function CompactTierPanel(props) {
  const [preview, setPreview] = useState(null);
  return html`<${TierPanel} ...${props} compact preview=${preview} onPreview=${setPreview} />`;
}

/** One compact composer control, sharing the same effort state as settings. */
export function ComposerModel({ model, anchorRef, open, onToggle, title, fast = false, persistent = false }) {
  const info = useModelInfoRaw() || {};
  const effort = useEffort();
  const hasEffort = modelEffortLevels(infoFor(info, model)).length > 0;
  return html`<button type="button" class="model-chip composer-model" ref=${anchorRef} data-guide="model" title=${title} aria-haspopup="dialog" aria-expanded=${open} onClick=${onToggle}>
    <span class="v">${model ? compactModel(model) : t("models.choose")}</span>
    ${(persistent || hasEffort) && html`<span class="composer-effort">${persistent ? "Persistent" : t(`models.effort.${effort}`)}</span>`}
    ${fast && modelSupportsFast(info, model) && html`<span class="composer-fast">Fast</span>`}<${Icon} name="chevDown" />
  </button>`;
}

/** Both chat pickers preview locally and commit to their respective settings on release. */
function MemberTuning({ choices, effort, onEffort, fast, onFast, persistent, onPersistent, saving }) {
  const [preview, setPreview] = useState(null);
  const [pending, setPending] = useState(null);
  const levels = ["auto", ...choices];
  const index = levels.indexOf(pending ?? effort);
  const label = (i) => t(`models.effort.${levels[i] ?? effort}`);
  const commit = async (i) => {
    if (saving || levels[i] === effort) return;
    setPending(levels[i]);
    try { await onEffort(levels[i]); }
    finally { setPending(null); }
  };
  return html`<div class="member-tuning" data-fast=${fast} aria-busy=${saving}>
    <div class="member-tuning-head">
      <span>${t(choices.length ? "models.effort.name" : "models.speed")}</span>
      <div class="member-modes">
        ${onPersistent && html`<button type="button" class="member-mode member-persistent" aria-pressed=${persistent} disabled=${saving}
          title=${t("models.persistentHint")} onClick=${() => onPersistent(!persistent)}>Persistent<span aria-hidden="true"></span></button>`}
        ${onFast && html`<button type="button" class="member-mode member-fast" aria-pressed=${fast} disabled=${saving}
          onClick=${() => onFast(!fast)}><${Icon} name="pulse" size="sm" />Fast<span aria-hidden="true"></span></button>`}
      </div>
    </div>
    ${persistent && html`<p class="persistent-hint" role="status">${t("models.persistentHint")}</p>`}
    ${!persistent && choices.length > 0 && html`<div class="member-rail" style=${{ "--level-count": levels.length }}>
      <${Stops} count=${levels.length} value=${index} label=${t("models.effort.name")} valueText=${label}
        class="effort-stops" sparkles smooth disabled=${saving} onPreview=${setPreview} onChange=${commit} />
      <div class="member-levels">
        ${levels.map((level, i) => html`<button type="button" key=${level} data-effort=${level} disabled=${saving}
          aria-pressed=${i === (preview ?? index)} onClick=${() => commit(i)}>${label(i)}</button>`)}
      </div>
      ${index < 0 && html`<p class="effort-note" role="status">${t("models.effort.unsupported", { effort: label(index) })}</p>`}
    </div>`}
  </div>`;
}

/** onAccount marks a chat/bot picker; ordinary setting/media pickers remain lists.
 * The panel does not depend on a Pareto ranking, pricing data, or having multiple available models.
 */
export function ModelPicker({ anchor, models, error, current, onPick, onClose, reset, foot, onRetry, prefer = "down", align = "left", account, onAccount, effective = "", compact = false, workspace = false, member, scopedEffort, onScopedEffort, fast = false, onFast, persistent = false, onPersistent, saving = false }) {
  const info = useModelInfoRaw() || {};
  const inherited = useEffort();
  const effort = onScopedEffort ? (scopedEffort ?? (inherited === "ultra" ? "max" : inherited)) : inherited;
  const shown = current || effective;
  const meta = infoFor(info, shown);
  const panelWanted = (onAccount !== undefined || !!onScopedEffort) && !meta?.endpoints?.includes("images");
  useEffect(() => { prefetchModelInfo(true); }, [models]);
  const [view, setView] = useState(panelWanted ? "panel" : "list");
  const choices = modelEffortLevels(meta).filter(level => !onScopedEffort || (level !== "ultra" && meta?.effortLevels?.includes(level)));
  const panelOpen = view === "panel" && panelWanted;
  const showEffort = panelWanted && choices.length > 0;
  const showFast = !!onFast && modelSupportsFast(info, shown);
  const showPersistent = !!onPersistent && (persistent || !!info[shown]?.codexPersistent);
  if (compact || workspace) {
    const title = t(member?.onSwitch ? "group.models" : "models.choose");
    const identity = member && html`${member.avatar}
      <span class="group-model-identity"><strong title=${member.name}>${member.name}</strong>
        <small title=${compactModel(shown)}>${compactModel(shown) || t("group.defaultModel")}</small></span>`;
    return html`<${Popover} anchor=${anchor} onClose=${onClose} class="model-picker desk-picker member-picker"
      width=${438} maxHeight=${foot ? 522 : 482} prefer=${prefer} align=${align} label=${member ? member.name + " · " + title : title}
      keepFocus=${!member?.onSwitch && globalThis.matchMedia?.("(pointer: coarse)")?.matches}>
      ${member?.onSwitch ? html`<button type="button" class="member-heading member-switch" onClick=${member.onSwitch} disabled=${saving} data-autofocus>
        ${identity}<span>${t("group.switchBot")}<${Icon} name="chevDown" size="xs" /></span>
      </button>` : member && html`<div class="member-heading">${identity}</div>`}
      <div class="desk-picker-body">
        <${ModelList} workspace keepOpen=${!!onScopedEffort || !!onFast} saving=${saving} models=${models} error=${error} current=${shown}
          onPick=${onPick} onClose=${onClose} reset=${reset} foot=${foot} onRetry=${onRetry} info=${info} />
      </div>
      ${(showEffort || showFast || showPersistent) && html`<${MemberTuning} key=${shown} choices=${showEffort ? choices : []}
        persistent=${persistent} onPersistent=${showPersistent && onPersistent}
        effort=${effort} onEffort=${onScopedEffort || setEffort} fast=${showFast && fast} onFast=${showFast && onFast} saving=${saving} />`}
    <//>`;
  }
  const Panel = compact ? CompactTierPanel : TierPanel;
  const body = panelOpen
    ? html`<${Panel} model=${shown} effort=${effort} choices=${choices} showEffort=${choices.length > 0}
        canReset=${effort !== "auto"} onEffort=${setEffort} onReset=${() => setEffort("auto")} onList=${() => setView("list")} />`
    : html`<${ModelList} models=${models} error=${error} current=${current} onPick=${onPick} onClose=${onClose} reset=${reset} foot=${foot}
        onRetry=${onRetry} info=${info} onBack=${panelWanted ? () => setView("panel") : undefined} />`;
  return html`<${Popover} anchor=${anchor} onClose=${onClose} class=${`model-picker${compact && panelOpen ? " compact-picker" : ""}`} width=${compact && panelOpen ? 264 : 340} maxHeight=${420} prefer=${prefer} align=${align} label=${t("models.choose")}>${body}<//>`;
}

/** 完整的模型列表（选择器原来的样子）；onBack：从滑块面板进来时，搜索框左边有返回 */
function ModelList({ models, error, current, onPick, onClose, reset, foot, onRetry, info, onBack, workspace = false, keepOpen = false, saving = false }) {
  const [family, setFamily] = useState(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const listRef = useRef(null);
  const searchRef = useRef(null);
  // 从面板切过来时面板上的焦点没了：交给搜索框
  useEffect(() => {
    if (onBack) searchRef.current?.focus();
  }, []);
  const providers = useMemo(() => {
    const result = new Map();
    for (const id of models || []) {
      const name = modelSource(id);
      const key = name ? id.split("/")[0] : "";
      if (!result.has(key)) result.set(key, { name: name || t("models.otherFamily"), models: [] });
      result.get(key).models.push(id);
    }
    return result;
  }, [models]);
  const [source,setSource] = useState(null);
  const currentSource = current?.split("/")[0];
  const activeSource = providers.has(source) ? source : providers.has(currentSource) ? currentSource : providers.keys().next().value;
  const visibleModels = providers.get(activeSource)?.models || [];
  const allGroups = useMemo(() => groupModels(visibleModels, q), [visibleModels, q]);
  const families = useMemo(() => workspace ? groupModels(visibleModels) : [], [visibleModels, workspace]);
  const groups = workspace && family && !q ? allGroups.filter(([g]) => g === family) : allGroups;
  const { isOpen, toggle } = useFamilies(groups, current);
  const folding = !workspace && !q.trim() && groups.length > 1;
  // Custom-service models must be enabled in the service form, never invented by the search box.
  const allowCustom = providers.size < 2 && (!models?.length || !models.every((m) => /^custom-[a-f0-9]{24}\//.test(m)));
  const custom = allowCustom && q.trim() && !(models || []).some((m) => sameModel(m, q.trim())) ? q.trim() : "";
  const flat = [
    ...(reset && !q ? [{ reset: true }] : []),
    ...groups.flatMap(([g, ms]) => {
      const rows = ms.map(([m]) => ({ m, g }));
      return folding ? [{ fam: g }, ...(isOpen(g) ? rows : [])] : rows;
    }),
    ...(custom ? [{ m: custom, custom: true }] : []),
  ];
  // 列表到了以后，指向并滚到当前模型
  const placed = useRef(false);
  useEffect(() => {
    if (placed.current || !models?.length) return;
    placed.current = true;
    const i = flat.findIndex((it) => it.m && sameModel(it.m, current));
    if (i < 0) return;
    setSel(i);
    requestAnimationFrame(() => listRef.current?.querySelector("li.cur")?.scrollIntoView({ block: "nearest" }));
  }, [models]);
  const choose = (it) => {
    if (saving) return;
    if (!keepOpen) onClose();
    if (it.reset) reset.onSelect();
    else onPick(it.m);
  };
  const onKey = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const it = flat[sel];
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSel((s) => Math.min(flat.length - 1, s + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSel((s) => Math.max(0, s - 1));
    } else if (e.key === "Enter" && it) {
      e.preventDefault();
      if (it.fam) toggle(it.fam);
      else choose(it);
    } else if (folding && it && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      // 输入框是空的（folding 时 q 为空），左右键不会挪光标：→ 展开，← 收起；在模型上按 ← 收起它所在的族
      e.preventDefault();
      const g = it.fam || it.g;
      if (!g || (it.m && e.key === "ArrowRight")) return;
      if (isOpen(g) !== (e.key === "ArrowRight")) toggle(g);
      if (it.m) setSel(flat.findIndex((x) => x.fam === g));
    }
    requestAnimationFrame(() => listRef.current?.querySelector("li.sel")?.scrollIntoView({ block: "nearest" }));
  };
  let idx = -1;
  const item = (it, label, note) => {
    idx++;
    const i = idx;
    return html`<li role="option" aria-selected=${sel === i} class=${`${sel === i ? "sel" : ""} ${(!it.reset && sameModel(it.m, current)) || (it.reset && !current) ? "cur" : ""}`}
      onPointerMove=${() => setSel(i)} onClick=${() => choose(it)}>
      <span class="v">${label}</span>${note && html`<span class="n" title=${it.reset || it.custom ? undefined : t("models.noteTitle")}>${note}</span>`}
      <span class="check"><${Icon} name="check" size="sm" /></span>
    </li>`;
  };
  const head = (g, ms) => {
    idx++;
    const i = idx;
    const open = isOpen(g);
    const cur = open ? undefined : ms.find(([m]) => sameModel(m, current));
    return html`<li class=${`fam ${sel === i ? "sel" : ""}`} aria-expanded=${open} onPointerMove=${() => setSel(i)} onClick=${() => toggle(g)}>
      <${FamilyHead} name=${g} count=${ms.length} current=${cur?.[1]} />
    </li>`;
  };
  const rows = (ms) => ms.map(([m, label]) => item({ m }, providers.size > 1 && modelSource(m) ? m.slice(m.indexOf("/") + 1) : label, modelNote(info, m)));
  const rail = workspace && families.length > 1 && html`<div class="desk-families">
    ${[[null, t("models.choose")], ...families.map(([id]) => [id, familyName(id)])].map(([id, label]) => html`<button type="button"
      key=${id || "*"} title=${label} aria-label=${label} aria-pressed=${family === id}
      onClick=${() => { setFamily(id); setQ(""); setSel(0); searchRef.current?.focus(); }}>
      ${id ? label.slice(0, 2).toUpperCase() : html`<${Icon} name="list" size="sm"/>`}</button>`)}
  </div>`;
  return html`${rail}<div class=${workspace ? "desk-model-list" : "model-list-inner"}><div class="search">${onBack
      ? html`<button type="button" class="icon-btn xs search-back" title=${t("models.tiers.back")} aria-label=${t("models.tiers.back")} onClick=${onBack}><${Icon} name="chevLeft" size="sm" /></button>`
      : html`<${Icon} name="search" size="sm" />`}
      <input ref=${searchRef} data-autofocus placeholder=${t(allowCustom ? "models.filterOrId" : "models.filter")} value=${q} onInput=${(e) => { setQ(e.target.value); setSel(0); }} onKeyDown=${onKey} aria-label=${t("models.filter")} />
    </div>
    ${providers.size > 1 && html`<div class="picker-sources" role="group" aria-label=${t("models.choose")}>${[...providers].map(([key,provider])=>html`
      <button type="button" key=${key} aria-pressed=${activeSource === key} onClick=${()=>{setSource(key);setFamily(null);setSel(0);}}>
        ${provider.name}<small>${provider.models.length}</small>
      </button>`)}</div>`}
    <ul role="listbox" ref=${listRef}>
      ${models === null && !error && [0, 1, 2, 3, 4].map((k) => html`<li key=${k}><span class="skel" style=${{ width: 60 + ((k * 37) % 30) + "%" }}></span></li>`)}
      ${error && html`<li class="explained" style="pointer-events:auto"><span class="v" style="white-space:normal;color:var(--red)">${t("models.loadFailed", { error })}</span>
        ${onRetry && html`<button type="button" class="text" onClick=${onRetry}>${t("common.retry")}</button>`}</li>`}
      ${reset && !q && item({ reset: true }, reset.label, reset.note)}
      ${groups.map(([g, ms]) =>
        folding ? html`${head(g, ms)}${isOpen(g) && rows(ms)}` : html`${groups.length > 1 && html`<li class="group">${familyName(g)}</li>`}${rows(ms)}`,
      )}
      ${custom && item({ m: custom, custom: true }, t("models.useCustom", { id: custom }), t("models.customId"))}
      ${models && !models.length && !q && html`<li class="explained"><span class="v" style="white-space:normal">${t("models.none")}</span></li>`}
    </ul>
    ${foot && html`<div class="foot"><button type="button" disabled=${saving || foot.disabled} onClick=${() => { onClose(); foot.onClick(); }}>${foot.label}</button></div>`}
    </div>
  `;
}

/**
 * 菜单按钮 + 模型选择器（设置页、首次设置用）。value 为空时按钮显示 resetLabel；
 * 给了 resetLabel 时列表顶部有一项"恢复默认"，选它 onChange("")。
 */
export function PickModel({ value, models, modelsError, reloadModels, onChange, resetLabel, align = "right", label = t("models.choose") }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  return html`<button type="button" class="pick" ref=${ref} aria-haspopup="listbox" aria-expanded=${open} aria-label=${label} onClick=${() => setOpen((v) => !v)}>
      <span class="v">${value ? shortModel(value) : resetLabel || label}</span><${Icon} name="chevDown" />
    </button>
    ${open && html`<${ModelPicker} anchor=${ref.current} align=${align} models=${models} error=${modelsError} onRetry=${reloadModels} current=${value}
      onPick=${onChange} onClose=${() => setOpen(false)} reset=${resetLabel ? { label: resetLabel, onSelect: () => onChange("") } : undefined} />`}`;
}
