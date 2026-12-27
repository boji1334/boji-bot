import {useRef,useState} from 'preact/hooks';
import {html,Icon,Portal,Sheet} from './ui.js';
import {TaskDetail,stageDot,stageLabel} from './tasks.js';
import {t} from '../lib/i18n.js';
import {fmtClock} from '../lib/format.js';
export function RunOverview({tasks=[],onChanged}) {
  const [opened,setOpened]=useState(null);
  const trigger=useRef(null);
  const close=()=>{setOpened(null);requestAnimationFrame(()=>trigger.current?.focus({preventScroll:true}));};
  const active=tasks.filter(task=>['working','needs'].includes(task.stage?.group));
  if(!active.length&&!opened)return null;
  const task=active.find(task=>task.stage.group==='needs')||active[0];
  const detail=opened&&(tasks.find(item=>item.id===opened.id)||opened);
  return html`${task&&html`<div class="run-overview" role="status" aria-label=${t('custom.workbench.taskStatus')}>
    <button type="button" class="run-overview-trigger" data-task-id=${task.id} aria-label=${t('custom.workbench.inspect')+' · '+task.title} aria-haspopup="dialog" aria-expanded=${detail?.id===task.id} onClick=${e=>{trigger.current=e.currentTarget;setOpened(task);}}>
      <span class=${`dot ${stageDot(task.stage)}`} aria-hidden="true"></span>
      <span class="run-overview-sub" title=${task.title}>${task.title}</span><span class="run-overview-state">${stageLabel(task.stage)}</span>
      <${Icon} name="chevRight" size="sm" />
    </button>
    <div class="run-overview-latest"><span class="run-overview-updated">${task.updatedAt?t('custom.progress.updatedAt',{time:fmtClock(task.updatedAt)}):t('custom.finish.latest')}</span><span title=${task.latest||''}>${task.latest||t('custom.progress.noReport')}</span></div>
  </div>`}
  ${detail&&html`<${Portal}><div class="task-dialog-root"><${Sheet} title=${detail.title} onClose=${close}>
    <div class="sheet-body">
      ${active.length>1&&html`<label class="task-switcher">${t('custom.finish.otherTasks')}<select class="field" value=${detail.id} onChange=${e=>setOpened(active.find(item=>item.id===e.target.value)||detail)}>${active.map(item=>html`<option value=${item.id}>${item.title}</option>`)}</select></label>`}
      <${TaskDetail} key=${detail.id} task=${detail} onChanged=${onChanged} showStage />
    </div>
  <//></div><//>`}`;
}
