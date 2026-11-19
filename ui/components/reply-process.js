import {useEffect,useMemo,useRef,useState} from 'preact/hooks';
import {html,Icon} from './ui.js';
import {Markdown} from './markdown.js';
import {ActivityList} from './activity.js';
import {t} from '../lib/i18n.js';
import {activityGroups,operationIcon,operationLabelKey,operationFailurePreview,operationPreview,activeExecutionId} from '../lib/reply-process.js';

const detailStamp=step=>JSON.stringify([step.id,step.updatedAt,step.status,step.ms,step.summary]);
function CommandOutput({step}){
  const text=String(step.outputPreview??step.outputTail??step.output??'').slice(-2000);
  const running=step.status==='running',stamp=step.updatedAt||step.at,output=useRef(null),follow=useRef(true);
  useEffect(()=>{if(follow.current&&output.current)output.current.scrollTop=output.current.scrollHeight;},[text]);
  return html`<section class=${`command-output ${step.status}`} data-command-output=${step.id} aria-label=${t('activity.commandOutput')}>
    <div class="command-output-caption"><span>${t(running?'activity.commandOutputLive':step.status==='error'?'activity.commandOutputFailed':'activity.commandOutputComplete')}</span>
      <span>${Number.isFinite(step.exitCode)?t('activity.commandExitCode',{code:step.exitCode}):''}${stamp&&html` · <time datetime=${new Date(stamp).toISOString()}>${new Date(stamp).toLocaleTimeString()}</time>`}</span></div>
    ${text?html`<pre class="selectable" ref=${output} onScroll=${e=>{const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<20;}}>${text}</pre>`:html`<div class="command-output-empty">${t(running?'activity.commandOutputWaiting':'activity.commandOutputEmpty')}</div>`}
    ${(step.outputChars||0)>text.length&&text&&html`<div class="command-output-truncated">${t('activity.commandOutputTail')}</div>`}
  </section>`;
}
function OperationRecord({group,detail,showOutput=false,active=false}){
  const [limit,setLimit]=useState(40),[open,setOpen]=useState(false),[full,setFull]=useState({}),[loading,setLoading]=useState(false),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
  const loader=useRef(detail);loader.current=detail;
  const shown=group.steps.slice(-limit),missing=shown.filter(step=>step.deferred&&full[step.id]?.stamp!==detailStamp(step));
  const signature=missing.map(detailStamp).join('|');
  useEffect(()=>{
    if(!open||!signature||!loader.current)return;
    let stopped=false;const wanted=missing.map(step=>({id:step.id,stamp:detailStamp(step)}));setLoading(true);setError('');
    Promise.resolve().then(()=>loader.current(wanted.map(step=>step.id))).then(steps=>{
      if(stopped)return;
      const next={};for(const step of steps){const item=wanted.find(x=>x.id===step.id);if(item)next[step.id]={stamp:item.stamp,value:step};}
      if(!steps.length)throw Error(t('common.retry'));
      setFull(prev=>({...prev,...next}));
    }).catch(e=>{if(!stopped)setError(e.message);}).finally(()=>{if(!stopped)setLoading(false);});
    return()=>{stopped=true;};
  },[open,signature,attempt]);
  const last=group.steps.at(-1),label=t(operationLabelKey(group),{count:group.steps.length}),failure=operationFailurePreview(last);
  const steps=shown.map(step=>full[step.id]?.stamp===detailStamp(step)?full[step.id].value:step);
  return html`<details class=${`process-operation ${group.status}`} data-execution-active=${active ? "true" : undefined} onToggle=${e=>setOpen(e.currentTarget.open)}>
    <summary title=${label}><${Icon} name=${operationIcon(group.kind)} size="sm" /><span class=${`operation-label${active?" execution-sweep":""}`}>${label}</span>
      ${last.summary&&html`<span class="operation-preview" title=${last.summary}>${operationPreview(last)}</span>`}<${Icon} name="chevRight" size="xs" class="chev" />
      ${group.status==='error'&&html`<span class="operation-error">${t('activity.failed')}${failure&&`: ${failure}`}</span>`}</summary>
    ${open&&html`<div class="operation-detail">
      ${group.steps.length>limit&&html`<button class="process-more" onClick=${()=>setLimit(n=>n+40)}>${t('activity.olderOperations',{count:group.steps.length-limit})}</button>`}
      ${loading&&html`<span class="process-loading" role="status">${t('common.loading')}</span>`}
      ${error&&html`<div class="process-load-error" role="status">${error}<button class="process-more" onClick=${()=>setAttempt(n=>n+1)}>${t('common.retry')}</button></div>`}
      <${ActivityList} steps=${steps} />
    </div>`}
  </details>${showOutput&&html`<${CommandOutput} key=${last.id} step=${last} />`}`;
}

