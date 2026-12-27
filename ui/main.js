// AnyModelBot 界面：Preact + htm，无构建步骤（原生 ES 模块）。
// 没有任何模型来源（Modelflare 或官方 API Key）→ 整页引导；已连接 → 侧栏 + 对话（信息面板按需），设置与机器人设置占满主区。
import "./lib/browser-compat.js";
import { render } from "preact";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { setCustomSources } from "./lib/models.js";
import { startWebSync } from "./lib/web-sync.js";
import { composerDrafts } from "./lib/composer-drafts.js";
import { hasActiveTransfers } from "./lib/attachment-transfers.js";
import { adoptServerEffort, prefetchModelInfo } from "./components/model-picker.js";
import { html, Icon, IconButton, DialogHost, Notice, Toasts, Splitter, tokenPx } from "./components/ui.js";
import {completions,viewedConversation,installCompletionSignals,setCompletionBots,observeCompletionAgent,pollCompletionTasks,observeGroupHeads,acknowledgeCompletion} from "./lib/completions.js";


import { WorkspaceTabs } from "./components/workspace-shell.js";
import { Sidebar } from "./screens/sidebar.js";
import { ChatScreen } from "./screens/chat.js";
import { GroupScreen, GroupSheet } from "./screens/group.js";









import { BotAvatar, MAIN_CHAR } from "./components/avatar.js";

import { CoachMark } from "./components/guide.js";
import { api } from "./lib/api.js";
import { useHostMemory } from "./components/host-memory.js";
import {peekBootstrap} from "./lib/startup.js";
import { loadGuide, setFocus, setGuideTrim } from "./lib/guide.js";
import { setThemeMode } from "./lib/theme.js";
import { failed, toast, useStore } from "./lib/store.js";
import { prefs, setPrefs } from "./lib/prefs.js";
import { usePresence } from "./design/motion.js";
import { t, useLang, adoptServerLang, changeLang, getLangPref, LANG_NAMES, LANGS } from "./lib/i18n.js";

import {lazyScreen} from "./components/lazy-screen.js";
import {TABS} from "./lib/settings-tabs.js";
const TerminalScreen=lazyScreen(()=>import("./screens/terminal.js"),"TerminalScreen");
const OfficeScreen=lazyScreen(()=>import("./screens/office.js"),"OfficeScreen");
const InfoPanel=lazyScreen(()=>import("./screens/info-panel.js"),"InfoPanel");
const FilePreview=lazyScreen(()=>import("./components/file-preview.js"),"FilePreview");
const SettingsScreen=lazyScreen(()=>import("./screens/configuration.js"),"SettingsScreen");
const SettingsSide=lazyScreen(()=>import("./screens/configuration.js"),"SettingsSide");
const BotSettingsScreen=lazyScreen(()=>import("./screens/configuration.js"),"BotSettingsScreen");
const NewBotScreen=lazyScreen(()=>import("./screens/configuration.js"),"NewBotScreen");
const NeedsYouScreen=lazyScreen(()=>import("./screens/configuration.js"),"NeedsYouScreen");
const BotAppScreen=lazyScreen(()=>import("./screens/configuration.js"),"BotAppScreen");
const DiscoverScreen=lazyScreen(()=>import("./screens/configuration.js"),"DiscoverScreen");
const Onboarding=lazyScreen(()=>import("./screens/configuration.js"),"Onboarding");

// —— 路由：#/chat/<bot> · #/group/<群> · #/new · #/needs · #/settings/<tab>[/<row>] · #/bot/<bot>/settings[/<section>] ——
function parseHash() {
  const [kind, a, b, c] = location.hash.replace(/^#\/?/, "").split("/").map((x) => decodeURIComponent(x || ""));
  if (kind === "settings") return { view: "settings", tab: TABS.some(([t]) => t === a) ? a : "general", row: b || "" };
  if (kind === "bot" && a && b === "settings") return { view: "bot-settings", botId: a, section: c || "" };
  const resultMessageId = b === "result" && /^[1-9]\d{0,15}$/.test(c) && Number.isSafeInteger(Number(c)) ? Number(c) : 0;
  if (kind === "group" && a) return { view: "group", groupId: a, resultMessageId, focusMessage: b === "message" && /^[1-9][0-9]{0,14}$/.test(c) ? Number(c) : 0 };
  if (kind === "new") return { view: "new" };
  if (kind === "terminal") return { view: "terminal" };
  if (kind === "office") return { view: "office" };
  if (kind === "needs") return { view: "needs" };
  if (kind === "discover") return { view: "discover" };
  if (kind === "app" && a) return { view: "app", botId: a };
  if (kind === "preview" && a) return { view: "preview", catalogId: a };
  if (kind === "models") return { view: "settings", tab: "modelflare", row: "" }; // 旧链接
  return { view: "chat", botId: kind === "chat" ? a : "", resultMessageId: kind === "chat" && a ? resultMessageId : 0 };
}
const routeKey = route => `${route.view}:${route.botId ?? route.groupId ?? route.catalogId ?? ""}`;

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const mod = (e) => (isMac ? e.metaKey : e.ctrlKey);

function readLastBot() {
  try {
    return localStorage.getItem("amb-bot") || "";
  } catch {
    return "";
  }
}

function useLoader(fn, deps = [], seedPath, delayMs=0) {
  const [data, setData] = useState(()=>seedPath?peekBootstrap(seedPath)||null:null);
  const [err, setErr] = useState("");
  const revision = useRef(0);
  const replace = useCallback(next => {
    revision.current++;
    setData(next);
    setErr("");
  }, []);
  const load = useCallback(async () => {
    const current = ++revision.current;
    try {
      const next = await fn();
      if (current === revision.current) replace(next);
      return next;
    } catch (error) {
      if (current === revision.current) setErr(error.message);
    }
  }, deps);
  useEffect(() => {
    if(!delayMs){load();return;}
    const timer=setTimeout(load,delayMs);return()=>clearTimeout(timer);
  }, [load,delayMs]);
  return /** @type {const} */ ([data, err, load, replace]);
}

function useInterval(fn, ms, active = true) {
  const saved = useRef(fn);
  saved.current = fn;
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => document.visibilityState === "visible" && saved.current(), ms);
    return () => clearInterval(t);
  }, [ms, active]);
}

