import { useCompletionResult } from "../components/completion-result.js";
import {RuntimeUpdate} from '../components/runtime-update.js';
import {PushSwitch} from '../components/push-switch.js';
import { observeGroupCompletion } from "../lib/completions.js";
// 群聊（服务端见 src/core/groups.ts）：和单聊同一套对话流和输入框，每条回复上面多一行头像和名字。
// 明确 @ 优先，默认回复由群设置决定。不同机器人并行，同一机器人的请求按序处理。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { html, Icon, IconButton, Notice, Popover, Sheet, Spinner, autoGrow } from "../components/ui.js";
import { useOrcaGroupView, OrcaMembers, PeerLine, ReplyPicker } from "../components/orca-group.js";
import { GroupContext } from "../components/workspace-shell.js";
import { BotAvatar } from "../components/avatar.js";
import { compactModel, normModel } from "../lib/models.js";
import { ModelPicker, modelEffortLevels, modelSupportsFast, useEffort, useModelInfoRaw } from "../components/model-picker.js";
import { Markdown, Linkified } from "../components/markdown.js";
import { DeliveredFiles, DraftAttachmentCard, EditMessageFiles } from "../components/files.js";
import { api, attachGroup, uploadGroupFile } from "../lib/api.js";
import { createReplyFrameQueue } from "../lib/reply-frame.js";
import { reduceLiveReply } from "../lib/live-reply.js";
import { LiveReplyTimeline } from "../components/reply-process.js";
import { groupAssistant, mergeGroupTurn, mergeGroupSnapshot, savedGroupReplyParts, createGroupFollowups, groupTurnId, groupTurnSegments, groupItemOrder } from "../lib/group-live-reply.js";
import { attachmentIssue, clipboardFiles } from "../lib/attachments.js";
import { draftAttachment } from "../lib/composer-drafts.js";
import { isChatDeliveryUncertain, matchesDraftDelivery } from "../lib/composer-delivery.js";
import { connectionRetryDelays, isTransientConnectionError, waitForRetry } from "../lib/json-request.js";
import { beginTransfer, transferProgress } from "../lib/attachment-transfers.js";
import { UploadProgress, useTransferProgress } from "../components/upload-progress.js";
import { cachedChat, CHAT_WINDOW, markChatActive, rememberChat } from "../lib/chat-history.js";
import { failed, saved, useStore, toast } from "../lib/store.js";
import { fmtDur, fmtSep } from "../lib/format.js";
import { prefs } from "../lib/prefs.js";
import { useComposerDraft } from "../lib/use-composer-draft.js";
import { useVoiceInput } from "../components/voice-input.js";
import { t, useLang } from "../lib/i18n.js";
import { notify, plainSnippet } from "../lib/notify.js";
import { NEAR_BOTTOM, observeChatViewport, syncChatViewport } from "../lib/chat-layout.js";
import { HostMemory } from "../components/host-memory.js";
import { CollaborationAssignments, CollaborationStatus } from "../components/group-collaboration.js";
import { ConversationSheet } from "./info-panel.js";
import { collaborationPlan } from "../lib/group-collaboration.js";
import { backgroundStatuses, watchGroupWork } from "../lib/group-work.js";
import { reducedMotion } from "../design/motion.js";
import { ChatLoading, ErrorNotice, MsgActions, PromptCard, LiveTurnLine, WorkLine, errText, isError } from "./chat.js";

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD_ENTER = isMac ? "⌘Enter" : "Ctrl+Enter";
/** 代表所有成员的那一项（选中后写进输入框的是 group.everyone） */
const EVERYONE = "*";

function toItems(messages) {
  return messages.map((m) => {
    const base = { id: "m" + m.id, mid: m.id, modelPick: m.modelPick, botId: m.botId, conv: m.conversationId, at: m.createdAt, groupSourceId: m.groupSourceId, collaborationId: m.groupCollaborationId, editedAt: m.editedAt, supersededBy: m.supersededBy, steps: m.steps, interim: m.interim, files: m.files };
    if (m.role === "system") return { ...base, kind: "note", text: m.content, peerEvent: m.groupPeerEvent };
    if (m.role === "assistant" && isError(m.content)) return { ...base, kind: "error", text: errText(m.content) };
    return { ...base, kind: "msg", role: m.role === "user" ? "user" : "assistant", text: m.content };
  });
}

// Keep persisted execution updates and the canonical reply in different Markdown
// trees. A normal text-only reply needs neither a disclosure nor a heading.
function SavedGroupReply({ item, parts, load }) {
  const { notes, answer, hasSummary } = parts;
  const [expanded, setExpanded] = useState(false);
  const fold = hasSummary && notes.length > 0;
  const records = (!fold || expanded) && html`
    ${item.steps > 0 && html`<${WorkLine} count=${item.steps} load=${load} />`}
    ${notes.length > 0 && html`<div class="group-progress-notes">${notes.map((text, i) => html`
      <div class="process-note" key=${i}><${Markdown} text=${text} /></div>`)}</div>`}`;
  return html`
    ${fold ? html`<details class="group-reply-progress" onToggle=${e => setExpanded(e.currentTarget.open)}>
      <summary><${Icon} name="chevRight" size="xs" />${t("group.replyProgress", { count: notes.length })}</summary>
      ${records}
    </details>` : records}
    ${hasSummary && html`<h3 class="group-final-heading">${t("group.finalSummary")}</h3>`}
    ${answer && html`<div class="msg group-reply-answer"><${Markdown} text=${answer} /></div>`}`;
}

function PreviousReplies({ replies, renderReply }) {
  const [open, setOpen] = useState(false);
  return html`<details class="group-previous-replies" onToggle=${e => setOpen(e.currentTarget.open)}>
    <summary>${t("group.previousReplies")}</summary>
    ${open && replies.map(it => renderReply(it, null, undefined))}
  </details>`;
}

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
  const [collaborationEnabled, setCollaborationEnabled] = useState(!!group?.collaborationEnabled);
  const view = useOrcaGroupView(group?.orcaView);
  const [mode, setMode] = useState(() => {
    if (!group) return "";
    return group.replyMode?.kind === "bot" ? "bot:" + group.replyMode.botId : group.replyMode?.kind ?? "recent";
  });
  const selected = picked.map(id => bots.find(bot => bot.id === id)).filter(Boolean);
  const selectedMode = mode || (picked.length ? "bot:" + picked[0] : "mentions");
  const toggle = id => {
    if (selectedMode === "bot:" + id && picked.includes(id)) setMode("mentions");
    setPicked(list => list.includes(id) ? list.filter(x => x !== id) : [...list, id]);
  };
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const replyMode = selectedMode.startsWith("bot:") ? { kind: "bot", botId: selectedMode.slice(4) }
        : selectedMode === "recent" ? null : { kind: selectedMode };
      const body = { name: name.trim(), members: picked, replyMode, revision: group?.revision,
        ...(typeof group?.collaborationEnabled === "boolean" && collaborationEnabled !== group.collaborationEnabled ? { collaborationEnabled } : {}) };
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
      ${view ? html`<${OrcaMembers} view=${view} bots=${bots} picked=${picked} toggle=${toggle} busy=${busy} />` : html`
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
      `}
      <label class="set-field orca-default">
        <span class="k">${t("group.replies")}</span>
        <select class="field" value=${selectedMode} disabled=${busy || !picked.length}
          onChange=${e => setMode(e.currentTarget.value)}>
          ${selected.map(bot => html`<option key=${bot.id} value=${"bot:" + bot.id}>${bot.name}</option>`)}
          <option value="all">${t("group.allBots")}</option>
          <option value="mentions">${t("group.mentionsOnly")}</option>
          <option value="recent">${t("group.recentSpeaker")}</option>
        </select>
      </label>
      ${typeof group?.collaborationEnabled === "boolean" && html`<label class="group-collaboration-setting">
        <input type="checkbox" checked=${collaborationEnabled} disabled=${busy} onChange=${e => setCollaborationEnabled(e.currentTarget.checked)} />
        <span><strong>${t("group.collaboration.title")}</strong><small>${t("group.collaboration.settingHint")}</small></span>
      </label>`}
      <div class="actions"><button type="submit" class="btn primary" disabled=${busy || picked.length < 2}>${group ? t("group.sheet.save") : t("group.sheet.create")}</button></div>
    </form>
  <//>`;
}

// Compatibility for servers that expose the group override through the conversation list.
function legacyMemberModels(conversations, groupId, memberIds) {
  if (!Array.isArray(conversations)) return null;
  const byBot = new Map(conversations.filter(c => c.kind === "group" && c.channel === "web" && c.peerId === `group:${groupId}`)
    .map(c => [c.botId, c.model || ""]));
  // A full page does not establish that an unlisted member has no override.
  return memberIds.filter(id => byBot.has(id) || conversations.length < 200)
    .map(botId => ({ botId, model: byBot.get(botId) || "" }));
}

