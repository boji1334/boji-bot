import { useCompletionResult } from "../components/completion-result.js";
import { ThinkingOrb } from "../components/thinking-orb.js";
import { NativeControls } from "../components/native-controls.js";
import {RuntimeUpdate} from '../components/runtime-update.js';
import {PushSwitch} from '../components/push-switch.js';
import { HostMemory } from "../components/host-memory.js";
import { commandChoices, composerAction, clearCommandDraft } from "../lib/composer-commands.js";
import { GoalControl } from "../components/goals.js";
import { skillToken, skillChoices, removeSkillToken, skillMessage, MAX_COMPOSER_SKILLS } from "../lib/composer-skills.js";
import { clipboardFiles, attachmentIssue } from "../lib/attachments.js";
import { draftAttachment } from "../lib/composer-drafts.js";
import { isChatDeliveryUncertain } from "../lib/composer-delivery.js";
import { useComposerDraft } from "../lib/use-composer-draft.js";
import { useVoiceInput } from "../components/voice-input.js";
import { WorkspaceBar } from "../components/workspaces.js";
// 对话页（参考 Grok Bot 的顶栏、Codex 的对话与输入框）：顶栏左侧头像 + 名称，右侧新对话 / 信息面板；
// 760 阅读列，用户消息是浅灰气泡，机器人回复是整列正文，上方一行"思考中 / 正在回复 / 用时"；底部两行输入框。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { html, Icon, IconButton, CopyButton, Menu, Popover, Badge, Notice, Skeleton, Spinner, autoGrow } from "../components/ui.js";
import { BotAvatar } from "../components/avatar.js";
import { MessageAvatar } from "../components/message-avatar.js";
import { Markdown, Linkified } from "../components/markdown.js";
import { ComposerModel, ModelPicker, prefetchModelInfo, shortModel, sameModel, useEffort, setEffort, effortOptions } from "../components/model-picker.js";
import { officialSource } from "../lib/models.js";
import { PwshHint } from "../components/pwsh-hint.js";
import { ActivityLine, currentStep, upsertStep, useNow } from "../components/activity.js";
import { liveTurnStatus, workProgress } from "../lib/work-progress.js";
import { LiveReplyTimeline, ReplyProcess } from '../components/reply-process.js';
import { operationKind, replyPresentation } from '../lib/reply-process.js';
import { reduceLiveReply } from '../lib/live-reply.js';
import { createReplyFrameQueue } from '../lib/reply-frame.js';
import { ConversationWork } from '../components/conversation-work.js';
import { TaskChip } from "../components/tasks.js";
import { DeliveredFiles, DraftAttachmentCard, EditMessageFiles } from "../components/files.js";
import { GuideChecklist, MediaDemo } from "../components/guide.js";
import { api, attachChat, streamChat, uploadChatFile } from "../lib/api.js";
import { beginTransfer, transferProgress } from "../lib/attachment-transfers.js";
import { UploadProgress, useTransferProgress } from "../components/upload-progress.js";
import {cachedChat,markChatActive,rememberChat,historyTail,CHAT_WINDOW} from '../lib/chat-history.js';
import { confirmSheet, failed, saved, useStore, toast } from "../lib/store.js";
import { completed, currentStep as guideStep, demo, fill, guide, isActive, isMediaFile, markDone, refreshGuide } from "../lib/guide.js";
import { fmtSep, fmtClock, fmtDur } from "../lib/format.js";
import { perms, confirmPermission, legacyReadonly } from "../lib/perms.js";
import { prefs } from "../lib/prefs.js";
import { t, useLang } from "../lib/i18n.js";
import {completions,completionLabel,clearCompletion,checkReplyCompletion,observeCompletionTasks,rememberCompletionHistory,markCompletionTurn} from "../lib/completions.js";
import { notify } from "../lib/notify.js";
import { chronologicalItems, collapseRepeatedErrors, mergeChatItems, latestLiveProgress, upsertInterruption,activityInRange } from "../lib/chat-timeline.js";
export { shownText } from "../lib/chat-timeline.js";
import { NEAR_BOTTOM, observeChatViewport, syncChatViewport } from "../lib/chat-layout.js";
import { reducedMotion, usePresence } from "../design/motion.js";

// 文案跟着界面语言：渲染时再取（写成函数，不在模块顶层缓存翻译）
const commands = () => commandChoices(t);
// 文件权限（输入框左下角，参考 Codex 的权限胶囊）：机器人设置里的同一项，预设在 lib/perms.js
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD_ENTER = isMac ? "⌘Enter" : "Ctrl+Enter";
let seq = 0;
const uid = () => `l${++seq}`;

export const isError = (s) => typeof s === "string" && s.startsWith("⚠️");
export const errText = (s) => s.replace(/^⚠️\s*/, "");
function RepeatedErrors({items,render}) {
  const [open,setOpen]=useState(false),[limit,setLimit]=useState(20);
  return html`<details class="repeated-errors" onToggle=${e=>setOpen(e.currentTarget.open)}>
    <summary><${Icon} name="clock" size="sm" /><span>${t('chat.repeatedErrors',{count:items.length})}</span><${Icon} name="chevRight" size="xs" class="chev" /></summary>
    ${open&&html`<div class="repeated-errors-body">
      ${items.length>limit&&html`<button class="process-more" onClick=${()=>setLimit(n=>n+20)}>${t('chat.olderErrors',{count:items.length-limit})}</button>`}
      ${items.slice(-limit).map(item=>html`<div class="repeated-error-record" key=${item.id}>${render(item)}</div>`)}
    </div>`}
  </details>`;
}
// 服务端报错的文字（两种语言都认）
const isAuthError = (s) => /HTTP 401\b|\b401\b.*(key|密钥|unauthor)/i.test(s); // i18n-ignore

// steps：代理回合的活动记录有几步（展开时按 mid 取）；interim：模型在回合中间说的话；files：交付的文件
function toItems(messages) {
  return messages.map((m) =>
    m.role === "assistant" && isError(m.content)
      ? { kind: "error", id: "m" + m.id, mid: m.id, text: errText(m.content), at: m.createdAt, steps: m.steps, activity: m.activity, interim: m.interim, files: m.files, interruptions: m.interruptions }
      : { kind: "msg", id: "m" + m.id, mid: m.id, role: m.role === "user" ? "user" : "assistant", text: m.inputText ?? m.content, editedAt: m.editedAt, at: m.createdAt, steps: m.steps, activity: m.activity, interim: m.interim, files: m.files, interruptions: m.interruptions },
  );
}

/** 按路径加一个交付的文件（回合中 present 时来一次，结束时可能再来一次） */
export const addFile = (files, f) => ((files || []).some((x) => x.path === f.path) ? files : [...(files || []), f]);

// 进行中的一条消息（服务端的 live 快照）：用户消息 + 到目前为止的回复；turn 标记这些项属于哪条进行中的消息。
// 代理自己醒来的一轮（后台命令结束）没有用户消息；并进前一条处理的消息没有自己的回复
function liveItems(t, cards = []) {
  return [
    ...((t.userText || t.userFiles?.length) ? [{ kind: "msg", id: "u" + t.id, mid: t.userMessageId, role: "user", text: t.userText, files: t.userFiles, at: t.startedAt, turn: t.id, serverTurn: t.id }] : []),
    ...cards.map((c) => ({ ...c, turn: t.id })),
    ...(t.steered ? [] : [reduceLiveReply({ kind: "msg", id: "a" + t.id, role: "assistant", at: t.startedAt, live: true, turn: t.id, serverTurn: t.id }, "snapshot", t)]),
  ];
}

// —— 审批 / 提问卡片 ——
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export function PromptCard({ requestId, fallback }) {
  const [row, setRow] = useState(null);
  const [gone, setGone] = useState(false);
  const [picked, setPicked] = useState({});
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api(`/approvals/${encodeURIComponent(requestId)}`).then((d) => setRow(d.approval)).catch(() => setGone(true)), [requestId]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (!row || row.status !== "pending") return;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [row && row.status]);

  if (gone || (!row && !requestId)) return html`<${Notice}><span class="pre-wrap">${fallback}</span><//>`;
  if (!row) return html`<div class="card"><${Skeleton} w="60%" /><${Skeleton} w="40%" /></div>`;
  const pending = row.status === "pending";
  const decide = async (ok) => {
    setBusy(true);
    try {
      const r = await api(`/approvals/${row.id}/${ok ? "approve" : "deny"}`, { method: "POST", body: {} });
      setRow(r.approval);
    } catch (e) {
      failed(e);
      load();
    }
    setBusy(false);
  };
  if (row.kind === "approval") {
    return html`<div class=${`card${pending ? "" : " done"}`}>
      <div class="meta"><span>${t(row.taskTitle ? "chat.approval.neededTask" : "chat.approval.needed", { title: row.taskTitle, code: html`<span class="num">${row.code}</span>` })}</span>${!pending && html`<${Badge} s=${row.status} />`}</div>
      <div class="q">${row.reason || t("chat.approval.fallbackReason")}</div>
      ${(row.tool || row.detail) && html`<div class="cmd">${row.tool}${row.detail ? "  " + row.detail : ""}</div>`}
      ${pending && html`<div class="actions">
        <button type="button" class="btn primary" disabled=${busy} onClick=${() => decide(true)}>${t("chat.approval.allowOnce")}</button>
        <button type="button" class="btn" disabled=${busy} onClick=${() => decide(false)}>${t("chat.approval.deny")}</button>
      </div>`}
    </div>`;
  }
  const qs = row.questions || [];
  const submit = async (answers) => {
    setBusy(true);
    try {
      const r = await api(`/approvals/${row.id}/answer`, { method: "POST", body: { answers } });
      setRow(r.approval);
    } catch (e) {
      failed(e);
      load();
    }
    setBusy(false);
  };
  const single = qs.length === 1 && (qs[0].options || []).length && !qs[0].multiSelect;
  const choose = (q, label) => {
    if (!pending || busy) return;
    if (single) {
      setPicked({ [q.id]: [label] });
      return submit([{ id: q.id, selected: [label] }]);
    }
    setPicked((p) => {
      const cur = p[q.id] || [];
      const next = q.multiSelect ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label];
      return { ...p, [q.id]: next };
    });
  };
  const sendAll = () =>
    submit(qs.map((q, i) => ({ id: q.id, selected: picked[q.id] || [], ...(i === qs.length - 1 && custom.trim() ? { custom: custom.trim() } : {}) })));
  return html`<div class=${`card${pending ? "" : " done"}`}>
    ${row.taskTitle && html`<div class="meta"><span>${t("chat.question.taskAsks", { title: row.taskTitle })}</span></div>`}
    ${qs.map((q) => html`<div class="q-block">
      <div class="q">${q.question}</div>
      ${q.detail && html`<div class="q-detail">${q.detail}</div>`}
      ${row.note && html`<div class="q-detail">${row.note}</div>`}
      ${(q.options || []).length > 0 && html`<div class="opts" role=${q.multiSelect ? "group" : "radiogroup"}>
        ${q.options.map((o, i) => html`<button type="button" class=${`opt${(picked[q.id] || []).includes(o.label) ? " picked" : ""}`} disabled=${!pending || busy}
          role=${q.multiSelect ? "checkbox" : "radio"} aria-checked=${(picked[q.id] || []).includes(o.label)} onClick=${() => choose(q, o.label)}>
          <span class="letter">${LETTERS[i] || i + 1}</span>
          <span>${o.label}${o.description && html`<span class="desc">${o.description}</span>`}</span>
        </button>`)}
      </div>`}
    </div>`)}
    ${pending && !single && html`<div class="answer">
      <input class="field" placeholder=${qs.some((q) => (q.options || []).length) ? t("chat.question.otherOptional") : t("chat.question.yourAnswer")} value=${custom}
        onInput=${(e) => setCustom(e.target.value)} onKeyDown=${(e) => e.key === "Enter" && !e.isComposing && e.keyCode !== 229 && sendAll()} />
      <button type="button" class="btn primary" disabled=${busy || (!custom.trim() && !Object.values(picked).some((v) => v.length))} onClick=${sendAll}>${t("chat.question.submit")}</button>
    </div>`}
    ${pending && single && html`<div class="answer">
      <input class="field" placeholder=${t("chat.question.orOther")} value=${custom} onInput=${(e) => setCustom(e.target.value)}
        onKeyDown=${(e) => e.key === "Enter" && !e.isComposing && e.keyCode !== 229 && custom.trim() && submit([{ id: qs[0].id, selected: [], custom: custom.trim() }])} />
    </div>`}
    ${!pending && html`<div class="meta"><${Badge} s=${row.status} /></div>`}
  </div>`;
}

