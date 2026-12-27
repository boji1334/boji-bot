// 信息面板：点悬浮胶囊或 ⌘⇧I 打开，面板自己的 ✕ 关闭，⚙ 进机器人设置。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { html, Icon, Badge, Button, Sheet, Skeleton } from "../components/ui.js";
import { ActivityLine, currentStep, useNow } from "../components/activity.js";
import { BotAvatar } from "../components/avatar.js";
import { Markdown } from "../components/markdown.js";
import { PromptCard } from "./chat.js";
import { api } from "../lib/api.js";
import { accountName } from "../lib/access.js";
import { confirmSheet, failed, toast } from "../lib/store.js";
import { markDone } from "../lib/guide.js";
import { fmtAgo, fmtClock, fmtDur, fmtTime } from "../lib/format.js";
import { PausedLine, TaskGroup } from "../components/tasks.js";
import { DeliveredFiles } from "../components/files.js";
import { t } from "../lib/i18n.js";


export function usePoll(fn, ms, deps = []) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => fn().then((d) => (setData(d), setErr(""))).catch((e) => setErr(e.message)), deps);
  useEffect(() => {
    load();
    if (!ms) return;
    const timer = setInterval(load, ms);
    return () => clearInterval(timer);
  }, [load, ms]);
  return [data, err, load];
}

/** 渠道名（渲染时取，跟着界面语言）；不认识的渠道原样显示 id */
const channelName = (c) => ({ web: t("info.channel.web"), feishu: t("info.channel.feishu"), weixin: t("info.channel.weixin"), telegram: t("info.channel.telegram"), slack: t("info.channel.slack"), discord: t("info.channel.discord") })[c];

function MemorySection({ botId }) {
  const [d, err, reload] = usePoll(() => api(`/bots/${botId}/memory`), 0, [botId]);
  const forget = async (sc, text, topic) => {
    if (!(await confirmSheet({ title: t("info.memory.deleteTitle"), body: text, confirmLabel: t("common.delete"), danger: true }))) return;
    try {
      await api(`/bots/${botId}/memory/forget`, { method: "POST", body: { kind: sc.kind, id: sc.id, match: text, topic } });
      toast(t("info.memory.deleted"));
      reload();
    } catch (e) {
      failed(e);
    }
  };
  const all = d ? d.scopes.flatMap((sc) => [...sc.entries.map((e) => ({ sc, e })), ...sc.topics.flatMap((tp) => tp.entries.map((e) => ({ sc, e, topic: tp.name })))]) : [];
  return html`<div class="list-head">${t("info.memory.title")}<span class="grow"></span><button type="button" class="icon-btn" title=${t("common.refresh")} aria-label=${t("info.memory.refresh")} onClick=${reload}><${Icon} name="refresh" size="sm" /></button></div>
    <div class="list">
      ${!d && html`<div class="row"><span class="hint">${err || t("common.loading")}</span></div>`}
      ${d && !all.length && html`<div class="row"><span class="hint">${t("info.memory.empty")}</span></div>`}
      ${all.slice(0, 30).map(({ sc, e, topic }) => html`<div class="row compact">
        <div class="who"><div class="sub wrap selectable tone-fg t-control">${e.text}</div><div class="sub">${sc.label}${topic ? " · " + topic : ""}</div></div>
        <button type="button" class="icon-btn" title=${t("common.delete")} aria-label=${t("info.memory.delete")} onClick=${() => forget(sc, e.text, topic)}><${Icon} name="trash" size="sm" /></button>
      </div>`)}
    </div>`;
}

