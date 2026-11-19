// UTF-16 offsets and monotone item versions match the native SSE contract.
// A snapshot repairs an interrupted connection; commands/prompts are never replayed.
export function mergeAssistantText(previous, update) {
  if(previous && update.version<=previous.version)return previous;
  const text=previous?.text??'';
  if(update.text===undefined&&update.offset>text.length)return previous??{...update,text:'',version:0};
  const {offset,delta,...rest}=update;
  return {...rest,text:update.text??text.slice(0,offset)+delta};
}
export function upsertAssistantText(messages=[],update) {
  const index=messages.findIndex(m=>m.id===update.id&&m.turnId===update.turnId);
  const previous=index<0?undefined:messages[index],next=mergeAssistantText(previous,update);
  if(previous===next)return messages;
  return (index<0?[...messages,next]:messages.map((m,i)=>i===index?next:m)).slice(-128);
}
export function visibleAssistantText(item) {
  return (item.assistantMessages||[]).filter(message=>message.text &&
    !(message.phase==='commentary'&&message.status==='complete') &&
    !(message.status==='interrupted'&&(item.interim||[]).includes(message.text)) &&
    !(message.status==='complete'&&(item.nativeReplies||[]).some(r=>r.id===message.turnId&&r.text===message.text)));
}
