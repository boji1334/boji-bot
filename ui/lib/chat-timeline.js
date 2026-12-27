// Rendering projection only: canonical messages and the active native turn remain unchanged.
import { replyRange } from './reply-process.js';
export function shownText(it) {
  const before = it.interim || [];
  const rest = before.length && before.at(-1) === it.text ? before.slice(0, -1) : before;
  return [...rest, it.text].filter(Boolean).join("\n\n");
}

// Modern turns provide the persisted input ID. Older live servers delivered a
// turn before its input was written and omitted the ID even on reconnect.
function legacyInputMatches(row, turn) {
  const dt = row.at - turn.startedAt, text = String(turn.userText ?? "").trim();
  const files = turn.userFiles || [], stored = row.files || [];
  if (!Number.isFinite(dt) || dt < 0 || dt > (files.length ? 120_000 : 5_000) || files.length !== stored.length) return false;
  const actual = String(row.text ?? "").trim();
  if (!files.length) return !!text && actual === text;
  const norm = file => typeof file?.path === "string" ? file.path.replaceAll("\\", "/") : "";
  if (!files.every((f, i) => !!norm(f) && norm(f) === norm(stored[i]) && f.size === stored[i].size)) return false;
  if (actual === text) return true;
  if (text && !actual.startsWith(text + "\n")) return false;
  const refs = actual.slice(text.length).trim().split(/\r?\n/);
  return refs.length === files.length && refs.every((line, i) => line.startsWith("[") && line.endsWith("/" + norm(files[i]).split("/").at(-1) + "]"));
}

/** Read-only projection. Canonical inputs win over matching live echo rows. */
export function mergeChatItems(history, overlay, snapshots = []) {
  const saved = new Map(history.filter(row => row.role === "user" && row.mid).map(row => [row.mid, row]));
  const aliases = new Map(overlay.filter(row => row.turn && row.serverTurn).map(row => [row.turn, row.serverTurn]));
  const turnOf = row => row.serverTurn || aliases.get(row.turn) || row.turn;
  const ids = new Map(overlay.filter(row => row.role === "user" && row.mid).map(row => [turnOf(row), row.mid]));
  for (const t of snapshots) if (t.userMessageId) ids.set(t.id, t.userMessageId);
  const reserved = new Set([...ids.values(), ...snapshots.flatMap(t => (t.interruptions || []).map(m => m.messageId).filter(Boolean))]);
  const claims = new Map();
  for (const t of snapshots) {
    if (!t.id || ids.has(t.id) || t.steered || !(t.userText || t.userFiles?.length)) continue;
    const matches = [...saved.values()].filter(row => !reserved.has(row.mid) && legacyInputMatches(row, t));
    // Never coalesce equal messages from different turns or choose a nearest match.
    for (const row of matches) {
      const claim = claims.get(row.mid) || []; claim.push(matches.length === 1 ? t.id : null); claims.set(row.mid, claim);
    }
  }
  for (const [mid, turns] of claims) if (turns.length === 1 && turns[0]) ids.set(turns[0], mid);
  const extras = overlay.flatMap(row => {
    const mid = ids.get(turnOf(row)), original = saved.get(row.role === "user" ? row.mid ?? mid : mid);
    if (original && row.role === "user") return [];
    // Only align the display timestamp, never shift the true turn or tool start.
    return [original && (row.at ?? 0) < original.at ? { ...row, at: original.at } : row];
  });
  return [...history, ...extras].sort((a, b) => (a.at || 0) - (b.at || 0));
}

// Use only assistant-authored commentary. Shell output, timers and reasoning
// are not progress messages. Don't repeat an answer that is already on screen.
export function latestLiveProgress(item) {
  if (!item?.live || item.text?.trim()) return "";
  const messages = item.assistantMessages || [];
  if (messages.some(m => m.phase === "final_answer" && m.status !== "interrupted" && m.text?.trim())) return "";
  const index = (item.interim || []).findLastIndex(v => typeof v === "string" && v.trim());
  const note = item.interim?.[index]?.trim() || "";
  const stream = messages.findLast(m => m.phase === "commentary" && m.status !== "interrupted" && m.text?.trim());
  const mark = item.interimMarks?.[index]?.at ?? item.interimUpdatedAt;
  if (stream && (!note || (mark != null ? (stream.updatedAt ?? stream.timelineAt ?? stream.at ?? 0) >= mark : stream.status === "streaming"))) return stream.text.trim();
  return note;
}

/** Compact only adjacent, identical plain errors; keep every canonical record intact. */
export function collapseRepeatedErrors(items=[],protectedIds=new Set()) {
  const out=[],plain=it=>it.kind==='error'&&!it.retry&&!it.interim?.length&&!it.files?.length&&!it.interruptions?.length&&!protectedIds.has(it.id);
  for(const it of items){
    const last=out.at(-1),previous=last?.kind==='error-history'?last.items.at(-1):last;
    if(plain(it)&&previous&&plain(previous)&&it.text===previous.text&&it.at>=previous.at&&it.at-previous.at<=5*60_000){
      if(last.kind==='error-history')last.items.push(it);
      else out[out.length-1]={kind:'error-history',id:'errors-'+last.id,at:last.at,text:last.text,items:[last,it]};
    }else out.push(it);
  }
  return out;
}

