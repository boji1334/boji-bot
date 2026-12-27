// One projection for live events and reconnect snapshots. Stable identities are
// updated in place; commentary without a server identity is never deduplicated.
import { upsertInterruption } from './chat-timeline.js';
import { upsertAssistantText } from './assistant-stream.js';

const position = row => row.timelineAt ?? row.at;
const nextPosition = (item, at) => Math.max(at ?? Date.now(), (item.timelineAt ?? 0) + 0.001);

export function reduceLiveReply(item, event, data) {
  switch(event) {
    case 'snapshot': {
      const previousPositions = new Map((item.activity || []).map(step => [step.id, step.timelineAt]));
      const activity = (data.steps || []).map(step => {
        const previous = previousPositions.get(step.id);
        return previous === undefined ? step : { ...step, timelineAt: previous };
      });
      const assistantMessages = (data.assistantMessages || []).map(message => {
        const previous = item.assistantMessages?.find(row => row.id === message.id && row.turnId === message.turnId)?.timelineAt;
        return previous === undefined ? message : { ...message, timelineAt: previous };
      });
      const interimMarks = (data.interim || []).map((text, i) =>
        (item.interim?.[i] === text ? item.interimMarks?.[i] : undefined) ?? data.interimMarks?.[i]);
      const textAt = (item.text === data.text ? item.textAt : undefined) ?? data.textAt;
      const timelineAt = Math.max(data.startedAt || 0, item.timelineAt || 0, textAt || 0,
        ...activity.map(step => position(step) || 0), ...assistantMessages.map(message => position(message) || 0),
        ...interimMarks.map(mark => mark?.at || 0));
      return {...item,inputAcknowledged:true,text:data.text,interim:data.interim||[],interimMarks,assistantMessages,textAt,timelineAt,
      ...(item.text!==data.text?{textUpdatedAt:undefined,textFinal:undefined}:{}),
      interruptions:[...(data.interruptions||[]),...(item.interruptions||[]).filter(m=>m.pending&&!(data.interruptions||[]).some(x=>x.id===m.id))],
      files:data.files||[],activity,startedAt:data.startedAt};
    }
    case 'text': {
      const match = item.assistantMessages?.findLast(message => message.phase === 'final_answer' && message.text?.trim() === data.text?.trim());
      const lastInterimAt = item.interim?.at(-1) === data.text ? item.interimMarks?.at(-1)?.at : undefined;
      const textAt = data.text ? match?.timelineAt ?? lastInterimAt ?? item.textAt ?? nextPosition(item, data.at ?? match?.at) : undefined;
      return {...item,text:data.text,textAt,textFinal:data.final===true,timelineAt:Math.max(item.timelineAt ?? 0,textAt ?? 0),
        textUpdatedAt:item.text!==data.text||item.textFinal!==(data.final===true)?Date.now():item.textUpdatedAt,
        ...(data.final?{assistantMessages:[]}: {})};
    }
    case 'assistant': {
      const previous = item.assistantMessages?.find(message => message.id === data.id && message.turnId === data.turnId);
      const timelineAt = previous?.timelineAt ?? previous?.at ?? data.timelineAt ?? nextPosition(item, data.at);
      return {...item,timelineAt:Math.max(item.timelineAt ?? 0,timelineAt),
        assistantMessages:upsertAssistantText(item.assistantMessages,{...data,timelineAt})};
    }
    case 'interim': {
      const messages = item.assistantMessages || [];
      const matching = messages.findLast(message => message.phase === 'commentary' && message.status === 'complete'
        && message.text?.trim() === data.text?.trim());
      const at = matching ? position(matching) : nextPosition(item, data.at);
      return {...item,interimUpdatedAt:Date.now(),timelineAt:Math.max(item.timelineAt ?? 0,at),
        interim:[...(item.interim||[]),data.text],interimMarks:[...(item.interimMarks||[]),{at}],
        assistantMessages:messages.filter(message => message !== matching)};
    }
    case 'interruption': return {...item,interruptions:upsertInterruption(item.interruptions,data)};
    case 'activity': {
      const steps=item.activity||[],index=steps.findIndex(s=>s.id===data.id);
      const timelineAt = index < 0 ? data.timelineAt ?? nextPosition(item, data.at) : position(steps[index]) ?? nextPosition(item, data.at);
      const step = {...data,timelineAt};
      return {...item,timelineAt:Math.max(item.timelineAt ?? 0,timelineAt),
        activity:index<0?[...steps,step]:steps.map((s,i)=>i===index?step:s)};
    }
    case 'file': return (item.files||[]).some(f=>f.path===data.path)?item:{...item,files:[...(item.files||[]),data]};
    default: return item;
  }
}
