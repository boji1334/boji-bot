// The group envelope supplies its routing turnId, not the native message's
// turnId. Use the stable first-seen timestamp for both snapshots and deltas.
import { reduceLiveReply } from './live-reply.js';
import { liveReplyEntries, replyPresentation } from './reply-process.js';
import runtimeNotices from '../locales/group-reply-notices.json' with { type: 'json' };

// Older stored turns have no outcome field: these are the runtime's own stop
// and no-text notices, not model-authored conclusions. Do not infer a final
// answer from a progress paragraph, Markdown styling, or a task-specific phrase.
const noticeForms = Object.values(runtimeNotices);
const noTextNotices = new Set(noticeForms.flatMap(form => form.noText));
const stoppedNotices = noticeForms.map(form => form.stopped);

export function savedGroupReplyParts(item) {
  const { notes, answer } = replyPresentation(item);
  const body = answer.trim();
  const isNotice = noTextNotices.has(body) || stoppedNotices.some(([start, end]) => body.startsWith(start) && body.endsWith(end));
  const hasSummary = Boolean(!item.live && body && (notes.length || item.steps > 0) && !isNotice);
  return { notes, answer, hasSummary };
}

export const groupTurnId = snapshot => snapshot.turnId ?? snapshot.id;
export const groupAssistant = message => ({ ...message, turnId: String(message.timelineAt ?? message.at) });

export function mergeGroupTurn(list, snapshot) {
  const id = groupTurnId(snapshot);
  const i = list.findIndex(item => item.turnId === id);
  const turn = liveGroupTurn(snapshot, list[i]);
  return i < 0 ? [...list, turn] : list.map((item, index) => index === i ? turn : item);
}

export function mergeGroupSnapshot(list, snapshots) {
  const previous = new Map(list.map(item => [item.turnId, item]));
  return snapshots.map(snapshot => liveGroupTurn(snapshot, previous.get(groupTurnId(snapshot))));
}

function liveGroupTurn(snapshot, previous) {
  const turnId = groupTurnId(snapshot);
  // Keep observed positions across reconnects, including on servers whose
  // snapshots do not include timelineAt, textAt or interimMarks yet.
  return reduceLiveReply({ ...previous, id: 'live' + turnId, turnId, modelPick: snapshot.modelPick ?? previous?.modelPick, stopping: !!snapshot.stopping,
    afterMessageId: snapshot.afterMessageId, botId: snapshot.botId, conv: snapshot.conversationId,
    kind: 'msg', role: 'assistant', live: true, prompts: snapshot.prompts || [], at: snapshot.startedAt,
  }, 'snapshot', { ...snapshot, assistantMessages: (snapshot.assistantMessages || []).map(groupAssistant) });
}

// A follow-up is a display boundary, not a new native turn. Capture only positions:
// never store draft text, command output, attachment paths or approval data here.
const groupRows = turn => liveReplyEntries(turn, { separateOperations: true });
const rowText = row => row.message?.text ?? row.reply?.text ?? row.text ?? '';
const firstAt = (turn, row) => row.kind === 'operation'
  ? row.group.steps[0].timelineAt ?? row.group.steps[0].at
  : row.kind === 'note' ? turn.interimMarks?.[Number(row.key.slice(5))]?.at : row.at;
