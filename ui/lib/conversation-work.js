import {activityUpdatedAt} from './task-progress.js';

// The conversation follows the existing executor; it never starts another one.
export function conversationWork(task,run,steps=[],now=Date.now()){
 const since=run?.startedAt||task.live?.since||run?.queuedAt||task.createdAt||0;
 const current=steps.filter(step=>!since||Number(step.at||0)>=since);
 // Model outputs may contain private reasoning. Only the existing public
 // assistant-message summary is eligible for the visible progress notes.
 const notes=[];
 for(const step of current){const text=step.kind==='model'&&step.status==='ok'?String(step.summary||'').trim():'';if(text&&!/^(?:\u8c03\u7528(?:\u4e86)?[\s:\uFF1A]|Calls?:|\u4ec5\u601d\u8003|Thinking only)/i.test(text)&&notes.at(-1)!==text)notes.push(text);}
 const reportAt=Number(task.updatedAt||0),freshReport=!!task.latest&&(!since||reportAt>=since);
 if(freshReport&&notes.at(-1)!==task.latest)notes.push(task.latest);
 const updatedAt=Math.max(activityUpdatedAt(current),freshReport?reportAt:0);
 return{since,steps:current,notes:notes.slice(-20),updatedAt,quiet:!!updatedAt&&now-updatedAt>120000,reportIsCurrent:freshReport};
}