/** 会话里正在处理的那一轮：处理了多久、多久没进展、现在在做什么（可展开看步骤），以及"中止" */
function LiveTurn({ turn, convId }) {
  const now = useNow(true);
  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    setStopping(true);
    try {
      await api(`/conversations/${encodeURIComponent(convId)}/stop`, { method: "POST", body: {} });
    } catch (e) {
      failed(t("info.turn.stopFailed", { error: e.message }));
      setStopping(false);
    }
  };
  const idle = turn.lastProgress ? now - turn.lastProgress : 0;
  const cur = currentStep(turn.steps);
  // 一句话：有一步在做时是那一步（「运行 bash，已用 12 秒」），代理进程还没接手时说在等它
  const d = fmtDur(now - turn.since);
  const step = cur || (turn.lastProgress ? "" : t("info.turn.waitingAgent"));
  const label = step ? t("activity.stepFor", { step, d }) : t("info.turn.processing", { d });
  return html`<div class="transcript-turn">
    <${ActivityLine} label=${label} live steps=${turn.steps} />
    ${turn.interim?.length > 0 && html`<div class="transcript-msg"><div class="bubble selectable">${turn.interim.join("\n\n")}</div></div>`}
    <div class="cluster">
      ${idle >= 60_000 && html`<span class="hint">${t("info.turn.idle", { d: fmtDur(idle) })}</span>`}
      <span class="grow"></span>
      <${Button} variant="danger" size="sm" loading=${stopping} onClick=${stop}>${t("info.turn.stop")}</${Button}>
    </div>
  </div>`;
}

export function ConversationSheet({ conv, onClose }) {
  const enc = encodeURIComponent(conv.id);
  const [d, error, reload] = usePoll(() => api(`/conversations/${enc}/messages`), 0, [conv.id]);
  const [tr] = usePoll(() => api(`/conversations/${enc}/turn`), 2000, [conv.id]);
  const turn = tr?.turn;
  const messages = conv.kind === "group" ? d?.messages?.filter(m => m.role === "assistant") : d?.messages;
  // 那一轮结束了：重新取消息，新回复和它的处理过程出现在列表里
  const busy = useRef(false);
  useEffect(() => {
    if (busy.current && !turn) reload();
    busy.current = !!turn;
  }, [!!turn]);
  return html`<${Sheet} title=${`${channelName(conv.channel) || conv.channel} · ${conv.title || conv.peerId}`} wide onClose=${onClose}>
    <div class="transcript">
      ${!d && (error ? html`<button class="text" onClick=${reload}>${t("common.retry")}</button>` : html`<span class="hint">${t("common.loading")}</span>`)}
      ${d && !messages?.length && !turn && html`<span class="hint">${t("info.noMessages")}</span>`}
      ${messages?.map((m) => html`<div key=${m.id} class=${`transcript-msg${m.role === "user" ? " user" : ""}`}>
        ${m.steps && html`<${ActivityLine} label=${t("info.turn.activity")} count=${m.steps} load=${() => api(`/conversations/${enc}/messages/${m.id}/activity`).then((x) => x.steps)} />`}
        ${m.role === "assistant" ? html`<div class="selectable">${(m.interim || []).map((s,i) => html`<${Markdown} key=${i} text=${s}/>`)}<${Markdown} text=${m.content || ""}/></div>`
          : html`<div class="bubble selectable">${m.content}</div>`}
        <${DeliveredFiles} files=${m.files} conv=${conv.id} canOpen=${d.canOpen} />
        <div class="hint">${fmtTime(m.createdAt)}</div>
      </div>`)}
      ${turn && html`<${LiveTurn} key=${turn.since} turn=${turn} convId=${conv.id} />`}
    </div>
  <//>`;
}

function DirectFiles({botId, revision}) {
  const [{files, next}, setPage] = useState({files: [], next: ""});
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState("");
  const controller = useRef(null);
  const load = async (cursor = "") => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setBusy(true); setError("");
    try {
      const page = await api("/bots/" + encodeURIComponent(botId) + "/chat/files" + (cursor ? "?before=" + encodeURIComponent(cursor) : ""), {signal:request.signal});
      if (request.signal.aborted) return;
      setPage(prev => {
        if (cursor) return {files: [...prev.files, ...page.files], next: page.next};
        const overlap = page.next ? prev.files.findIndex(file => file.path === page.next) : -1;
        if (overlap >= 0) return {files: [...page.files, ...prev.files.slice(overlap + 1)], next: prev.next};
        return page;
      });
    } catch (e) {
      if (!request.signal.aborted) setError(e.message);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  };
  useEffect(() => { void load(); return () => controller.current?.abort(); }, [botId, revision]);
  return html`<div class="list-head">${t("custom.desk.files")}<span class="grow"></span>
    <button type="button" class="icon-btn" disabled=${busy} aria-label=${t("common.refresh")} onClick=${()=>load()}><${Icon} name="refresh" size="sm"/></button></div>
    ${error && html`<p role="alert">${error}</p>`}
    ${!busy && !error && !files.length && html`<p class="hint">${t("custom.desk.noFiles")}</p>`}
    <${DeliveredFiles} files=${files} conv=${botId + ":web:console"}/>
    ${busy && html`<p class="hint" role="status">${t("common.loading")}</p>`}
    ${next && html`<button type="button" class="text" disabled=${busy} onClick=${()=>load(next)}>${t("custom.native.more")}</button>`}`;
}