const stampKey = at => 'at:' + at;
function prefixHash(text, length) {
  let h = 2166136261;
  for (let i = 0; i < length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}
function checkpoint(turn, at) {
  const marks = {};
  for (const row of groupRows(turn)) {
    const time = firstAt(turn, row);
    if (row.kind === 'operation' || Number.isFinite(time) && time >= at) continue;
    const text = rowText(row), mark = [text.length, prefixHash(text, text.length)];
    marks[row.key] = mark;
    // A native stream can be committed as an interim or final row with a new key.
    if (Number.isFinite(time)) {
      const key = stampKey(time);
      marks[key] = key in marks ? null : mark;
    }
  }
  return { marks, files: turn.files?.length || 0 };
}
function beforeLength(turn, row, cut, text) {
  const time = firstAt(turn, row);
  const mark = cut.marks[row.key] ?? cut.marks[stampKey(time)];
  // If a provider replaces instead of extending a draft, show the replacement once.
  if (row.kind === 'note' && cut.marks[row.key]?.[0] === text.length) return text.length; // An indexed interim is immutable.
  if (mark) return text.length >= mark[0] && prefixHash(text, mark[0]) === mark[1] ? mark[0] : 0;
  return Number.isFinite(time) && time < cut.at ? text.length : 0;
}
function withText(row, text) {
  return row.message ? { ...row, message: { ...row.message, text } }
    : row.reply ? { ...row, reply: { ...row.reply, text } } : { ...row, text };
}

export function groupTurnSegments(turn) {
  const cuts = turn.followups || [];
  if (!cuts.length) return [turn];
  const rows = groupRows(turn), files = turn.files || [];
  const latestCommand = rows.findLast(row => row.group?.kind === 'command')?.key;
  const parts = [null, ...cuts].map((cut, i) => ({ ...turn,
    id: cut ? `${turn.id}:after:${cut.mid}` : turn.id, at: cut?.at ?? turn.at,
    anchorMid: cut?.mid, continuation: !!cut, historyPart: i < cuts.length,
    frozen: i < cuts.length, textFinal: i === cuts.length && turn.textFinal,
    segmentRows: [], latestCommand, prompts: i === cuts.length ? turn.prompts : [],
    files: files.slice(i ? cuts[i-1].files : 0, i === cuts.length ? undefined : cuts[i].files),
  }));
  for (const row of rows) {
    if (row.kind === 'operation') {
      const time = firstAt(turn, row);
      const index = cuts.findLastIndex(cut => time >= cut.at) + 1;
      parts[index].segmentRows.push(row); // Status/output updates stay on their original command.
      continue;
    }
    const text = rowText(row);
    let from = 0;
    for (let i = 0; i < parts.length; i++) {
      const end = i === cuts.length ? text.length : Math.max(from, beforeLength(turn, row, cuts[i], text));
      if (end > from) parts[i].segmentRows.push(from || end < text.length ? withText(row, text.slice(from, end)) : row);
      from = end;
    }
  }
  return parts.filter(p => !p.historyPart || p.segmentRows.length || p.files.length);
}

export const groupItemOrder = (a, b) => (a.at || 0) - (b.at || 0)
  || (a.mid ?? a.anchorMid ?? Infinity) - (b.mid ?? b.anchorMid ?? Infinity)
  || Number(!!a.anchorMid) - Number(!!b.anchorMid);

export function createGroupFollowups(groupId, storage) {
  const key = 'boji:group-followups:1:' + groupId;
  let users = [], pendingPost, localMid, turns = {}, receipts = {};
  try {
    storage ??= globalThis.sessionStorage;
    const stored = JSON.parse(storage?.getItem(key) || 'null');
    if (stored?.turns && stored?.receipts) ({ turns, receipts } = stored);
  } catch { /* Storage can be disabled. The open page still works. */ }
  const save = () => {
    turns = Object.fromEntries(Object.entries(turns).slice(-8));
    receipts = Object.fromEntries(Object.entries(receipts).slice(-200));
    try {
      const encoded = JSON.stringify({ turns, receipts });
      if (encoded.length <= 192000) storage?.setItem(key, encoded);
      else storage?.removeItem(key);
    } catch { /* Best effort across refresh, never required for delivery. */ }
  };
  return {
    beforePost(list, after, text) {
      pendingPost = list.length ? { after, length: text.length, hash: prefixHash(text, text.length), cuts: new Map(list.map(t => [t.turnId, checkpoint(t, Infinity)])) } : null;
      localMid = undefined;
    },
    history(items) {
      users = items.filter(m => m.role === 'user' && !m.supersededBy);
      if (pendingPost && !localMid) localMid = users.find(m => m.mid > pendingPost.after && m.text?.length === pendingPost.length && prefixHash(m.text, m.text.length) === pendingPost.hash)?.mid;
    },
    observe(list) {
      let dirty = false;
      const result = list.map(turn => {
        const anchors = users.filter(m => m.at > turn.startedAt);
        if (!anchors.length) return turn;
        const known = turn.followups ?? turns[turn.turnId] ?? [];
        const cuts = anchors.map(user => {
          const old = known.find(c => c.mid === user.mid);
          if (old) return old;
          dirty = true;
          return { mid: user.mid, at: user.at, ...(user.mid === localMid && pendingPost?.cuts.get(turn.turnId) || checkpoint(turn, user.at)) };
        });
        turns[turn.turnId] = cuts;
        return { ...turn, followups: cuts };
      });
      if (localMid) { pendingPost = null; localMid = undefined; }
      if (dirty) save();
      return result;
    },
    // Use the turn's conversation watermark and the next turn's watermark, not
    // whichever user happens to be directly above the receipt. Ambiguous legacy
    // results are left unlabelled rather than attributed to the wrong request.
    settle(turn, history, neighbors) {
      const cuts = turn.followups ?? turns[turn.turnId];
      if (!cuts?.length) return;
      const upper = Math.min(Infinity, ...neighbors.filter(n => n.conv === turn.conv && n.startedAt > turn.startedAt)
        .map(n => n.afterMessageId).filter(Number.isFinite));
      const candidates = history.filter(m => m.conv === turn.conv && m.mid > turn.afterMessageId && m.mid <= upper
        && (m.role === 'assistant' || m.kind === 'error') && !m.collaborationId && !m.supersededBy && m.at >= cuts[0].at);
      const exact = candidates.filter(m => m.text === turn.text && !!turn.text);
      for (const m of Number.isFinite(upper) ? candidates : exact.length === 1 ? exact : candidates.length === 1 ? candidates : []) receipts[m.mid] = cuts[0].mid;
      delete turns[turn.turnId]; save();
    },
    previousResult(item) {
      return !!receipts[item.mid] || !!item.groupSourceId && users.some(u => u.mid > item.groupSourceId && u.mid < item.mid);
    },
  };
}
