import {useEffect,useMemo,useRef,useState} from 'preact/hooks';
import {html,Icon} from './ui.js';
import {Markdown} from './markdown.js';
import {ActivityDetails,ActivityList} from './activity.js';
import {t} from '../lib/i18n.js';
import {fmtClock} from '../lib/format.js';
import {activityGroups,operationIcon,operationLabelKey,operationFailurePreview,operationPreview,commandInput,activeExecutionId,liveReplyEntries} from '../lib/reply-process.js';

const operationPageSize = 40;
const detailStamp=step=>JSON.stringify([step.id,step.updatedAt,step.status,step.ms,step.summary]);
function CommandOutput({step}){
  const full = String(step.output || '');
  const text = String(step.outputPreview || step.outputTail || full).slice(-2000);
  const running=step.status==='running',stamp=step.updatedAt||step.at,output=useRef(null),follow=useRef(true);
  useEffect(()=>{if(follow.current&&output.current)output.current.scrollTop=output.current.scrollHeight;},[text]);
  return html`<section class=${`command-output ${step.status}`} data-command-output=${step.id} aria-label=${t('activity.commandOutput')}>
    <div class="command-output-caption"><span>${t(running?'activity.commandOutputLive':step.status==='error'?'activity.commandOutputFailed':'activity.commandOutputComplete')}</span>
      <span>${Number.isFinite(step.exitCode)?t('activity.commandExitCode',{code:step.exitCode}):''}${stamp&&html` · <time datetime=${new Date(stamp).toISOString()}>${new Date(stamp).toLocaleTimeString()}</time>`}</span></div>
    ${text?html`<pre class="selectable" ref=${output} onScroll=${e=>{const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<20;}}>${text}</pre>`:html`<div class="command-output-empty">${t(running?'activity.commandOutputWaiting':'activity.commandOutputEmpty')}</div>`}
    ${full.length > text.length && html`<details class="command-full-output"><summary>${t('activity.output')}</summary><pre class="selectable">${full}</pre></details>`}
    ${full.length <= text.length && (step.outputChars||0)>text.length&&text&&html`<div class="command-output-truncated">${t('activity.commandOutputTail')}</div>`}
  </section>`;
}
function OperationRecord({group,detail,showOutput=false,active=false,showTime=false,showToolName=false,initiallyOpen=false}){
  const [limit,setLimit]=useState(operationPageSize),[open,setOpen]=useState(initiallyOpen),[full,setFull]=useState({}),[loading,setLoading]=useState(false),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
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
  const command = group.kind === 'command';
  const previewStep = steps.at(-1);
  const preview = useMemo(() => operationPreview(previewStep), [previewStep.summary, previewStep.input, previewStep.title, previewStep.kind]);
  const summary = preview || (showToolName ? last.title : undefined);
  return html`<details class=${`process-operation ${group.kind} ${group.status}`} open=${open} data-command-id=${command ? last.id : undefined} data-execution-active=${active ? "true" : undefined} onToggle=${e=>setOpen(e.currentTarget.open)}>
    <summary title=${label}><${Icon} name=${operationIcon(group.kind)} size="sm" /><span class=${`operation-label${active?" execution-sweep":""}`}>${label}</span>
      <span class="operation-preview" title=${summary}>${summary}</span>
      ${showTime&&last.at&&html`<time class="operation-time" datetime=${new Date(last.at).toISOString()}>${new Date(last.at).toLocaleTimeString()}</time>`}
      <${Icon} name="chevRight" size="xs" class="chev" />
      ${group.status==='error'&&html`<span class="operation-error">${t('activity.failed')}${failure&&`: ${failure}`}</span>`}</summary>
    ${open&&html`<div class="operation-detail">
      ${group.steps.length>limit&&html`<button class="process-more" onClick=${()=>setLimit(n=>n+operationPageSize)}>${t('activity.olderOperations',{count:group.steps.length-limit})}</button>`}
      ${loading&&html`<span class="process-loading" role="status">${t('common.loading')}</span>`}
      ${error&&html`<div class="process-load-error" role="status">${error}<button class="process-more" onClick=${()=>setAttempt(n=>n+1)}>${t('common.retry')}</button></div>`}
      ${command && showOutput ? html`
        <${ActivityDetails} step=${{...steps[0],output:undefined,exitCode:undefined}} input=${commandInput(steps[0])} />
        <${CommandOutput} step=${steps[0]} />` :
        command ? html`<${ActivityDetails} step=${steps[0]} input=${commandInput(steps[0])} />` : html`<${ActivityList} steps=${steps} />`}
    </div>`}
  </details>`;
}

