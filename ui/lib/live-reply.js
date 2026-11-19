// One projection for live events and reconnect snapshots. Stable identities are
// updated in place; commentary without a server identity is never deduplicated.
import { upsertInterruption } from './chat-timeline.js';
import { upsertAssistantText } from './assistant-stream.js';
export function reduceLiveReply(item, event, data) {
  switch(event) {
    case 'snapshot': return {...item,inputAcknowledged:true,text:data.text,interim:data.interim||[],assistantMessages:data.assistantMessages||[],
      ...(item.text!==data.text?{textUpdatedAt:undefined,textFinal:undefined}:{}),
      interruptions:[...(data.interruptions||[]),...(item.interruptions||[]).filter(m=>m.pending&&!(data.interruptions||[]).some(x=>x.id===m.id))],
      files:data.files||[],activity:data.steps||[],startedAt:data.startedAt};
    case 'text': return {...item,text:data.text,textFinal:data.final===true,
      textUpdatedAt:item.text!==data.text||item.textFinal!==(data.final===true)?Date.now():item.textUpdatedAt,
      ...(data.final?{assistantMessages:[]}: {})};
    case 'assistant': return {...item,assistantMessages:upsertAssistantText(item.assistantMessages,data)};
    case 'interim': return {...item,interimUpdatedAt:Date.now(),interim:[...(item.interim||[]),data.text],assistantMessages:(item.assistantMessages||[]).filter(m=>!(m.phase==='commentary'&&m.status==='complete'))};
    case 'interruption': return {...item,interruptions:upsertInterruption(item.interruptions,data)};
    case 'activity': {
      const steps=item.activity||[],index=steps.findIndex(s=>s.id===data.id);
      return {...item,activity:index<0?[...steps,data]:steps.map((s,i)=>i===index?data:s)};
    }
    case 'file': return (item.files||[]).some(f=>f.path===data.path)?item:{...item,files:[...(item.files||[]),data]};
    default: return item;
  }
}
