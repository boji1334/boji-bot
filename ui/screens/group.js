// 群聊（服务端见 src/core/groups.ts）：和单聊同一套对话流和输入框，每条回复上面多一行头像和名字。
// @ 谁谁回答；没 @ 时上一个回答的接着答。不同机器人并行，同一机器人的请求按序处理。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { html, Icon, Notice, Popover, Sheet, Skeleton, Spinner, autoGrow } from "../components/ui.js";
import { BotAvatar } from "../components/avatar.js";
import { Markdown, Linkified } from "../components/markdown.js";
import { upsertStep } from "../components/activity.js";
import { DeliveredFiles } from "../components/files.js";
import { api, attachGroup } from "../lib/api.js";
import { failed, saved, useStore } from "../lib/store.js";
import { fmtSep } from "../lib/format.js";
import { prefs } from "../lib/prefs.js";
import { useCompletionResult } from "../components/completion-result.js";
import { useComposerDraft } from "../lib/use-composer-draft.js";
import { t, useLang } from "../lib/i18n.js";
import { notify, plainSnippet } from "../lib/notify.js";
import { observeChatViewport, syncChatViewport } from "../lib/chat-layout.js";
import { reducedMotion } from "../design/motion.js";
import { ErrorNotice, MsgActions, PromptCard, WorkLine, addFile, errText, isError, shownText } from "./chat.js";

const NEAR_BOTTOM = 80;
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD_ENTER = isMac ? "⌘Enter" : "Ctrl+Enter";
/** 代表所有成员的那一项（选中后写进输入框的是 group.everyone） */
const EVERYONE = "*";

function toItems(messages) {
  return messages.map((m) => {
    const base = { id: "m" + m.id, mid: m.id, botId: m.botId, conv: m.conversationId, at: m.createdAt, steps: m.steps, interim: m.interim, files: m.files };
    if (m.role === "system") return { ...base, kind: "note", text: m.content };
    if (m.role === "assistant" && isError(m.content)) return { ...base, kind: "error", text: errText(m.content) };
    return { ...base, kind: "msg", role: m.role === "user" ? "user" : "assistant", text: m.content };
  });
}

/** 正在答的那一轮（事件 turn，内容是 LiveTurn 的快照） */
const liveFrom = (d) => ({ id: "live" + d.id, turnId: d.turnId || d.id, stopping: !!d.stopping, afterMessageId: d.afterMessageId, botId: d.botId, conv: d.conversationId, kind: "msg", role: "assistant", live: true, text: d.text, interim: d.interim || [], files: d.files || [], activity: d.steps || [], prompts: d.prompts || [], at: d.startedAt, startedAt: d.startedAt });

/** 光标前面正在输入的 @：{ start, query }；邮箱里的 @ 不算 */
export function mentionAt(value, caret) {
  const before = value.slice(0, caret);
  const m = /@([^\s@]*)$/.exec(before);
  if (!m || /[A-Za-z0-9_]/.test(before[m.index - 1] || "")) return null;
  return { start: m.index, query: m[1] };
}

/** 几个头像叠在一起：pile = 侧栏行里两个错开放进一个头像的位置，其余是一排 */
import {GroupAvatars} from "../components/group-avatars.js";
export {GroupAvatars} from "../components/group-avatars.js";

/** 建群和改群：名称（可以不填，用成员的名字）+ 选成员（至少两个） */
export function GroupSheet({ group, bots, onClose, onSaved }) {
  const [name, setName] = useState(group ? group.name : "");
  const [picked, setPicked] = useState(group ? group.members.filter((id) => bots.some((b) => b.id === id)) : []);
  const [busy, setBusy] = useState(false);
  const toggle = (id) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body = { name: name.trim(), members: picked };
      const d = group ? await api(`/groups/${encodeURIComponent(group.id)}`, { method: "PUT", body }) : await api("/groups", { method: "POST", body });
      if (group) saved();
      onSaved(d.group);
    } catch (err) {
      failed(err);
      setBusy(false);
    }
  };
  return html`<${Sheet} title=${group ? t("group.sheet.editTitle") : t("group.sheet.newTitle")} onClose=${onClose}>
    <form onSubmit=${submit}>
      <label class="set-field"><span class="k">${t("group.sheet.name")}</span>
        <input class="field" maxlength="80" value=${name} placeholder=${t("group.sheet.namePlaceholder")} onInput=${(e) => setName(e.target.value)} data-autofocus />
      </label>
      <div class="set-field">
        <span class="k">${t("group.sheet.members")}<span class="hint">${t("group.sheet.membersHint")}</span></span>
        <div class="group-picks">
          ${bots.map((b) => {
            const on = picked.includes(b.id);
            return html`<button type="button" key=${b.id} class=${`group-pick${on ? " on" : ""}`} aria-pressed=${on} onClick=${() => toggle(b.id)}>
              <${BotAvatar} bot=${b} size=${28} /><span class="v">${b.name}</span>${on && html`<${Icon} name="check" size="sm" strong />`}
            </button>`;
          })}
        </div>
      </div>
      <div class="actions"><button type="submit" class="btn primary" disabled=${busy || picked.length < 2}>${group ? t("group.sheet.save") : t("group.sheet.create")}</button></div>
    </form>
  <//>`;
}

