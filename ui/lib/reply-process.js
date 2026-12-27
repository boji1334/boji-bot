import { visibleAssistantText } from './assistant-stream.js';

// A display projection of genuine activity records. Never infer actions from prose.
export function operationKind(step) {
  if(step.kind!=='tool')return step.kind==='model'?'model':step.kind;
  const name=String(step.title||'').toLowerCase().replace(/[^a-z0-9]/g,'_');
  if(/apply_patch|filechange|edit_file|write_file|replace_in_file/.test(name))return 'edit';
  if(/view_image|imageview|image_view|open_image/.test(name))return 'image';
  if(/websearch|web_search|browse|fetch_url/.test(name))return 'web';
  if(/read_file|read_text|list_directory|search_file/.test(name))return 'read';
  if(/bash|shell|pwsh|powershell|exec_command|commandexecution|terminal|^exec$/.test(name))return 'command';
  return 'tool';
}
export function activityGroups(steps=[], { separateOperations = false } = {}) {
  const groups=[];
  for(const step of steps){
    const kind=operationKind(step);if(kind==='model'||kind==='steer')continue;
    const last=groups.at(-1),status=step.status||'ok';
    if(!separateOperations&&kind!=='command'&&last&&last.kind===kind&&status==='ok'&&last.status==='ok')last.steps.push(step);
    else groups.push({id:step.id,kind,status,steps:[step]});
  }
  return groups;
}
export const operationIcon = kind => ({command:'code',edit:'compose',image:'eye',web:'globe',read:'file',subagent:'chat',retry:'refresh',error:'alert',compact:'database',job:'clock',skill:'file'})[kind]||'sliders';
export function commandInput(step){
  try{
    const input=JSON.parse(step.input);
    const command=input?.command??input?.cmd;
    if(typeof command==='string')return command;
  }catch{/* Some saved inputs are excerpts. */}
  return step.input;
}
// The connector passes the original UTF-8 command in a base64 JSON argument.
// Decode only that launcher for display. The expandable record stays verbatim.
export function operationPreview(step) {
  const summary = step.summary || "";
  if (operationKind(step) !== "command") return summary;
  if (step.input?.includes?.("codex-command.mjs")) {
    const launcher = commandInput(step);
    const encoded = typeof launcher === "string" &&
      launcher.match(/(?:^|[\\/\s'"])codex-command\.mjs['"]?\s+['"]?([A-Za-z0-9+/=_-]+)['"]?\s*$/i)?.[1];
    if (encoded && encoded.length <= 262144) {
      try {
        const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
        const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        const { command } = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        if (typeof command === "string" && command.trim()) return command;
      } catch {
        return summary;
      }
    }
  }
  const invocation = summary.match(/^\s*(?:"[^"]*[\\/]|"?)\b(?:powershell|pwsh)(?:\.exe)?"?\s+(?:-\w+\s+)*?-command\s+(.+)$/is);
  return invocation ? invocation[1].replace(/^"([\s\S]*)"$/, "$1") : summary;
}
// Keep the full output in ActivityList; only preview this operation's own failure.
export function operationFailurePreview(step) {
  if(step.status!=='error')return '';
  const text=String(step.output||'').replace(/\s+/g,' ').trim();
  return text.length>180?text.slice(0,180)+'…':text;
}
export function operationLabelKey(group) {
  const known=['command','edit','image','web','read','subagent','retry','error','compact','job','skill'];
  return `activity.operations.${known.includes(group.kind)?group.kind:'tool'}${group.status==='running'?'Running':group.steps.length===1?'One':'Many'}`;
}
export function replyPresentation(item) {
  if(item.presentation)return item.presentation;
  const before=item.interim||[],notes=before.at(-1)===item.text?before.slice(0,-1):before;
  return {notes:notes.filter(Boolean),answer:item.kind==='error'?'':item.text||''};
}

export function liveReplyEntries(item, { separateOperations = false } = {}) {
  const { notes, answer } = replyPresentation(item);
  const entries = notes.map((text, index) => ({
    kind: 'note', key: 'note:' + index, text, at: item.interimMarks?.[index]?.at ?? item.startedAt ?? 0
  }));
  for (const step of item.activity || []) {
    entries.push({ kind: 'step', step, at: step.timelineAt ?? step.at ?? 0 });
  }
  for (const message of visibleAssistantText(item)) {
    entries.push({ kind: 'assistant', key: 'assistant:' + message.turnId + ':' + message.id,
      message, at: message.timelineAt ?? message.at });
  }
  for (const reply of item.nativeReplies || []) {
    if (reply.text === answer) continue;
    const match = item.assistantMessages?.find(message => message.turnId === reply.id && message.text === reply.text);
    entries.push({ kind: 'native', key: 'native:' + reply.id, reply, at: match?.timelineAt ?? match?.at ?? reply.at });
  }
  if (answer) entries.push({ kind: 'answer', key: 'answer', text: answer, at: item.textAt ?? Infinity });

  entries.sort((a, b) => a.at - b.at);
  const positions = new Map();
  for (const row of entries) if (row.kind !== 'step') positions.set(row.at, (positions.get(row.at) || 0) + 1);
  const rows = [];
  let steps = [];
  const flushSteps = () => {
    for (const group of activityGroups(steps, { separateOperations })) rows.push({ kind: 'operation', key: 'operation:' + group.id, group });
    steps = [];
  };
  for (const entry of entries) {
    if (entry.kind === 'step') steps.push(entry.step);
    else {
      flushSteps();
      // Native and canonical records share a first-seen position on handoff.
      const domKey = Number.isFinite(entry.at) && positions.get(entry.at) === 1 ? 'prose:' + entry.at : entry.key;
      rows.push({ ...entry, domKey });
    }
  }
  flushSteps();
  return rows;
}
// Retain progress/final distinctions while existing input-anchor projection slices text.
export function replyRange(item,start,end) {
  const view=replyPresentation(item),parts=[...view.notes.map(text=>({text,note:true})),...(view.answer?[{text:view.answer,note:false}]:[])];
  const notes=[];let answer='',offset=0;
  for(const part of parts){
    const text=part.text.slice(Math.max(0,start-offset),Math.max(0,Math.min(part.text.length,end-offset)));
    if(text){if(part.note)notes.push(text);else answer=text;}
    offset+=part.text.length+2;
  }
  return {notes,answer};
}

// Highlight only genuine current activity, never a finished/history record.
export function activeExecutionId(groups, { live = false, stopping = false } = {}) {
  return live && !stopping ? groups.findLast(group => group.status === "running")?.id : undefined;
}
