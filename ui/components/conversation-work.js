import {useCallback,useEffect,useRef,useState} from 'preact/hooks';
import {html,Icon} from './ui.js';
import {ReplyProcess} from './reply-process.js';
import {TaskDetail} from './tasks.js';
import {currentStep} from './activity.js';
import {api} from '../lib/api.js';
import {currentTaskRun} from '../lib/task-progress.js';
import {conversationWork} from '../lib/conversation-work.js';
import {fmtClock,fmtDur} from '../lib/format.js';
import {t} from '../lib/i18n.js';

function ConversationTask({task,onChanged,onProgress}){
 const [snapshot,setSnapshot]=useState(null),[error,setError]=useState(''),[attempt,setAttempt]=useState(0),[details,setDetails]=useState(false),[now,setNow]=useState(Date.now());
 const callbacks=useRef({onChanged,onProgress}),signature=useRef('');callbacks.current={onChanged,onProgress};
 useEffect(()=>{let alive=true,flight=false,ac;
  const load=async()=>{if(flight||!alive)return;flight=true;ac=new AbortController();try{
   const d=await api(`/tasks/${encodeURIComponent(task.id)}`,{signal:ac.signal}),run=currentTaskRun(d.task,d.runs);
   const activity=run?await api(`/tasks/${encodeURIComponent(task.id)}/runs/${encodeURIComponent(run.id)}/activity`,{signal:ac.signal}):{steps:[]};
   if(!alive)return;setSnapshot({task:d.task,run,steps:activity.steps||[]});setError('');
   const key=JSON.stringify([run?.id,d.task.stage.key,d.task.updatedAt,(activity.steps||[]).map(s=>[s.id,s.status,s.updatedAt||s.at,s.ms])]);
   if(key!==signature.current){signature.current=key;callbacks.current.onProgress?.();}
   if(!['working','needs'].includes(d.task.stage.group))callbacks.current.onChanged?.();
  }catch(e){if(alive&&e.name!=='AbortError')setError(e.message);}finally{flight=false;}};
  const visible=()=>{if(document.visibilityState!=='hidden')void load();};void load();const timer=setInterval(visible,5000),tick=setInterval(()=>setNow(Date.now()),1000);window.addEventListener('online',visible);document.addEventListener('visibilitychange',visible);
  return()=>{alive=false;clearInterval(timer);clearInterval(tick);ac?.abort();window.removeEventListener('online',visible);document.removeEventListener('visibilitychange',visible);};
 },[task.id,task.live?.runId,task.stage.group,attempt]);
 const view=snapshot?.task||task,run=snapshot?.run,progress=conversationWork(view,run,snapshot?.steps||[],now),action=currentStep(progress.steps),working=view.stage.group==='working';
 return html`<section class="conversation-work" data-task-id=${task.id} aria-label=${t('custom.conversationWork.title')}>
  <header><span class=${`conversation-work-state${working?' active':''}`}><${Icon} name=${working?'clock':'alert'} size="sm"/>${view.stage.label}${progress.since?html`<span> · ${fmtDur(now-progress.since)}</span>`:''}</span><button type="button" class="text" aria-expanded=${details} onClick=${()=>setDetails(v=>!v)}>${t('custom.finish.taskDetails')}</button></header>
  <div class="conversation-work-title">${view.title}</div>
  ${progress.updatedAt>0&&html`<div class="conversation-work-updated">${t('custom.progress.operationAt',{time:fmtClock(progress.updatedAt)})}</div>`}
  ${action&&html`<div class="conversation-work-action">${action}</div>`}
  ${progress.quiet&&html`<p class="conversation-work-quiet" role="status">${t('custom.conversationWork.quiet',{time:fmtDur(now-progress.updatedAt)})}</p>`}
  ${error&&html`<div class="task-load-error" role="status">${t('custom.progress.refreshFailed')}<button class="text" onClick=${()=>setAttempt(n=>n+1)}>${t('common.retry')}</button></div>`}
  ${!snapshot&&!error?html`<p class="muted">${t('common.loading')}</p>`:!progress.steps.length&&!progress.notes.length?html`<p class="muted">${t('custom.conversationWork.noUpdates')}</p>`:html`<${ReplyProcess} notes=${progress.notes} steps=${progress.steps} live/>`}
  ${details&&html`<div class="conversation-work-detail"><${TaskDetail} task=${view} data=${undefined} origin=${false} onChanged=${onChanged} showStage/></div>`}
 </section>`;
}
export function ConversationWork({tasks=[],onChanged,onProgress}){
 const progress=useCallback(()=>onProgress?.(),[onProgress]);
 return html`${tasks.filter(task=>['working','needs'].includes(task.stage?.group)).map(task=>html`<div class="msg-row assistant conversation-work-row" key=${task.id}><${ConversationTask} task=${task} onChanged=${onChanged} onProgress=${progress}/></div>`)}`;
}
