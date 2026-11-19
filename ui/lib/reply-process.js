// A display projection of genuine activity records. Never infer actions from prose.
export function operationKind(step) {
  if(step.kind!=='tool')return step.kind==='model'?'model':step.kind;
  const name=String(step.title||'').toLowerCase().replace(/[^a-z0-9]/g,'_');
  if(/apply_patch|filechange|edit_file|write_file|replace_in_file/.test(name))return 'edit';
  if(/view_image|imageview|image_view|open_image/.test(name))return 'image';
  if(/websearch|web_search|browse|fetch_url/.test(name))return 'web';
  if(/read_file|read_text|list_directory|search_file/.test(name))return 'read';
  if(/bash|shell|exec_command|commandexecution|terminal|^exec$/.test(name))return 'command';
  return 'tool';
}
export function activityGroups(steps=[]) {
  const groups=[];
  for(const step of steps){
    const kind=operationKind(step);if(kind==='model'||kind==='steer')continue;
    const last=groups.at(-1),status=step.status||'ok';
    if(last&&last.kind===kind&&status==='ok'&&last.status==='ok')last.steps.push(step);
    else groups.push({id:step.id,kind,status,steps:[step]});
  }
  return groups;
}
export const operationIcon = kind => ({command:'code',edit:'compose',image:'eye',web:'globe',read:'file',subagent:'chat',retry:'refresh',error:'alert',compact:'database',job:'clock',skill:'file'})[kind]||'sliders';
// The summary is only a view: retain exact arguments/output in the expandable row.
export function operationPreview(step){
  const raw=String(step.summary||'').trim();
  if(operationKind(step)!=='command')return raw;
  // The full argument record retains the user command when transport summaries
  // only contain a truncated codex-command launcher. Decode for display only.
  try{
    const input=typeof step.input==='string'?JSON.parse(step.input):step.input;
    const source=String(input?.command||input?.cmd||'');
    const encoded=source.length<262144&&source.match(/codex-command\.mjs['"]?\s+['"]([A-Za-z0-9+/=]{16,131072})['"]/);
    if(encoded){const bytes=Uint8Array.from(atob(encoded[1]),c=>c.charCodeAt(0)),payload=JSON.parse(new TextDecoder().decode(bytes));if(typeof payload.command==='string'&&payload.command.trim())return payload.command.trim().replace(/\s+/g,' ');}
  }catch{/* Malformed or older records keep their exact summary fallback. */}
  const command=raw.match(/(?:^|\s)-(?:Command|c)\s+([\s\S]+)/i);
  if(command)return command[1].replace(/^['"]|['"]$/g,'').trim();
  return raw;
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