// —— 命令面板（⌘/Ctrl+K）——
function Palette({ commands, onClose }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const ref = useRef(null);
  const input = useRef(null);
  useEffect(() => input.current?.focus(), []);
  const needle = q.trim().toLowerCase();
  const hits = commands.filter((c) => !needle || `${c.label} ${c.keys || ""}`.toLowerCase().includes(needle));
  const run = (c) => {
    onClose();
    c.run();
  };
  const onKey = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSel((s) => Math.min(hits.length - 1, s + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSel((s) => Math.max(0, s - 1));
    } else if (e.key === "Enter" && hits[sel]) {
      e.preventDefault();
      run(hits[sel]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
    requestAnimationFrame(() => ref.current?.querySelector("li.sel")?.scrollIntoView({ block: "nearest" }));
  };
  return html`<div class="palette-scrim" onPointerDown=${onClose}></div>
    <div class="palette" role="dialog" aria-modal="true" aria-label=${t("app.palette.title")}>
      <div class="search"><${Icon} name="search" size="md" />
        <input ref=${input} placeholder=${t("app.palette.placeholder")} aria-label=${t("app.palette.inputLabel")} value=${q} onInput=${(e) => { setQ(e.target.value); setSel(0); }} onKeyDown=${onKey} />
      </div>
      <ul role="listbox" ref=${ref}>
        ${hits.map((c, i) => html`<li role="option" aria-selected=${i === sel} class=${i === sel ? "sel" : ""} onPointerMove=${() => setSel(i)} onClick=${() => run(c)}>
          <span class="v">${c.label}</span>${c.kbd && html`<kbd>${c.kbd}</kbd>`}
        </li>`)}
        ${!hits.length && html`<li class="group" style="pointer-events:none">${t("app.palette.empty")}</li>`}
      </ul>
    </div>`;
}


const ifChanged = next => previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next;

function canSwitchVersion() {
  if (hasActiveTransfers() || !composerDrafts.canReload()) return false;
  if (document.querySelector('[data-defer-update], [role="dialog"], [role="menu"], .nv-watch-action[aria-pressed="true"]')) return false;
  const focused = document.activeElement;
  if (focused?.matches('input, select, textarea, [contenteditable="true"]') &&
      !(focused instanceof HTMLTextAreaElement && focused.matches(".composer-entry textarea") && !focused.value)) return false;
  return !window.getSelection()?.toString();
}

function App() {
  // 订阅界面语言：切换语言时整棵树跟着重渲染（子组件里的 t() 都在渲染时取）
  const lang = useLang();
  const [route, setRoute] = useState(parseHash);
  const routeRef = useRef(route);
  const routeHash = useRef(location.hash);
  const [mf, mfErr, reloadMf, setMf] = useLoader(() => api("/modelflare", { timeoutMs: 10_000 }),[],"/modelflare");
  const [status, , reloadStatus, setStatus] = useLoader(() => api("/status"),[],"/status");
  const hostMemory = useHostMemory(status?.platform === "darwin");
  // 新版本提示：服务端在后台查 GitHub，这里只读结果（启动约 20 秒后才有第一次结果，所以隔一分钟看一次）
  const [update, , reloadUpdate] = useLoader(() => api("/update"),[],undefined,5000);
  useInterval(reloadUpdate, 60_000);
  const [settings, , reloadSettings, setSettings] = useLoader(() => api("/settings"),[],"/settings");
  // 语言偏好以服务端配置为准（可能在另一个窗口 / 浏览器里改过）；本机缓存只管首帧
  useEffect(() => {
    if (settings) adoptServerLang(settings.lang);
  }, [settings && settings.lang]);
  const connected = !!(mf && (mf.mode === "external" || mf.connected || mf.official || mf.custom));
  // The roster is a local read and does not depend on model gateway readiness.
  // Fetch it beside the gateway state instead of adding another mobile RTT.
  const [botsData, botsErr, reloadBots, setBotsData] = useLoader(() => api("/bots"),[],"/bots");
  const [groupsData, groupsErr, reloadGroups] = useLoader(() => api("/groups"));
  useEffect(() => {
    window.addEventListener("amb-web-update", reloadGroups);
    return () => window.removeEventListener("amb-web-update", reloadGroups);
  }, [reloadGroups]);
  const [groupSheet, setGroupSheet] = useState(null); // 建群 / 改群的弹窗：{ group? }
  const [modelsData, modelsError, reloadModels] = useLoader(async () => {
    if (!connected) return null;
    const data = await api("/models");
    if (data.error) throw new Error(data.error);
    setCustomSources(data.providers);
    return data;
  }, [connected]);
  const activePage = useRef(null);
  const previousSources = useRef(null);
  const retryModelsAt = useRef(0);
  // 目录 Bot：目录是空的时候界面和没有这个功能时一样
  const [catalogData, , reloadCatalog] = useLoader(() => api("/catalog"),[],undefined,1500);
  const catalog = catalogData ? catalogData.bots : [];
  useInterval(reloadCatalog, 600_000);
  useEffect(() => setGuideTrim(catalog.length > 0), [catalog.length > 0]);
  // Modelflare 账户与余额：后端每 5 分钟读一次；界面每分钟取快照，切回窗口时请后端立刻刷新
  const managed = !!(mf && mf.mode === "managed");
  const [account, , , setAccount] = useLoader(() => connected&&managed?api("/account"):Promise.resolve(null), [connected,managed]);
  const finishedBots=useStore(completions);
  useEffect(installCompletionSignals,[]);
  const [previews, setPreviews] = useState({});
  const [pending, setPending] = useState({});
  const [agentWorking, setAgentWorking] = useState({});
  // 有后台任务在进行的机器人：侧栏头像也是"工作中"（不算对话在忙，对话页不因此去接进行中的消息）
  const [office, setOffice] = useState(null);
  const [officeError, setOfficeError] = useState("");
  const officeOpen = route.view === "office";
  const [bgWorking, setBgWorking] = useState({});
  const [backgroundStats, setBackgroundStats] = useState(null);
  // 「需要你」：件数（侧栏那一行，0 时没有）和每个机器人的件数、最早那件
  const [needs, setNeeds] = useState({ n: 0, bots: {} });
  const [localWorking, setLocalWorking] = useState({});
  const [widePanel, setWidePanel] = useState(() => matchMedia("(min-width: 1181px)").matches);
  const [closedPanels, setClosedPanels] = useState(() => {
    try {
      const ids = JSON.parse(localStorage.getItem("boji.closedBotPanels") || "[]");
      return new Set(Array.isArray(ids) ? ids.filter(id => typeof id === "string") : []);
    } catch { return new Set(); }
  });
  const [drawerBot, setDrawerBot] = useState(null);
  useEffect(() => {
    const media = matchMedia("(min-width: 1181px)");
    const resize = () => { setWidePanel(media.matches); setDrawerBot(null); };
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  const lastPanel = useRef(null);
  const [filePreview,setFilePreview]=useState(null);
  useEffect(()=>{const show=e=>{setDrawerBot(null);setFilePreview(e.detail);};window.addEventListener('amb-file-preview',show);return()=>window.removeEventListener('amb-file-preview',show);},[]);
  const [navOpen, setNavOpen] = useState(false);
  const [switchingRoute, setSwitchingRoute] = useState(false);
  const [palette, setPalette] = useState(false);
  const [settingsQ, setSettingsQ] = useState("");
  const [lastBot, setLastBot] = useState(readLastBot);

  activePage.current = { route, filePreview, palette, groupSheet, navOpen, switchingRoute, connected, modelsError, reloadModels };
  useEffect(() => startWebSync({
    api,
    canReload() {
      const page = activePage.current;
      return !page.filePreview && !page.palette && !page.groupSheet && !page.navOpen && !page.switchingRoute &&
        !["new", "preview", "app"].includes(page.route.view) && canSwitchVersion();
    },
    apply({ mf, status, settings, bots, sources }) {
      setMf(ifChanged(mf));
      setStatus(ifChanged(status));
      setSettings(ifChanged(settings));
      setBotsData(ifChanged(bots));
      adoptServerEffort(settings.reasoningEffort);
      const page = activePage.current;
      const changed = sources !== null && previousSources.current !== null && previousSources.current !== sources;
      if (sources !== null) previousSources.current = sources;
      if (page.connected && (changed || (page.modelsError && Date.now() >= retryModelsAt.current))) {
        retryModelsAt.current = Date.now() + 60_000;
        void page.reloadModels();
        prefetchModelInfo(true);
      }
    },
  }), []);

  const syncRoute = useCallback(() => {
    if (location.hash === routeHash.current) return;
    const next = parseHash();
    if (routeKey(routeRef.current) !== routeKey(next)) {
      lastPanel.current = null;
      setFilePreview(null);
      setDrawerBot(null);
      setSwitchingRoute(true);
    }
    routeHash.current = location.hash;
    routeRef.current = next;
    setNavOpen(false);
    setRoute(next);
  }, []);
  const go = (path) => {
    if (location.hash !== "#" + path) location.hash = path;
    syncRoute();
  };
  useEffect(() => {
    window.addEventListener("hashchange", syncRoute);
    return () => window.removeEventListener("hashchange", syncRoute);
  }, [syncRoute]);
  useLayoutEffect(() => {
    if (!switchingRoute) return;
    let nextFrame;
    const frame = requestAnimationFrame(() => { nextFrame = requestAnimationFrame(() => setSwitchingRoute(false)); });
    return () => { cancelAnimationFrame(frame); if (nextFrame !== undefined) cancelAnimationFrame(nextFrame); };
  }, [switchingRoute, route]);

  useInterval(() => api("/account").then(setAccount).catch(() => {}), 60_000, connected && managed);
  // 上手清单：连上 Modelflare 之后读进度（新用户在对话空状态里看到清单，老用户已做过的步骤会自动打勾）
  useEffect(() => {
    if(!connected)return;const timer=setTimeout(loadGuide,1500);return()=>clearTimeout(timer);
  }, [connected]);
  useEffect(() => {
    if (!connected || !managed) return;
    const on = () => document.visibilityState === "visible" && api("/account/refresh", { method: "POST", body: {} }).then(setAccount).catch(() => {});
    window.addEventListener("focus", on);
    return () => window.removeEventListener("focus", on);
  }, [connected, managed]);
  // 授权在网页上被撤销时后端会断开连接：回到登录页；余额跌破提醒线时提示一次
  const prevAccount = useRef(null);
  useEffect(() => {
    const prev = prevAccount.current;
    prevAccount.current = account;
    if (!prev || !account) return;
    if (prev.state === "signed_in" && account.state !== "signed_in") reloadMf();
    if (!prev.lowBalance && account.lowBalance) toast(t("app.lowBalance", { amount: account.balanceUsd.toFixed(2) }), "err");
  }, [account]);

  const bots = botsData ? botsData.bots : null;
  useEffect(()=>setCompletionBots(bots||[]),[bots]);
  useEffect(()=>observeGroupHeads(groupsData?.groups),[groupsData]);
  const wanted = route.botId || lastBot;
  const bot = bots && (bots.find((b) => b.id === wanted) || (!route.botId ? bots[0] : null));
  let viewedKey;
  if (connected && (route.view === "chat" || route.view === "app")) viewedKey = bot?.id;
  if (connected && route.view === "group" && bots && groupsData?.groups.some(g => g.id === route.groupId)) viewedKey = "group:" + route.groupId;
  useLayoutEffect(() => {
    viewedConversation.set(viewedKey);
    return () => viewedConversation.set(undefined);
  }, [viewedKey]);
  const infoOpen = !!bot && !filePreview && (widePanel ? !closedPanels.has(bot.id) : drawerBot === bot.id);
  function setInfoOpen(update) {
    if (!bot) return;
    const open = typeof update === "function" ? update(infoOpen) : update;
    if (!widePanel) { setDrawerBot(open ? bot.id : null); return; }
    setClosedPanels(previous => {
      const next = new Set(previous);
      if (open) next.delete(bot.id); else next.add(bot.id);
      try { localStorage.setItem("boji.closedBotPanels", JSON.stringify([...next])); } catch {}
      return next;
    });
  }
  useEffect(() => {
    if (!bot) return;
    try {
      localStorage.setItem("amb-bot", bot.id);
    } catch {
      /* ignore */
    }
  }, [bot && bot.id]);

  // 信息面板：关上时多留一会儿，播完"列宽滑回 0、面板淡出"再卸载
  const panelOpen = route.view === "chat" && infoOpen && !!bot && !filePreview;
  // 目录 Bot 的主界面是专属界面；被安全原因下架的退回普通对话
  const isAppBot = (b) => !!b && b.origin === "catalog" && !b.app?.removed?.security;
  useLayoutEffect(() => {
    if (route.view === "chat" && isAppBot(bot)) go(`/app/${encodeURIComponent(bot.id)}`);
  }, [route.view, bot && bot.id, bot && bot.origin]);
  const panelFx = usePresence(panelOpen, "--dur-slow");
  if (panelOpen) lastPanel.current = {bot, route: routeKey(route)};
  // 侧栏 / 信息面板的宽度：拖分隔条调整，存在本机偏好里（lib/prefs.js 把它写成 <html> 上的 --side-w-user / --panel-w-user）
  const { sideW, panelW, previewW } = useStore(prefs);
  const appRef = useRef(null);
  // On phones the existing sidebar becomes a drawer, keeping the approval controls full-width.
  useEffect(() => {
    if (!navOpen || !window.matchMedia("(max-width: 600px)").matches) return;
    const previous = document.activeElement;
    const side = appRef.current?.querySelector(".side");
    const focusable = () => [...(side?.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), [tabindex="0"]') || [])].filter(el => el.getClientRects().length);
    const frame = requestAnimationFrame(() => focusable()[0]?.focus());
    const key = e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setNavOpen(false); }
      if (e.key !== "Tab") return;
      const nodes = focusable(); const first = nodes[0], last = nodes.at(-1);
      if (!first) return;
      if (!side.contains(document.activeElement) || (!e.shiftKey && document.activeElement === last)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    };
    const media = window.matchMedia("(max-width: 600px)");
    const resize = () => { if (!media.matches) setNavOpen(false); };
    document.addEventListener("keydown", key, true);
    media.addEventListener("change", resize);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("keydown", key, true); media.removeEventListener("change", resize); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [navOpen]);
  /** 拖宽一侧时最多还能给多宽：窗口 − 另一侧那一列此刻的宽度 − 主区最小宽度 */
  const room = (otherCol) => () => window.innerWidth - tokenPx(otherCol, 0, appRef.current || undefined) - tokenPx("--main-w-min", 0);

  const models = modelsData ? modelsData.models : null;

  // 侧栏的预览、待审批数与"工作中"
  const pollSide = useCallback(() => {
    if (!connected) return;
    api("/conversations")
      .then((d) => {
        const latest = {};
        // 群里的话算在群聊那一行，不算在机器人这一行
        for (const c of d.conversations || []) if (!c.peerId?.startsWith("group:") && (!latest[c.botId] || c.updatedAt > latest[c.botId].updatedAt)) latest[c.botId] = c;
        setPreviews(Object.fromEntries(Object.entries(latest).map(([k, c]) => [k, { text: (c.lastMessage || "").replace(/^⚠️\s*/, "").replace(/\s+/g, " "), at: c.updatedAt }])));
      })
      .catch(() => {});
    reloadGroups();
    api("/approvals?status=pending")
      .then((d) => {
        const n = {};
        for (const a of d.approvals || []) n[a.botId] = (n[a.botId] || 0) + 1;
        setPending(n);
      })
      .catch(() => {});
  }, [connected]);
  useEffect(()=>{const timer=setTimeout(pollSide,900);return()=>clearTimeout(timer);}, [pollSide]);
  useInterval(pollSide, 6000, connected);
  // 服务端的"正在工作"：代理回合，以及任何渠道正在处理（含排队、等代理启动、纯对话）的消息
  const pollSequence = useRef(0);
  const pollFlight = useRef(null);
  const pollWorking = useCallback(
    () => {
      if (pollFlight.current?.office === officeOpen) return pollFlight.current.promise;
      const sequence = ++pollSequence.current;
      const promise = api("/agent" + (officeOpen ? "?office=1" : ""), officeOpen ? { signal: AbortSignal.timeout(8000) } : {})
        .then((a) => {
          if (sequence !== pollSequence.current) return;
          const map = {};
          for (const [id, h] of Object.entries(a.hosts || {})) map[id] = Number(h.activeTurns || 0) > 0;
          for (const id of a.busy || []) map[id] = true;
          observeCompletionAgent(a);
          setAgentWorking(ifChanged(map));
          if (a.office) { setOffice({ ...a.office, receivedAt: Date.now() }); setOfficeError(""); }
          const bg = {};
          for (const [id, n] of Object.entries(a.background || {})) if (Number(n) > 0) bg[id] = true;
          setBgWorking(ifChanged(bg));
          setBackgroundStats(ifChanged(a.backgroundQueued ? {
            running: a.background, queued: a.backgroundQueued, waiting: a.backgroundWaiting || {}, limit: a.backgroundLimit,
          } : null));
          setNeeds(ifChanged({ n: Number(a.attention) || 0, bots: a.needs || {} }));
        })
        .catch((e) => {
          if (sequence !== pollSequence.current) return;
          setBackgroundStats(null);
          if (officeOpen) setOfficeError(e.message);
        })
        .finally(() => { if (pollFlight.current?.promise === promise) pollFlight.current = null; });
      pollFlight.current = { office: officeOpen, promise };
      return promise;
    },
    [officeOpen],
  );
  useInterval(pollWorking, 3000, connected);
  useEffect(()=>{if(!connected)return;void pollCompletionTasks();const timer=setInterval(()=>{void pollCompletionTasks();if(document.hidden)void pollWorking();},12000);return()=>clearInterval(timer);},[connected,pollWorking]);
  useEffect(() => void (connected && pollWorking()), [connected, pollWorking]);
  useEffect(() => {
    if (!connected) return;
    const visible = () => { if (document.visibilityState === "visible") pollWorking(); };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [connected, pollWorking]);
  const working = useMemo(() => {
    const m = { ...agentWorking };
    for (const src of [bgWorking, localWorking]) for (const [k, v] of Object.entries(src)) if (v) m[k] = true;
    return m;
  }, [agentWorking, bgWorking, localWorking]);
  const wantWorking = useRef({});
  const onWorking = useCallback((id, on) => {
    wantWorking.current[id] = on;
    if (on) return setLocalWorking((w) => (w[id] ? w : { ...w, [id]: true }));
    // 切走时消息可能还在服务端处理：先问一次服务端，再去掉本页的标记，侧栏不闪（期间又开始了就不去掉）
    pollWorking().finally(() => !wantWorking.current[id] && setLocalWorking((w) => (w[id] ? { ...w, [id]: false } : w)));
    setTimeout(pollSide, 300);
  }, [pollSide, pollWorking]);

  const openSettings = (tab = route.view === "settings" ? route.tab : "general", row = "") => {
    reloadStatus();
    go(`/settings/${tab}${row ? "/" + row : ""}`);
  };
  const openChat = (id) => {
    if (completions.get()[id]?.kind === "attention") acknowledgeCompletion(id);

    if (id) setLastBot(id);
    const target = id || (bot && bot.id) || "";
    go(`/${isAppBot((bots || []).find((b) => b.id === target)) ? "app" : "chat"}/${encodeURIComponent(target)}`);
  };
  const openDiscover = () => go("/discover");
  const openCatalog = (e) => (e.instanceId ? openChat(e.instanceId) : go(`/preview/${encodeURIComponent(e.id)}`));
  // 第一次发消息创建了实例：地址换成实例，界面不重新加载（BotAppScreen 按目录 id 复用）
  const onInstalled = async (b) => {
    await reloadBots();
    reloadCatalog();
    setLastBot(b.id);
    history.replaceState(null, "", `#/app/${encodeURIComponent(b.id)}`);
    syncRoute();
  };
  const newBot = () => go("/new");
  // 清单里点一项：回到对话页，引导卡片指着要点的地方
  const startGuide = (id) => {
    setFocus(id);
    if (route.view !== "chat") openChat();
  };
  const openNeeds = () => go("/needs");
  const openOffice = () => { setNavOpen(false); go("/office"); };
  const openGroup = (id) => go(`/group/${encodeURIComponent(id)}`);
  const onDeletedGroup = (id) => {
    reloadGroups();
    if (route.view === "group" && route.groupId === id) go("/chat/");
  };
  // 「需要你」里的重新扫码（事项 id 是 login:<账号>:<渠道>）：直接打开这个账号的管理弹窗
  const relogin = (id) => {
    const [, key, channel] = id.split(":");
    openSettings("connections", `channel-${channel}-${key}`);
  };
  useEffect(() => {
    if (route.view !== "settings") setSettingsQ("");
  }, [route.view]);
  const openBotSettings = (id, section = "") => go(`/bot/${encodeURIComponent(id)}/settings${section ? "/" + section : ""}`);
  const onBotUpdated = () => reloadBots();
  // 建好后等列表里有了它再切过去：先切的话，新机器人还不在列表里，会闪一下第一个机器人
  const onCreated = async (b) => {
    await reloadBots();
    setLastBot(b.id);
    go(`/chat/${encodeURIComponent(b.id)}`);
  };
  // 先从列表里拿掉：不留给对话页去请求已经删掉的机器人。正在看它时，换到列表里挨着它的那个，而不是跳回第一个
  const onDeleted = (id) => {
    const list = bots || [];
    const rest = list.filter((b) => b.id !== id);
    const next = rest[Math.min(list.findIndex((b) => b.id === id), rest.length - 1)];
    setBotsData((d) => d && { ...d, bots: rest });
    reloadBots();
    reloadCatalog(); // 目录 Bot 移除后，发现页要变回没打开过
    reloadGroups();
    if (!bot || bot.id !== id) return;
    setLastBot(next ? next.id : "");
    if (route.view !== "chat" && route.view !== "app" && route.view !== "bot-settings") return;
    if (next) openChat(next.id);
    else go("/chat/");
  };

  // —— 全局快捷键 ——
  useEffect(() => {
    const key = (e) => {
      if (e.target?.closest?.('.terminal-screen')) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (!connected) return;
      if (mod(e) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((v) => !v);
      } else if (mod(e) && e.key === ",") {
        e.preventDefault();
        openSettings();
      } else if (mod(e) && e.shiftKey && e.key.toLowerCase() === "i") {
        e.preventDefault();
        if (route.view === "chat") setInfoOpen((v) => !v);
      } else if (mod(e) && !e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        newBot();
      } else if (e.key === "Escape" && !e.defaultPrevented) {
        const t = e.target;
        const typing = t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT");
        if (route.view === "bot-settings" && !typing) openChat(route.botId);
        else if (route.view === "new" && !typing && bots && bots.length) openChat();
        else if (route.view === "settings" && !typing) openChat();
        else if ((route.view === "needs" || route.view === "discover" || route.view === "office") && !typing) openChat();
        else if (route.view === "chat" && infoOpen && !typing) setInfoOpen(false);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [connected, route, infoOpen, bot && bot.id]);

  // keys：搜索用的关键词（不显示），两种语言的词典各有一份
  const setLang = (l) => changeLang(l).then(() => toast(t("common.saved"))).catch(failed);
  const commands = [
    { label: t("app.cmd.settings"), kbd: isMac ? "⌘," : "Ctrl+,", keys: t("app.cmd.settingsKeys"), run: () => openSettings() },
    { label: t("app.cmd.newBot"), kbd: isMac ? "⌘N" : "Ctrl+N", keys: t("app.cmd.newBotKeys"), run: newBot },
    { label: t("office.title"), keys: `office pixel ${t("office.title")}`, run: openOffice },
    ...(needs.n > 0 ? [{ label: t("app.cmd.needs", { count: needs.n }), keys: t("app.cmd.needsKeys"), run: openNeeds }] : []),
    ...(catalog.length > 0 ? [{ label: t("botapp.sidebar.discover"), keys: "discover", run: openDiscover }] : []),
    ...(route.view === "chat" ? [{ label: infoOpen ? t("app.cmd.closeInfo") : t("app.cmd.openInfo"), kbd: isMac ? "⌘⇧I" : "Ctrl+Shift+I", keys: t("app.cmd.infoKeys"), run: () => setInfoOpen((v) => !v) }] : []),
    // 任务和规则在当前机器人的信息面板里（「任务」组）
    ...(bot ? [{ label: t("app.cmd.tasks"), keys: t("app.cmd.tasksKeys"), run: () => (openChat(bot.id), setInfoOpen(true)) }] : []),
    ...(bot ? [{ label: t("app.cmd.botSettings", { name: bot.name }), keys: t("app.cmd.botSettingsKeys"), run: () => openBotSettings(bot.id) }] : []),
    { label: t("app.cmd.modelflare"), keys: t("app.cmd.modelflareKeys"), run: () => openSettings("modelflare") },
    { label: t("app.cmd.appearance"), keys: t("app.cmd.appearanceKeys"), run: () => openSettings("appearance") },
    { label: t("app.cmd.themeSystem"), keys: t("app.cmd.themeKeys"), run: () => setThemeMode("system") },
    { label: t("app.cmd.themeLight"), keys: t("app.cmd.themeLightKeys"), run: () => setThemeMode("light") },
    { label: t("app.cmd.themeDark"), keys: t("app.cmd.themeDarkKeys"), run: () => setThemeMode("dark") },
    // 语言：各语言用自己的文字写名字；当前选中的那一项不列
    ...[["system", t("common.lang.system")], ...LANGS.map((l) => [l, LANG_NAMES[l]])]
      .filter(([v]) => v !== getLangPref())
      .map(([v, name]) => ({ label: t("app.cmd.lang", { name }), keys: t("app.cmd.langKeys"), run: () => setLang(v) })),
    ...(groupsData?.groups || []).map(g => ({label: g.name, keys: "group " + g.id, run: () => openGroup(g.id)})),
    ...(bots || []).map((b) => ({ label: t("app.cmd.switchBot", { name: b.name }), keys: "bot switch " + b.id, run: () => openChat(b.id) })),
  ];

  // —— 渲染 ——
  if (!mf) {
    return html`<main class="onboard" data-screen=${mfErr ? "error" : "loading"}>
      ${mfErr
        ? html`<div class="onboard-col"><div class="onboard-hero"><${BotAvatar} char=${MAIN_CHAR} size=${88} state="sleep" lively pokeable /></div>
            <${Notice} tone="red" action=${html`<button type="button" class="btn" onClick=${reloadMf}>${t("common.retry")}</button>`}>${t("app.serviceDown", { error: mfErr })}<//></div>`
        : html`<${BotAvatar} char=${MAIN_CHAR} size=${72} state="thinking" lively />`}
    </main>`;
  }
  if (!connected) {
    return html`<${Onboarding} gateway=${status && status.gateway} defaultModel=${settings && settings.defaultModel}
        skipModelStep=${catalog.length > 0}
        onDone=${() => { reloadMf(); reloadSettings(); go(catalog.length > 0 ? "/discover" : "/chat/"); }} />
      <${Toasts} />`;
  }

  const view = route.view;
  const groups = groupsData ? groupsData.groups : [];
  const routedGroup = view === "group" ? groups.find((g) => g.id === route.groupId) : null;
  const panelBot = view === "chat" && infoOpen ? bot : null;
  const shownPanel = panelFx.mounted && lastPanel.current?.route === routeKey(route) ? panelBot || lastPanel.current.bot : null;
  const routedBot = view === "bot-settings" && bots ? bots.find((b) => b.id === route.botId) : null;
  return html`<div class=${`app${panelBot ? " with-panel" : ""}${filePreview?' with-file-preview':''}${navOpen ? " mobile-nav-open" : ""}${switchingRoute ? " route-switch" : ""}`} ref=${appRef}>
    ${view === "settings"
      ? html`<${SettingsSide} tab=${route.tab} query=${settingsQ} onQuery=${setSettingsQ} onTab=${(t) => openSettings(t)} onBack=${() => openChat()}
          username=${status && status.username} account=${managed ? account : null} />`
      : html`<${Sidebar} bots=${bots} botsError=${botsErr} reloadBots=${reloadBots} selectedId=${bot && bot.id} view=${view === "chat" && bots && !bots.length ? "new" : view}
          previews=${previews} pending=${pending} working=${working} foreground=${{...agentWorking,...Object.fromEntries(Object.entries(localWorking).filter(([,v])=>v))}} background=${bgWorking} finished=${finishedBots} needs=${needs} username=${status && status.username} account=${managed ? account : null} update=${update}
          onOffice=${openOffice} onTerminal=${() => { setNavOpen(false); go("/terminal"); }} onNew=${newBot} onSelect=${openChat} onNeeds=${openNeeds} onDeleted=${onDeleted} onOpenSettings=${(tab) => openSettings(tab)} onBotSettings=${openBotSettings} onGuide=${startGuide}
          groups=${groups} groupsLoaded=${!!groupsData} groupId=${route.groupId} onNewGroup=${() => setGroupSheet({})} onSelectGroup=${openGroup} onEditGroup=${(group) => setGroupSheet({ group })} onDeletedGroup=${onDeletedGroup}
          catalog=${catalog} catalogId=${route.catalogId} onDiscover=${openDiscover} onOpenCatalog=${openCatalog} />`}
    <${Splitter} class="split-side" size="--side-w" label=${t("app.resizeSide")} value=${sideW} room=${room("--panel-track")} onCommit=${(v) => setPrefs({ sideW: v })} />
    <button type="button" class="mobile-nav-scrim" aria-label=${t("app.closeNavigation")} onClick=${() => setNavOpen(false)}></button>
    <main class="main">
      <div class="mobile-nav">
        <${IconButton} icon="panel" label=${t(navOpen ? "app.closeNavigation" : "app.openNavigation")} aria-expanded=${navOpen} onClick=${() => setNavOpen(v => !v)} />
        <span>${view === "terminal" ? t("custom.terminal.title") : officeOpen ? t("office.title") : (view === "group" ? routedGroup?.name : bot?.name) || "boji1334yd-bot"}</span>
      </div>
      <${WorkspaceTabs} route=${route} bot=${bot} bots=${bots} groups=${groups} go=${go}
        onChoose=${() => setPalette(true)} onBot=${openChat} onGroup=${openGroup} />
      ${view === "chat" && bot && !isAppBot(bot) && html`<${ChatScreen} resultMessageId=${route.resultMessageId} key=${bot.id} bot=${bot} models=${models} modelsError=${modelsError} reloadModels=${reloadModels}
        defaultModel=${settings && settings.defaultModel} infoOpen=${infoOpen} onToggleInfo=${() => {setFilePreview(null);setInfoOpen((v) => !v);}}
        onWorking=${onWorking} pending=${pending[bot.id] || 0} serverBusy=${!!agentWorking[bot.id]} onOpenSettings=${openSettings} onOpenBotSettings=${openBotSettings} onBotUpdated=${onBotUpdated}
        account=${managed ? account : null} onAccount=${setAccount} hostMemory=${hostMemory} />`}
      ${view === "chat" && route.botId && bots?.length && !bot && html`<div class="empty-state"><b>${t("app.botMissing")}</b><button type="button" class="text" onClick=${() => go("/chat/")}>${t("app.backToChat")}</button></div>`}
      ${view === "terminal" && html`<${TerminalScreen} bots=${bots}/>`}
      ${view === "office" && html`<${OfficeScreen} bots=${bots} botsError=${botsErr} snapshot=${office} error=${officeError} previews=${previews} onRefresh=${pollWorking} onRetryBots=${reloadBots} onChat=${openChat} onNeeds=${openNeeds} onNew=${newBot} />`}
      ${view === "discover" && html`<${DiscoverScreen} catalog=${catalog} onOpen=${openCatalog} />`}
      ${(view === "preview" || (view === "app" && bot && bot.app)) && html`<${BotAppScreen} key=${view === "preview" ? route.catalogId : bot.app.catalogId} catalogId=${view === "preview" ? route.catalogId : bot.app.catalogId} bot=${view === "preview" ? (bots || []).find((b) => b.app?.catalogId === route.catalogId) || null : bot}
        onInstalled=${onInstalled} onBotUpdated=${onBotUpdated} onOpenBotSettings=${openBotSettings} onOpenSettings=${openSettings} hostMemory=${hostMemory}
        chatProps=${{ models, modelsError, reloadModels, defaultModel: settings && settings.defaultModel, onWorking, pending: (bot && pending[bot.id]) || 0, serverBusy: !!(bot && agentWorking[bot.id]), onOpenSettings: openSettings, onOpenBotSettings: openBotSettings, onBotUpdated, account: managed ? account : null, onAccount: setAccount }} />`}
      ${view === "group" && routedGroup && bots && html`<${GroupScreen} resultMessageId=${route.resultMessageId} key=${routedGroup.id} group=${routedGroup} focusMessage=${route.focusMessage} bots=${bots} defaultModel=${settings?.defaultModel} models=${models} modelsError=${modelsError} reloadModels=${reloadModels} onEdit=${() => setGroupSheet({ group: routedGroup })} onOpenSettings=${openSettings} onChanged=${reloadGroups} hostMemory=${hostMemory} />`}
      ${view === "group" && !groupsData && html`<div class="empty-state" role="status">
        ${groupsErr ? html`<${Notice} tone="red" action=${html`<button type="button" class="btn" onClick=${reloadGroups}>${t("common.retry")}</button>`}>${t("chat.error.loadHistory", {error: groupsErr})}<//>` : t("common.loading")}
      </div>`}
      ${view === "group" && groupsData && !routedGroup && html`<div class="empty-state"><b>${t("app.groupMissing")}</b><button type="button" class="text" onClick=${() => openChat()}>${t("app.backToChat")}</button></div>`}
      ${(view === "new" || (view === "chat" && bots && !bots.length)) && html`<${NewBotScreen} first=${!!bots && !bots.length}
        onCreated=${onCreated} onCancel=${bots && bots.length ? () => openChat() : null} />`}
      ${view === "settings" && html`<${SettingsScreen} onClose=${() => openChat()} tab=${route.tab} query=${settingsQ} onQuery=${setSettingsQ} onTab=${(t) => openSettings(t)} focusRow=${route.row}
        mf=${mf} onMfChanged=${reloadMf} settings=${settings} onSettings=${setSettings} models=${models} modelsError=${modelsError} reloadModels=${reloadModels}
        status=${status} update=${update} bots=${bots} onOpenBotSettings=${openBotSettings} account=${managed ? account : null} onAccount=${setAccount}
        backgroundStats=${connected ? backgroundStats : null} onBotUpdated=${() => Promise.all([reloadBots(), pollWorking()])} />`}
      ${view === "needs" && html`<${NeedsYouScreen} multiBot=${!!bots && bots.length > 1} onChanged=${pollWorking} onOpenChat=${openChat} onRelogin=${relogin} onOpenBotSettings=${openBotSettings} />`}
      ${view === "bot-settings" && routedBot && html`<${BotSettingsScreen} key=${routedBot.id} bot=${routedBot} section=${route.section}
        models=${models} modelsError=${modelsError} reloadModels=${reloadModels} defaultModel=${settings && settings.defaultModel}
        account=${managed ? account : null} onAccount=${setAccount} onOpenSettings=${openSettings}
        onBack=${() => openChat(routedBot.id)} onBotUpdated=${onBotUpdated} onDeleted=${() => onDeleted(routedBot.id)} />`}
      ${view === "bot-settings" && bots && !routedBot && html`<div class="empty-state"><b>${t("app.botMissing")}</b><button type="button" class="text" onClick=${() => openChat()}>${t("app.backToChat")}</button></div>`}
    </main>
    ${panelBot && html`<${Splitter} class="split-panel" size="--panel-w" edge="end" label=${t("app.resizePanel")} value=${panelW} room=${room("--side-col")}
      onCommit=${(v) => setPrefs({ panelW: v })} />`}
    ${shownPanel && html`<div class=${`panel-scrim${panelFx.leaving ? " leaving" : ""}`} onClick=${() => setInfoOpen(false)}></div>`}
    ${filePreview && html`<${Splitter} class="split-preview" size="--preview-w" edge="end" label=${t("custom.filePreview.resize")} value=${previewW} room=${room("--side-col")} constrainToRoom=${true}
      onCommit=${(v) => setPrefs({ previewW: v })} />`}
    ${filePreview&&html`<${FilePreview} key=${filePreview.draftId ?? (filePreview.conv+':'+filePreview.file.path)} selection=${filePreview} onClose=${()=>setFilePreview(null)}/>`}
    ${shownPanel && !filePreview && html`<${InfoPanel} key=${shownPanel.id} bot=${shownPanel} leaving=${panelFx.leaving} onClose=${() => setInfoOpen(false)}
      onOpenBotSettings=${() => openBotSettings(shownPanel.id)} onOpenChat=${() => setDrawerBot(null)} onOpenGroup=${openGroup} onOpenConnections=${(row) => openSettings("connections", row || "")} />`}
    <${CoachMark} bot=${view === "chat" ? bot : null} view=${view} infoOpen=${!!panelBot} />
    ${palette && html`<${Palette} commands=${commands} onClose=${() => setPalette(false)} />`}
    ${groupSheet && bots && html`<${GroupSheet} group=${groupSheet.group} bots=${bots} onClose=${() => setGroupSheet(null)}
      onSaved=${async (g) => { setGroupSheet(null); await reloadGroups(); openGroup(g.id); }} />`}
    <${DialogHost} />
    <${Toasts} />
  </div>`;
}

render(html`<${App} />`, document.getElementById("app"));
window.__ambBoot?.ready();