function groupEffortLabel(model, setting, info, recorded = false) {
  if (setting === "persistent") return {label: "Persistent"};
  const id = normModel(model);
  const meta = info?.[id] ?? (/^(?:custom-[a-f0-9]{24}|official-[^/]+)\//.test(id) ? undefined : info?.[id.split("/").at(-1)]);
  const levels = modelEffortLevels(meta);
  if (!setting) return {};
  const label = t(`models.effort.${setting}`);
  if (!meta && recorded) return {label};
  if (!levels.length) return {};
  return setting === "auto" || levels.includes(setting) ? {label} : {warning: t("models.effort.unsupported", {effort: label})};
}

function groupModelBadge(model, setting, info, recorded, historical) {
  if (!model) return null;
  const {label, warning} = groupEffortLabel(model, setting, info, recorded);
  const effort = label && (historical && !recorded ? t("group.currentEffort", {level: label}) : label);
  const title = `${recorded ? "" : t("group.currentModel") + ": "}${compactModel(model)}${label ? ` · ${label}` : ""}${warning ? ` — ${warning}` : ""}`;
  return html`<span class="group-model-badge" title=${title}>
    ${!recorded && html`<span class="sr-only">${t("group.currentModel")}: </span>`}
    <span class="group-model-name">${compactModel(model, { includeSource: false })}</span>
    ${effort && html`<span class="group-model-separator" aria-hidden="true">·</span><span class="group-model-effort">${effort}</span>`}
  </span>`;
}

export function GroupScreen({ group, resultMessageId, focusMessage = 0, bots, defaultModel, models, modelsError, reloadModels, onEdit, onOpenSettings, onChanged, hostMemory }) {
  const cacheKey = `group:${group.id}`;
  const [items, setItems] = useState(() => {
    const cached = cachedChat(cacheKey, {forPaint: true, busy: group.running});
    if (!cached || (group.last && !cached.messages.some(m => m.id === group.last.id))) return null;
    return toItems(cached.messages);
  });
  const [historyLimit, setHistoryLimit] = useState(CHAT_WINDOW);
  const olderGap = useRef(null);
  const [lives, setLives] = useState([]);
  const followups = useMemo(() => createGroupFollowups(group.id), [group.id]);
  const liveRef = useRef(lives), ended = useRef(new Set());
  liveRef.current = lives;
  const [queued, setQueued] = useState([]);
  const [queueRows, setQueueRows] = useState([]);
  const promote = async id => {
    try {
      const result = await api(`/groups/${enc}/steer`, {method: "POST", body: {id}});
      if (!result.steered) toast(t("chat.followup.wait"));
    } catch (e) { failed(e); }
  };
  const [pending, setPending] = useState([]);
  const [canOpen, setCanOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [foregroundLoaded, setForegroundLoaded] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [loadErr, setLoadErr] = useState("");
  const [editing, setEditing] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const editInput = useRef(null);
  const latestUser = items?.findLast(item => item.role === "user");
  const activeEdit = editing?.mid === latestUser?.mid && !latestUser?.collaborationId ? editing : null;
  useLayoutEffect(() => { editInput.current?.focus(); }, [activeEdit?.mid]);
  const composer = useComposerDraft("group", group.id);
  const { text, attachments, collaboration: collaborationDraft } = composer.value;
  const { setText, setAttachments, setCollaboration, snapshot, rememberSelection, reconcile } = composer;
  const statusMembers = group.members.join(",");
  const [collaborationState, setCollaborationState] = useState(null);
  const [collaborationStale, setCollaborationStale] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const [stoppingCollaboration, setStoppingCollaboration] = useState(false);
  const seenCollaborationMessage = useRef(0);
  const refreshCollaboration = () => setRefreshCount(n => n + 1);
  const [localSending, setSending] = useState(false);
  const uploading = useTransferProgress(cacheKey, () => { if (mounted.current) { void load(); refreshCollaboration(); } });
  const sending = localSending || !!uploading;
  const fileInput = useRef(null), uploadAbort = useRef(null);
  const addAttachments = files => {
    if (composer.blocked || submitting.current || !files.length) return;
    const current = composer.snapshot().attachments;
    const issue = attachmentIssue(current.map(item => item.file), files);
    if (issue) return failed(t(`chat.attachments.${issue}`));
    setAttachments([...current, ...files.map(draftAttachment)]);
  };
  const [atBottom, setAtBottom] = useState(true);
  const [scrolled, setScrolled] = useState(false);
  const [mention, setMention] = useState(null);
  const [mentionSel, setMentionSel] = useState(0);
  const [contextOpen, setContextOpen] = useState(() => matchMedia("(min-width: 1100px)").matches);
  const [memberConversation,setMemberConversation] = useState(null);
  const [memberModels, setMemberModels] = useState(null);
  const [modelMenu, setModelMenu] = useState(null);
  const [savingModel, setSavingModel] = useState(false);
  const modelWrite = useRef({ pending: false });
  const modelButton = useRef(null);
  const modelInfo = useModelInfoRaw();
  const reasoningEffort = useEffort(null);
  const inheritedEffort = reasoningEffort === "ultra" ? "max" : reasoningEffort;
  const lang = useLang();
  const { sendKey, groupPanelTab } = useStore(prefs);
  const [chosenSection, setSection] = useState("");
  const scroller = useRef(null);
  const stick = useRef(true);
  const openedHistory = useRef(false);
  useLayoutEffect(() => observeChatViewport(scroller.current, () => stick.current), []);
  const ta = useRef(null);
  useLayoutEffect(() => autoGrow(ta.current), [text]);
  useLayoutEffect(() => {
    const el = ta.current, selection = composer.value.selection;
    if (!el) return;
    if (selection) el.setSelectionRange(selection.start, selection.end, selection.direction || "none");
  }, []);
  const mounted = useRef(true);
  const submitting = useRef(false);
  const pendingTextReceipt = useRef(null);
  const following = useRef(null);
  const attachRef = useRef(null);
  const loadVersion = useRef(0);
  const [connection, setConnection] = useState(null);
  const liveFailed = useRef(false);
  const enc = encodeURIComponent(group.id);
  const botOf = useCallback((id) => bots.find((b) => b.id === id), [bots]);
  const [savedRoom, setSavedRoom] = useState(null);
  const [writingMode, setWritingMode] = useState(false);
  const changingMode = useRef(false);
  const room = savedRoom?.id === group.id && savedRoom.revision >= (group.revision ?? 0) ? savedRoom : group;
  // Engine updates change the renderer hash without advancing the room revision.
  const view = useOrcaGroupView(group.orcaView ?? room.orcaView);
  const members = useMemo(() => room.members.map(botOf).filter(Boolean), [room.members, botOf]);
  const saveReplyMode = async body => {
    if (changingMode.current) throw Error(t("group.savingMode"));
    changingMode.current = true;
    setWritingMode(true);
    try {
      return await api(`/groups/${enc}`, { method: "PUT", body });
    } catch (error) {
      if (error.status === 409) void load({ silent: true });
      throw error;
    } finally {
      changingMode.current = false;
      setWritingMode(false);
    }
  };
  const applyMode = next => {
    if (!mounted.current) return;
    setSavedRoom(old => old?.revision > next.revision ? old : next);
    onChanged?.();
  };
  const collaborationJob = collaborationState?.collaboration;
  const section = (chosenSection === "task" && !collaborationJob ? "" : chosenSection) ||
    (collaborationJob?.status === "active" ? "task" : groupPanelTab);
  const inspectWork = contextOpen && section === "background";
  const collaborationEnabled = collaborationState?.enabled ?? group.collaborationEnabled;
  const plan = useMemo(() => collaborationDraft ? collaborationPlan(text, members, collaborationDraft) : null, [text, members, collaborationDraft]);
  const collaborationIssue = !collaborationDraft ? "" : !collaborationEnabled ? "disabled" : collaborationJob?.status === "active" ? "occupied" : plan.issue;
  const updateAssignment = (id, field, value) => setCollaboration(draft => draft && ({ ...draft, assignments: {
    ...draft.assignments, [id]: { ...draft.assignments[id], [field]: value },
  } }));
  const pickerRoom = useMemo(() => {
    const current = lives[0]?.botId || room.current || room.lastBot;
    const fallback = members.find(bot => bot.id === current) || members[0];
    return { id: room.id, revision: room.revision, members: members.map(bot => ({ botId: bot.id })),
      replyMode: room.replyMode ?? { kind: "bot", botId: fallback?.id } };
  }, [room, members, lives]);
  const draft = view?.addresses(text, members) ?? text;
  const replyModels = useMemo(() => new Map((memberModels || []).map(row => [row.botId,
    row.model || botOf(row.botId)?.defaultModel || defaultModel || row.effective || "",
  ])), [memberModels, botOf, defaultModel]);

  const load = useCallback(async ({ signal = undefined, silent = false, retryDelays = undefined } = {}) => {
    const version = ++loadVersion.current;
    const modelRead = modelWrite.current;
    const finished = new Set(ended.current);
    try {
      const d = await api(`/groups/${enc}` + (focusMessage ? "?focus="+focusMessage : ""), { signal, retryDelays });
      if (!mounted.current || signal?.aborted || version !== loadVersion.current) return null;
      for (const message of d.messages || []) {
        seenCollaborationMessage.current = Math.max(seenCollaborationMessage.current, message.id);
      }
      setSavedRoom(old => old?.revision > d.group.revision ? old : d.group);
      reconcile({ messages: d.messages });
      rememberChat(cacheKey, {...d, live: d.lives || (d.live ? [d.live] : [])});
      if (d.group.running) markChatActive(cacheKey);
      const history = toItems(d.messages || []);
      followups.history(history);
      setItems(history);
      setPending(d.pending || []);
      setForegroundLoaded(true);
      if (!modelRead.pending && modelRead === modelWrite.current) {
        if (Array.isArray(d.memberModels)) setMemberModels(d.memberModels);
        else void api("/conversations", { signal, timeoutMs: 6500, retryDelays: [] }).then(({ conversations }) => {
          const rows = legacyMemberModels(conversations, d.group.id, d.group.members);
          if (rows && mounted.current && version === loadVersion.current && !signal?.aborted && modelRead === modelWrite.current) setMemberModels(rows);
        }).catch(() => {});
      }
      setCanOpen(!!d.canOpen);
      setLoadErr("");
      const attached = !!following.current;
      const snapshots = d.lives || (d.live ? [d.live] : []);
      setLives(list => {
        const observed = followups.observe(list);
        const active = observed.filter(x => !finished.has(x.turnId));
        const neighbors = [...active, ...snapshots.map(x => ({ conv: x.conversationId, startedAt: x.startedAt, afterMessageId: x.afterMessageId }))];
        for (const x of observed) if (finished.has(x.turnId)) followups.settle(x, history, neighbors);
        return attached ? active : followups.observe(mergeGroupSnapshot(active, snapshots));
      });
      for (const id of finished) ended.current.delete(id);
      if (!attached) {
        setQueued(d.group.queued || []);
        setQueueRows(d.group.followups || []);
        setRunning(!!d.group.running);
        if (d.group.running && !liveFailed.current) attachRef.current();
        if (!d.group.running && liveFailed.current) { liveFailed.current = false; setConnection(null); }
      }
      return d;
    } catch (e) {
      if (mounted.current && version === loadVersion.current && !silent && !signal?.aborted) {
        setItems((v) => v || []);
        setLoadErr(e.message);
      }
      return null;
    }
  }, [enc, reconcile, cacheKey, followups, focusMessage]);

  /** 接着这个群，直到都答完了；同一时刻只接一条 */
  const attach = () => {
    if (following.current) return;
    markChatActive(cacheKey);
    const ac = new AbortController();
    following.current = ac;
    setRunning(true);
    const replies = createReplyFrameQueue(batch => {
      if (!mounted.current) return;
      const byTurn = new Map();
      for (const [turnId, apply] of batch) {
        if (!byTurn.has(turnId)) byTurn.set(turnId, []);
        byTurn.get(turnId).push(apply);
      }
      setLives(list => list.map(item => byTurn.get(item.turnId)?.reduce((next, apply) => apply(next), item) ?? item));
    }, ac.signal);
    let receivedSnapshot = false;
    const streamTurns = new Set();
    const patch = (d, apply, streamKey) => replies.push([d.turnId, apply], streamKey);
    attachGroup(
      group.id,
      {
        connection: d => {
          if (d.state === "retrying") replies.flush();
          if (mounted.current) setConnection(d.state === "retrying" ? d.attempt : null);
        },
        snapshot: (d) => {
          if (!mounted.current) return;
          replies.flush();
          const snapshots = d.lives || [], present = new Set(snapshots.map(groupTurnId));
          for (const id of streamTurns) if (!present.has(id)) ended.current.add(id);
          streamTurns.clear();
          for (const id of present) streamTurns.add(id);
          // If turnEnd was lost during a disconnect, keep the last view until the
          // same successful history read supplies its replacement, not a blank frame.
          setLives(list => [...list.filter(x => !present.has(x.turnId) && ended.current.has(x.turnId)),
            ...followups.observe(mergeGroupSnapshot(list, snapshots))]);
          if (receivedSnapshot || ended.current.size) void load({silent: true});
          receivedSnapshot = true;
        },
        turn: (d) => {
          if (!mounted.current) return;
          replies.flush(); setStopping(false);
          setLives(list => followups.observe(mergeGroupTurn(list, d)));
          if (!streamTurns.has(d.turnId)) void load({silent: true});
          streamTurns.add(d.turnId);
        },
        state: (d) => {
          if (!mounted.current) return;
          setQueued(d.queued || []);
          setQueueRows(d.followups || []);
          // Another client can append a question without starting a new turn.
          if (d.queued?.length) void load({ silent: true, retryDelays: [] });
        },
        text: (d) => patch(d, x => reduceLiveReply(x, "text", d), d.text && !d.final ? d.turnId : undefined),
        assistant: (d) => {
          const message = groupAssistant(d);
          const key = d.status === "streaming" && (d.delta || d.text) ? JSON.stringify([d.turnId, message.turnId, d.id]) : undefined;
          patch(d, x => reduceLiveReply(x, "assistant", message), key);
        },
        interim: (d) => patch(d, x => reduceLiveReply(x, "interim", d)),
        activity: (d) => patch(d, x => reduceLiveReply(x, "activity", d)),
        file: (d) => patch(d, x => reduceLiveReply(x, "file", d)),
        prompt: (d) => {
          notify(group.name, t("notify.prompt"), `amb-group-prompt-${group.id}`);
          patch(d, (x) => (x.prompts.some((p) => p.requestId === d.requestId) ? x : { ...x, prompts: [...x.prompts, d] }));
        },
        stopping: (d) => patch(d, (x) => ({ ...x, stopping: true })),
        // 这一轮答完：存下的回复换掉进行中的那一项
        turnEnd: (d) => {
          replies.flush();
          if (!mounted.current) return;
          streamTurns.delete(d.turnId);
          ended.current.add(d.turnId);
          void load({silent: true});
          onChanged?.();
        },
      },
      ac.signal,
    )
      .then(async () => {
        replies.flush();
        replies.close();
        if (following.current === ac) following.current = null;
        if (!mounted.current || ac.signal.aborted) return;
        setConnection(null);
        setStopping(false);
        const d = await load();
        if (!d || d.group.running) return;
        onChanged?.();
        const last = d?.messages?.findLast((m) => m.role === "assistant" && !m.supersededBy);
        if (last && isError(last.content)) notify(group.name,t("notify.replyError", {text:plainSnippet(errText(last.content))}),`amb-group-${group.id}`);
        else observeGroupCompletion(group,last);
      })
      .catch(async error => {
        replies.flush();
        replies.close();
        if (!mounted.current || ac.signal.aborted) return;
        liveFailed.current = true;
        if (following.current === ac) following.current = null;
        const d = await load({silent: true, retryDelays: [], signal: ac.signal});
        if (!mounted.current || ac.signal.aborted || (d && !d.group.running)) return;
        setConnection("failed");
        failed(error.name === "StreamDisconnectedError" ? t("chat.attachments.connectionFailed") : error);
      });
  };
  attachRef.current = attach;

  useEffect(() => {
    const initial = new AbortController();
    mounted.current = true;
    liveFailed.current = false;
    setEditing(null);
    setMention(null);
    load({signal: initial.signal});
    return () => {
      mounted.current = false;
      initial.abort();
      uploadAbort.current?.abort();
      following.current?.abort();
      following.current = null;
      loadVersion.current++;
    };
  }, [enc]);
  // The sidebar keeps observing this group after the user leaves the chat.
  useEffect(() => watchGroupWork(group, data => {
    setCollaborationStale(!data);
    if (data) setCollaborationState(data);
  }, { open: true, refresh: refreshCount > 0, details: inspectWork }), [group.id, statusMembers, group.collaborationEnabled, refreshCount, inspectWork]);

  // Wait for the initial history before deciding whether a new receipt is missing.
  const latestReceipt = Math.max(collaborationState?.messageId || 0, collaborationState?.backgroundMessageId || 0);
  useEffect(() => {
    if ((!foregroundLoaded && !loadErr) || collaborationStale || latestReceipt <= seenCollaborationMessage.current) return;
    const ac = new AbortController();
    let retry;
    const sync = async () => {
      if (latestReceipt <= seenCollaborationMessage.current) return;
      if (document.visibilityState !== "hidden") {
        const history = await load({ signal: ac.signal, silent: true, retryDelays: [] });
        if (history && !ac.signal.aborted) onChanged?.();
      }
      if (!ac.signal.aborted && latestReceipt > seenCollaborationMessage.current) retry = setTimeout(sync, 2500);
    };
    void sync();
    return () => { ac.abort(); clearTimeout(retry); };
  }, [latestReceipt, foregroundLoaded, loadErr, collaborationStale, load, onChanged]);
  // Read only when someone opens the member picker or another tab changes this group.
  // Periodic configuration checks never download the conversation transcript.
  useEffect(() => {
    let controller;
    let pendingRefresh = false;
    const refresh = async () => {
      pendingRefresh = true;
      const current = modelWrite.current;
      if (current.pending || document.hidden) return;
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      try {
        const data = await api(`/groups/${enc}`, { signal, retryDelays: [], timeoutMs: 8000 });
        if (signal.aborted || current !== modelWrite.current || !Array.isArray(data.memberModels)) return;
        setMemberModels(data.memberModels);
        pendingRefresh = false;
      } catch { /* Retry on reconnect or return to the tab. */ }
    };
    const changed = event => { if (event.detail === `/groups/${enc}/model`) void refresh(); };
    const resume = () => {
      if (!document.hidden && (pendingRefresh || modelMenu !== null)) void refresh();
    };
    window.addEventListener("amb-model-changed", changed);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    resume();
    return () => {
      controller?.abort();
      window.removeEventListener("amb-model-changed", changed);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [enc, modelMenu !== null]);
  // 没在接着时有了新消息（后台任务的结果、别的窗口发的）：重新读一次
  const lastId = group.last?.id ?? 0;
  const groupState = `${lastId}:${group.running}`;
  const previousGroupState = useRef(groupState);
  useEffect(() => {
    if (previousGroupState.current === groupState) return;
    previousGroupState.current = groupState;
    if (items && (!following.current || lastId && !items.some(it => it.mid === lastId))) void load({silent: true});
  }, [groupState]);

  useLayoutEffect(() => {
    if (items === null) return;
    if (!openedHistory.current) { openedHistory.current = true; stick.current = true; }
    if (olderGap.current !== null && scroller.current) {
      scroller.current.scrollTop = scroller.current.scrollHeight - olderGap.current;
      olderGap.current = null;
      return;
    }
    if (stick.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [items, lives, queued, historyLimit]);
  const jumped = useRef(0);
  useLayoutEffect(() => {
    if (!focusMessage) { jumped.current = 0; return; }
    if (jumped.current === focusMessage || !items) return;
    const index = items.findIndex(item => item.mid === focusMessage);
    if (index < 0) return;
    const needed = items.length - index;
    if (needed > historyLimit) { setHistoryLimit(needed); return; }
    const row = scroller.current?.querySelector(`[data-group-message="${focusMessage}"]`);
    if (row) {
      stick.current = false;
      row.scrollIntoView({block:"center",behavior:"instant"});
      jumped.current = focusMessage;
    }
  }, [focusMessage, items, lives, historyLimit]);
  const showEarlier = () => {
    const el = scroller.current;
    if (el) olderGap.current = el.scrollHeight - el.scrollTop;
    stick.current = false;
    setHistoryLimit(limit => limit + CHAT_WINDOW);
  };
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
    const options = members.map((b) => ({ id: b.id, name: b.name, bot: b }));
    if (!collaborationDraft || mention.field !== "composer") options.unshift({ id: EVERYONE, name: t("group.everyone") });
    return options.filter((o) => o.name.toLowerCase().includes(q));
  }, [mention, members, lang, !!collaborationDraft]);
  const mentionAnchor = mention?.field === "edit"
    ? activeEdit && !savingEdit ? editInput.current : null
    : ta.current;
  const mentionOpen = !!mentionAnchor && mentionHits.length > 0;
  const editMention = mentionOpen && mention.field === "edit" ? mention : null;
  const editMentionSel = editMention ? mentionSel : 0;
  const readMention = (el, field = "composer") => {
    const token = mentionAt(el.value, el.selectionStart ?? el.value.length);
    setMention(token ? { ...token, field } : null);
    setMentionSel(0);
  };
  const pickMention = (o) => {
    const el = mentionAnchor;
    if (!el || !mention) return;
    const insert = `@${o.name} `;
    const caret = el.selectionStart ?? el.value.length;
    const token = mentionAt(el.value, caret);
    if (!token) { setMention(null); return; }
    const next = el.value.slice(0, token.start) + insert + el.value.slice(caret);
    const at = token.start + insert.length;
    const inEdit = mention.field === "edit";
    if (inEdit) setEditing({ ...activeEdit, text: next });
    else setText(next);
    setMention(null);
    requestAnimationFrame(() => {
      if (!el.isConnected) return;
      el.focus();
      el.setSelectionRange(at, at);
      if (!inEdit) autoGrow(el);
    });
  };
  const mentionAuthor = useCallback((name) => {
    const el = ta.current;
    if (!el) return;
    const tag = `@${name}`;
    let { text: draft } = snapshot();
    const tail = draft.trimEnd();
    const start = tail.length - tag.length;
    if (!tail.endsWith(tag) || (start > 0 && !/\s/.test(tail[start - 1]))) {
      const separator = draft && !/\s$/.test(draft) ? " " : "";
      draft += separator + tag;
    }
    if (!/\s$/.test(draft)) draft += " ";
    setText(draft);
    setMention(null);
    // Keep focus and the caret within the click gesture so touch keyboards can open.
    el.value = draft;
    el.focus({ preventScroll: true });
    el.setSelectionRange(draft.length, draft.length);
    rememberSelection(el);
    autoGrow(el);
  }, [snapshot, setText, rememberSelection]);
  const closeEditor = () => {
    setEditing(null);
    setMention(null);
  };

  const fetchDelivery = (requestId, signal) => api(`/groups/${enc}/collaboration?requestId=${encodeURIComponent(requestId)}`,
    { signal, timeoutMs: 5000, retryDelays: [] });
  const postDraft = async (draft, collaboration, signal, onPost, transfer, requestId, delivery) => {
    const uploads = transfer ? await transfer.upload((file, uploadSignal, progress) => uploadGroupFile(group.id, file, uploadSignal, progress)) : [];
    followups.beforePost(liveRef.current, items?.at(-1)?.mid ?? 0, draft.text.trim());
    onPost?.();
    const ack = await api(`/groups/${enc}/messages`, { method: "POST", signal: collaboration ? signal : undefined,
      body: { text: draft.text.trim(), revision: room.revision, ...(delivery === "steer" && !collaboration ? {delivery} : {}), ...(requestId && !collaboration ? {requestId} : {}), ...(uploads.length ? { uploads } : {}), ...(collaboration ? { collaboration } : {}) } });
    if (ack?.ok !== true || (collaboration && !ack.collaborationId)) throw new Error(t("custom.drafts.deliveryUncertain"));
  };
  const beginSend = (background = false) => {
    submitting.current = true;
    markChatActive(cacheKey);
    setSending(true);
    const ac = new AbortController();
    uploadAbort.current = background ? null : ac; // Navigation owns only view-bound checks, not attachment delivery.
    setMention(null);
    stick.current = true;
    return ac;
  };
  const endSend = () => {
    submitting.current = false;
    uploadAbort.current = null;
    if (mounted.current) { setSending(false); setConnection(current => current === "confirming" ? null : current); }
  };
  const deliveryAccepted = (submission, collaboration) => {
    composer.accept(submission);
    if (mounted.current && collaboration) refreshCollaboration();
  };
  const send = async (delivery = "queue") => {
    if (voice.busy() || changingMode.current) return;
    const sentDraft = composer.snapshot();
    const msg = sentDraft.text.trim();
    const plainText = !!msg && !sentDraft.attachments.length && !sentDraft.collaboration;
    const previous = pendingTextReceipt.current;
    if ((submitting.current || previous) && !(plainText && previous)) return;
    if ((!msg && !sentDraft.attachments.length) || activeEdit || composer.blocked || transferProgress(cacheKey) || modelWrite.current.pending) return;
    let collaboration;
    if (sentDraft.collaboration) {
      const currentPlan = collaborationPlan(sentDraft.text, members, sentDraft.collaboration);
      if (!collaborationEnabled || collaborationJob?.status === "active" || currentPlan.issue) return;
      collaboration = { requestId: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`, participants: currentPlan.participants };
    }
    const transfer = sentDraft.attachments.length ? beginTransfer(cacheKey, sentDraft.attachments) : null;
    if (sentDraft.attachments.length && !transfer) return;
    const afterId = items?.at(-1)?.mid ?? group.last?.id ?? 0;
    const submission = composer.submitting(sentDraft, { detach: true, afterId, collaboration, keyedGroup: !collaboration });
    // Detach now so rapid follow-ups preserve each draft. Only one group POST
    // is in flight at a time, including when keyboard input beats its receipt.
    let releaseReceipt;
    const receipt = plainText ? new Promise(resolve => { releaseReceipt = resolve; }) : null;
    if (receipt) pendingTextReceipt.current = receipt;
    if (previous) await previous;
    const ac = beginSend(!!transfer);
    let posted = false;
    try {
      await postDraft(sentDraft, collaboration, ac.signal, () => { posted = true; }, transfer, submission, delivery);
      deliveryAccepted(submission, collaboration);
    } catch (e) {
      const uncertain = posted && isChatDeliveryUncertain(e);
      if (mounted.current && uncertain) {
        const delays = [0, ...connectionRetryDelays];
        for (const [attempt, delay] of delays.entries()) {
          if (ac.signal.aborted) break;
          if (delay) await waitForRetry(delay, ac.signal).catch(() => {});
          if (!mounted.current || ac.signal.aborted) break;
          let accepted;
          if (collaboration) {
            const receipt = await fetchDelivery(collaboration.requestId, ac.signal).catch(() => null);
            accepted = receipt?.accepted === true;
          } else {
            const history = await load({ signal: ac.signal, silent: true, retryDelays: [] });
            accepted = history && matchesDraftDelivery({ keyedGroup: true, id: submission, texts: [msg], afterId, draft: sentDraft }, { messages: history.messages });
          }
          if (accepted) {
            deliveryAccepted(submission, collaboration);
            if (collaboration && mounted.current) await load();
            return;
          }
          if (attempt < delays.length - 1) setConnection(current => current ?? "confirming");
        }
      }
      composer.reject(submission, { uncertain });
      if (mounted.current && e.status === 409) void load({ silent: true });
      if (mounted.current && e.name !== "AbortError") failed(e);
      return;
    } finally {
      if (pendingTextReceipt.current === receipt) pendingTextReceipt.current = null;
      endSend();
      transfer?.finish(!mounted.current);
      releaseReceipt?.();
    }
    if (mounted.current) await load();
  };
  const recoverCollaboration = async id => {
    if (submitting.current || transferProgress(cacheKey) || activeEdit) return;
    const ac = beginSend();
    let transfer;
    try {
      const receipt = await composer.collaborationReceipt(id);
      if (!receipt || ac.signal.aborted) return;
      const result = await fetchDelivery(receipt.collaboration.requestId, ac.signal);
      if (result?.accepted !== true) {
        // Only an explicit user retry of the immutable draft, using exactly the
        // original key. A concurrent acceptance is deduplicated by the server.
        if (result?.accepted !== false) throw new Error(t("custom.drafts.deliveryUncertain"));
        if (!collaborationEnabled) throw new Error(t("group.collaboration.disabled"));
        if (receipt.draft.attachments.some(f => f.pending || f.missing)) throw new Error(t("group.collaboration.missingFiles"));
        if (receipt.draft.attachments.length) {
          transfer = beginTransfer(cacheKey, receipt.draft.attachments);
          if (!transfer) return;
          uploadAbort.current = null;
        }
        await postDraft(receipt.draft, receipt.collaboration, ac.signal, undefined, transfer);
      }
      deliveryAccepted(id, receipt.collaboration);
      if (mounted.current) await load();
    } catch (error) {
      if (mounted.current && error.name !== "AbortError") failed(error);
    } finally { endSend(); transfer?.finish(!mounted.current); }
  };
  const stopCollaboration = async id => {
    setStoppingCollaboration(true);
    try {
      const result = await api(`/groups/${enc}/collaboration/stop`, { method: "POST", body: { id } });
      if (mounted.current) setCollaborationState(current => ({ ...current, collaboration: result.collaboration }));
    } catch (error) {
      if (mounted.current) failed(error);
    } finally {
      if (mounted.current) { setStoppingCollaboration(false); refreshCollaboration(); }
    }
  };

  const editCanSend = activeEdit && !running && !uploading && !savingEdit && !savingModel &&
    activeEdit.editedAt === (latestUser.editedAt ?? 0) &&
    (activeEdit.text.trim() || latestUser.files?.some(file => !activeEdit.removedFiles.includes(file.path))) &&
    (activeEdit.text.trim() !== latestUser.text || activeEdit.removedFiles.length > 0);
  const saveEdit = async (event) => {
    event.preventDefault();
    if (!editCanSend || submitting.current || modelWrite.current.pending) return;
    submitting.current = true;
    setSavingEdit(true);
    try {
      await api(`/groups/${enc}/messages/${activeEdit.mid}`, {
        method: "PATCH", body: { revision: room.revision, text: activeEdit.text.trim(), editedAt: activeEdit.editedAt, removedFiles: activeEdit.removedFiles },
      });
      if (mounted.current) { closeEditor(); stick.current = true; await load(); }
    } catch (error) {
      if (mounted.current) { failed(error); if (error.status === 409) await load(); }
    } finally {
      submitting.current = false;
      if (mounted.current) setSavingEdit(false);
    }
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
  const onKey = (e, field = "composer") => {
    if (e.isComposing || e.keyCode === 229) return;
    if (mentionOpen && mention.field === field) {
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
    if (field === "edit") {
      if (e.key === "Escape" && !savingEdit) {
        e.preventDefault();
        closeEditor();
      }
      return;
    }
    if (e.key === "Escape" && running && !stopping) {
      e.preventDefault();
      return stop();
    }
    if (e.key === "Enter" && !e.shiftKey && (running || sendKey !== "mod" || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (running && (e.ctrlKey || e.metaKey) && !collaborationDraft) {
        if (text.trim() || attachments.length) send("steer");
        else if (queueRows.length) queueRows.filter(row => row.source === queueRows[0].source).forEach(row => promote(row.id));
      } else send();
    }
  };

  // —— 渲染 ——
  const nameOf = (id) => botOf(id)?.name || t("group.removedBot");
  const loadActivity = (it) => () => api(`/conversations/${encodeURIComponent(it.conv)}/messages/${it.mid}/activity`).then((d) => d.steps);
  // 图片读完了高度才定下来：本来就跟着底部时，再贴一次底
  const onMedia = () => {
    if (stick.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  };
  const files = (it) => html`<${DeliveredFiles} files=${it.files} conv=${it.collaborationId ? cacheKey : it.conv} canOpen=${canOpen && !it.collaborationId && it.role !== "user"} onLoad=${it.supersededBy ? undefined : onMedia} />`;
  const {rows, hasEarlier} = useMemo(() => {
    const out = [];
    const previous = new Map();
    const messages = [];
    for (const item of items || []) {
      if (item.supersededBy) {
        if (!previous.has(item.supersededBy)) previous.set(item.supersededBy, []);
        previous.get(item.supersededBy).push(item);
      } else messages.push(item);
    }
    const renderReply = (it, prev, lastAi) => {
      const same = prev && !prev.continuation && !followups.previousResult(prev) && prev.botId === it.botId && prev.kind !== "note" && !it.collaborationId && !prev.collaborationId;
      const bot = botOf(it.botId);
      const name = bot?.name || t("group.removedBot");
      const model = replyModels.has(it.botId) && group.members.includes(it.botId)
        ? replyModels.get(it.botId) || bot?.defaultModel || defaultModel || models?.[0]
        : "";
      const identity = html`<${BotAvatar} bot=${bot || { id: it.botId }} size=${20} state=${it.live && !it.historyPart ? "working" : "idle"} /><span class="group-author-name">${name}</span>`;
      const previousResult = !it.live && followups.previousResult(it);
      const author = (!same || it.live || previousResult) && html`<div class="msg-author">
        ${bot && group.members.includes(bot.id)
          ? html`<button class="group-author" type="button" aria-label=${`@${name}`} title=${`@${name}`} onClick=${() => mentionAuthor(name)}>${identity}</button>`
          : html`<span class="group-author">${identity}</span>`}
        ${it.live && it.startedAt && html`<span class="group-work-clock">${fmtDur(Math.max(0, Date.now()-it.startedAt))}</span>`}
        ${groupModelBadge(it.modelPick?.model || model, it.modelPick?.effort ?? memberModels?.find(row => row.botId === it.botId)?.reasoningEffort ?? inheritedEffort, modelInfo, !!it.modelPick, !it.live)}
        ${bot && it.conv && it.conv !== cacheKey && html`<button class="group-session-link" type="button"
          aria-label=${name + " · " + t("tasks.openConv")} title=${t("tasks.openConv")}
          onClick=${() => setMemberConversation({id:it.conv,channel:"web",kind:"group",title:name + " · " + group.name})}><${Icon} name="chevRight" size="xs"/></button>`}
        ${bot && group.members.includes(bot.id) && html`<button type="button" class="group-reply-arrow" title=${"@" + name} aria-label=${"@" + name} onClick=${() => mentionAuthor(name)}>↩</button>`}
        ${it.live && !it.historyPart && html`<button class="group-turn-stop" type="button" disabled=${it.stopping} onClick=${() => stop(it.botId)} aria-label=${t("group.stopMember", { name })}>${it.stopping ? t("chat.composer.stopping") : t("group.stopMember", { name })}</button>`}
      </div>${(it.continuation || previousResult) && html`<small class="muted" data-group-previous=${it.live ? "progress" : "result"}>${t(it.live ? "group.previousProgress" : "group.previousResult")}</small>`}`;
      const cls = `msg-row assistant${same ? " cont" : ""}${it.live ? " live" : ""}${it.id === lastAi ? " last" : ""}`;
      if (it.kind === "error") return html`<div class=${cls} key=${it.id}>${author}<${ErrorNotice} text=${it.text} onFixKey=${() => onOpenSettings("modelflare", "account")} /></div>`;
      const parts = it.live ? null : savedGroupReplyParts(it);
      const isStopping = it.stopping || stopping;
      return html`<div class=${cls} key=${it.id} data-group-message=${it.mid} data-completion-message=${!it.live ? it.mid : undefined}>
        ${author}
        ${it.live
          ? html`<${LiveReplyTimeline} item=${it} groupView paused=${isStopping || !!connection} />`
          : html`<${SavedGroupReply} item=${it} parts=${parts} load=${loadActivity(it)} />`}
        ${(it.prompts || []).map((p) => html`<${PromptCard} key=${p.requestId} requestId=${p.requestId} fallback=${p.prompt} />`)}
        ${files(it)}
        ${it.live
          ? !it.historyPart && html`<${LiveTurnLine} item=${it} stopping=${isStopping} reconnecting=${!!connection}
              awaitingUser=${pending.some(p => p.conversationId === it.conv)} />`
          : html`<${MsgActions} text=${parts.answer} at=${it.at} />`}
      </div>`;
    };
    let prev = null;
    const saved = messages.filter((it) => it.collaborationId || !lives.some((x) => x.conv === it.conv && it.mid > x.afterMessageId));
    const list = [...saved.slice(-historyLimit), ...lives.flatMap(groupTurnSegments)].sort(groupItemOrder);
    const lastAi = messages.findLast((x) => x.kind === "msg" && x.role === "assistant")?.id;
    for (const it of list) {
      if (it.at && (!prev?.at || new Date(it.at).toDateString() !== new Date(prev.at).toDateString() || it.at - prev.at > 15 * 60_000)) {
        out.push(html`<div class="time-sep" key=${"t" + it.id}>${fmtSep(it.at)}</div>`);
        prev = null;
      }
      if (it.kind === "note") {
        out.push(html`<div class="group-note" key=${it.id} data-group-message=${it.mid}><${PeerLine} view=${view} event=${it.peerEvent} text=${it.text} /></div>`);
        prev = it;
        continue;
      }
      if (it.role === "user") {
        const cls = `msg-row user${prev?.role === "user" ? " cont" : ""}`;
        const lastUser = it.mid === latestUser?.mid;
        const hasEditor = lastUser && activeEdit?.mid === it.mid;
        out.push(html`<div class=${`${cls}${lastUser ? " last" : ""}`} key=${it.id}>
          ${hasEditor ? html`<form class="group-message-editor" onSubmit=${saveEdit}>
            <textarea ref=${editInput} rows="3" aria-label=${t("group.editMessage")} value=${activeEdit.text}
              disabled=${savingEdit} onInput=${e => { setEditing({ ...activeEdit, text: e.target.value }); readMention(e.target, "edit"); }}
              onClick=${e => readMention(e.target, "edit")} onKeyDown=${e => onKey(e, "edit")} />
            <${EditMessageFiles} files=${it.files} conv=${it.conv} edit=${activeEdit} setEdit=${setEditing} disabled=${savingEdit} />
            <div class="group-message-editor-actions">
              <button class="btn" type="button" disabled=${savingEdit} onClick=${closeEditor}>${t("common.cancel")}</button>
              <button class="btn primary" type="submit" disabled=${!editCanSend}>${t("group.editAndResend")}</button>
            </div>
          </form>` : it.text && html`<div class="msg">
            ${view && it.text.includes("@") ? view.botGroupMentionSegments(it.text, members.map(bot => bot.name))
              .map(part => part.mention ? html`<span class="group-mention">${part.text}</span>` : html`<${Linkified} text=${part.text} />`)
              : html`<${Linkified} text=${it.text} />`}
          </div>`}
          ${!hasEditor && files(it)}
          ${it.collaborationId && html`<span class="collaboration-tag">${t("group.collaboration.compose")}</span>`}
          ${lastUser && queued.length > 0 && lives.some(x => x.startedAt < it.at) && html`<small class="muted" data-group-followup-queue>${t("group.followupQueue", { names: queued.map(nameOf).join(", ") })}</small>`}
          ${!hasEditor && html`<${MsgActions} text=${it.text} at=${it.at} editedLabel=${it.editedAt ? t("group.messageEdited") : undefined}>
            ${lastUser && !it.collaborationId && !running && html`<${IconButton} icon="compose" label=${t("group.editMessage")} onClick=${() => { setMention(null); setEditing({ mid: it.mid, text: it.text, editedAt: it.editedAt ?? 0, removedFiles: [] }); }} />`}
          <//>`}
        </div>`);
        const oldReplies = previous.get(it.mid);
        if (oldReplies) out.push(html`<${PreviousReplies} key=${`previous-${it.id}-${it.editedAt}`} replies=${oldReplies} renderReply=${renderReply} />`);
      } else out.push(renderReply(it, prev, lastAi));
      prev = it;
    }
    // 等你批准或回答的，已经挂在进行中的回复上的不重复
    const shownIds = new Set(lives.flatMap((x) => x.prompts || []).map((p) => p.requestId));
    for (const p of pending) if (!shownIds.has(p.id)) out.push(html`<div class="msg-row assistant" key=${"p" + p.id}><${PromptCard} requestId=${p.id} fallback="" /></div>`);
    return {rows: out, hasEarlier: saved.length > historyLimit};
  }, [items, lives, queued, followups, pending, stopping, connection, canOpen, bots, lang, view, members, activeEdit, savingEdit, editCanSend, running, editMention, editMentionSel, group.members, mentionAuthor, historyLimit, replyModels, memberModels, defaultModel, models, reasoningEffort, modelInfo]);

  const empty = items && items.length === 0 && !lives.length;
  const chooseGroupModel = async (botId, change) => {
    if (modelWrite.current.pending) return;
    modelWrite.current = { pending: true };
    setSavingModel(true);
    let refresh = false;
    try {
      const response = await api(`/groups/${enc}/model`, { method: "PUT", body: { botId, ...change } });
      if (mounted.current) {
        const confirmed = response.memberModels?.find(row => row.botId === botId);
        const { reasoningEffort } = change;
        if (reasoningEffort && confirmed?.reasoningEffort !== reasoningEffort) throw new Error(t("models.effort.unsupported", { effort: t(`models.effort.${reasoningEffort}`) }));
        setMemberModels(response.memberModels);
        saved();
        refresh = true;
      }
    } catch (error) {
      failed(error);
      refresh = error.status === 409;
    } finally {
      modelWrite.current = { pending: false };
      if (mounted.current) {
        setSavingModel(false);
        if (refresh) void load();
      }
    }
  };
  const modelMember = members.find(bot => bot.id === modelMenu);
  const selectedModel = memberModels?.find(row => row.botId === modelMenu);
  const selectedEffective = replyModels.get(modelMenu) || modelMember?.defaultModel || defaultModel || models?.[0] || "";
  const status = (key, state, title) => html`<span class="group-work-status" data-state=${state} title=${title}>
    ${key === "backgroundWorking" || key === "backgroundExternal" ? html`<span class="group-task-light" aria-hidden="true"></span>`
      : state === "working" ? html`<${Spinner} />` : html`<span class="group-work-glyph" aria-hidden="true">${state === "waiting" ? "?" : state === "done" ? "✓" : ""}</span>`}
    <span>${t(`group.work.${key}`)}</span>
  </span>`;
  const foregroundWaiting = pending.some(row => !row.taskId && !row.ruleId && members.some(bot => bot.id === row.botId) &&
    (row.expiresAt === 0 || row.expiresAt > Date.now()));
  const foregroundStatus = !foregroundLoaded || connection || loadErr || collaborationStale ? ["chatUnknown", "idle"]
    : foregroundWaiting ? ["chatWaiting", "waiting"]
    : lives.length ? ["chatWorking", "working"]
    : queued.length ? ["chatQueued", "idle"]
    : running ? ["chatWorking", "working"] : ["chatIdle", "idle"];
  const workState = collaborationStale ? null : collaborationState;
  const checks = workState?.work?.checks;
  const backgroundStatus = backgroundStatuses(workState);
  const checkStatus = checks?.watching && checks.unverified ? ["jobPartial", "waiting"]
    : checks?.watching ? ["jobWatching", "idle"]
    : checks?.completed && !checks.unverified ? ["jobChecked", "done"] : ["jobUnknown", "idle"];
  const checkTitle = checks?.reportedAt
    ? t("group.work.jobReportedAt", { time: new Date(checks.reportedAt).toLocaleString() })
    : t("group.work.jobHint");
  const canAppendText = pendingTextReceipt.current && text.trim() && !attachments.length && !collaborationDraft;
  const voice = useVoiceInput({
    composer, scope: cacheKey,
    disabled: !!(writingMode || uploading || composer.blocked || savingModel || activeEdit || sending || memberConversation),
    onStart: () => { setMention(null); setModelMenu(null); },
    onSend: send,
    canSteer: running && !collaborationDraft && !stopping,
    sendBlocked: !!collaborationIssue,
    input: ta,
  });
  const canSend = !voice.active && !writingMode && (!!text.trim() || attachments.length > 0) && !activeEdit && !composer.blocked && !savingModel && (!sending || canAppendText) && !collaborationIssue;
  const completionResult = useCompletionResult({ messageId: resultMessageId, kind: "group", routeId: group.id, rows, loaded: !!items, scroller, stick, canOpen });

  return html`<section class=${`chat${scrolled ? " scrolled" : ""}`} data-screen="group"
    data-defer-update=${!!(running || sending || savingModel || activeEdit || savingEdit || !atBottom || writingMode || memberConversation) || undefined}
    aria-label=${group.name}>
    <header class="chat-head">
      <button type="button" class="head-bot" title=${t("group.editTitle")} onClick=${onEdit}>
        ${view ? html`<span class="orca-faces"><${view.BotGroupFaceCluster} members=${members} compact /></span>`
          : html`<${GroupAvatars} bots=${members} size=${22} />`}
        <span class="name">${room.name}</span>
        <span class="head-status">${t("office.members", { count: members.length })}</span>
      </button>
      <div class="group-work" role="status">
        ${status(...foregroundStatus)}
        <button class="group-work-open" type="button" aria-pressed=${inspectWork} title=${t("group.monitor.title")}
          onClick=${() => { setSection("background"); setContextOpen(true); }}>
          ${backgroundStatus.map(([key, state]) => status(key, state))}
          <${Icon} name="chevRight" size="xs"/>
        </button>
        ${!!(!checks || checks.watching || checks.unverified || checks.completed || backgroundStatus.some(([key]) =>
          ["backgroundWorking", "backgroundExternal", "backgroundDone", "backgroundFailed"].includes(key))) && status(...checkStatus, checkTitle)}
      </div>
      <div class="chat-head-controls">
        <${PushSwitch}/>
        <${IconButton} icon="panel" label=${t("custom.desk.context")} aria-pressed=${contextOpen} onClick=${() => setContextOpen(!contextOpen)} />
        <${RuntimeUpdate}/><${HostMemory} sample=${hostMemory} />
      </div>
    </header>
    ${modelMenu !== null && !modelMember && html`<${Popover} class="group-member-menu desk-picker" anchor=${modelButton.current} prefer="up" align="right" width=${364}
      label=${t("group.models")} onClose=${() => setModelMenu(null)}>
      <div class="group-model-heading">${t("group.chooseBot")}</div>
      <ul class="group-model-members">
        ${members.map(bot => {
          const row = memberModels?.find(row => row.botId === bot.id);
          const model = replyModels.get(bot.id) || bot.defaultModel || defaultModel || models?.[0];
          const setting = row?.persistentModels?.includes(model) ? "persistent" : row?.reasoningEffort ?? inheritedEffort;
          const {label, warning} = groupEffortLabel(model, setting, modelInfo);
          const fast = row?.fastModels?.includes(model) && modelSupportsFast(modelInfo, model);
          return html`<li key=${bot.id}><button type="button" onClick=${() => setModelMenu(bot.id)}>
            <${BotAvatar} bot=${bot} size=${24} />
            <span class="group-model-identity"><strong title=${bot.name}>${bot.name}</strong><small title=${warning || compactModel(model)}>${model ? compactModel(model) : t("group.defaultModel")}${label && " · " + label}${fast && " · Fast"}</small></span>
            <${Icon} name="chevRight" />
          </button></li>`;
        })}
      </ul>
    <//>`}
    ${modelMember && html`<${ModelPicker} workspace key=${modelMenu} anchor=${modelButton.current} prefer="up" align="right"
      member=${{ name: modelMember.name, avatar: html`<${BotAvatar} bot=${modelMember} size=${32} />`, onSwitch: () => setModelMenu("") }}
      models=${models} error=${modelsError} onRetry=${reloadModels} current=${selectedModel?.model}
      effective=${selectedEffective} scopedEffort=${selectedModel?.reasoningEffort} saving=${savingModel}
      fast=${!!selectedModel?.fastModels?.includes(selectedEffective)} onFast=${fast => chooseGroupModel(modelMenu, { fast, expectedModel: selectedEffective })}
      persistent=${!!selectedModel?.persistentModels?.includes(selectedEffective)} onPersistent=${persistent => chooseGroupModel(modelMenu, { persistent, expectedModel: selectedEffective })}
      onScopedEffort=${reasoningEffort => chooseGroupModel(modelMenu, { model: selectedModel?.model || "", reasoningEffort, expectedModel: selectedEffective })} onClose=${() => setModelMenu(null)}
      onPick=${model => chooseGroupModel(modelMenu, { model })}
      reset=${{ label: t("group.defaultModel"), onSelect: () => chooseGroupModel(modelMenu, { model: "" }) }} />`}
    <div class="chat-thread">
    <div class="chat-scroll" ref=${scroller} onScroll=${onScroll}>
      <div class=${`chat-col${items ? " ready" : ""}`} role="log" aria-live="polite" aria-busy=${running}>
        ${hasEarlier && html`<button type="button" class="chat-load-earlier" onClick=${showEarlier}>${t("custom.history.earlier")}</button>`}
        ${loadErr && html`<${Notice} tone="red" action=${html`<button type="button" class="btn" onClick=${() => load()}>${t("common.retry")}</button>`}>${t("chat.error.loadHistory", { error: loadErr })}<//>`}
        ${items === null && html`<${ChatLoading} />`}
        ${empty && html`<div class="chat-empty">
          <${GroupAvatars} bots=${members} size=${56} />
          <h2>${group.name}</h2>
          <p>${t("group.empty")}</p>
        </div>`}
        ${rows}
        ${completionResult}
      </div>
    </div>
    ${!atBottom && html`<button type="button" class="to-bottom" aria-label=${t("chat.toBottom")} onClick=${toBottom}><${Icon} name="down" size="md" /></button>`}
    </div>
    <div class="composer-dock">
      <${CollaborationStatus} groupId=${group.id} job=${collaborationJob} nameOf=${nameOf} onStop=${stopCollaboration}
        stopping=${stoppingCollaboration} stale=${collaborationStale} onRefresh=${refreshCollaboration}
        onKeyboardDismiss=${() => ta.current?.focus({ preventScroll: true })} />
      ${connection && html`<div class="chat-connection" role="status"><${Icon} name="refresh" size="sm" />
        <span>${connection === "failed" ? t("chat.attachments.connectionFailed") : connection === "confirming" ? t("custom.sync.deliveryUnknown") : t("custom.sync.reconnecting", {count: `${connection}/${connectionRetryDelays.length}`})}</span>
        ${connection === "failed" && html`<button class="btn" type="button" onClick=${() => { liveFailed.current = false; attachRef.current(); }}>${t("common.retry")}</button>`}
      </div>`}
      ${queueRows.length > 0 && html`<div class="followup-queue" aria-label=${t("chat.followup.queue")}>${queueRows.map(row => html`<div key=${row.id}><small>${nameOf(row.bot)}</small><span>${items?.find(item => item.mid === row.source)?.text || t("chat.followup.queue")}</span><button type="button" title=${MOD_ENTER} onClick=${() => promote(row.id)}>${t("chat.followup.steer")}</button></div>`)}</div>`}
      ${(lives.length > 0 || queued.length > 0) && html`<div class="group-running" role="status">
        ${lives.map((it) => html`<span key=${it.turnId}><${BotAvatar} bot=${botOf(it.botId) || { id: it.botId }} size=${18} state="working" />${nameOf(it.botId)}</span>`)}
        ${queued.length > 0 && html`<span class="muted">${t("group.queued", { names: queued.map(nameOf).join(", ") })}</span>`}
      </div>`}
      <div class="composer"
        onDragOver=${e => { if (Array.from(e.dataTransfer?.types || []).includes("Files")) e.preventDefault(); }}
        onDrop=${e => { const files = clipboardFiles(e.dataTransfer); if (files.length) { e.preventDefault(); addAttachments(files); } }}>
        <input type="file" ref=${fileInput} multiple hidden aria-label=${t("chat.attachments.add")}
          onChange=${e => { addAttachments(Array.from(e.target.files)); e.target.value = ""; }} />
        ${attachments.length > 0 && html`<div class="composer-attachments" aria-label=${t("chat.attachments.preview")}>
          ${attachments.map(item => html`<${DraftAttachmentCard} key=${item.id} item=${item} removeDisabled=${!!uploading}
            onRemove=${id => setAttachments(list => list.filter(file => file.id !== id))} />`)}
        </div>`}
        ${composer.value.recoveries.map(r => html`<div class="composer-recovery" key=${r.id} role="status">
          <div><span>${t(r.uncertain ? "custom.drafts.deliveryUncertain" : "custom.drafts.sendFailed")}</span><small>${r.text || t("custom.drafts.attachments", { count: r.attachments })}</small></div>
          ${r.collaboration && r.uncertain
            ? html`<button type="button" disabled=${sending || !!activeEdit} onClick=${() => recoverCollaboration(r.id)}>${t("group.collaboration.checkRetry")}</button>`
            : html`<button type="button" disabled=${sending || (r.collaboration ? !!(text || attachments.length || collaborationDraft) : !!collaborationDraft)}
                onClick=${async () => { if (!await composer.restore(r.id)) failed(t("chat.attachments.count")); }}>${t("custom.drafts.restore")}</button>`}
        </div>`)}
        ${uploading && html`<${UploadProgress} upload=${uploading} />`}
        ${plan && html`<${CollaborationAssignments} plan=${plan} draft=${collaborationDraft} members=${members}
          issue=${collaborationIssue ? t(`group.collaboration.${collaborationIssue}`) : ""} onAssignment=${updateAssignment} disabled=${sending} />`}
        ${voice.status}
        <div class="composer-entry">
          <button type="button" class="plus" disabled=${!!uploading || composer.blocked} aria-label=${t("chat.attachments.add")} onClick=${() => fileInput.current?.click()}><${Icon} name="plus" size="md" /></button>
        <textarea ref=${ta} rows="1" placeholder=${t(collaborationDraft ? "group.collaboration.placeholder" : "custom.desk.groupInput")} aria-label=${t("chat.composer.label")} value=${text}
          onCompositionStart=${voice.onCompositionStart} onCompositionEnd=${voice.onCompositionEnd}
          onSelect=${e => composer.rememberSelection(e.target)} onInput=${(e) => { setText(e.target.value); composer.rememberSelection(e.target); readMention(e.target); }}
          onPaste=${e => { const files = clipboardFiles(e.clipboardData); if (files.length) { e.preventDefault(); addAttachments(files); } }}
          onClick=${(e) => readMention(e.target)} onKeyDown=${voice.active && !mentionOpen ? voice.onKeyDown : onKey} />
        <div class="composer-bar">
          ${(collaborationEnabled || collaborationDraft) && html`<button class="collaboration-toggle" type="button" aria-pressed=${!!collaborationDraft}
            disabled=${sending || !!activeEdit} title=${t("group.collaboration.instructions")}
            onClick=${() => { setMention(null); setCollaboration(draft => draft ? null : { assignments: {} }); }}>${t("group.collaboration.compose")}</button>`}
          ${!collaborationDraft && members.length > 0 && html`<fieldset class="group-reply-target" disabled=${writingMode || sending || !!activeEdit}>
            ${view ? html`<${ReplyPicker} view=${view} recent=${!room.replyMode} group=${{ ...pickerRoom, saveReplyMode }} bots=${members}
              draft=${draft} onChange=${applyMode} />` : html`<button type="button" onClick=${onEdit}>${t("group.replies")}</button>`}
          </fieldset>`}
          <span class="grow"></span>
          ${voice.button}
          <button type="button" class="model-chip composer-model" ref=${modelButton} disabled=${savingModel}
          aria-haspopup="dialog" aria-expanded=${modelMenu !== null} onClick=${() => setModelMenu(modelMenu === null ? "" : null)}>
          <span class="v">${t("group.models")}</span><${Icon} name="chevDown" />
        </button>
          ${voice.sendButton}
          ${running && canSend && !collaborationDraft && html`<button type="button" class="collaboration-toggle" title=${MOD_ENTER} onClick=${() => send("steer")}>${t("chat.followup.steer")}</button>`}
          ${!voice.active && running && html`<button type="button" class="send stop" aria-label=${stopping ? t("chat.composer.stopping") : t("group.stopAll")} title=${stopping ? t("chat.composer.stopping") : t("group.stopAll")}
            disabled=${stopping} aria-busy=${stopping} onMouseDown=${(e) => e.preventDefault()} onClick=${stop}>${stopping ? html`<${Spinner} />` : html`<${Icon} name="stop" size="md" />`}</button>`}
          ${!voice.active && (!running || canSend) && html`<button type="button" class="send" aria-label=${t("chat.composer.send")} title=${t("chat.composer.sendTitle", { key: sendKey === "mod" ? MOD_ENTER : "Enter" })}
            disabled=${!canSend} onMouseDown=${(e) => e.preventDefault()} onClick=${() => send()}><${Icon} name="up" size="md" strong /></button>`}
        </div></div>
      </div>
    </div>
    ${contextOpen && html`<${GroupContext} job=${collaborationJob} members=${members} models=${replyModels} defaultModel=${defaultModel} items=${items}
      section=${section} onSection=${setSection} work=${workState?.work} unavailable=${collaborationStale || workState?.detailsUnavailable}
      onRefresh=${refreshCollaboration} onSettings=${() => onOpenSettings("background")}
      onJump=${mid => {
        const row = scroller.current?.querySelector(`[data-group-message="${mid}"]`);
        if (row) {
          stick.current = false;
          if (matchMedia("(max-width: 1099px)").matches) setContextOpen(false);
          row.scrollIntoView({block:"center",behavior:reducedMotion() ? "instant" : "smooth"});
        }
      }}
      cacheKey=${cacheKey} liveCount=${lives.length} onClose=${() => setContextOpen(false)}
      onMention=${name => { if (matchMedia("(max-width:1099px)").matches) setContextOpen(false); mentionAuthor(name); }} />`}
    ${memberConversation && html`<${ConversationSheet} key=${memberConversation.id} conv=${memberConversation} onClose=${()=>setMemberConversation(null)}/>`}
    ${mentionOpen && html`<${Popover} anchor=${mentionAnchor} prefer="up" width=${260} keepFocus label=${t("group.mentionLabel")} onClose=${() => setMention(null)}>
      <ul role="listbox" aria-label=${t("group.mentionLabel")}>
        ${mentionHits.map((o, i) => html`<li role="option" key=${o.id} aria-selected=${i === mentionSel} class=${i === Math.min(mentionSel, mentionHits.length - 1) ? "sel" : ""}
          onPointerDown=${(e) => e.preventDefault()} onPointerMove=${() => setMentionSel(i)} onClick=${() => pickMention(o)}>
          ${o.bot ? html`<${BotAvatar} bot=${o.bot} size=${20} />` : null}<span class="v">${o.name}</span>
        </li>`)}
      </ul>
    <//>`}
  </section>`;
}
