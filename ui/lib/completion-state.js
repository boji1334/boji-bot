// Positive terminal evidence only: never infer goal success from idle/busy changes.
export function successfulReply(message,since=0){
  if(message?.role!=='assistant'||!message.id||!Number.isFinite(Number(message.createdAt))||Number(message.createdAt)<since)return false;
  const text=String(message.content||'').trim();
  if(!text&&!message.files?.length)return false;
  return !/^(?:⚠|\u5df2\u4e2d\u6b62|Stopped\s*\(|\u505c\u6b62\u3057\u307e\u3057\u305f|\uc911\uc9c0|\u041e\u0441\u0442\u0430\u043d\u043e\u0432\u043b\u0435\u043d\u043e)/i.test(text)&&!/(?:\uff08\u5df2\u4e2d\u6b62\uff09|\(stopped\))\s*$/i.test(text);
}
export function createCompletionTracker(){
  const tasks=new Map(),busy=new Map();
  return {
    start(botId,since){busy.set(botId,since);},
    tasks(list=[]){const events=[];for(const task of list){const previous=tasks.get(task.id);tasks.set(task.id,task.stage?.key);if(!previous||previous===task.stage?.key)continue;
      const kind=task.stage?.key==='ready'?'goal':task.stage?.group==='needs'?'attention':null;
      if(kind)events.push({id:`task:${task.id}:${task.stage.key}:${task.updatedAt||task.endedAt||0}`,botId:task.conversationId?.startsWith(task.botId + ":web:group:") ? task.conversationId.slice((task.botId+":web:").length) : task.botId,kind,taskId:task.id,title:task.title,at:task.updatedAt||task.endedAt});
    }return events;},
    agent(snapshot,now){const ids=new Set([...Object.keys(snapshot.hosts||{}),...(snapshot.busy||[])]),checks=[];
      for(const id of snapshot.busy||[])ids.add(id);
      for(const id of new Set([...busy.keys(),...ids])){const active=(snapshot.busy||[]).includes(id)||Number(snapshot.hosts?.[id]?.activeTurns)>0,previous=busy.get(id);
        if(active&&!previous)busy.set(id,now);
        else if(!active&&previous){checks.push({botId:id,since:previous-3000});busy.delete(id);}
      }return checks;},
  };
}
