import {useCallback,useEffect,useRef,useState} from 'preact/hooks';
import {html,Icon} from './ui.js';
import {ReplyProcess} from './reply-process.js';
import {TaskDetail,stageLabel} from './tasks.js';
import {currentStep, useNow} from './activity.js';
import {watchTask, refreshTask} from '../lib/task-watch.js';
import {currentTaskRun} from '../lib/task-progress.js';
import {conversationWork} from '../lib/conversation-work.js';
import {fmtClock,fmtDur} from '../lib/format.js';
import {t} from '../lib/i18n.js';
import {useRunActivity} from './task-progress.js';

function ConversationTask({task,onChanged,onProgress}){
 const [snapshot, setSnapshot] = useState(null);
 const [taskError, setTaskError] = useState("");
 const [details, setDetails] = useState(false);
 const now = useNow(true);
 const callbacks = useRef({ onChanged, onProgress });
 callbacks.current = { onChanged, onProgress };
 useEffect(() => watchTask(task.id, (value, error) => {
   setTaskError(error?.message || "");
   if (!value) return;
   setSnapshot(value);
   if (!["working", "needs"].includes(value.task.stage.group)) callbacks.current.onChanged?.();
 }), [task.id]);
 const view = snapshot?.task ?? task;
 const run = currentTaskRun(view, snapshot?.runs);
 const activity = useRunActivity(task.id, run, 5000);
 const error = taskError || activity.error;
 const retry = taskError ? () => refreshTask(task.id) : activity.retry;
 const progress = conversationWork(view, run, activity.steps || [], now);
 const action = currentStep(progress.steps);
 const working = view.stage.group === "working" && !view.stage.signal;
 useEffect(() => {
   if (snapshot) callbacks.current.onProgress?.();
 }, [run?.id, view.stage.key, view.updatedAt, progress.updatedAt, progress.steps.length]);
 return html`<section class="conversation-work" data-task-id=${task.id} aria-label=${t('custom.conversationWork.title')}>
  <header><span class=${`conversation-work-state${working?' active':''}`}><${Icon} name=${view.stage.group==='working'?'clock':'alert'} size="sm"/>${stageLabel(view.stage)}${working && progress.since?html`<span> · ${fmtDur(now-progress.since)}</span>`:''}</span><button type="button" class="text" aria-expanded=${details} onClick=${()=>setDetails(v=>!v)}>${t('custom.finish.taskDetails')}</button></header>
  <div class="conversation-work-title">${view.title}</div>
  ${progress.updatedAt>0&&html`<div class="conversation-work-updated">${t('custom.progress.operationAt',{time:fmtClock(progress.updatedAt)})}</div>`}
  ${action&&html`<div class="conversation-work-action">${action}</div>`}
  ${working && progress.quiet&&html`<p class="conversation-work-quiet" role="status">${t('custom.conversationWork.quiet',{time:fmtDur(now-progress.updatedAt)})}</p>`}
  ${error&&html`<div class="task-load-error" role="status">${t('custom.progress.refreshFailed')}<button class="text" onClick=${retry}>${t('common.retry')}</button></div>`}
  ${(!snapshot || (run && activity.steps === null)) && !error?html`<p class="muted">${t('common.loading')}</p>`:!progress.steps.length&&!progress.notes.length?html`<p class="muted">${t('custom.conversationWork.noUpdates')}</p>`:html`<${ReplyProcess} notes=${progress.notes} steps=${progress.steps} live/>`}
  ${details&&html`<div class="conversation-work-detail"><${TaskDetail} task=${view} data=${undefined} origin=${false} onChanged=${onChanged} showStage/></div>`}
 </section>`;
}
export function ConversationWork({tasks=[],onChanged,onProgress}){
 const progress=useCallback(()=>onProgress?.(),[onProgress]);
 return html`${tasks.filter(task=>['working','needs'].includes(task.stage?.group)).map(task=>html`<div class="msg-row assistant conversation-work-row" key=${task.id}><${ConversationTask} task=${task} onChanged=${onChanged} onProgress=${progress}/></div>`)}`;
}
