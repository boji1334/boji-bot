import {useEffect,useState} from 'preact/hooks';
import {html} from './ui.js';import {ReplyProcess} from './reply-process.js';import {currentStep} from './activity.js';
import {api} from '../lib/api.js';import {activityUpdatedAt} from '../lib/task-progress.js';import {fmtClock} from '../lib/format.js';import {t} from '../lib/i18n.js';
import {refreshLivePoll,subscribeLivePoll} from '../lib/live-poll.js';
export function useRunActivity(taskId, run, interval) {
  const path = run && `/tasks/${encodeURIComponent(taskId)}/runs/${encodeURIComponent(run.id)}/activity`;
  const [snapshot, setSnapshot] = useState(null);
  const inline = run?.stepList;
  useEffect(() => {
    if (!path || inline) return;
    return subscribeLivePoll(path, signal => api(path, { signal, retryDelays: [] }), (value, error) => {
      setSnapshot(previous => ({
        path,
        steps: value?.steps ?? (previous?.path === path ? previous.steps : null),
        error: error?.message || "",
      }));
    }, { interval });
  }, [path, inline, interval]);
  const current = snapshot?.path === path && !inline ? snapshot : null;
  return {
    steps: inline ?? current?.steps ?? null,
    error: current?.error,
    retry: () => refreshLivePoll(path),
  };
}

export function CurrentTaskProgress({taskId,run}){
 const { steps, error, retry } = useRunActivity(taskId, run, 10000);
 const at=activityUpdatedAt(steps||[]),running=steps?.findLast(s=>s.status==='running');
 const current=running?.kind==='job'?[running.title,running.summary].filter(Boolean).join(' · '):currentStep(steps);
 return html`<section class="task-current-progress" aria-label=${t('custom.progress.records')}>
  <div class="task-section-label">${t('custom.progress.records')}${at>0&&html`<time title=${new Date(at).toLocaleString()}>${t('custom.progress.operationAt',{time:fmtClock(at)})}</time>`}</div>
  ${current&&html`<p class="task-current-action">${current}</p>`}
  ${error&&html`<div class="task-load-error" role="status">${t('custom.progress.refreshFailed')}<button class="text" onClick=${retry}>${t('common.retry')}</button></div>`}
  ${steps===null?html`<p class="muted">${t('common.loading')}</p>`:steps.length?html`<${ReplyProcess} steps=${steps} live />`:html`<p class="muted">${t('custom.progress.noRecords')}</p>`}
 </section>`;
}