/**
 * 回复上方的工作状态，一句话：没出字时"思考中 N 秒"，有一步在做时是那一步"运行 bash，已用 N 秒"，出字后"正在回复 N 秒"，
 * 结束后"用时 N 秒"（短于 3 秒且没有步骤时不显示）。
 * 代理回合有步骤时这一行可以展开成处理过程（默认折叠）；历史消息只知道步数，展开时用 load 取。
 */
export function WorkLine({ live, stopping, text, startedAt, workedMs, steps, count, load, summaryOnly = false, notesCount = 0, streaming = false }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [live]);
  const ms = live ? Date.now() - startedAt : workedMs;
  if (!live && !(ms >= 3000) && !steps?.length && !count) return null;
  // 有一步在做时说那一步（模型在回合中间说过话也一样）；没有时出了字是"正在回复"
  const cur = live ? currentStep(steps) : "";
  const progress = workProgress(steps, startedAt);
  // 按了停止：代理要重启进程，可能要几秒，先说清楚在停
  const long = ms >= 3000;
  const label = live
    ? stopping
      ? long ? t("chat.work.stoppingAfter", { d: fmtDur(ms) }) : t("chat.work.stopping")
      : streaming ? t("chat.work.replying", { d: fmtDur(ms) })
      : cur ? (progress.stepMs >= 3000 ? t("activity.stepFor", { step: cur, d: fmtDur(progress.stepMs) }) : cur)
      : notesCount ? t("activity.executionAfterReply", { d: fmtDur(ms) })
      : text ? t("chat.work.replying", { d: fmtDur(ms) })
      : long ? t("chat.work.thinkingFor", { d: fmtDur(ms) }) : t("chat.work.thinking")
    : long ? t("chat.work.done", { d: fmtDur(ms) }) : t("chat.work.process");
  // 换阶段（思考 → 回复 → 用时）时文字淡入：key 变才重播，秒数跳动不重播
  const phase = !live ? "done" : stopping ? "stop" : streaming || (!cur && text) ? "reply" : "think";
  return html`<${ActivityLine} label=${label} phase=${phase} live=${live} steps=${steps} count=${count} load=${load} summaryOnly=${summaryOnly} />
    ${live && !stopping && ms >= 30_000 && html`<div class="work-progress" aria-live="off">
      ${progress.output ? t("chat.work.latestOutput", { text: progress.output })
        : progress.active?.kind === 'tool' ? t("chat.work.waitTool", { tool: progress.active.title })
        : progress.last ? t("chat.work.lastStep", { step: progress.last.title, state: t(progress.last.status === 'error' ? 'activity.failed' : progress.last.status === 'running' ? 'activity.running' : 'activity.done') })
        : t("chat.work.waitModel")}
      ${progress.stale && html`<span class="work-progress-quiet">${t("chat.work.noProgress", { d: fmtDur(progress.silentFor) })}</span>`}
    </div>`}`;
}

// Keep actual turn progress separate from the already-delivered answer.
function connectionLabel(connection) {
  return connection.state === 'disconnected' ? t('chat.attachments.connectionFailed')
    : t('custom.sync.reconnecting', {count: `${connection.attempt}/${connection.maxRetries}`});
}

export function LiveTurnLine({ item, stopping, reconnecting, awaitingUser, showProgress = false }) {
  const now = useNow(true);
  const p = liveTurnStatus(item, { stopping, reconnecting, awaitingUser }, now);
  const active = ['waitingFirst', 'operation', 'streaming', 'waitingNext'].includes(p.state);
  const ms = Math.max(0, now - (item.startedAt || now));
  const operation = p.operation || p.last;
  const label = p.state === 'operation'
    ? (p.operation.kind === 'compact' ? t('activity.operations.compactRunning') : currentStep([p.operation]))
    : p.state === 'modelRetry' ? p.last.title : p.state === 'waitingFirst' && p.model
      ? t('chat.work.thinking')
      : p.state === 'reconnecting' && reconnecting?.state ? connectionLabel(reconnecting) : t(`custom.turnStatus.${p.state}`);
  const duration = active ? fmtDur(p.state === 'operation' ? p.stepMs : ms) : '';
  const timing = p.state === 'waitingNext' ? t('custom.turnStatus.nextStep', { d: duration }) : duration;
  const icon = p.state === 'reconnecting' || p.state === 'modelRetry' ? 'refresh' : p.state.endsWith('Uncertain') || p.state === 'uncertain' ? 'alert' : active ? 'spark' : 'clock';
  const quiet = p.state === 'uncertain' || p.state === 'endUncertain';
  const detail = p.state === 'modelRetry' ? p.last.summary
    : quiet ? t('custom.turnStatus.quiet', { d: fmtDur(p.silentFor) })
    : p.state === 'waitingEnd' ? t('custom.turnStatus.noActiveCommand')
    : p.state === 'waitingNext' && !operation ? t('custom.turnStatus.noActiveCommand') : '';
  const recent = operation && operationKind(operation)!=='command' && ['waitingNext', 'uncertain'].includes(p.state)
    ? t('custom.turnStatus.lastOperation', { step: operation.title, state: t(operation.status === 'error' ? 'activity.failed' : operation.status === 'running' ? 'custom.turnStatus.lastSeenRunning' : 'activity.done') }) : '';
  const progress = showProgress && latestLiveProgress(item);
  return html`<div class="chat-turn-status" data-turn-state=${p.state} aria-label=${t('custom.turnStatus.label')}>
    <div class=${`work-line${active ? ' live' : ''}`}>${active ? html`<${ThinkingOrb} />` : html`<${Icon} name=${icon} size="sm" />`}
      <span class=${`wl${active ? ' execution-sweep' : ''}`}>${label}</span>
      ${active && html`<span class="chat-turn-timing">· ${timing}</span>`}
    </div>
    ${progress && html`<details class="chat-latest-progress" key=${item.turn || item.id}>
      <summary><span class="progress-label">${t('tasks.latest')}</span><span class="progress-excerpt">${progress}</span></summary>
      <div class="progress-full">${progress}</div>
    </details>`}
    ${(detail || recent) && html`<div class="chat-turn-detail">${recent}${recent && detail ? ' · ' : ''}${detail}</div>`}
  </div>`;
}

/** 消息下方的操作：复制 + 时刻（悬停时出现，最后一条回复常显） */
export function MsgActions({ text, at, editedLabel, children }) {
  return html`<div class="msg-actions">${children}${text?.trim() && html`<${CopyButton} text=${text} label=${t("chat.copyMessage")} />`}
    ${at && html`<span class="when num">${fmtClock(at)}</span>`}${editedLabel && html`<span class="when">${editedLabel}</span>`}</div>`;
}

export function ErrorNotice({ text, onRetry, onFixKey, source = "" }) {
  const auth = isAuthError(text);
  return html`<${Notice} tone="red" action=${html`${auth && onFixKey && html`<button type="button" class="btn" onClick=${onFixKey}>${source ? t("chat.error.fixOfficialKey") : t("chat.error.fixKey")}</button>`}
    ${onRetry && html`<button type="button" class="btn" onClick=${onRetry}>${t("common.retry")}</button>`}`}>${auth ? (source ? t("chat.error.officialKeyInvalid", { name: source }) : t("chat.error.authInvalid")) : text}<//>`;
}

export function ChatLoading() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 180);
    return () => clearTimeout(timer);
  }, []);
  return visible && html`<div class="chat-skel" role="status" aria-label=${t("common.loading")}><${Skeleton} w="40%" /><${Skeleton} w="28%" /></div>`;
}