function DirectActivity({botId}) {
  const id = botId + ":web:console";
  const [data] = usePoll(() => api(`/conversations/${encodeURIComponent(id)}/turn`), 2500, [id]);
  return data?.turn ? html`<${LiveTurn} key=${data.turn.since} turn=${data.turn} convId=${id}/>` : null;
}

function ConversationRow({ conv, onOpen }) {
  return html`<button class="row compact clickable" type="button" onClick=${() => onOpen(conv)}>
    <span class="who"><span class="name">${channelName(conv.channel) || conv.channel} · ${conv.title || conv.peerId}</span>
      <span class="sub">${(conv.lastMessage || "").replace(/^⚠️\s*/, "") || t("info.emptyMessage")}</span></span>
    <span class="hint num">${fmtAgo(conv.updatedAt)}</span>
  </button>`;
}

export function InfoPanel({ bot, leaving, onClose, onOpenBotSettings, onOpenChat, onOpenGroup, onOpenConnections }) {
  const [detail, , reloadDetail] = usePoll(() => api(`/bots/${bot.id}`), 5000, [bot.id]);
  const [channels] = usePoll(() => api("/channel-accounts"), 5000, []);
  const [appr, approvalError, reloadAppr] = usePoll(() => api(`/approvals?status=pending&bot=${encodeURIComponent(bot.id)}`), 4000, [bot.id]);
  const [convs, conversationError, reloadConvs] = usePoll(() => api(`/conversations?bot=${encodeURIComponent(bot.id)}`), 8000, [bot.id]);
  const [viewing, setViewing] = useState(null);
  const [section, setSection] = useState("files");
  // A quick reopen can reuse the panel while its exit animation is still running.
  useLayoutEffect(() => {
    if (!leaving) setSection("files");
  }, [leaving]);
  const [search, setSearch] = useState("");
  const showConversation = conv => {
    if (conv?.channel === "web" && conv.peerId.startsWith("group:") && onOpenGroup) onOpenGroup(conv.peerId.slice(6));
    else if (conv) setViewing(conv);
  };
  const openConv = task => {
    const conv = convs?.conversations.find(c => c.id === task.conversationId);
    if (conv) showConversation(conv);
    else if (task.conversationId === bot.id + ":web:console") onOpenChat();
  };
  const query = search.trim().toLocaleLowerCase();
  const visibleChats = (convs?.conversations || []).filter(c =>
    !query || [c.title, c.peerId, c.lastMessage].some(v => v?.toLocaleLowerCase().includes(query)));
  const sections = { activity: "group.collaboration.timeline", chats: "info.recent", files: "custom.desk.files", connections: "settings.tabs.connections" };
  const pending = (appr && appr.approvals) || [];
  // 上手清单：加了任何一个聊天渠道账号，就算接好了渠道
  const mine = (channels?.accounts || []).filter((a) => a.defaultBot === bot.id);
  useEffect(() => {
    if (channels?.accounts?.length) markDone("weixin");
  }, [channels]);
  // leaving：关上后还在播滑出的那一小会儿（main.js 的 usePresence），不再接收操作
  return html`<aside class=${`panel bot-home-panel${leaving ? " leaving" : ""}`} aria-label=${t("info.aria")} inert=${leaving || undefined}>
    <div class="panel-head">
      <span class="title"><${BotAvatar} bot=${bot} size=${24} /><span>${bot.name}</span></span>
      <button type="button" class="icon-btn" title=${t("info.botSettings")} aria-label=${t("info.botSettings")} onClick=${onOpenBotSettings}><${Icon} name="gear" size="md" /></button>
      <button type="button" class="icon-btn panel-close" title=${t("info.closeTitle")} aria-label=${t("info.closeAria")} onClick=${onClose}><${Icon} name="close" size="md" /></button>
    </div>
    <nav class="desk-segments" aria-label=${t("info.aria")}>
      ${Object.entries(sections).map(([id,label]) => html`<button type="button" key=${id} aria-pressed=${section === id}
        data-guide=${id === "connections" && section !== id ? "weixin" : undefined} onClick=${() => setSection(id)}>${t(label)}</button>`)}
    </nav>
    <div class="panel-body" key=${section}>
      ${section === "activity" && html`
      <${DirectActivity} botId=${bot.id}/>
      ${detail?.bot?.settings?.paused && html`<${PausedLine} onResume=${async () => (await api(`/bots/${bot.id}/settings`, { method: "PUT", body: { paused: false } }), reloadDetail())} />`}
      ${(pending.length > 0 || approvalError) && html`<div class="list-head">${t("info.approvals")}${pending.length > 0 && html`<span class="badge count warn">${pending.length}</span>`}</div>`}
      ${pending.length
        ? html`<div class="stack">${pending.map((a) => html`<div key=${a.id} class="stack approval" style="--gap: var(--space-1)">
            <span class="hint">${channelName(a.conversationId.split(":")[1]) || ""} · ${fmtAgo(a.createdAt)} · ${t("info.due", { time: fmtClock(a.expiresAt) })}</span>
            <${PromptCard} requestId=${a.id} fallback="" />
          </div>`)}
          <button type="button" class="text" style="justify-self:start" onClick=${reloadAppr}>${t("common.refresh")}</button></div>`
        : approvalError ? html`<button class="text" onClick=${reloadAppr}>${t("common.retry")}</button>` : null}

      <${TaskGroup} key=${bot.id} botId=${bot.id} onOpenConv=${openConv} />

      ${convs?.conversations?.length > 0 && html`<div class="list-head">${t("info.recent")}</div><div class="list">
        <${ConversationRow} conv=${convs.conversations[0]} onOpen=${showConversation}/></div>`}`}
      ${section === "files" && html`<${DirectFiles} key=${bot.id} botId=${bot.id}
        revision=${convs?.conversations?.find(c => c.id === bot.id + ":web:console")?.updatedAt}/>`}
      ${section === "chats" && html`
      <input type="search" class="field bot-panel-search" value=${search} onInput=${e => setSearch(e.currentTarget.value)} aria-label=${t("common.search")} placeholder=${t("common.search")} />
      ${conversationError && html`<button class="text" onClick=${reloadConvs}>${t("common.retry")}</button>`}
      <div class="list">
        ${!convs && !conversationError && html`<div class="row"><${Skeleton} w="60%" /></div>`}
        ${convs && !visibleChats.length && html`<div class="row"><span class="hint">${t("info.noConvs")}</span></div>`}
        ${visibleChats.map(c => html`<${ConversationRow} key=${c.id} conv=${c} onOpen=${showConversation}/>`)}
      </div>`}
      ${section === "connections" && html`
      <div class="list-head">${t("info.channels")}</div>
      <div class="list">
        ${mine.map((a) => html`<div key=${`${a.channel}-${a.key}`} class="row clickable" role="button" tabindex="0" onClick=${() => onOpenConnections(`channel-${a.channel}-${a.key}`)} onKeyDown=${(e) => e.key === "Enter" && onOpenConnections(`channel-${a.channel}-${a.key}`)}>
          <div class="who"><div class="name">${accountName(a)}</div><div class="sub">${a.status?.detail || t("info.channelsDefault")}</div></div>
          <${Badge} s=${a.status?.state} />
        </div>`)}
        <div class="row clickable" data-guide="weixin" role="button" tabindex="0" onClick=${() => onOpenConnections()} onKeyDown=${(e) => e.key === "Enter" && onOpenConnections()}>
          <div class="who"><div class="name">${t("info.channelsManage")}</div><div class="sub">${t("info.channelsSub")}</div></div>
        </div>
      </div>

      <${MemorySection} botId=${bot.id} />`}
    </div>
    ${viewing && html`<${ConversationSheet} conv=${viewing} onClose=${() => setViewing(null)} />`}
  </aside>`;
}
