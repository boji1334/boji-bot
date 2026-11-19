// Project recorded execution only. A task being open does not prove GPU activity.
export function currentTaskRun(task,runs=[]){
 const live=runs.find(r=>r.id===task.live?.runId&&r.state!=='ended');
 return live||runs.filter(r=>['running','settling','queued'].includes(r.state)).sort((a,b)=>(b.startedAt||b.queuedAt||0)-(a.startedAt||a.queuedAt||0))[0]||null;
}
export function activityUpdatedAt(steps=[]){
 return steps.reduce((n,s)=>Math.max(n,Number(s.updatedAt||0),Number(s.at||0)+(s.status==='running'?0:Math.max(0,Number(s.ms||0)))),0);
}