export function ReplyProcess({notes=[],steps,count=0,load,detail,live=false,available=false,continuing=false,stopping=false,externalStatus=false,children}){
  const [loaded,setLoaded]=useState(null),[open,setOpen]=useState(false),[error,setError]=useState(''),[loading,setLoading]=useState(false),[limit,setLimit]=useState(6),[attempt,setAttempt]=useState(0);
  const loader=useRef(load);loader.current=load;
  const list=steps||loaded,groups=useMemo(()=>activityGroups(list||[]),[list]);
  useEffect(()=>{
    if(!open||list||!loader.current)return;
    let stopped=false;setLoading(true);setError('');
    Promise.resolve().then(()=>loader.current()).then(value=>{if(!stopped)setLoaded(value);},e=>{if(!stopped)setError(e.message);}).finally(()=>{if(!stopped)setLoading(false);});
    return()=>{stopped=true;};
  },[open,list,attempt]);
  const activeId=activeExecutionId(groups,{live:live&&!externalStatus,stopping});
  const n=list?groups.reduce((sum,g)=>sum+g.steps.length,0):count;
  if(!notes.length&&!n&&!available)return children ?? null;
  return html`<section class=${`reply-process${live?' live':''}`} aria-label=${t('activity.processRecords')}>
    ${notes.map((text,i)=>html`<div class=${`process-note${live&&i>=notes.length-2?' current':''}`} key=${i}><${Markdown} text=${text} /></div>`)}
    ${children}
    ${notes.length>0&&(continuing||live&&!externalStatus)&&html`<div class="reply-execution-state" role="status">${t(live?'activity.replyStillRunning':'activity.replyContinuesBelow')}</div>`}
    ${(n>0||available)&&html`<div class="process-records">
      ${!live&&html`<button class="process-toggle" aria-expanded=${open} aria-label=${(n?t('activity.processCount',{count:n}):t('custom.history.records'))} onClick=${()=>setOpen(v=>!v)}><${Icon} name="code" size="sm" /><span>${n?t('activity.processCount',{count:n}):t('custom.history.records')}</span><${Icon} name="chevRight" size="xs" class="chev" /></button>`}
      ${(live||open)&&html`<div class="process-record-list">
        ${groups.length>limit&&html`<button class="process-more" onClick=${()=>setLimit(n=>n+30)}><${Icon} name="clock" size="sm" />${t('activity.olderGroups',{count:groups.length-limit})}</button>`}
        ${groups.slice(-limit).map(group=>html`<${OperationRecord} key=${group.id} group=${group} detail=${detail} active=${group.id===activeId} showOutput=${(live||continuing)&&group.kind==='command'&&(group.status==='running'||group.id===groups.findLast(g=>g.kind==='command')?.id)} />`)}
        ${loading&&html`<span class="process-loading" role="status">${t('common.loading')}</span>`}
        ${error&&html`<div class="process-load-error" role="status">${error}<button class="process-more" onClick=${()=>setAttempt(n=>n+1)}>${t('common.retry')}</button></div>`}
      </div>`}
    </div>`}
  </section>`;
}
