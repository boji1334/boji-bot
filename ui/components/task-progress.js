import {useEffect,useState} from 'preact/hooks';
import {html} from './ui.js';import {ReplyProcess} from './reply-process.js';import {currentStep} from './activity.js';
import {api} from '../lib/api.js';import {activityUpdatedAt} from '../lib/task-progress.js';import {fmtClock} from '../lib/format.js';import {t} from '../lib/i18n.js';
export function CurrentTaskProgress({taskId,run}){
 const [steps,setSteps]=useState(run.stepList||null),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 useEffect(()=>{
  if(run.stepList){setSteps(run.stepList);return;}
  let alive=true,flight=false,ac;
  const load=async()=>{
   if(flight)return;flight=true;ac=new AbortController();
   try{const d=await api(`/tasks/${encodeURIComponent(taskId)}/runs/${encodeURIComponent(run.id)}/activity`,{signal:ac.signal});if(alive){setSteps(d.steps||[]);setError('');}}
   catch(e){if(alive&&e.name!=='AbortError')setError(e.message);}finally{flight=false;}
  };
  void load();const timer=setInterval(()=>{if(document.visibilityState!=='hidden')void load();},10000);
  return()=>{alive=false;clearInterval(timer);ac?.abort();};
 },[taskId,run.id,revision]);
 const at=activityUpdatedAt(steps||[]),running=steps?.findLast(s=>s.status==='running');
 const current=running?.kind==='job'?[running.title,running.summary].filter(Boolean).join(' · '):currentStep(steps);
 return html`<section class="task-current-progress" aria-label=${t('custom.progress.records')}>
  <div class="task-section-label">${t('custom.progress.records')}${at>0&&html`<time title=${new Date(at).toLocaleString()}>${t('custom.progress.operationAt',{time:fmtClock(at)})}</time>`}</div>
  ${current&&html`<p class="task-current-action">${current}</p>`}
  ${error&&html`<div class="task-load-error" role="status">${t('custom.progress.refreshFailed')}<button class="text" onClick=${()=>setRevision(n=>n+1)}>${t('common.retry')}</button></div>`}
  ${steps===null?html`<p class="muted">${t('common.loading')}</p>`:steps.length?html`<${ReplyProcess} steps=${steps} live />`:html`<p class="muted">${t('custom.progress.noRecords')}</p>`}
 </section>`;
}
