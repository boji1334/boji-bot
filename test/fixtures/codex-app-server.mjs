import readline from 'node:readline';
const send=x=>console.log(JSON.stringify(x));let seq=0;const sessions=new Map();
for await(const line of readline.createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.id===undefined)continue;let result={};
if(m.method==='initialize')result={userAgent:'codex/mock',platformFamily:'test'};
else if(m.method==='model/list')result={data:[{model:'gpt-6.3-astra',supportedReasoningEfforts:[{reasoningEffort:'persistent'}]}]};
else if(m.method==='hooks/list')result={data:[{command:'codex-hook.mjs'}]};
else if(m.method==='thread/start'){const id='native-'+(++seq);sessions.set(id,m.params);result={thread:{id}};}
else if(m.method==='thread/resume'){sessions.set(m.params.threadId,m.params);result={thread:{id:m.params.threadId}};}
else if(m.method==='skills/list')result={data:[{skills:[{name:'fixture-skill',path:'/skills/SKILL.md',enabled:true}]}]};
else if(m.method==='turn/start'){const threadId=m.params.threadId,id='turn-'+(++seq);result={turn:{id,status:'inProgress'}};send({id:m.id,result});send({method:'turn/started',params:{threadId,turn:{id}}});
if (m.params.effort === 'persistent') {
  const item = {type: 'sleep', id: 'sleep-1', durationMs: 900000};
  send({method: 'item/started', params: {threadId, item}});
  send({method: 'item/completed', params: {threadId, item}});
}
send({method:'item/started',params:{threadId,item:{type:'commandExecution',id:'call-1',command:'echo fixture',cwd:sessions.get(threadId).cwd,status:'inProgress'}}});send({method:'item/completed',params:{threadId,item:{type:'commandExecution',id:'call-1',command:'echo fixture',cwd:sessions.get(threadId).cwd,status:'completed',exitCode:0,aggregatedOutput:'fixture'}}});
send({method:'item/completed',params:{threadId,item:{type:'agentMessage',id:'msg-1',phase:'final_answer',text:'native:'+m.params.model}}});send({method:'turn/completed',params:{threadId,turn:{id,status:'completed'}}});continue;}
if(m.method==='thread/start'||m.method==='thread/resume'){
  result.reasoningEffort=m.params.model.startsWith('downgrade/')?'medium':m.params.config?.model_reasoning_effort;
}
send({id:m.id,result});}