export function GroupScreen({ group, resultMessageId, bots, onEdit, onOpenSettings, onChanged }) {
  const [items, setItems] = useState(null);
  const [lives, setLives] = useState([]);
  const [queued, setQueued] = useState([]);
  const [pending, setPending] = useState([]);
  const [canOpen, setCanOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [loadErr, setLoadErr] = useState("");
  const composer = useComposerDraft("group", group.id);
  const { text } = composer.value, { setText } = composer;
  const [atBottom, setAtBottom] = useState(true);
  const [scrolled, setScrolled] = useState(false);
  const [mention, setMention] = useState(null);
  const [mentionSel, setMentionSel] = useState(0);
  const lang = useLang();
  const { sendKey } = useStore(prefs);
  const scroller = useRef(null);
  const stick = useRef(true);
  useEffect(() => observeChatViewport(scroller.current, () => stick.current), []);
  const ta = useRef(null);
  useLayoutEffect(() => {
    const el = ta.current, selection = composer.value.selection;
    if (!el) return;
    autoGrow(el);
    if (selection) el.setSelectionRange(selection.start, selection.end, selection.direction || "none");
  }, []);
  const mounted = useRef(true);
  const submitting = useRef(false);
  const following = useRef(null);
  const attachRef = useRef(null);
  const loadVersion = useRef(0);
  const reconnect = useRef(null);
  const enc = encodeURIComponent(group.id);
  const botOf = useCallback((id) => bots.find((b) => b.id === id), [bots]);
  const members = useMemo(() => group.members.map(botOf).filter(Boolean), [group.members, botOf]);

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    try {
      const d = await api(`/groups/${enc}`);
      if (!mounted.current || version !== loadVersion.current) return null;
      setItems(toItems(d.messages || []));
      setPending(d.pending || []);
      setCanOpen(!!d.canOpen);
      setLoadErr("");
      if (!following.current) {
        setLives((d.lives || (d.live ? [d.live] : [])).map(liveFrom));
        setQueued(d.group.queued || []);
        setRunning(!!d.group.running);
        if (d.group.running) attachRef.current();
      }
      return d;
    } catch (e) {
      if (mounted.current) {
        setItems((v) => v || []);
        setLoadErr(e.message);
      }
      return null;
    }
  }, [enc]);

  /** 接着这个群，直到都答完了；同一时刻只接一条 */
  const attach = () => {
    if (following.current) return;
    const ac = new AbortController();
    following.current = ac;
    setRunning(true);
    const patch = (d, fn) => mounted.current && setLives((list) => list.map((x) => x.turnId === d.turnId ? fn(x) : x));
    attachGroup(
      group.id,
      {
        snapshot: (d) => mounted.current && setLives((d.lives || []).map(liveFrom)),
        turn: (d) => { if (mounted.current) { setStopping(false); setLives((list) => [...list.filter((x) => x.turnId !== (d.turnId || d.id)), liveFrom(d)]); } },
        state: (d) => mounted.current && setQueued(d.queued || []),
        text: (d) => patch(d, (x) => ({ ...x, text: d.text })),
        interim: (d) => patch(d, (x) => ({ ...x, interim: [...x.interim, d.text] })),
        activity: (d) => patch(d, (x) => ({ ...x, activity: upsertStep(x.activity, d) })),
        file: (d) => patch(d, (x) => ({ ...x, files: addFile(x.files, d) })),
        prompt: (d) => {
          notify(group.name, t("notify.prompt"), `amb-group-prompt-${group.id}`);
          patch(d, (x) => (x.prompts.some((p) => p.requestId === d.requestId) ? x : { ...x, prompts: [...x.prompts, d] }));
        },
        stopping: (d) => patch(d, (x) => ({ ...x, stopping: true })),
        // 这一轮答完：存下的回复换掉进行中的那一项
        turnEnd: (d) => {
          if (!mounted.current) return;
          load().then(() => {
            if (mounted.current) setLives((list) => list.filter((x) => x.turnId !== d.turnId));
          });
          onChanged?.();
        },
      },
      ac.signal,
    )
      .catch((e) => mounted.current && !ac.signal.aborted && setLoadErr(e.message))
      .finally(async () => {
        if (following.current === ac) following.current = null;
        if (!mounted.current || ac.signal.aborted) return;
        setStopping(false);
        // 断流后重新取快照并接续；只有服务端确认空闲才清空。
        const d = await load();
        if (!d || d.group.running) {
          if (!following.current) reconnect.current = setTimeout(() => mounted.current && attachRef.current(), 1500);
          return;
        }
        setRunning(false);
        setLives([]);
        onChanged?.();
        const last = d?.messages?.findLast((m) => m.role === "assistant");
        if (last) notify(group.name, isError(last.content) ? t("notify.replyError", { text: plainSnippet(errText(last.content)) }) : plainSnippet(last.content) || t("notify.replyDone"), `amb-group-${group.id}`);
      });
  };
  attachRef.current = attach;

  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
      following.current?.abort();
      following.current = null;
      clearTimeout(reconnect.current);
      loadVersion.current++;
    };
  }, [enc]);
  // 没在接着时有了新消息（后台任务的结果、别的窗口发的）：重新读一次
  const lastId = group.last?.id ?? 0;
  useEffect(() => {
    if (items && !following.current) load();
  }, [lastId, group.running]);

  useLayoutEffect(() => {
    if (stick.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [items, lives, queued]);
  const onScroll = () => {
    const el = scroller.current;
    syncChatViewport(el, () => stick.current);
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
    stick.current = near;
    setAtBottom(near);
    setScrolled(el.scrollTop > 2);
  };
  const toBottom = () => {
    stick.current = true;
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: reducedMotion() ? "auto" : "smooth" });
  };

  // —— @ 成员 ——
  const mentionHits = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    const options = [{ id: EVERYONE, name: t("group.everyone") }, ...members.map((b) => ({ id: b.id, name: b.name, bot: b }))];
    return options.filter((o) => o.name.toLowerCase().includes(q));
  }, [mention, members, lang]);
  const mentionOpen = mentionHits.length > 0;
  const readMention = (el) => {
    setMention(mentionAt(el.value, el.selectionStart ?? el.value.length));
    setMentionSel(0);
  };
  const pickMention = (o) => {
    const el = ta.current;
    if (!el || !mention) return;
    const insert = `@${o.name} `;
    const caret = el.selectionStart ?? text.length;
    const next = text.slice(0, mention.start) + insert + text.slice(caret);
    const at = mention.start + insert.length;
    setText(next);
    setMention(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at, at);
      autoGrow(el);
    });
  };

  const send = async () => {
    const msg = text.trim();
    if (!msg || submitting.current) return;
    submitting.current = true;
    const sentDraft = composer.snapshot();
    setMention(null);
    requestAnimationFrame(() => autoGrow(ta.current));
    stick.current = true;
    try {
      await api(`/groups/${enc}/messages`, { method: "POST", body: { text: msg } });
      composer.accept(sentDraft);
      if (mounted.current) { autoGrow(ta.current); await load(); }
    } catch (e) {
      failed(e);
    } finally { submitting.current = false; }
  };
  const stop = async (botId) => {
    // onClick 的事件不是成员 ID。
    botId = typeof botId === "string" ? botId : undefined;
    if (!botId) setStopping(true);
    try {
      await api(`/groups/${enc}/stop`, { method: "POST", body: botId ? { botId } : {} });
      if (botId) setLives((list) => list.map((x) => x.botId === botId ? { ...x, stopping: true } : x));
      load();
    } catch (e) {
      setStopping(false);
      failed(e);
    }
  };
  const onKey = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (mentionOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        return setMentionSel((s) => (s + 1) % mentionHits.length);
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        return setMentionSel((s) => (s - 1 + mentionHits.length) % mentionHits.length);
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        return pickMention(mentionHits[Math.min(mentionSel, mentionHits.length - 1)]);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        return setMention(null);
      }
    }
    if (e.key === "Escape" && running && !stopping) {
      e.preventDefault();
      return stop();
    }
    if (e.key === "Enter" && !e.shiftKey && (sendKey !== "mod" || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      send();
    }
  };

  // —— 渲染 ——
  const nameOf = (id) => botOf(id)?.name || t("group.removedBot");
  const loadActivity = (it) => () => api(`/conversations/${encodeURIComponent(it.conv)}/messages/${it.mid}/activity`).then((d) => d.steps);
  // 图片读完了高度才定下来：本来就跟着底部时，再贴一次底
  const onMedia = () => {
    if (stick.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  };
  const files = (it) => html`<${DeliveredFiles} files=${it.files} conv=${it.conv} canOpen=${canOpen} onLoad=${onMedia} />`;
  const rows = useMemo(() => {
    const out = [];
    let prev = null;
    const list = [...(items || []).filter((it) => !lives.some((x) => x.conv === it.conv && it.mid > x.afterMessageId)), ...lives].sort((a, b) => (a.at || 0) - (b.at || 0) || String(a.id).localeCompare(String(b.id)));
    const lastAi = (items || []).findLast((x) => x.kind === "msg" && x.role === "assistant")?.id;
    for (const it of list) {
      if (it.at && (!prev?.at || new Date(it.at).toDateString() !== new Date(prev.at).toDateString() || it.at - prev.at > 15 * 60_000)) {
        out.push(html`<div class="time-sep" key=${"t" + it.id}>${fmtSep(it.at)}</div>`);
        prev = null;
      }
      if (it.kind === "note") {
        out.push(html`<div class="group-note" key=${it.id}>${it.text}</div>`);
        prev = it;
        continue;
      }
      const isUser = it.kind === "msg" && it.role === "user";
      const same = prev && prev.kind !== "note" && (isUser ? prev.kind === "msg" && prev.role === "user" : prev.botId === it.botId);
      const author = !isUser && (!same || it.live) && html`<div class="msg-author"><${BotAvatar} bot=${botOf(it.botId) || { id: it.botId }} size=${20} state=${it.live ? "working" : "idle"} /><span>${nameOf(it.botId)}</span>${it.live && html`<button class="group-turn-stop" type="button" disabled=${it.stopping} onClick=${() => stop(it.botId)} aria-label=${t("group.stopMember", { name: nameOf(it.botId) })}>${it.stopping ? t("chat.composer.stopping") : t("group.stopMember", { name: nameOf(it.botId) })}</button>`}</div>`;
      const cls = `msg-row ${isUser ? "user" : "assistant"}${same ? " cont" : ""}${it.live ? " live" : ""}`;
      if (it.kind === "error") {
        out.push(html`<div class=${cls} key=${it.id}>${author}<${ErrorNotice} text=${it.text} onFixKey=${() => onOpenSettings("modelflare", "account")} /></div>`);
      } else if (isUser) {
        out.push(html`<div class=${cls} key=${it.id}><div class="msg"><${Linkified} text=${it.text} /></div><${MsgActions} text=${it.text} at=${it.at} /></div>`);
      } else {
        const shown = shownText(it);
        out.push(html`<div class=${`${cls}${it.id === lastAi ? " last" : ""}`} key=${it.id} data-completion-message=${!it.live ? it.mid : undefined}>
          ${author}
          ${(it.live || it.steps) && html`<${WorkLine} live=${it.live} stopping=${it.live && (it.stopping || stopping)} text=${it.text} startedAt=${it.startedAt} steps=${it.activity} count=${it.steps} load=${it.mid ? loadActivity(it) : undefined} />`}
          ${(it.prompts || []).map((p) => html`<${PromptCard} key=${p.requestId} requestId=${p.requestId} fallback=${p.prompt} />`)}
          ${shown && html`<div class="msg"><${Markdown} text=${shown} /></div>`}
          ${files(it)}
          ${!it.live && html`<${MsgActions} text=${shown} at=${it.at} />`}
        </div>`);
      }
      prev = it;
    }
    // 等你批准或回答的，已经挂在进行中的回复上的不重复
    const shownIds = new Set(lives.flatMap((x) => x.prompts || []).map((p) => p.requestId));
    for (const p of pending) if (!shownIds.has(p.id)) out.push(html`<div class="msg-row assistant" key=${"p" + p.id}><${PromptCard} requestId=${p.id} fallback="" /></div>`);
    return out;
  }, [items, lives, pending, stopping, canOpen, bots, lang]);
  const completionResult = useCompletionResult({ messageId: resultMessageId, kind: "group", routeId: group.id, rows, loaded: !!items, scroller, stick, canOpen });

  const empty = items && items.length === 0 && !lives.length;
  const canSend = !!text.trim();
  return html`<section class=${`chat${scrolled ? " scrolled" : ""}`} data-screen="group" aria-label=${group.name}>
    <header class="chat-head">
      <button type="button" class="head-bot" title=${t("group.editTitle")} onClick=${onEdit}>
        <${GroupAvatars} bots=${members} size=${22} />
        <span class="name">${group.name}</span>
      </button>
      <span class="grow"></span>
    </header>
    <div class="chat-thread">
    <div class="chat-scroll" ref=${scroller} onScroll=${onScroll}>
      <div class=${`chat-col${items ? " ready" : ""}`} role="log" aria-live="polite" aria-busy=${running}>
        ${loadErr && html`<${Notice} tone="red" action=${html`<button type="button" class="btn" onClick=${load}>${t("common.retry")}</button>`}>${t("chat.error.loadHistory", { error: loadErr })}<//>`}
        ${items === null && html`<div class="chat-skel"><${Skeleton} w="40%" /><${Skeleton} w="28%" /></div>`}
        ${empty && html`<div class="chat-empty">
          <${GroupAvatars} bots=${members} size=${56} />
          <h2>${group.name}</h2>
          <p>${t("group.empty")}</p>
        </div>`}
        ${completionResult}
        ${rows}
      </div>
    </div>
    ${!atBottom && html`<button type="button" class="to-bottom" aria-label=${t("chat.toBottom")} onClick=${toBottom}><${Icon} name="down" size="md" /></button>`}
    </div>
    <div class="composer-dock">
      ${(lives.length > 0 || queued.length > 0) && html`<div class="group-running" role="status">
        ${lives.map((it) => html`<span key=${it.turnId}><${BotAvatar} bot=${botOf(it.botId) || { id: it.botId }} size=${18} state="working" />${nameOf(it.botId)}</span>`)}
        ${queued.length > 0 && html`<span class="muted">${t("group.queued", { names: queued.map(nameOf).join(", ") })}</span>`}
      </div>`}
      <div class="composer"><div class="composer-entry">
        <textarea ref=${ta} rows="1" placeholder=${t("group.placeholder")} aria-label=${t("chat.composer.label")} value=${text}
          onSelect=${e => composer.rememberSelection(e.target)} onInput=${(e) => { setText(e.target.value); composer.rememberSelection(e.target); readMention(e.target); autoGrow(e.target); }}
          onClick=${(e) => readMention(e.target)} onKeyDown=${onKey} />
        <div class="composer-bar">
          <span class="grow"></span>
          ${running && html`<button type="button" class="send stop" aria-label=${stopping ? t("chat.composer.stopping") : t("group.stopAll")} title=${stopping ? t("chat.composer.stopping") : t("group.stopAll")}
            disabled=${stopping} aria-busy=${stopping} onMouseDown=${(e) => e.preventDefault()} onClick=${stop}>${stopping ? html`<${Spinner} />` : html`<${Icon} name="stop" size="md" />`}</button>`}
          ${(!running || canSend) && html`<button type="button" class="send" aria-label=${t("chat.composer.send")} title=${t("chat.composer.sendTitle", { key: sendKey === "mod" ? MOD_ENTER : "Enter" })}
            disabled=${!canSend} onMouseDown=${(e) => e.preventDefault()} onClick=${send}><${Icon} name="up" size="md" strong /></button>`}
        </div></div>
      </div>
    </div>
    ${mentionOpen && ta.current && html`<${Popover} anchor=${ta.current} prefer="up" width=${260} keepFocus label=${t("group.mentionLabel")} onClose=${() => setMention(null)}>
      <ul role="listbox" aria-label=${t("group.mentionLabel")}>
        ${mentionHits.map((o, i) => html`<li role="option" key=${o.id} aria-selected=${i === mentionSel} class=${i === Math.min(mentionSel, mentionHits.length - 1) ? "sel" : ""}
          onPointerDown=${(e) => e.preventDefault()} onPointerMove=${() => setMentionSel(i)} onClick=${() => pickMention(o)}>
          ${o.bot ? html`<${BotAvatar} bot=${o.bot} size=${20} />` : null}<span class="v">${o.name}</span>
        </li>`)}
      </ul>
    <//>`}
  </section>`;
}