// Native prose can become a canonical interim/answer without changing
// position. Keep the Markdown subtree mounted across that handoff.
function LiveProse({row, item, current}) {
  const {message, reply} = row;
  const note = row.kind === 'note' || message?.phase === 'commentary';
  const streaming = item.live && !item.frozen && (message ? message.status === 'streaming' : row.kind === 'answer' && !item.textFinal);
  const cls = message ? 'assistant-stream '+message.phase+' '+message.status : reply ? 'native-reply' : undefined;
  return html`<section class=${cls} data-final-answer=${row.kind === "answer" && item.textFinal && !item.stopping ? "true" : undefined} data-assistant-message=${message?.id} data-native-reply=${reply?.id}>
    ${reply && html`<div class="native-reply-caption"><${Icon} name="check" size="sm" />${t('activity.nativeReplyComplete')} · ${fmtClock(reply.at)}</div>`}
    ${message && !note && html`<div class="native-reply-caption"><${Icon} name=${message.status==='complete'?'check':message.status==='interrupted'?'alert':'spark'} size="sm" />${t(message.status==='complete'?'activity.streamMessageComplete':message.status==='interrupted'?'activity.streamMessageInterrupted':'activity.streamMessageTyping')}</div>`}
    <div class=${note ? 'process-note'+(current || message ? ' current' : '') : 'msg reply-answer'} data-chat-bubble=${note && !message ? undefined : 'simple'}>
      <${Markdown} text=${message?.text ?? reply?.text ?? row.text} streaming=${streaming} />
    </div>
  </section>`;
}

// Fold only adjacent command events within the current turn segment. Prose,
 // other tools and user follow-ups keep their timeline positions.
function compactCommands(rows, mixed) {
  const result = [];
  for (const row of rows) {
    if (!row.group || (!mixed && row.group.kind !== 'command')) {
      result.push(row);
      continue;
    }
    const last = result.at(-1);
    if (last?.kind === 'commands') last.commands.push(row);
    else result.push({kind:'commands', key:row.key, commands:[row]});
  }
  return result;
}

// Keep the first visible record anchored while new stdout or commands arrive.
// Closing the batch unmounts the page, so reopening starts at the latest activity.
function CommandPage({commands, detail, paused}) {
  const [start, setStart] = useState(() => Math.max(0, commands.length - operationPageSize));
  const offset = Math.min(start, Math.max(0, commands.length - operationPageSize));
  return html`<div class="command-run-records">
    ${offset > 0 && html`<button type="button" class="process-more" onClick=${() => setStart(Math.max(0, offset - operationPageSize))}>
      ${t('activity.olderOperations', {count:offset})}
    </button>`}
    ${commands.slice(offset).map(row => html`
      <${OperationRecord} key=${row.key} group=${row.group} detail=${detail} showOutput showTime showToolName
        initiallyOpen=${commands.length===1} active=${!paused && row.group.status==='running'} />`)}
  </div>`;
}

function CommandRun({commands, detail, paused}) {
  const [open,setOpen] = useState(false);
  const running = commands.filter(row => row.group.status === 'running');
  const failures = commands.filter(row => row.group.status === 'error').length;
  const last = (running.at(-1) || commands.at(-1)).group.steps.at(-1);
  const preview = last.summary || commandInput(last) || '';
  const kinds = new Map();
  for (const {group} of commands) kinds.set(group.kind, (kinds.get(group.kind) || 0) + group.steps.length);
  const onlyCommands = kinds.size === 1 && kinds.has("command");
  const active = running.length > 0 && !paused;
  const label = onlyCommands ? t(running.length ? 'activity.commandRunActive' : 'activity.commandRunFinished', {count:commands.length}) : [...kinds].map(([kind,count]) => t(operationLabelKey({kind,status:'ok',steps:{length:count}}),{count})).join(' · ');
  return html`<details class="command-run" onToggle=${e=>setOpen(e.currentTarget.open)}>
    <summary>${active ? html`<span class="command-wave" aria-hidden="true"><i></i><i></i><i></i><i></i></span>` : html`<${Icon} name=${onlyCommands ? "code" : "sliders"} size="sm"/>`}<span class="operation-label">${label}</span>
      ${failures > 0 && html`<span class="command-failures">${t('activity.commandRunErrors',{count:failures})}</span>`}
      <span class="operation-preview" title=${preview}>${preview}</span><${Icon} name="chevRight" size="xs" class="chev"/>
    </summary>
    ${open && html`<${CommandPage} commands=${commands} detail=${detail} paused=${paused}/>`}
  </details>`;
}