export function upsertInterruption(markers = [], marker) {
  let i = markers.findIndex((m) => m.id === marker.id || m.optimisticId === marker.id);
  if (i < 0) i = markers.findIndex((m) => (m.pending || (m.optimisticId && !m.confirmed)) && m.userText === marker.userText);
  return i < 0 ? [...markers, marker] : markers.map((m, n) => n === i ? { ...m, ...marker, pending: marker.pending === true, confirmed: marker.pending !== true } : m);
}

// A tool belongs where it started. A late result updates that same row, even
// across several inputs. Older anchors use the step's original start time.
export function activityInRange(steps = [], after, before) {
  const boundary = marker => {
    const ids = marker?.activityIds && new Set(marker.activityIds);
    return step => ids ? ids.has(step.id) : step.at < marker.startedAt;
  };
  const lower = after && boundary(after), upper = before && boundary(before);
  return steps.filter(step => (!lower || !lower(step)) && (!upper || upper(step)));
}

/** Split output at explicit accepted-input anchors; never sort a whole turn by its completion time. */
export function chronologicalItems(items = []) {
  const claimed = new Set();
  const source = new Map();
  const sameUser = (it, marker) => it.kind === "msg" && it.role === "user" &&
    ((marker.messageId && it.mid === marker.messageId) || it.turn === marker.id || it.id === "u" + marker.id);
  for (const it of items) for (const marker of it.interruptions || []) {
    const user = items.find((x) => !claimed.has(x.id) && sameUser(x, marker));
    if (user) { claimed.add(user.id); source.set(marker.id, user); }
  }
  return items.flatMap((it) => {
    if (claimed.has(it.id)) return [];
    if (!it.interruptions?.length || (it.kind !== "error" && it.role !== "assistant")) return [it];
    // Errors render their previous commentary in the frozen sections, leaving the error itself at the end.
    const full = shownText(it.kind === "error" ? { ...it, text: "" } : it);
    const out = []; let offset = 0, noteOffset = 0, fileOffset = 0, at = Math.min(it.startedAt || it.at || Infinity, it.interruptions[0].startedAt), previous;
    const activity = (before) => it.activity && activityInRange(it.activity, previous, before);
    const rangeCount = (before) => {
      if(!it.steps)return 0;
      const upper=before?before.activityIds?.length:it.steps,lower=previous?previous.activityIds?.length:0;
      return upper===undefined||lower===undefined?undefined:Math.max(0,upper-lower);
    };
    for (const marker of it.interruptions) {
      const count = Math.max(0, Math.min((it.interim || []).length, marker.interimCount || 0));
      const before = (it.interim || []).slice(0, count);
      const prefix = shownText({ interim: before, text: marker.text || "" });
      // Startup placeholders can be replaced by actual output; only freeze output still present.
      const stable = full.startsWith(prefix) ? prefix : shownText({ interim: before, text: "" });
      const end = full.startsWith(stable) ? Math.max(offset, stable.length) : offset;
      const fileEnd = Math.max(fileOffset, Math.min((it.files || []).length, marker.fileCount || 0));
      const text = full.slice(offset, end).replace(/^\n+|\n+$/g, "");
      const files = (it.files || []).slice(fileOffset, fileEnd);
      const steps = activity(marker),nativeReplies=(it.nativeReplies||[]).filter(r=>r.at>=at&&r.at<marker.startedAt),assistantMessages=(it.assistantMessages||[]).filter(m=>m.at>=at&&m.at<marker.startedAt);
      if (assistantMessages.length || nativeReplies.length || text || files.length || steps?.length || rangeCount(marker)!==0) out.push({
        kind: "msg", role: "assistant", id: it.id + ":before:" + marker.id,
        text, interim: [], files, nativeReplies, assistantMessages, at, startedAt: at, turn: it.turn, serverTurn: it.serverTurn, frozen: true, continues:!!it.live, presentation:replyRange(it,offset,end),
        interimMarks: it.interimMarks?.slice(noteOffset, count), textAt: it.textAt,
        activity: steps, steps: steps?.length??rangeCount(marker), mid: it.mid,
        activityAvailable:!!it.steps&&rangeCount(marker)!==0,activityAfter:previous,activityBefore:marker,
      });
      const user = source.get(marker.id);
      out.push(user ? { ...user, files: user.files || marker.userFiles, turn: it.turn || user.turn } : {
        kind: "msg", role: "user", id: "u" + marker.id, mid: marker.messageId,
        text: marker.userText, files: marker.userFiles, localAttachments: marker.localAttachments, at: marker.startedAt, turn: it.turn,
      });
      offset = end; noteOffset = Math.max(noteOffset, count); fileOffset = fileEnd; at = marker.startedAt; previous = marker;
    }
    const steps = activity();
    out.push({ ...it, text: it.kind === "error" ? it.text : full.slice(offset).replace(/^\n+/, ""),
      interim: it.kind === "error" ? [full.slice(offset)].filter(Boolean) : [],
      interimMarks: it.interimMarks?.slice(noteOffset),
      files: (it.files || []).slice(fileOffset),assistantMessages:(it.assistantMessages||[]).filter(m=>m.at>=at),nativeReplies:(it.nativeReplies||[]).filter(r=>r.at>=at), at, startedAt: at,
      workedMs: it.workedMs && Math.max(0, it.workedMs - (at - (it.startedAt || it.at))),
      activity: steps, steps: steps ? steps.length : rangeCount(),
      activityAvailable:!!it.steps&&rangeCount()!==0,activityAfter:previous,activityBefore:undefined,
      interruptions: undefined, presentation:replyRange(it,offset,full.length) });
    return out;
  });
}