export function ChatScreen({ bot, resultMessageId, models, modelsError, reloadModels, defaultModel, infoOpen, onToggleInfo, onWorking, onOpenSettings, onOpenBotSettings, onBotUpdated, pending = 0, serverBusy = false, account, onAccount, hostMemory }) {
  const initial=useMemo(()=>cachedChat(bot.id,{forPaint:true,busy:serverBusy}),[bot.id]);
  const [items, setItems] = useState(()=>initial?toItems(historyTail(initial.messages)):null);
  const [connection, setConnection] = useState(null);
  const [convModel, setConvModel] = useState(initial?.model||"");
  const [fastModels, setFastModels] = useState(initial?.fastModels || []);
  const [persistentModels, setPersistentModels] = useState(initial?.persistentModels || []);
  const [savingModel, setSavingModel] = useState(false);
  const modelWrite = useRef({ pending: false });
  const composer = useComposerDraft("chat", bot.id);
  const { text, skills: selectedSkills, attachments } = composer.value;
  const { setText, setSkills: setSelectedSkills, setAttachments } = composer;
  const [skillCatalog, setSkillCatalog] = useState(null);
  const [skillBusy, setSkillBusy] = useState(false);
  const [skillError, setSkillError] = useState("");
  const [skillCursor, setSkillCursor] = useState(0);
  const [skillOff, setSkillOff] = useState(false);
  const [skillSel, setSkillSel] = useState(0);
  const skillRequest = useRef(0);
  const skillAbort = useRef(null);
  const workspaceKey = useRef("");
  const lastSkillSelection = useRef(null);
  useEffect(() => () => { skillAbort.current?.abort(); skillRequest.current++; }, []);
  const transferKey = `chat:${bot.id}`;
  const uploading = useTransferProgress(transferKey, async () => {
    // A remounted screen may have started a history GET before the background POST.
    await historyRead.current;
    if (mounted.current) void load();
  });
  const [editing, setEditing] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const editInput = useRef(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef(null);
  const sending = useRef(false);
  const pendingReceipt = useRef(null);
  const addAttachments = (files) => {
    if (composer.blocked) return;
    const current = composer.snapshot().attachments;
    const incoming = Array.from(files || []);
    if (!incoming.length) return;
    const issue = attachmentIssue(current.map(f => f.file), incoming);
    if (issue) {
      const errors = { count: t("chat.attachments.count"), size: t("chat.attachments.size"), total: t("chat.attachments.total"), images: t("chat.attachments.images") };
      return failed(errors[issue]);
    }
    const added = incoming.map(draftAttachment);
    setAttachments([...current, ...added]);
  };
  const removeAttachment = (id) => {
    setAttachments(files => files.filter(f => f.id !== id));
  };
  // generating：正在跟着一条消息（本页发出的，或切回 / 刷新后接上的）；stopping：按了停止，等服务端收尾
  const latestCompletion=useStore(completions)[bot.id];
  const [generating, setGenerating] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [queue, setQueue] = useState([]);
  const queueUrl = `/bots/${encodeURIComponent(bot.id)}/chat`;
  useEffect(() => {
    if (!generating) { setQueue([]); return; }
    const ac = new AbortController();
    const refresh = () => api(queueUrl + "/queue", {signal: ac.signal, retryDelays: []})
      .then(d => { if (!ac.signal.aborted) setQueue(d.rows); }).catch(() => {});
    refresh();
    const timer = setInterval(refresh, 1600);
    return () => { ac.abort(); clearInterval(timer); };
  }, [queueUrl, generating]);
  const promote = async id => {
    try {
      const result = await api(queueUrl + "/steer", {method: "POST", body: {id}});
      if (result.steered) setQueue(rows => rows.filter(row => row.id !== id));
      else toast(t("chat.followup.wait"));
    } catch (e) { failed(e); }
  };
  const [atBottom, setAtBottom] = useState(true);
  const [scrolled, setScrolled] = useState(false); // 内容滚到顶栏底下了：顶栏出现细线
  const [unseen, setUnseen] = useState(false);
  const [menu, setMenu] = useState(null); // "plus" | "perm" | "model" | null
  const [perm, setPerm] = useState("");
  const [goalOpen, setGoalOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState("");
  const openGoal = (draft = "") => { setGoalDraft(draft); setGoalOpen(true); setMenu(null); setText(clearCommandDraft); setSlashOff(true); };
  const [nativeKind,setNativeKind]=useState(null),[nativeData,setNativeData]=useState(null),[workspaceRevision,setWorkspaceRevision]=useState("");
  const effort=useEffort();
  const openNative=kind=>{setNativeKind(kind);setMenu(null);setText(clearCommandDraft);setSlashOff(true);};
  const [slashSel, setSlashSel] = useState(0);
  const [slashOff, setSlashOff] = useState(false);
  const [loadErr, setLoadErr] = useState("");
  const [cue, setCue] = useState(null); // 头像的一次性反应（出错）；完成时头像自己会播
  const [canOpen, setCanOpen] = useState(!!initial?.canOpen); // 桌面版：交付的文件用系统程序打开
  const [hasEarlier,setHasEarlier]=useState((initial?.messages.length||0)>CHAT_WINDOW),[loadingEarlier,setLoadingEarlier]=useState(false);
  const historySource=useRef(initial?.messages||[]),historyLimit=useRef(CHAT_WINDOW),remoteEarlier=useRef(!!initial?.hasEarlier||(initial?.messages.length||0)>=200),historyAbort=useRef(null),earlierAbort=useRef(null),activityAbort=useRef(null),activityReads=useRef(new Map());
  const lang = useLang();
  const scroller = useRef(null);
  const stick = useRef(true);
  const openedHistory = useRef(false);
  useLayoutEffect(() => observeChatViewport(scroller.current, () => stick.current), []);
  const ta = useRef(null);
  useLayoutEffect(() => {
    const el = ta.current, selection = composer.value.selection;
    if (!el) return;
    autoGrow(el);
    if (selection) el.setSelectionRange(selection.start, selection.end, selection.direction || "none");
  }, [composer.value.restoring]);
  const plusRef = useRef(null);
  const modelRef = useRef(null);
  const permRef = useRef(null);
  // 正在跟的那条消息的事件流 { ac, local }：同一时刻只跟一条，切走时断开（消息在服务端照常处理）
  const following = useRef(null);
  const mounted = useRef(true);
  const lastUser = useRef("");
  const convId = useRef(initial?.conversationId||"");
  const attachRef = useRef(null);
  const historyRead = useRef(null), historyEpoch = useRef(0);
  // 处理中又发的消息（并进正在进行的回复）结束后重新读一次历史：存下的顺序是两条用户消息、一条回复
  const reloadAfter = useRef(false);
  // Follow an existing task in this conversation; never create a second executor.
  const [tasks, setTasks] = useState([]);
  const taskGroups = useRef({});
  const sentOnce = useRef(false); // 发过消息：之后发送钮换回箭头时才播"升回来"，打开页面时不动
  // 上手清单：完成一步时头像开心一下；引导卡片「填入」的句子进输入框（只认这个页面挂载之后的请求）
  const g = useStore(guide);
  const justDone = useStore(completed);
  const fillReq = useStore(fill);
  const demoReq = useStore(demo);
  const { sendKey } = useStore(prefs);
  const born = useRef(Date.now());
  // 生图的预置演示：只在本地对话流里放一遍（你的那句话 + 演示的回复），不发给机器人，刷新后就没了
  useEffect(() => {
    if (!demoReq || demoReq.at < born.current) return;
    stick.current = true;
    setItems((l) => [...(l || []), { kind: "msg", id: uid(), role: "user", text: demoReq.text, at: Date.now(), enter: true }, { kind: "media-demo", id: uid(), enter: true }]);
  }, [demoReq && demoReq.at]);
  useEffect(() => {
    if (justDone && justDone.at > born.current) setCue({ kind: "done", at: justDone.at });
  }, [justDone && justDone.at]);
  useEffect(() => {
    if (!fillReq || fillReq.at < born.current) return;
    setText(fillReq.text);
    setSlashOff(true);
    requestAnimationFrame(() => {
      ta.current?.focus();
      autoGrow(ta.current);
    });
  }, [fillReq && fillReq.at]);

  // ended：刚接着的那条消息结束了 { since, ms }，存下的回复照样显示"用时"（和一直停在这页时一样）
  const load = useCallback(async (ended = undefined) => {
    if (historyRead.current) return historyRead.current;
    const epoch = historyEpoch.current;
    const modelRead = modelWrite.current;
    const currentScope = () => mounted.current && epoch === historyEpoch.current;
    const pending = (async () => {
    try {
      const ac=historyAbort.current=new AbortController();
      const d = await api(`/bots/${encodeURIComponent(bot.id)}/chat?tail=40&compact=1`,{signal:ac.signal});
      if (!currentScope()) return;
      composer.reconcile(d);
      rememberCompletionHistory(bot.id,d);
      convId.current = d.conversationId || "";
      if (!modelRead.pending && modelRead === modelWrite.current) {
        setConvModel(d.model || "");
        setFastModels(d.fastModels || []);
        setPersistentModels(d.persistentModels || []);
      }
      setCanOpen(!!d.canOpen);
      // Render text immediately. Exact tool boundaries load only when expanded.
      const incoming=d.messages||[],first=incoming[0]?.id;
      const messages=incoming.length?[...historySource.current.filter(m=>m.id<first),...incoming]:[];
      historySource.current=messages;remoteEarlier.current=d.hasEarlier??incoming.length>=200;
      setHasEarlier(messages.length>historyLimit.current||remoteEarlier.current);
      rememberChat(bot.id,{...d,messages});
      if (!currentScope()) return;
      const list = toItems(historyTail(messages,historyLimit.current));
      const reply = ended && list.findLast((x) => x.role !== "user");
      if (reply && reply.at >= ended.since) reply.workedMs = ended.ms;
      const cards = (d.pending || []).map((a) => ({ kind: "prompt", id: "p" + a.id, requestId: a.id, prompt: "" }));
      // 进行中的消息（切走前、刷新前或别的窗口发的）：显示用户消息和到目前为止的回复，再接上它继续更新。
      // 已经在跟一条了（本页刚发的）就保留本页的那几项，不重复接
      const snapshots = (d.live || []).filter(turn => !turn.queued);
      const turns = following.current ? [] : snapshots;
      const incomingLive = turns.flatMap((t, i) => liveItems(t, i === 0 ? cards : []));
      setItems((prev) => following.current
        ? mergeChatItems(list, (prev || []).filter(x => x.turn), snapshots)
        : [...mergeChatItems(list, incomingLive, snapshots), ...(turns.length ? [] : cards)]);
      setLoadErr("");
      if (turns.length) attachRef.current(turns[0]);
    } catch (e) {
      if (currentScope()&&e.name!=='AbortError') {
        setItems((v) => v || []);
        setLoadErr(e.message);
      }
    }
    })();
    historyRead.current = pending;
    try { return await pending; }
    finally { if (historyRead.current === pending) historyRead.current = null; }
  }, [bot.id]);

  useEffect(() => {
    mounted.current = true;
    load();
    const focusFrame = requestAnimationFrame(() => ta.current?.focus({preventScroll: true}));
    return () => {
      cancelAnimationFrame(focusFrame);
      mounted.current = false;
      historyEpoch.current++; historyRead.current = null;
      historyAbort.current?.abort();earlierAbort.current?.abort();activityAbort.current?.abort();
      // Detach display streams, never an in-flight attachment POST awaiting its first receipt.
      if (!following.current?.awaitingAttachmentAck) following.current?.ac.abort();
    };
  }, [load]);
  const loadEarlier=async()=>{
    if(loadingEarlier)return;setLoadingEarlier(true);
    const scope=historyEpoch.current,current=()=>mounted.current&&scope===historyEpoch.current;
    const el=scroller.current,oldHeight=el?.scrollHeight||0,oldTop=el?.scrollTop||0;stick.current=false;
    try{
      if(historyLimit.current>=historySource.current.length&&remoteEarlier.current){
        const ac=earlierAbort.current=new AbortController(),d=await api(`/conversations/${encodeURIComponent(convId.current)}/messages`,{signal:ac.signal});
        if(!current())return;const oldest=historySource.current[0]?.id??Infinity,older=(d.messages||[]).filter(m=>m.id<oldest);
        historySource.current=[...older,...historySource.current];remoteEarlier.current=older.length>0&&(d.messages||[]).length>=500;
      }
      historyLimit.current+=CHAT_WINDOW;
      const list=toItems(historyTail(historySource.current,historyLimit.current));
      setItems(prev => mergeChatItems(list, (prev || []).filter(x => x.turn)));
      setHasEarlier(historyLimit.current<historySource.current.length||remoteEarlier.current);setLoadErr('');
      requestAnimationFrame(()=>{if(el&&mounted.current)el.scrollTop=oldTop+el.scrollHeight-oldHeight;});
    }catch(e){if(current()&&e.name!=='AbortError')setLoadErr(e.message);}
    finally{if(mounted.current)setLoadingEarlier(false);}
  };
  useEffect(() => {
    api(`/bots/${encodeURIComponent(bot.id)}/settings`).then((d) => mounted.current && setPerm(d.settings.permission)).catch(() => {});
  }, [bot.id]);
  useEffect(() => onWorking(bot.id, generating), [generating]);
  // 服务端开始处理这个机器人的消息，而本页没在跟（代理自己醒来的一轮、别的窗口发的）：读一次，接上进行中的那条
  useEffect(() => {
    if (serverBusy && !following.current && mounted.current) load();
  }, [serverBusy]);
  // Native goals can start their next turn before the web turn closes. Read
  // only completed native receipts, keeping their original identity and time.
  const replyJournalTurn=(items||[]).find(item=>item.live&&item.role==='assistant')?.turn;
  useEffect(()=>{
    if(!replyJournalTurn)return;
    let stopped=false,flight=false;const ac=new AbortController();
    const refresh=async()=>{
      if(stopped||flight||document.visibilityState==='hidden')return;
      flight=true;
      try{
        const data=await api(`/bots/${encodeURIComponent(bot.id)}/chat/replies?turn=${encodeURIComponent(replyJournalTurn)}`,{signal:ac.signal});
        if(stopped||data.turn!==replyJournalTurn||!Array.isArray(data.replies))return;
        setItems(list=>(list||[]).map(item=>item.live&&item.role==='assistant'&&item.turn===replyJournalTurn&&JSON.stringify(item.nativeReplies||[])!==JSON.stringify(data.replies)?{...item,nativeReplies:data.replies}:item));
      }catch{/* A failed read never restarts or resubmits the running work. */}finally{flight=false;}
    };
    void refresh();const timer=setInterval(refresh,5000);document.addEventListener('visibilitychange',refresh);
    return()=>{stopped=true;ac.abort();clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
  },[bot.id,replyJournalTurn,workspaceRevision]);
  // A missed busy transition or an initial network failure must not leave an
  // unattended tab stale. Following streams recover independently by turn ID.
  useEffect(() => {
    const refresh = () => { if (mounted.current && !following.current && document.visibilityState !== 'hidden') void load(); };
    const changed = event => { if (event.detail === `/bots/${encodeURIComponent(bot.id)}/chat/model`) refresh(); };
    window.addEventListener("amb-model-changed", changed);
    const timer = setInterval(refresh, 30_000);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(timer); window.removeEventListener("amb-model-changed", changed); window.removeEventListener('online', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, [load]);
  useEffect(() => () => onWorking(bot.id, false), []);

  const taskResultPending=useRef(false),taskFlight=useRef(null);
  const loadTasks = useCallback(
    () => {
      if(taskFlight.current)return taskFlight.current;
      const read=api(`/tasks?conversation=${encodeURIComponent(`${bot.id}:web:console`)}&limit=20`)
        .then((d) => {
          if (!mounted.current) return;
          const list = d.tasks || [];
          observeCompletionTasks(list);
          const finished = list.some((t) => taskGroups.current[t.id] === "working" && t.stage.group !== "working");
          taskGroups.current = Object.fromEntries(list.map((t) => [t.id, t.stage.group]));
          setTasks(list);
          if (finished) taskResultPending.current=true;
          if (taskResultPending.current&&!following.current){taskResultPending.current=false;load();}
        })
        .catch(() => {}).finally(()=>{if(taskFlight.current===read)taskFlight.current=null;});
      taskFlight.current=read;return read;
    },
    [bot.id, load],
  );
  const tasksWorking = tasks.some((t) => t.stage.group === "working");
  const taskProgress=useCallback(()=>requestAnimationFrame(()=>{const el=scroller.current;if(!el||!mounted.current)return;if(stick.current)el.scrollTop=el.scrollHeight;else setUnseen(true);}),[]);
  useEffect(() => {
    taskGroups.current = {};
    setTasks([]);
    loadTasks();
  }, [bot.id]);
  // 回复结束（可能刚开了一个任务）就看一次；有任务在进行时 3 秒一次，否则 15 秒
  useEffect(() => {
    if (!generating) loadTasks();
  }, [generating]);
  useEffect(() => {
    const timer = setInterval(loadTasks, tasksWorking ? 3000 : 15000);
    return () => clearInterval(timer);
  }, [loadTasks, tasksWorking]);

  // 只有用户本来就在底部附近时才跟随新内容；否则亮出"回到底部"
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || items === null) return;
    if (!openedHistory.current) { openedHistory.current = true; stick.current = true; }
    if (stick.current) el.scrollTop = el.scrollHeight;
    else setUnseen(true);
  }, [items]);
  const onScroll = () => {
    const el = scroller.current;
    syncChatViewport(el, () => stick.current);
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
    stick.current = near;
    setAtBottom(near);
    setScrolled(el.scrollTop > 2);
    if (near) setUnseen(false);
  };
  const toBottom = () => {
    stick.current = true;
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: reducedMotion() ? "auto" : "smooth" });
    setUnseen(false);
  };

  const patchLive = (id, fn) => mounted.current && setItems((l) => (l || []).map((it) => (it.id === id ? fn(it) : it)));

  /**
   * 跟着一条消息走到结束：本页发出的（chat/stream）和接上的（chat/live）事件一样。返回最后的回复文字；
   * 切走了（组件卸载、事件流被断开）返回 null。liveId 是回复那一项，turn 是这条消息的几项共用的标记。
   */
  const follow = async (liveId, turn, open, onAccepted, onUnaccepted, attachmentPost = false) => {
    historyEpoch.current++; historyRead.current = null;
    let acknowledged = false, rejected = false;
    const rejectInput = uncertain => { if (!acknowledged && !rejected) { rejected = true; onUnaccepted?.({ uncertain }); } };
    const acceptInput = () => {
      if (acknowledged) return;
      acknowledged = true;
      if (onAccepted) patchLive(liveId, it => ({ ...it, inputAcknowledged: true, acceptedAt: Date.now() }));
      f.awaitingAttachmentAck = false;
      onAccepted?.();
      if (attachmentPost && !mounted.current) f.ac.abort(); // Server owns the accepted turn.
    };
    const ac = new AbortController();
    const replies = createReplyFrameQueue(batch => patchLive(liveId, item =>
      batch.reduce((next, [event, data]) => reduceLiveReply(next, event, data), item)), ac.signal);
    const update = (event, data, streamKey) => replies.push([event, data], streamKey);
    const f = { ac, local: false, turn, flushReplies: replies.flush };
    f.awaitingAttachmentAck = attachmentPost;
    following.current = f;
    markChatActive(bot.id);
    setGenerating(true);
    setConnection(null);
    let finalText = "";
    const card = (d) =>
      mounted.current &&
      setItems((l) => {
        if (d.requestId && l.some((x) => x.kind === "prompt" && x.requestId === d.requestId)) return l;
        const i = l.findIndex((x) => x.id === liveId);
        const c = { kind: "prompt", id: uid(), requestId: d.requestId, prompt: d.prompt, turn, enter: true };
        return i < 0 ? [...l, c] : [...l.slice(0, i), c, ...l.slice(i)];
      });
    const bindInput = (messageId, serverTurn, files) => {
      if (!mounted.current) return;
      setItems(list => {
        const bound = (list || []).map(it => it.turn === turn && it.role === "user" ? {
          ...it, ...(messageId ? { mid: messageId } : {}), ...(serverTurn ? { serverTurn } : {}),
          ...(files ? { files, localAttachments: undefined } : {}),
        } : it);
        return bound.filter(it => !(it.role === "user" && it.turn === turn && it.mid && bound.some(row => row !== it && !row.turn && row.mid === it.mid)));
      });
    };
    try {
      await open(
        {
          input: (d) => {
            acceptInput();
            if (!mounted.current) return;
            replies.flush();
            if (d.id) patchLive(liveId, it => ({ ...it, serverTurn: d.id }));
            bindInput(d.userMessageId, d.id, d.files);
          },
          "user-stored": (d) => { acceptInput(); bindInput(d.messageId); },
          snapshot: (d) => {
            acceptInput();
            bindInput(d.userMessageId, d.id, d.userFiles);
            finalText = d.text;
            update("snapshot", d);
            (d.prompts || []).forEach(card);
            if (d.stopping && mounted.current) setStopping(true);
          },
          text: (d) => {
            acceptInput();
            finalText = d.text;
            update("text", d, d.text && !d.final ? "text" : undefined);
          },
          interruption: (d) => update("interruption", d),
          // 模型在回合中间说的一段话：接在已经说过的后面
          interim: (d) => { acceptInput(); update("interim", d); },
          assistant: (d) => {
            acceptInput();
            const key = d.status === "streaming" && (d.delta || d.text) ? JSON.stringify([d.turnId, d.id]) : undefined;
            update("assistant", d, key);
          },
          activity: (d) => { acceptInput(); update("activity", d); },
          prompt: (d) => {
            acceptInput();
            replies.flush();
            notify(bot.name, t("notify.prompt"), `amb-prompt-${bot.id}`);
            card(d);
          },
          // 交付的文件（回合中 present 时就来）：挂在这条回复下面，图片直接显示
          file: (d) => {
            acceptInput();
            markDone(isMediaFile(d.name) ? "media" : "hands");
            update("file", d);
          },
          stopping: () => { replies.flush(); if (mounted.current) setStopping(true); },
          connection: (d) => {
            if (d.state === 'retrying') replies.flush();
            if (mounted.current) setConnection(d.state === 'connected' ? null : d);
          },
          done: (d) => { acceptInput(); if (d?.ended) reloadAfter.current = true; },
          error: (d) => {
            rejectInput(false);
            finalText = "⚠️ " + (d.message || t("common.error"));
          },
        },
        f.ac.signal,
      );
    } catch (e) {
      if (onUnaccepted && !acknowledged && e.name !== 'AbortError' && isChatDeliveryUncertain(e)) {
        // Reconcile saved history before offering any new send. A dropped input
        // acknowledgement is not proof that the agent rejected the message.
        reloadAfter.current = true;
        if (mounted.current) failed(t('custom.sync.deliveryUnknown'));
      } else if (e.name !== "AbortError") { rejectInput(false); finalText = "⚠️ " + e.message; }
    }
    replies.flush();
    replies.close();
    rejectInput(true); // A navigation/transport abort preserves a backup, not a prefilled input.
    if (following.current === f) following.current = null;
    if (!mounted.current || (f.ac.signal.aborted && !f.local)) return null;
    historyEpoch.current++; historyRead.current = null;
    setGenerating(false);
    setStopping(false);
    setConnection(null);
    return finalText;
  };

  // 接上进行中的消息；结束后重新读历史（存下的用户消息和回复替换掉这几项，不重复）
  const attach = async (t) => {
    if (following.current) return;
    markCompletionTurn(bot.id,t.startedAt);
    stick.current = true;
    const finalText = await follow("a" + t.id, t.id, (h, signal) => attachChat(bot.id, t.id, h, signal));
    reloadAfter.current = false;
    if (finalText === null) return;
    if (isError(finalText)) {
      setCue({ kind: "error", at: Date.now() });
      failed(errText(finalText));
    }
    if(finalText&&!isError(finalText))void checkReplyCompletion(bot.id,t.startedAt);
    load({ since: t.startedAt, ms: Date.now() - t.startedAt });
  };
  attachRef.current = attach;

  /** Keep earlier output above an input sent during execution; only later output follows it. */
  const submitFollowup = async (delivery, msg, handles = [], batch = [], acceptDraft = () => {}, rejectDraft = _options => {}) => {
    lastSkillSelection.current = null;
    requestAnimationFrame(() => autoGrow(ta.current));
    lastUser.current = msg;
    stick.current = true;
    following.current?.flushReplies();
    const turn = following.current?.turn, optimisticId = uid();
    let inputId = optimisticId, acknowledged = false, received = false, rejected = false;
    const acceptInput = () => { if (!received) { received = true; acceptDraft(); } };
    const rejectInput = uncertain => { if (!received && !rejected) { rejected = true; rejectDraft({ uncertain }); } };
    if (delivery === "steer") setItems((l) => (l || []).map(it => it.live && it.turn === turn ? {
      ...it, interruptions: [...(it.interruptions || []), {
        id: optimisticId, optimisticId, pending: true, userText: msg, startedAt: Date.now(),
        interimCount: (it.interim || []).length, text: it.text || "", fileCount: (it.files || []).length,
        activityIds: (it.activity || []).map(step => step.id),
        localAttachments: batch,
      }],
    } : it));
    const updateMarker = (fn) => mounted.current && setItems(l => (l || []).map(it => it.interruptions ? {
      ...it, interruptions: it.interruptions.flatMap(m => m.id === inputId || m.optimisticId === optimisticId ? fn(m) : [m]),
    } : it));
    reloadAfter.current = true;
    try {
      await streamChat(bot.id, msg, {
        input: d => {
          if (d.id && delivery === "queue" && mounted.current) setQueue(rows => [...rows.filter(row => row.id !== d.id), { id: d.id, text: msg || batch[0]?.file?.name }]);
          if (d.id) { updateMarker(m => [{ ...m, id: d.id, userFiles: d.files, localAttachments: undefined }]); inputId = d.id; }
          acceptInput();
        },
        "user-stored": d => { acceptInput(); updateMarker(m => [{ ...m, messageId: d.messageId }]); },
        text: d => { acceptInput(); if (d.ack) { acknowledged = true; updateMarker(m => [{ ...m, messageId: d.messageId, pending: false }]); } },
        done: () => acceptInput(),
        error: d => { rejectInput(false); failed(d.message || t("common.error")); },
      }, new AbortController().signal, handles, {delivery});
    } catch (e) {
      const uncertain = isChatDeliveryUncertain(e);
      rejectInput(uncertain); if (mounted.current) failed(uncertain && !received ? t('custom.sync.deliveryUnknown') : e);
    } finally {
      rejectInput(true);
      // A turn may have finished just before receipt, making this an ordinary queued message.
      if (!acknowledged) updateMarker(m => m.pending ? [] : [m]);
    }
    if (mounted.current && !following.current && reloadAfter.current) {
      reloadAfter.current = false;
      load();
    }
  };

  const send = async (raw, opts = {}) => {
    if (voice.busy()) return;
    if (sending.current || modelWrite.current.pending || transferProgress(transferKey) || (raw === undefined && composer.blocked)) return;
    const sentDraft = raw === undefined ? composer.snapshot() : null;
    const msg = (raw ?? sentDraft.text).trim();
    const goalCommand = /^\/(?:goal|go)(?:\s+([\s\S]*))?$/i.exec(msg);
    if (goalCommand) { openGoal(goalCommand[1]?.trim() || ""); return; }
    if (msg === "/skills") { openSkills(); return; }
    const action=composerAction(msg);
    if(!opts.nativeConfirmed){
      if(["model","reasoning","permissions"].includes(action)){setText(clearCommandDraft);setSlashOff(true);setMenu({model:"model",reasoning:"effort",permissions:"perm"}[action]);return;}
      if(["plan","code","status","usage","mcp","compact","review","help"].includes(action)){openNative(action);return;}
    }

    const retrySelection = raw !== undefined && raw === lastUser.current ? lastSkillSelection.current : null;
    const chosen = raw === undefined ? sentDraft.skills : retrySelection?.skills || [];
    const skillSelection = chosen.length ? { skills: chosen.map(({name, path}) => ({name, path})), skillWorkspace: retrySelection?.skillWorkspace || skillCatalog?.signature } : {};
    const shownMsg = skillMessage(msg, chosen);
    const batch = raw === undefined ? [...sentDraft.attachments] : [];
    if (chosen.length && (generating || following.current)) return failed(t("custom.skillsWait"));
    if (chosen.length && msg.startsWith("/")) return failed(t("custom.skillsWithTask"));
    if (batch.length && msg.startsWith("/")) return failed(t("chat.attachments.command"));
    const append = (generating || following.current) && !msg.startsWith("/") && raw === undefined;
    if (!append && pendingReceipt.current) return;
    if ((!msg && !batch.length) || (!append && (generating || following.current))) return;
    // The visible input is a new draft as soon as Send is pressed. HTTP/SSE
    // acceptance only retires the backup; it must never re-clear newer typing.
    const transfer = batch.length ? beginTransfer(transferKey, batch) : null;
    if (batch.length && !transfer) return;
    const submission = sentDraft ? composer.submitting(sentDraft, { detach: true, texts: [msg, shownMsg], afterId: convId.current ? historySource.current.at(-1)?.id ?? 0 : undefined, liveIds: [following.current?.turn].filter(Boolean) }) : null;
    const resizeInput = () => { if (mounted.current) requestAnimationFrame(() => autoGrow(ta.current)); };
    // Detach each submitted draft immediately. Start the next POST once the server
    // acknowledges the previous one so fast keystrokes keep their order.
    const previousReceipt = pendingReceipt.current;
    let resolveReceipt;
    const receipt = new Promise(resolve => { resolveReceipt = resolve; });
    pendingReceipt.current = receipt;
    const settleReceipt = () => {
      if (pendingReceipt.current === receipt) pendingReceipt.current = null;
      resolveReceipt();
    };
    const acceptDraft = () => { settleReceipt(); if (submission) composer.accept(submission); transfer?.finish(!mounted.current); };
    const rejectDraft = options => { settleReceipt(); if (submission) composer.reject(submission, options); transfer?.finish(!mounted.current); resizeInput(); };
    if (submission) { setSkillCursor(0); resizeInput(); }
    if (previousReceipt) {
      await previousReceipt;
      if (!mounted.current) { rejectDraft({uncertain:false}); return; }
    }
    let handles = [];
    if (transfer) {
      sending.current = true;
      try { handles = await transfer.upload((file, signal, progress) => uploadChatFile(bot.id, file, signal, progress)); }
      catch (e) { rejectDraft(); if (e.name !== "AbortError") failed(`${bot.name}: ${e.message}`); return; }
      finally { sending.current = false; }
    }
    clearCompletion(bot.id);
    if (append && mounted.current) return submitFollowup(opts.delivery || "queue", msg, handles, batch, acceptDraft, rejectDraft);
    if (!msg.startsWith("/")) { lastUser.current = msg; lastSkillSelection.current = chosen.length ? skillSelection : null; }
    sentOnce.current = true;
    stick.current = true;
    const liveId = uid(),replyStartedAt=Date.now();
    if(!msg.startsWith("/"))markCompletionTurn(bot.id,replyStartedAt);
    const isReset = /^\/reset\b/i.test(msg);
    setItems((l) => [...(l || []), { kind: "msg", id: uid(), role: "user", text: shownMsg, localAttachments: batch, at: Date.now(), enter: true, turn: liveId }, { kind: "msg", id: liveId, role: "assistant", text: "", at: Date.now(), live: true, inputAcknowledged: false, startedAt: replyStartedAt, turn: liveId }]);
    const finalText = await follow(liveId, liveId, (h, signal) => streamChat(bot.id, msg, h, signal, handles, skillSelection), acceptDraft, rejectDraft, !!transfer);
    if (finalText === null) return;
    // 窗口不在前台时通知（设置 › 常规 › 回复完成时通知）
    if(finalText&&!isError(finalText)&&!msg.startsWith("/"))void checkReplyCompletion(bot.id,replyStartedAt);
    // 上手清单：普通消息有了回复就算打过招呼；/model 切换成功算换过模型；其余能从数据里看出来的（记忆、渠道）问一次后端
    if (finalText && !isError(finalText)) {
      if (!msg.startsWith("/")) markDone("hello");
      else if (/^\/model\s+\S/i.test(msg)) markDone("model");
      const gs = guide.get();
      if (isActive(gs) && guideStep(gs)) refreshGuide();
    }
    if (isError(finalText)) setCue({ kind: "error", at: Date.now() });
    if (reloadAfter.current) {
      reloadAfter.current = false;
      return load();
    }
    setItems((l) => {
      const out = [];
      for (const item of l || []) {
        if (item.turn !== liveId) {
          out.push(item);
          continue;
        }
        const { turn, ...it } = item; // 结束了：不再属于进行中的消息
        if (it.id !== liveId) out.push(it);
        else if (isError(finalText))
          out.push({ kind: "error", id: liveId, text: errText(finalText), retry: msg.startsWith("/") ? undefined : msg, at: it.at, activity: it.activity, interim: it.interim, interruptions: it.interruptions, files: it.files, workedMs: Date.now() - it.startedAt, enter: true });
        else if (finalText || it.activity?.length || it.interim?.length || it.files?.length) out.push({ ...it, text: finalText, live: false, workedMs: Date.now() - it.startedAt });
      }
      return isReset && !isError(finalText) ? out.filter((x) => x.id === liveId) : out;
    });
    if (/^\/model\s+\S/i.test(msg)) load();
  };

  /**
   * 停止：交给服务端（/conversations/:id/stop），纯对话、排队中、等代理启动、代理回合、接上的消息都是这一条路；
   * 事件流照常收到"已中止"再结束。代理要重启进程，可能要几秒，这期间显示"正在停止…"。
   */
  const stop = async () => {
    if (stopping || !following.current) return;
    setStopping(true);
    try {
      const r = await api(`/conversations/${encodeURIComponent(convId.current || `${bot.id}:web:console`)}/stop`, { method: "POST", body: {} });
      // 服务端已经没有在处理的了（刚好结束）：事件流马上会收尾；万一没有，几秒后在本页收尾
      if (!r.stopped) {
        const f = following.current;
        setTimeout(() => {
          if (f && following.current === f) {
            f.local = true;
            f.flushReplies();
            f.ac.abort();
          }
        }, 3000);
      }
    } catch (e) {
      if (mounted.current) setStopping(false);
      failed(t("chat.error.stopFailed", { error: e.message }));
    }
  };
  const loadActivity = (mid,after,before) => () => {
    if(!activityAbort.current||activityAbort.current.signal.aborted)activityAbort.current=new AbortController();
    let read=activityReads.current.get(mid);
    if(!read){read=api(`/conversations/${encodeURIComponent(convId.current)}/messages/${mid}/activity`,{signal:activityAbort.current.signal}).then(d=>d.steps);activityReads.current.set(mid,read);read.catch(()=>activityReads.current.delete(mid));}
    return read.then(steps=>activityInRange(steps,after,before));
  };

  const loadLiveActivity = turn => async ids => {
    if(!activityAbort.current||activityAbort.current.signal.aborted)activityAbort.current=new AbortController();
    const steps=[];
    for(let start=0;start<ids.length;start+=40){
      const d=await api(`/bots/${encodeURIComponent(bot.id)}/chat/activity?turn=${encodeURIComponent(turn)}&ids=${encodeURIComponent(ids.slice(start,start+40).join(','))}`,{signal:activityAbort.current.signal});
      steps.push(...d.steps);
    }
    return steps;
  };

  // Skills are fetched on demand, filtered locally, and scoped to the actual execution workspace.
  const loadComposerSkills = async () => {
    skillAbort.current?.abort();
    const ac = new AbortController(); skillAbort.current = ac;
    const request = ++skillRequest.current;
    setSkillBusy(true); setSkillError("");
    try {
      const catalog = await api(`/bots/${bot.id}/skills`, { signal: ac.signal });
      if (request === skillRequest.current) setSkillCatalog(catalog);
    } catch(e) { if (request === skillRequest.current && e.name !== "AbortError") setSkillError(e.message); }
    finally { if (request === skillRequest.current) setSkillBusy(false); }
  };
  const onWorkspace = (w) => {
    setPerm(w.permission);
    const key = `${w.id}:${w.revision}`;
    if (workspaceKey.current === key) return;
    const changedWorkspace = !!workspaceKey.current;
    workspaceKey.current = key; setWorkspaceRevision(key);setNativeKind(null);setGoalOpen(false);setNativeData(null);
    skillAbort.current?.abort(); skillRequest.current++;
    setSkillCatalog(null); setSkillBusy(false); setSkillError(""); if (changedWorkspace) setSelectedSkills([]); lastSkillSelection.current = null;
  };
  const activeSkillToken = skillToken(text, skillCursor);
  const skillOpen = !!activeSkillToken && !skillOff && !menu;
  const skillHits = skillChoices(skillCatalog, activeSkillToken?.query, selectedSkills);
  useEffect(() => {
    if ((skillOpen || selectedSkills.length) && !skillCatalog && !skillBusy && !skillError) void loadComposerSkills();
  }, [skillOpen, selectedSkills.length, skillCatalog, skillBusy, skillError]);
  const openSkills = () => {
    const next = /^\/skills\s*$/.test(text) ? "$" : text + (text && !/\s$/.test(text) ? " $" : "$");
    setMenu(null); setText(next); setSkillCursor(next.length); setSkillOff(false); setSkillSel(0);
    requestAnimationFrame(() => { ta.current?.focus(); ta.current?.setSelectionRange(next.length,next.length); autoGrow(ta.current); });
  };
  const chooseSkill = (skill) => {
    if (selectedSkills.length >= MAX_COMPOSER_SKILLS) return failed(t("custom.skillsLimit"));
    const token = skillToken(text, skillCursor);
    if (!token || !skillCatalog?.signature) return;
    setSelectedSkills(items => items.some(s => s.path === skill.path) ? items : [...items, { name: skill.name, path: skill.path }]);
    setText(removeSkillToken(text, token)); setSkillCursor(token.start); setSkillOff(true); setSkillSel(0);
    requestAnimationFrame(() => { ta.current?.focus(); ta.current?.setSelectionRange(token.start,token.start); autoGrow(ta.current); });
  };

  // —— 斜杠命令菜单 ——
  const slashQuery = /^\/\S*$/.test(text) && !slashOff ? text.toLowerCase() : null;
  const slashHits = slashQuery !== null ? commands().filter(([c]) => c.startsWith(slashQuery)) : [];
  const slashOpen = slashHits.length > 0;
  useEffect(()=>{if(slashOpen)document.getElementById(`composer-command-${slashSel}`)?.scrollIntoView({block:"nearest"});},[slashOpen,slashSel]);
  const completeSlash = (cmd) => {
    if (cmd === "/goal") { openGoal(); return; }
    if (cmd === "/skills") { openSkills(); return; }
    if(["model","reasoning","permissions","plan","code","status","usage","mcp","compact","review","help"].includes(composerAction(cmd))){void send(cmd);return;}
    setText(cmd);setSlashOff(true);ta.current?.focus();
  };

  const onKey = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (skillOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setSkillSel(i => skillHits.length ? (i + (e.key === "ArrowDown" ? 1 : -1) + skillHits.length) % skillHits.length : 0); return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault(); if (!skillBusy && skillHits.length) chooseSkill(skillHits[Math.min(skillSel, skillHits.length - 1)]); return;
      }
      if (e.key === "Escape") { e.preventDefault(); setSkillOff(true); return; }
    }
    if (slashOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        return setSlashSel((s) => (s + 1) % slashHits.length);
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        return setSlashSel((s) => (s - 1 + slashHits.length) % slashHits.length);
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        return completeSlash(slashHits[Math.min(slashSel, slashHits.length - 1)][0]);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        return setSlashOff(true);
      }
    }
    // 发送键（设置 › 常规 › 发送消息）：Enter 发送、Shift+Enter 换行；或 ⌘/Ctrl+Enter 发送、Enter 换行
    if (e.key === "Enter" && !e.shiftKey && (generating || sendKey !== "mod" || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (generating && (e.ctrlKey || e.metaKey)) {
        if (text.trim() || attachments.length) send(undefined, {delivery: "steer"});
        else if (queue.length) promote(queue[0].id);
      } else send();
    } else if (e.key === "Escape" && generating) {
      e.preventDefault();
      stop();
    }
  };

  // —— 文件权限 ——
  const pickPerm = async (p) => {
    if (!(await confirmPermission(p))) return;
    const prev = perm;
    setPerm(p);
    try {
      const d = await api(`/bots/${encodeURIComponent(bot.id)}/settings`, { method: "PUT", body: { permission: p } });
      setPerm(d.settings.permission);
      saved();
    } catch (e) {
      setPerm(prev);
      failed(e);
    }
  };

  // —— 模型 ——
  const effective = convModel || bot.defaultModel || defaultModel || (models && models[0]) || "";
  // 模型资料（滑块要用）先取好，打开选择器时不用等
  useEffect(() => {
    if (models && models.length) prefetchModelInfo();
  }, [!!(models && models.length)]);
  const saveModel = async (body, makeDefault = false) => {
    if (modelWrite.current.pending) return;
    modelWrite.current = { pending: true };
    setSavingModel(true);
    const endpoint = `/bots/${encodeURIComponent(bot.id)}`;
    try {
      if (makeDefault) {
        const r = await api(endpoint, { method: "PUT", body: { defaultModel: effective } });
        onBotUpdated(r.bot);
      }
      const r = await api(endpoint + "/chat/model", { method: "PUT", body });
      if (mounted.current) {
        setConvModel(r.model || "");
        setFastModels(r.fastModels || []);
        setPersistentModels(r.persistentModels || []);
        saved();
        if (body.model !== undefined) markDone("model");
      }
    } catch (e) {
      failed(e);
      if (e.status === 409) void Promise.resolve(historyRead.current).then(() => { if (mounted.current) void load(); });
    } finally {
      modelWrite.current = { pending: false };
      if (mounted.current) setSavingModel(false);
    }
  };
  const plusItems = [
    { label: t("chat.attachments.add"), icon: "file", onSelect: () => fileInput.current?.click() },
    { label: t("custom.skillsCommand"), icon: "code", note: "$", onSelect: openSkills },
    { label: t("custom.goal.title"), icon: "spark", note: "/goal", onSelect: () => openGoal() },
    { sep: true },
    { label: t("chat.menu.newConv"), note: "/new", onSelect: () => send("/new") },
    {
      label: t("chat.menu.reset"),
      note: "/reset",
      onSelect: async () => {
        if (await confirmSheet({ title: t("chat.reset.title"), body: t("chat.reset.body", { name: bot.name }), confirmLabel: t("chat.reset.confirm"), danger: true })) send("/reset");
      },
    },
    { label: t("chat.menu.status"), note: "/status", onSelect: () => send("/status") },
    { label: t("chat.menu.allCommands"), note: "/help", onSelect: () => send("/help") },
  ];

  // —— 渲染 ——
  // Short history pages may omit a task's original message. Its chip stays
  // with the originating exchange when history is loaded.
  const chipsAfter = useMemo(() => {
    const map = new Map();
    const list = items || [];
    for (const t of [...tasks].sort((a, b) => a.createdAt - b.createdAt)) {
      if (t.originMessageId == null) continue;
      const i = list.findIndex((x) => x.mid === t.originMessageId);
      if (i < 0) continue;
      const next = list[i + 1];
      const at = next && !(next.kind === "msg" && next.role === "user") && (!next.live || t.stage?.group !== "ended")
        ? next : list[i];
      map.set(at.id, [...(map.get(at.id) || []), t]);
    }
    return map;
  }, [items, tasks]);

  const chips = (it) => (chipsAfter.get(it.id) || []).map((t) => html`<${TaskChip} key=${t.id} task=${t} onChanged=${loadTasks} />`);
  // 图片读完了高度才定下来：本来就跟着底部时，再贴一次底
  const onMedia = () => {
    if (stick.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  };
  const files = (it) => html`<${DeliveredFiles} files=${it.files} conv=${convId.current || `${bot.id}:web:console`} canOpen=${canOpen} onLoad=${onMedia} />`;
  const activeItem = generating && ((items || []).findLast(it => it.live && it.role === 'assistant' && it.turn === following.current?.turn)
    || (items || []).findLast(it => it.live && it.role === 'assistant'));
  const latestUser = items?.findLast(item => item.kind === "msg" && item.role === "user");
  const activeEdit = editing && editing.mid === latestUser?.mid ? editing : null;
  const voice = useVoiceInput({
    composer, scope: `${bot.id}:${workspaceRevision}:${convId.current}`,
    disabled: !!(uploading || composer.blocked || savingModel || activeEdit || goalOpen || nativeKind),
    onStart: () => { setMenu(null); setSkillOff(true); setSlashOff(true); },
    onSend: delivery => send(undefined, { delivery }),
    canSteer: generating && !stopping,
    input: ta,
  });
  const editIdle = !generating && !serverBusy && !uploading && !pending && !savingEdit && !savingModel;
  const changedText = activeEdit?.text.trim();
  const editCanSend = activeEdit && editIdle && !changedText.startsWith("/") &&
    (changedText || latestUser.files?.some(file => !activeEdit.removedFiles.includes(file.path))) &&
    (changedText !== latestUser.text || activeEdit.removedFiles.length > 0) && activeEdit.editedAt === (latestUser.editedAt ?? 0);
  useLayoutEffect(() => {
    if (activeEdit) { editInput.current?.focus(); editInput.current?.setSelectionRange(activeEdit.text.length, activeEdit.text.length); }
  }, [activeEdit?.mid]);
  const saveEdit = async (event) => {
    event.preventDefault();
    if (!editCanSend || sending.current || following.current || modelWrite.current.pending) return;
    sending.current = true;
    setSavingEdit(true);
    const conversation = convId.current || `${bot.id}:web:console`;
    try {
      await api(`/conversations/${encodeURIComponent(conversation)}/messages/${activeEdit.mid}`, {
        method: "PATCH", body: { text: changedText, editedAt: activeEdit.editedAt, removedFiles: activeEdit.removedFiles },
      });
      if (mounted.current) {
        setEditing(null);
        clearCompletion(bot.id);
        stick.current = true;
        historyEpoch.current++; historyRead.current = null; historyAbort.current?.abort();
        // A superseded reply may sit in the cached older slice; fetch the new history.
        historySource.current = [];
        await load();
      }
    } catch (error) {
      if (mounted.current) {
        failed(error);
        if (error.status === 409 || isChatDeliveryUncertain(error)) await load();
      }
    } finally {
      sending.current = false;
      if (mounted.current) setSavingEdit(false);
    }
  };
  const rows = useMemo(() => {
    const out = [];
    let prev = null;
    const chronological = collapseRepeatedErrors(chronologicalItems(items || []),new Set(chipsAfter.keys()));
    const lastAi = chronological.findLast((x) => x.kind === "msg" && x.role === "assistant" && !x.live)?.id;
    for (const it of chronological) {
      if (it.at && (!prev?.at || new Date(it.at).toDateString() !== new Date(prev.at).toDateString() || it.at - prev.at > 15 * 60_000)) {
        out.push(html`<div class="time-sep" key=${"t" + it.id}>${fmtSep(it.at)}</div>`);
        prev = null;
      }
      const role = it.kind === "msg" ? it.role : "assistant";
      const cont = prev && (prev.kind === "msg" ? prev.role : "assistant") === role;
      const cls = `msg-row ${role}${role === "assistant" ? " with-avatar" : ""}${cont ? " cont" : ""}${it.enter ? " enter" : ""}${it.live ? " live" : ""}`;
      if (it.kind === "msg") {
        // 实时内容按首次出现的位置排列。已保存的历史记录仍可折叠查看执行详情。
        const lastUser = it.role === "user" && !!it.mid && it.mid === latestUser?.mid;
        const hasEditor = lastUser && !!activeEdit;
        const presentation=replyPresentation(it);
        out.push(html`<div class=${`${cls}${it.id === lastAi || lastUser ? " last" : ""}`} key=${it.id} data-completion-message=${it.role === "assistant" && !it.live ? it.mid : undefined}>
          ${it.role !== "user" && html`<${MessageAvatar} bot=${bot} live=${it.live} waiting=${pending > 0} stopping=${stopping} text=${it.text} />`}
          ${it.role === "user"
            ? html`${hasEditor ? html`<form class="group-message-editor" onSubmit=${saveEdit}>
                <textarea ref=${editInput} rows="3" aria-label=${t("group.editMessage")} value=${activeEdit.text} disabled=${savingEdit}
                  onInput=${e => setEditing({ ...activeEdit, text: e.currentTarget.value })}
                  onKeyDown=${e => {
                    if (e.isComposing || e.keyCode === 229) return;
                    if (e.key === "Escape" && !savingEdit) { e.preventDefault(); setEditing(null); }
                    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) saveEdit(e);
                  }} />
                <${EditMessageFiles} files=${it.files} conv=${convId.current || `${bot.id}:web:console`} edit=${activeEdit} setEdit=${setEditing} disabled=${savingEdit} />
                <div class="group-message-editor-actions">
                  <button type="button" class="btn" disabled=${savingEdit} onClick=${() => setEditing(null)}>${t("common.cancel")}</button>
                  <button type="submit" class="btn primary" disabled=${!editCanSend}>${t("group.editAndResend")}</button>
                </div>
              </form>` : it.text && html`<div class="msg" data-chat-bubble="simple"><${Linkified} text=${it.text} /></div>`}${!hasEditor && files(it)}
              ${it.localAttachments?.length > 0 && html`<div class="msg-local-files">${it.localAttachments.map(f => html`<span>${f.file.name}</span>`)}</div>`}
              ${!hasEditor && html`<${MsgActions} text=${it.text} at=${it.at} editedLabel=${it.editedAt ? t("group.messageEdited") : undefined}>
                ${lastUser && editIdle && !it.text.startsWith("/") && html`<${IconButton} icon="compose" label=${t("group.editMessage")}
                  onClick=${() => setEditing({ mid: it.mid, text: it.text, editedAt: it.editedAt ?? 0, removedFiles: [] })} />`}
              <//>`}`
            : html`${!it.live && it.workedMs && html`<${WorkLine} workedMs=${it.workedMs} steps=${it.activity} summaryOnly />`}
              ${it.live || it.continues
                ? html`<${LiveReplyTimeline} item=${it} detail=${loadLiveActivity(it.serverTurn||it.turn)} />`
                : html`<${ReplyProcess} notes=${presentation.notes} steps=${it.activity} count=${it.steps} available=${it.activityAvailable} load=${it.mid ? loadActivity(it.mid,it.activityAfter,it.activityBefore) : undefined} />
                    ${presentation.answer && html`<div class="msg reply-answer" data-chat-bubble="simple"><${Markdown} text=${presentation.answer} /></div>`}`}
              ${files(it)}
              ${chips(it)}
              ${!it.live && html`<${MsgActions} text=${presentation.answer} at=${it.at} />`}`}
        </div>`);
      } else if (it.kind === "prompt") {
        out.push(html`<div class=${cls} key=${it.id}><${MessageAvatar} bot=${bot} /><${PromptCard} requestId=${it.requestId} fallback=${it.prompt} /></div>`);
      } else if (it.kind === "media-demo") {
        out.push(html`<div class=${cls} key=${it.id}><${MessageAvatar} bot=${bot} /><${MediaDemo} onLoad=${onMedia} /></div>`);
      } else if (it.kind === "error-history") {
        out.push(html`<div class=${cls} key=${it.id}><${MessageAvatar} bot=${bot} />
          <${RepeatedErrors} items=${it.items} render=${item=>html`
            <${ReplyProcess} notes=${[]} steps=${item.activity} count=${item.steps} load=${item.mid?loadActivity(item.mid):undefined} />
            <${ErrorNotice} text=${item.text} source=${officialSource(effective)} onFixKey=${()=>onOpenSettings("modelflare",officialSource(effective)?"official-add":"account")} />
            <span class="hint">${fmtSep(item.at)}</span>`} />
        </div>`);
      } else if (it.kind === "error") {
        out.push(html`<div class=${cls} key=${it.id}>
          <${MessageAvatar} bot=${bot} />
          <${ReplyProcess} notes=${replyPresentation(it).notes} steps=${it.activity} count=${it.steps} available=${it.activityAvailable} detail=${it.live?loadLiveActivity(it.serverTurn||it.turn):undefined} load=${it.mid ? loadActivity(it.mid,it.activityAfter,it.activityBefore) : undefined} />
          ${files(it)}
          <${ErrorNotice} text=${it.text} onRetry=${it.retry ? () => send(it.retry) : undefined} source=${officialSource(effective)} onFixKey=${() => onOpenSettings("modelflare", officialSource(effective) ? "official-add" : "account")} />
        </div>`);
      }
      // 回复下面直接挂在同一行里（在复制按钮之前）；挂在卡片、文件、出错提示后面时自成一行
      if (!(it.kind === "msg" && it.role === "assistant") && chipsAfter.has(it.id)) out.push(html`<div class="msg-row assistant cont" key=${"task-" + it.id}>${chips(it)}</div>`);
      prev = it;
    }
    return out;
  }, [items, generating, stopping, pending, chipsAfter, lang, canOpen, bot, activeEdit, editIdle, editCanSend, savingEdit]);
  const empty = items && items.length === 0;
  const showGuide = isActive(g) && !g.seen.includes("intro") && !g.trim && !!guideStep(g);
  // 头像跟着对话走：等你批准 > 还没出字（思考）/ 出字了（回复）> 你在输入（在听）
  const replying = generating && (items || []).some((x) => x.live && x.text);
  const face = pending > 0 ? "waiting" : generating ? (replying ? "replying" : "thinking") : text.trim() ? "listening" : "idle";
  const toBottomBtn = usePresence(!atBottom);
  // 点发送 / 停止不抢输入框的焦点：光标留在原处，接着就能打下一句（键盘 Tab 过去照样能按）
  const keepFocus = (e) => e.preventDefault();
  const permMap = perms();
  const currentPerm = perm === "readonly" ? legacyReadonly() : permMap[perm];
  const completionResult = useCompletionResult({ messageId: resultMessageId, kind: "chat", routeId: bot.id, rows, loaded: !!items, scroller, stick, canOpen });

  return html`<section class=${`chat${scrolled ? " scrolled" : ""}`} data-screen="chat"
    data-defer-update=${!!(generating || sending.current || savingModel || activeEdit || savingEdit || uploading || !atBottom || goalOpen || nativeKind) || undefined}
    aria-label=${t("chat.aria", { name: bot.name })}>
    <header class="chat-head">
      <button type="button" class="head-bot bot-hover" data-guide="info" aria-pressed=${infoOpen} title=${t("chat.infoPanel")} onClick=${onToggleInfo}>
        <${BotAvatar} bot=${bot} size=${24} state=${face} cue=${cue} />
        <span class="head-identity"><span class="name">${bot.name}</span><span class=${`head-status${generating||tasksWorking?' busy':''}`}>${pending>0?t('custom.workbench.needsInput'):generating?t('custom.workbench.replying'):tasksWorking?t('custom.workbench.background'):t('custom.workbench.ready')}</span></span>
      </button>
      <div class="chat-head-controls">
      <${PushSwitch}/>
      <${IconButton} icon="compose" iconSize="md" label=${t("chat.newConvCmd")} disabled=${generating} onClick=${() => send("/new")} />
      <${IconButton} icon="panel" iconSize="md" label=${t("info.aria")} on=${infoOpen} aria-pressed=${infoOpen} onClick=${onToggleInfo} />
      <${RuntimeUpdate}/>
      <${HostMemory} sample=${hostMemory} />
    </div></header>
    <div class="chat-thread">
    <div class="chat-scroll" ref=${scroller} onScroll=${onScroll}>
      <div class=${`chat-col${items ? " ready" : ""}`} role="log" aria-live="polite" aria-busy=${generating}>
        ${loadErr && html`<${Notice} tone="red" action=${html`<button type="button" class="btn" onClick=${() => load()}>${t("common.retry")}</button>`}>${t("chat.error.loadHistory", { error: loadErr })}<//>`}
        ${items === null && html`<${ChatLoading} />`}
        ${hasEarlier&&html`<button type="button" class="chat-load-earlier" disabled=${loadingEarlier} onClick=${loadEarlier}>${t(loadingEarlier?'common.loading':'custom.history.earlier')}</button>`}
        ${empty && html`<div class=${`chat-empty${showGuide ? " with-guide" : ""}`}>
          <${BotAvatar} bot=${bot} size=${88} state=${face} cue=${cue} lively pokeable greet />
          ${showGuide
            ? html`<h2>${t("chat.empty.guideTitle", { name: bot.name })}</h2>
              <p>${t("chat.empty.guideBody")}</p>
              <${GuideChecklist} bot=${bot} onSend=${(x) => send(x)} />`
            : html`<h2>${t("chat.empty.title", { name: bot.name })}</h2>
              <p>${t("chat.empty.body")}</p>
              <div class="chips">
                <button type="button" class="chip" onClick=${() => send(t("chat.empty.sample"))}>${t("chat.empty.sample")}</button>
                <button type="button" class="chip" onClick=${() => send("/help")}>${t("chat.empty.helpChip")}</button>
              </div>`}
          <${PwshHint} />
        </div>`}
        ${rows}
        ${completionResult}
        ${!generating && html`<${ConversationWork} tasks=${tasks} onChanged=${loadTasks} onProgress=${taskProgress}/>`}
      </div>
    </div>
    ${toBottomBtn.mounted && html`<button type="button" class=${`to-bottom${toBottomBtn.leaving ? " leaving" : ""}`} aria-label=${t("chat.toBottom")} onClick=${toBottom}><${Icon} name="down" size="md" />${unseen && html`<span class="new"></span>`}</button>`}
    </div>
    <div class="composer-dock">
      ${activeItem && html`<${LiveTurnLine} item=${activeItem} showProgress=${!atBottom} stopping=${stopping} reconnecting=${connection} awaitingUser=${pending > 0} />`}
      ${connection && !activeItem && html`<div class="chat-connection" role="status"><${Icon} name="refresh" size="sm" /><span>${connectionLabel(connection)}</span></div>`}
      ${!generating&&!tasksWorking&&latestCompletion&&html`<div class=${`completion-line ${latestCompletion.kind}`} role="status"><${Icon} name=${latestCompletion.kind==='attention'?'alert':'check'} size="sm" /><span>${completionLabel(latestCompletion)}</span></div>`}
      ${queue.length > 0 && html`<div class="followup-queue" aria-label=${t("chat.followup.queue")}>${queue.map(row => html`<div key=${row.id}><small>${t("chat.followup.queue")}</small><span>${row.text}</span><button type="button" title=${MOD_ENTER} onClick=${() => promote(row.id)}>${t("chat.followup.steer")}</button></div>`)}</div>`}
      <div class="composer-context">
        <${WorkspaceBar} botId=${bot.id} busy=${generating||serverBusy||!!uploading} onActive=${onWorkspace} />
        <${GoalControl} scopeKey=${workspaceRevision} botId=${bot.id} open=${goalOpen} draft=${goalDraft} onOpen=${() => openGoal()} onClose=${() => setGoalOpen(false)} />
        ${nativeData?.mode==="plan"&&html`<button type="button" class="workspace-chip native-mode-chip" onClick=${()=>openNative("code")}>${t("custom.native.planMode")} · ${t("custom.native.switchMode")}</button>`}
      </div>
      <${NativeControls} botId=${bot.id} scopeKey=${workspaceRevision} busy=${generating||serverBusy} kind=${nativeKind} onClose=${()=>setNativeKind(null)} onStatus=${setNativeData} onSend=${command=>send(command,{nativeConfirmed:true})}/>
      <div class=${`composer${dragging ? " drag-over" : ""}`} data-guide="composer"
        onDragOver=${e => { if (Array.from(e.dataTransfer?.types || []).includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setDragging(true); } }}
        onDragLeave=${e => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); }}
        onDrop=${e => { const fs = clipboardFiles(e.dataTransfer); if (fs.length) { e.preventDefault(); addAttachments(fs); } setDragging(false); }}>
        <input type="file" ref=${fileInput} multiple hidden aria-label=${t("chat.attachments.add")} onChange=${e => { addAttachments(e.target.files); e.target.value = ""; }} />
        ${attachments.length > 0 && html`<div class="composer-attachments" aria-label=${t("chat.attachments.preview")}>
          ${attachments.map(item => html`<${DraftAttachmentCard} key=${item.id} item=${item} onRemove=${removeAttachment} />`)}
        </div>`}
        ${selectedSkills.length > 0 && html`<div class="composer-skills" aria-label=${t("custom.skillsSelected")}>
          ${selectedSkills.map(skill => html`<span class="composer-skill" key=${skill.path} title=${skill.path}><${Icon} name="code" size=${13} /><span>$${skill.name}</span><button type="button" disabled=${!!uploading} aria-label=${t("custom.skillsRemove", {name:skill.name})} onClick=${() => setSelectedSkills(items => items.filter(s => s.path !== skill.path))}>×</button></span>`)}
        </div>`}
        <span class="sr-only" id="chat-composer-help">${t("custom.composerCommandsHint")}</span>
        ${dragging && html`<div class="attachment-hint">${t("chat.attachments.drop")}</div>`}
        ${composer.value.restoring && html`<div class="attachment-hint" role="status"><${Spinner} /> ${t("custom.drafts.restoring")}</div>`}
        ${composer.value.error && html`<div class="attachment-hint" role="status">${t(composer.value.error === "files" ? "custom.drafts.filesMissing" : "custom.drafts.storageUnavailable")}</div>`}
        ${composer.value.recoveries.map(r => html`<div class="composer-recovery" key=${r.id} role="status">
          <div><span>${t(r.uncertain ? "custom.drafts.deliveryUncertain" : "custom.drafts.sendFailed")}</span><small>${r.text || t("custom.drafts.attachments", { count: r.attachments })}</small></div>
          <button type="button" disabled=${!!uploading} onClick=${async () => { if (!await composer.restore(r.id)) failed(t("chat.attachments.count")); requestAnimationFrame(() => autoGrow(ta.current)); }}>${t("custom.drafts.restore")}</button>
        </div>`)}
        ${uploading && html`<${UploadProgress} upload=${uploading} />`}
        ${voice.status}
        <div class="composer-entry"><button type="button" class="plus" ref=${plusRef} aria-label=${t("chat.menu.more")} aria-haspopup="menu" aria-expanded=${menu === "plus"} onClick=${() => setMenu(menu === "plus" ? null : "plus")}><${Icon} name="plus" size="md" /></button>
        <textarea ref=${ta} rows="1" placeholder=${t("custom.desk.chatInput")} aria-label=${t("chat.composer.label")} aria-describedby="chat-composer-help" value=${text}
          onCompositionStart=${voice.onCompositionStart} onCompositionEnd=${voice.onCompositionEnd}
          onInput=${(e) => { setText(e.target.value); composer.rememberSelection(e.target); setSkillCursor(e.target.selectionStart); setSkillOff(false); setSkillSel(0); setSlashOff(false); setSlashSel(0); autoGrow(e.target); }}
          onSelect=${e => composer.rememberSelection(e.target)} onClick=${e => setSkillCursor(e.target.selectionStart)} onKeyUp=${e => { if (!e.isComposing) setSkillCursor(e.target.selectionStart); }}
          aria-expanded=${skillOpen || slashOpen} aria-controls=${skillOpen ? "composer-skill-list" : slashOpen ? "composer-command-list" : undefined}
          onPaste=${e => { const fs = clipboardFiles(e.clipboardData); if (fs.length) { e.preventDefault(); addAttachments(fs); } }}
          onKeyDown=${voice.active && !skillOpen && !slashOpen ? voice.onKeyDown : onKey} />
        <div class="composer-bar">
        ${currentPerm && html`<button type="button" class=${`model-chip perm ${perm}`} ref=${permRef} title=${t("chat.perm.title", { note: currentPerm.note })} aria-haspopup="menu" aria-expanded=${menu === "perm"}
          onClick=${() => setMenu(menu === "perm" ? null : "perm")}>
          <${Icon} name=${currentPerm.icon} size="sm" class="lead" /><span class="v">${currentPerm.label}</span><${Icon} name="chevDown" />
        </button>`}
        <${IconButton} icon="file" label=${t("chat.attachments.add")} disabled=${composer.blocked} onClick=${() => fileInput.current?.click()} />
        <span class="grow"></span>
        ${voice.button}
        <${ComposerModel} model=${effective} fast=${fastModels.includes(effective)} persistent=${persistentModels.includes(effective)} anchorRef=${modelRef} open=${menu === "model"}
        title=${effective ? t("chat.composer.currentModel", { model: effective }) : t("chat.composer.pickModel")}
        onToggle=${() => setMenu(menu === "model" ? null : "model")} />
        ${!voice.active && generating && !stopping && (attachments.length || text.trim()) && !text.trim().startsWith("/") ? html`<button type="button" class="collaboration-toggle" title=${MOD_ENTER} disabled=${!!uploading || composer.blocked || savingModel} onClick=${() => send(undefined, {delivery:"steer"})}>${t("chat.followup.steer")}</button>` : null}
        ${!voice.active && generating && (attachments.length || text.trim()) && !text.trim().startsWith("/") && !stopping
          ? html`<button type="button" class="send" disabled=${!!uploading || composer.blocked || savingModel} aria-label=${t("chat.followup.queue")} title=${t("chat.followup.queue")} onMouseDown=${keepFocus} onClick=${() => send()}>${uploading ? html`<${Spinner} />` : html`<${Icon} name="up" size="md" strong />`}</button>`
          : null}
        ${voice.active ? voice.sendButton : generating
          ? html`<button type="button" class="send stop" aria-label=${stopping ? t("chat.composer.stopping") : t("chat.composer.stop")} title=${stopping ? t("chat.composer.stopping") : t("chat.composer.stopTitle")}
              disabled=${stopping} aria-busy=${stopping} onMouseDown=${keepFocus} onClick=${stop}>${stopping ? html`<${Spinner} />` : html`<${Icon} name="stop" size="md" />`}</button>`
          : html`<button type="button" class=${`send${sentOnce.current ? " back" : ""}`} aria-label=${t("chat.composer.send")} title=${t("chat.composer.sendTitle", { key: sendKey === "mod" ? MOD_ENTER : "Enter" })} disabled=${!!uploading || composer.blocked || savingModel || (!text.trim() && !attachments.length)} onMouseDown=${keepFocus} onClick=${() => send()}>${uploading ? html`<${Spinner} />` : html`<${Icon} name="up" size="md" strong />`}</button>`}
        </div></div>
      </div>
    </div>
    ${slashOpen && ta.current && html`<${Popover} anchor=${ta.current} prefer="up" width=${440} keepFocus label=${t("chat.commandsLabel")} onClose=${() => setSlashOff(true)}>
      <ul id="composer-command-list" class="composer-command-list" role="listbox" aria-label=${t("chat.commandsLabel")}>
        ${slashHits.map(([c, d], i) => html`<li id=${`composer-command-${i}`} role="option" aria-selected=${i === slashSel} class=${`explained${i === Math.min(slashSel, slashHits.length - 1) ? " sel" : ""}`}
          onPointerDown=${(e) => e.preventDefault()} onPointerMove=${() => setSlashSel(i)} onClick=${() => completeSlash(c)}>
          <span class="v">${c}</span><span class="n">${d}</span>
        </li>`)}
      </ul>
    <//>`}
    ${skillOpen && ta.current && html`<${Popover} anchor=${ta.current} prefer="up" width=${380} keepFocus label=${t("custom.skillsCommand")} onClose=${() => setSkillOff(true)}>
      <div class="skill-picker-head"><div><strong>${t("custom.skillsCommand")}</strong><small>${skillCatalog?.workspace ? `${skillCatalog.workspace.deviceName} · ${skillCatalog.workspace.name}` : t("custom.skillsDeviceHint")}</small></div><button type="button" class="btn" disabled=${skillBusy} onClick=${loadComposerSkills}>${t("custom.skillsReload")}</button></div>
      ${skillBusy && html`<div class="skill-picker-note" role="status"><${Spinner} /> ${t("custom.skillsLoading")}</div>`}
      ${skillError && html`<div class="skill-picker-note" role="alert">${skillError}</div>`}
      ${!skillBusy && !skillError && skillCatalog && !skillHits.length && html`<div class="skill-picker-note">${t(activeSkillToken.query ? "custom.skillsNoMatch" : "custom.skillsEmpty")}</div>`}
      <ul id="composer-skill-list" class="skill-picker-list" role="listbox" aria-label=${t("custom.skillsCommand")}>
        ${!skillBusy && !skillError && skillHits.map((skill,i) => html`<li role="option" aria-selected=${i === Math.min(skillSel,skillHits.length - 1)} key=${skill.path} class=${i === Math.min(skillSel,skillHits.length - 1) ? "sel" : ""} onPointerDown=${e=>e.preventDefault()} onPointerMove=${()=>setSkillSel(i)} onClick=${()=>chooseSkill(skill)}>
          <span class="skill-choice-name">$${skill.name}</span><span class="skill-choice-desc">${skill.interface?.shortDescription || skill.shortDescription || skill.description}</span>
        </li>`)}
      </ul>
      <div class="skill-picker-foot">${t("custom.skillsKeyboard")}</div>
    <//>`}
    ${menu === "plus" && html`<${Menu} anchor=${plusRef.current} prefer="up" width=${240} label=${t("chat.menu.more")} onClose=${() => setMenu(null)} items=${plusItems} />`}
    ${menu === "perm" && html`<${Menu} anchor=${permRef.current} prefer="up" width=${280} label=${t("chat.perm.menu")} onClose=${() => setMenu(null)}
      items=${[
        { group: t("chat.perm.menu") },
        ...Object.entries(permMap).map(([k, p]) => ({ label: p.label, note: p.note, icon: p.icon, danger: p.danger, cur: k === perm, onSelect: () => k !== perm && pickPerm(k) })),
        { sep: true },
        { label: t("chat.perm.more"), onSelect: () => onOpenBotSettings?.(bot.id, "permission") },
      ]} />`}
    ${menu === "effort" && html`<${Menu} anchor=${modelRef.current} prefer="up" align="right" width=${260} label=${t("custom.native.commands.reasoning")} onClose=${()=>setMenu(null)} items=${effortOptions().map(([v,label])=>({label,cur:v===effort,onSelect:()=>setEffort(v)}))}/>`}
    ${menu === "model" && html`<${ModelPicker} anchor=${modelRef.current} prefer="up" align="right" models=${models} error=${modelsError} onRetry=${reloadModels} compact effective=${effective}
      member=${{ name: bot.name, avatar: html`<${BotAvatar} bot=${bot} size=${32} />` }}
      current=${convModel || bot.defaultModel || defaultModel} onPick=${model => saveModel({ model })} onClose=${() => setMenu(null)} account=${account} onAccount=${onAccount || (() => {})}
      saving=${savingModel} fast=${fastModels.includes(effective)} onFast=${fast => saveModel({ fast, expectedModel: effective })}
      persistent=${persistentModels.includes(effective)} onPersistent=${persistent => saveModel({ persistent, expectedModel: effective })}
      reset=${{ label: t("chat.model.followBot"), note: shortModel(bot.defaultModel || defaultModel) || t("common.auto"), onSelect: () => saveModel({ model: "" }) }}
      foot=${{ label: t("chat.model.setDefault"), disabled: !effective || sameModel(effective, bot.defaultModel), onClick: () => saveModel({ model: "" }, true) }} />`}
  </section>`;
}