export function LiveReplyTimeline({item,detail,groupView=false,paused=false}){
  // Group operations keep an individual key even when two tools of the same
  // kind finish back-to-back. An open row stays open at its original position.
  const rows=useMemo(()=>item.segmentRows ?? liveReplyEntries(item,{separateOperations:groupView}),[item,groupView]);
  const compactRows=useMemo(()=>compactCommands(rows,groupView),[rows,groupView]);
  const recentNotes=new Set(rows.filter(row=>row.kind==='note').slice(-2).map(row=>row.key));
  if(!rows.length)return null;
  return html`<section class=${`reply-process live live-reply-timeline${groupView?" group-live-timeline":""}`} aria-label=${t('activity.processRecords')}>
    <div class="process-record-list">
      ${compactRows.map(row=>row.kind==='commands'
        ? html`<${CommandRun} key=${row.key} commands=${row.commands} detail=${detail} paused=${paused || !item.live} />`
        : row.kind==='operation'
        ? html`<${OperationRecord} key=${row.key} group=${row.group} detail=${detail} showTime
          showToolName=${groupView} active=${groupView&&item.live&&!paused&&row.group.status==='running'} />`
        : html`<${LiveProse} key=${row.domKey}
            row=${row} item=${item} current=${recentNotes.has(row.key)} />`)}
    </div>
  </section>`;
}

export function ReplyProcess({notes=[],steps,count=0,load,detail,live=false,available=false,continuing=false,stopping=false,externalStatus=false,children}){
  // Only an explicit disclosure should fetch potentially large historical tool output.
  const [open, setExpanded] = useState(false);
  const [loaded,setLoaded]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(false),[attempt,setAttempt]=useState(0);
  const loader=useRef(load);loader.current=load;
  const list=steps||loaded;
  const groups=useMemo(()=>activityGroups(list||[]),[list]);
  const [limit, setLimit] = useState(operationPageSize);
  const offset = live ? 0 : Math.max(0, groups.length - limit);
  useEffect(()=>{
    if(!open||list||(!count&&!available)||!loader.current)return;
    let stopped=false;setLoading(true);setError('');
    Promise.resolve().then(()=>loader.current()).then(value=>{if(!stopped)setLoaded(value);},e=>{if(!stopped)setError(e.message);}).finally(()=>{if(!stopped)setLoading(false);});
    return()=>{stopped=true;};
  },[open,list,attempt,count,available]);
  const activeId=activeExecutionId(groups,{live:live&&!externalStatus,stopping});

  const n=list?groups.reduce((sum,g)=>sum+g.steps.length,0):count;
  const hasRecords=n>0||available&&!list;
  if(!notes.length&&!hasRecords)return children ?? null;
  return html`<section class=${`reply-process${live?' live':''}`} aria-label=${t('activity.processRecords')}>
    ${notes.map((text,i)=>html`<div class=${`process-note${live&&i>=notes.length-2?' current':''}`} key=${i}><${Markdown} text=${text} /></div>`)}
    ${children}
    ${notes.length>0&&(continuing||live&&!externalStatus)&&html`<div class="reply-execution-state" role="status">${t(live?'activity.replyStillRunning':'activity.replyContinuesBelow')}</div>`}
    ${hasRecords&&html`<div class="process-records">
      ${!live&&html`<button class="process-toggle" aria-expanded=${open} aria-label=${(n?t('activity.processCount',{count:n}):t('custom.history.records'))} onClick=${()=>setExpanded(!open)}><${Icon} name="code" size="sm" /><span>${n?t('activity.processCount',{count:n}):t('custom.history.records')}</span><${Icon} name="chevRight" size="xs" class="chev" /></button>`}
      ${(live||open)&&html`<div class="process-record-list">
        ${offset > 0 && html`<button type="button" class="process-more" onClick=${() => setLimit(n => n + operationPageSize)}>
          ${t('activity.olderOperations', {count:offset})}
        </button>`}
        ${groups.slice(offset).map(group=>html`<${OperationRecord} key=${group.id} group=${group} detail=${detail} active=${group.id===activeId} showOutput=${live && group.kind==='command'} />`)}
        ${loading&&html`<span class="process-loading" role="status">${t('common.loading')}</span>`}
        ${error&&html`<div class="process-load-error" role="status">${error}<button class="process-more" onClick=${()=>setAttempt(n=>n+1)}>${t('common.retry')}</button></div>`}
      </div>`}
    </div>`}
  </section>`;
}
