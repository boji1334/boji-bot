import {useEffect,useMemo,useRef,useState} from 'preact/hooks';
import {html,Icon,IconButton} from './ui.js';
import {t} from '../lib/i18n.js';
import {fmtClock,fmtDur} from '../lib/format.js';
import {percent,memory,gpuValue,gpuLoadTrend,nvtopRows,nvtopPaths,botAllocations} from '../lib/gpu.js';
import {usePresence} from '../design/motion.js';
import {subscribeLivePoll} from '../lib/live-poll.js';
import {gpuStatusReader} from '../lib/gpu-status.js';
let remembered=null;
const ratio=(used,total)=>Number.isFinite(used)&&total>0?Math.min(100,used/total*100):null;
function Chart({gpu,history}){
 const paths=nvtopPaths(history,gpu);
 const end=history.at(-1)?.at;
 return html`<figure class="nv-chart" aria-label=${t('custom.gpu.trend')+' · GPU '+gpu.index}>
  <div class="nv-chart-scale" aria-hidden="true"><span>100%</span><span>50%</span><span>0%</span></div>
  <div class="nv-plot">
   <svg viewBox="0 0 600 200" preserveAspectRatio="none" role="img" aria-label=${`GPU ${gpu.index}: ${percent(gpu.utilization)}, MEM ${percent(ratio(gpu.memoryUsedMiB,gpu.memoryTotalMiB))}`}>
    <path class="nv-gridline" d="M0 1H600 M0 100H600 M0 199H600"/>
    <path class="nv-gpu-line" d=${paths.gpu}/><path class="nv-memory-line" d=${paths.memory}/>
   </svg>
   ${!paths.gpu&&!paths.memory&&html`<span class="nv-chart-pending">${t('custom.gpu.trendPending')}</span>`}
  </div>
  <figcaption><span>${end?fmtClock(end-360000):'—'}</span><span class="nv-raw-legend"><i/>GPU <i/>MEM</span><span>${end?fmtClock(end):'—'}</span></figcaption>
 </figure>`;
}
function LoadTrend({trend,uuid}){
 const {segments,tip}=trend;
 const fillId='nv-spark-fill-'+uuid;
 return html`<span class="nv-spark-frame" aria-hidden="true">
  <span class="nv-spark-scale"><span>100%</span><span>0%</span></span>
  <span class="nv-spark">
  <svg viewBox="0 0 100 40" preserveAspectRatio="none">
   <defs><linearGradient id=${fillId} x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox"><stop offset="0" stop-color="currentColor" stop-opacity=".21"/><stop offset="1" stop-color="currentColor" stop-opacity=".015"/></linearGradient></defs>
   <path class="nv-spark-bounds" d="M2 3H98 M2 37H98"/>
   ${segments.map((s,i)=>html`<g key=${i}><path class="nv-wave-area" fill=${'url(#'+fillId+')'} d=${s.area}/><path class="nv-wave-line" d=${s.line}/></g>`)}
  </svg>
  ${tip!==null&&html`<i class="nv-wave-tip" style=${{top:(tip*2.5)+'%'}}/>`}
  ${!segments.length&&html`<span class="nv-spark-empty">${t('custom.gpu.trendPending')}</span>`}
 </span></span>`;
}
function Device({gpu,history,selected,onSelect,allocations}){
 const [expanded,setExpanded]=useState(false);
 const {mounted}=usePresence(expanded,'--dur-slow');
 const usage=ratio(gpu.memoryUsedMiB,gpu.memoryTotalMiB);
 const power=Number.isFinite(gpu.powerLimitWatts)
  ? `${gpuValue(gpu.powerWatts,'')} / ${Math.round(gpu.powerLimitWatts)} W`
  : gpuValue(gpu.powerWatts,' W');
 const detailId='gpu-detail-'+gpu.uuid;
 const trend=useMemo(()=>gpuLoadTrend(history,gpu.uuid),[history,gpu.uuid]);
 return html`<article class=${`nv-device${selected?' selected':''}`} style=${{'--entry-order':Math.min(3,gpu.index)}}>
  <button type="button" class="nv-device-select" aria-label=${t('custom.gpu.filterCard',{index:gpu.index})} title=${t('custom.gpu.filterCard',{index:gpu.index})} aria-pressed=${selected} onClick=${onSelect}>
   <span><strong>GPU ${gpu.index}</strong><span class="nv-model">${gpu.name}</span>${gpu.unavailable&&html`<span class="nv-model nv-hot">${t('custom.gpu.sampleUnavailable')}</span>`}</span>
   <span class="nv-device-filter">${t('custom.gpu.processShort')}<${Icon} name=${selected?'check':'chevRight'} size="xs"/></span>
  </button>
  <div class="nv-load-summary">
   <div class="nv-load-number"><span class="nv-measure">${t('custom.gpu.utilization')}</span>
    <strong class="nv-meter-value">${Number.isFinite(gpu.utilization)?Math.round(gpu.utilization):'—'}${Number.isFinite(gpu.utilization)&&html`<small>%</small>`}</strong>
   </div>
   <button type="button" class="nv-trend-toggle" aria-expanded=${expanded} aria-controls=${detailId}
    aria-label=${t('custom.gpu.rawHistory',{index:gpu.index})} aria-describedby=${detailId+'-peak'} title=${t('custom.gpu.rawHistory',{index:gpu.index})} onClick=${()=>setExpanded(v=>!v)}>
    <${LoadTrend} trend=${trend} uuid=${gpu.uuid}/>
    <span class="nv-spark-caption" id=${detailId+'-peak'}>${t('custom.gpu.sixMinutePeak',{value:percent(trend.peak)})}<${Icon} name="chevDown" size="xs"/></span>
   </button>
  </div>
  <div class="nv-detail-reveal" id=${detailId} data-open=${String(expanded)} aria-hidden=${String(!expanded)}><div>
   ${mounted&&html`<${Chart} gpu=${gpu} history=${history}/>`}
  </div></div>
  <div class="nv-memory">
   <div class="nv-memory-label"><span>${t('custom.gpu.vram')} <strong>${percent(usage)}</strong></span><span>${memory(gpu.memoryUsedMiB)} / ${memory(gpu.memoryTotalMiB)}</span></div>
   <div class="nv-memory-track" role="meter" aria-label=${t('custom.gpu.memoryUsage')} aria-valuemin="0" aria-valuemax="100" aria-valuenow=${usage??undefined} aria-valuetext=${percent(usage)}>
    <span style=${{transform:'scaleX('+(usage??0)/100+')'}}/>
   </div>
  </div>
  ${allocations?.size > 0 && html`<ul class="nv-bot-load" aria-label=${t('custom.gpu.botMemory')}>
   ${[...allocations].map(([tag, allocation]) => html`<li key=${tag}>
    <span title=${allocation.name}>Bot · ${allocation.name}</span>
    <strong>${memory(allocation.memoryMiB)}</strong>
   </li>`)}
  </ul>`}
  <dl class="nv-vitals">
   <div><dt>${t('custom.gpu.temp')}</dt><dd class=${gpu.temperature>=85?'nv-hot':''}>${gpuValue(gpu.temperature,'°C')}</dd></div>
   <div><dt>${t('custom.gpu.fan')}</dt><dd>${percent(gpu.fan)}</dd></div>
   <div><dt>${t('custom.gpu.power')}</dt><dd>${power}</dd></div>
  </dl>
 </article>`;
}
function KeepScreenOn(){
 const [wanted,setWanted]=useState(false),[mode,setMode]=useState('off');
 useEffect(()=>{
  if(!wanted)return;
  let active=true,lock=null,pending=false;
  async function acquire(){
   if(!active||(lock&&!lock.released)||pending||document.visibilityState!=='visible')return;
   pending=true;
   try{
    const sentinel=await navigator.wakeLock.request('screen');
    if(!active){await sentinel.release();return;}
    lock=sentinel;
    setMode('on');
    sentinel.addEventListener('release',()=>{
     if(!active||lock!==sentinel)return;
     lock=null;
     if(document.visibilityState==='visible'){setWanted(false);setMode('unavailable');}
     else setMode('off');
    },{once:true});
   }catch{if(active){setMode('unavailable');setWanted(false);}}
   finally{pending=false;}
  }
  void acquire();
  document.addEventListener('visibilitychange',acquire);
  return()=>{active=false;document.removeEventListener('visibilitychange',acquire);if(lock)void lock.release().catch(()=>{});};
 },[wanted]);
 if(!navigator.wakeLock)return null;
 const key=mode==='on'?'screenOn':mode==='unavailable'?'screenDenied':'keepScreenOn';
 return html`<button type="button" class="nv-watch-action" aria-pressed=${mode==='on'} onClick=${()=>{setMode('off');setWanted(v=>!v);}}><${Icon} name="sun" size="sm"/>${t(`custom.gpu.${key}`)}</button>`;
}
export function GpuDashboard({bots}){
 const[data,setData]=useState(remembered),[failure,setFailure]=useState(false),[epoch,setEpoch]=useState(0),[clock,setClock]=useState(Date.now()),[gpu,setGpu]=useState('all'),[search,setSearch]=useState(''),[sort,setSort]=useState('device'),[selected,setSelected]=useState(null),[expanded,setExpanded]=useState(null),[busy,setBusy]=useState(false),[paused,setPaused]=useState(false);
 const [botsOnly, setBotsOnly] = useState(false);
 const sortControl = useRef(null), searchControl = useRef(null), root = useRef(null);
 useEffect(()=>{
  if(paused){setBusy(false);return;}
  const read=gpuStatusReader();
  const load = signal => read(AbortSignal.any([signal, AbortSignal.timeout(8000)]));
  const onData = (value, error) => {
   setBusy(false);
   if (error) {
    if (error.name !== 'AbortError') setFailure(true);
    return;
   }
   remembered = { ...value, fetchedAt: Date.now() };
   setClock(remembered.fetchedAt);
   setData(remembered);
   setFailure(false);
  };
  setBusy(true);
  return subscribeLivePoll('gpu-dashboard', load, onData, { interval: 3000 });
 }, [epoch, paused]);
 // Avoid redrawing every live chart once per second just to detect a stale sample.
 useEffect(() => {
  if (paused || !data?.snapshot || !data.receivedAt) return;
  const remaining = 12001 - (data.now - data.receivedAt + Date.now() - data.fetchedAt);
  const tick = setTimeout(() => {
   if (document.visibilityState !== 'hidden') setClock(Date.now());
  }, remaining > 0 && !failure ? remaining : 1000);
  return () => clearTimeout(tick);
 }, [data, clock, paused, failure]);
 const snapshot=data?.snapshot,gpus=useMemo(()=>[...(snapshot?.gpus||[])].sort((a,b)=>a.index-b.index),[snapshot?.gpus]),age=data?.receivedAt?Math.max(0,(data.now-data.receivedAt)+(clock-data.fetchedAt)):Infinity,stale=!!snapshot&&(failure||data.stale||age>12000),live=!!snapshot&&!stale&&!paused&&data.state==='live',state=paused?'paused':failure?(snapshot?'stale':'error'):stale?'stale':data?.state||'connecting';
 const allRows = useMemo(() => nvtopRows(gpus, { bots }), [gpus, bots]);
 const byDevice = useMemo(() => botAllocations(allRows), [allRows]);
 const rows = useMemo(() => {
  const filtered = gpu === 'all' && !search && sort === 'device'
   ? allRows : nvtopRows(gpus, { gpu, search, sort, bots });
  return botsOnly ? filtered.filter(row => row.owner === 'bot') : filtered;
 }, [allRows, gpus, gpu, search, sort, bots, botsOnly]);
 const history=data?.history||[],chosen=rows.find(p=>p.key===selected)||rows[0],total=gpus.reduce((n,g)=>n+(g.memoryTotalMiB||0),0),used=gpus.reduce((n,g)=>n+(g.memoryUsedMiB||0),0);
 const processCount=new Set(gpus.flatMap(card=>(card.processes||[]).map(p=>p.pid))).size;
 function filterDevice(index){
  const next=String(index);
  if(gpu===next){setGpu('all');return;}
  setGpu(next);
  const view=root.current,section=view.querySelector('.nv-processes');
  const offset=section.getBoundingClientRect().top-view.getBoundingClientRect().top;
  if(offset>view.clientHeight-90){
   view.scrollTo({top:view.scrollTop+offset-view.querySelector('.nv-toolbar').offsetHeight-8});
   section.querySelector('select').focus({preventScroll:true});
  }
 }
 const refresh=()=>{setPaused(false);setEpoch(n=>n+1);},selectRow=p=>{setSelected(p.key);setExpanded(expanded===p.key?null:p.key);};
 const onKeyDown=e=>{if(e.target.matches('input,select,textarea')||e.ctrlKey||e.metaKey||e.altKey)return;if(e.key==='F6'){e.preventDefault();sortControl.current?.focus();}else if(e.key==='/'){e.preventDefault();searchControl.current?.focus();}else if(e.key===' '&&!e.target.closest('button')){e.preventDefault();setPaused(v=>!v);}else if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();const i=rows.indexOf(chosen),next=rows[Math.max(0,Math.min(rows.length-1,i+(e.key==='ArrowDown'?1:-1)))];if(next){setSelected(next.key);requestAnimationFrame(()=>root.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'}));}}else if(e.key==='Enter'&&chosen&&!e.target.closest('button')){e.preventDefault();setExpanded(expanded===chosen.key?null:chosen.key);}};
 return html`<div ref=${root} class=${`gpu-dashboard nvtop-dashboard${stale?' is-stale':''}`} tabIndex="0" onKeyDown=${onKeyDown} aria-label=${t('custom.gpu.monitor')}>
  <div class="nv-content"><div class="nv-toolbar"><div class="nv-heading"><h2>${t('custom.gpu.overview')}</h2><span class="nv-summary">${gpus.length?t('custom.gpu.summary',{count:gpus.length,processes:processCount,memory:memory(used),total:memory(total)}):t('custom.gpu.intro')}</span></div><div class="gpu-sync"><div class="nv-sample"><span class=${`gpu-live-state ${live?'live':''}`} role="status"><i/>${t(`custom.gpu.${state}`)}</span><span class="gpu-updated">${data?.receivedAt?t('custom.gpu.updated',{time:fmtClock(data.receivedAt)+':'+String(new Date(data.receivedAt).getSeconds()).padStart(2,'0')}):t('custom.gpu.firstSample')}</span></div><div class="nv-actions"><button type="button" class="nv-watch-action nv-watch-toggle" aria-pressed=${paused} onClick=${()=>setPaused(v=>!v)}><${Icon} name=${paused?'play':'pause'} size="sm"/>${t(paused?'custom.gpu.resume':'custom.gpu.pause')}</button><${KeepScreenOn}/><${IconButton} icon="refresh" label=${t('custom.gpu.refresh')} disabled=${busy} onClick=${refresh}/></div></div></div>
  ${stale&&!paused&&html`<div class="gpu-stale-note" role="status"><${Icon} name="clock" size="sm"/>${t('custom.gpu.staleHint',{seconds:Math.floor(age/1000)})}</div>`}
  ${!snapshot?html`<div class="gpu-empty" role="status"><${Icon} name=${failure?'alert':'pulse'} size="md"/><p>${t(failure?'custom.gpu.loadFailed':data?.state==='unconfigured'?'custom.gpu.unconfigured':'custom.gpu.loadingHint')}</p>${failure&&html`<button type="button" class="btn sm" onClick=${refresh}>${t('common.retry')}</button>`}</div>`:!gpus.length?html`<p class="gpu-empty">${t('custom.gpu.noGpu')}</p>`:html`
   <div class="nv-devices">${gpus.map(g=>html`<${Device} key=${g.uuid} gpu=${g} history=${history} allocations=${byDevice.get(g.index)} selected=${gpu===String(g.index)} onSelect=${()=>filterDevice(g.index)}/>`)}</div>
   <section class="nv-processes" aria-label=${t('custom.gpu.processes')}><div class="nv-process-tools"><h2>${t('custom.gpu.processes')} <span class="nv-count">${t('custom.gpu.entries',{count:rows.length})}</span></h2><div class="gpu-filters">
     ${(byDevice.size > 0 || botsOnly) && html`<button class="nv-watch-action nv-bot-filter" type="button" aria-pressed=${botsOnly} onClick=${() => setBotsOnly(v => !v)}>
       <${Icon} name=${botsOnly ? 'check' : 'pulse'} size="sm"/>${t('custom.gpu.botsOnly')}
     </button>`}
     <label><span class="sr-only">${t('custom.gpu.filter')}</span><select value=${gpu} onChange=${e=>setGpu(e.target.value)}><option value="all">${t('custom.gpu.allGpu')}</option>${gpus.map(g=>html`<option value=${String(g.index)}>GPU ${g.index}</option>`)}</select></label><label><span class="sr-only">${t('custom.gpu.sort')}</span><select ref=${sortControl} value=${sort} onChange=${e=>setSort(e.target.value)}><option value="device">${t('custom.gpu.sortDevice')}</option><option value="memory">${t('custom.gpu.sortMemory')}</option><option value="cpu">${t('custom.gpu.sortCpu')}</option><option value="pid">PID</option><option value="user">${t('custom.gpu.user')}</option></select></label><label class="gpu-search"><${Icon} name="search" size="sm"/><input ref=${searchControl} value=${search} placeholder=${t('custom.gpu.search')} aria-label=${t('custom.gpu.search')} onInput=${e=>setSearch(e.target.value)}/></label></div></div>
    <div class="nv-table-wrap"><table class="nv-table" aria-label=${t('custom.gpu.processes')}>
     <thead><tr>
      <th scope="col">${t('custom.gpu.user')}</th><th scope="col">${t('custom.gpu.device')}</th>
      <th scope="col">${t('custom.gpu.processMemory')}</th><th scope="col">${t('custom.gpu.commandLabel')}</th>
     </tr></thead>
     <tbody>${rows.map(p=>{
      const open=p.key===expanded;
      return html`<tr key=${p.key} class="nv-process-row" data-owner=${p.owner} aria-selected=${chosen?.key===p.key} onClick=${()=>selectRow(p)}>
       <td data-label=${t('custom.gpu.user')}>
        ${p.user||'—'}
        ${p.owner&&html`<span class="nv-owner">${p.botName?'Bot · '+p.botName:t('custom.gpu.ownAccount')}</span>`}
       </td>
       <td data-label=${t('custom.gpu.device')}>GPU ${p.index}</td>
       <td data-label=${t('custom.gpu.processMemory')}>
        <span class="nv-process-memory">${t('custom.gpu.vram')} ${memory(p.memoryMiB)}</span>
        <span class="nv-process-ram">${t('custom.gpu.hostMemory')} ${memory(p.ramMiB)}</span>
       </td>
       <td data-label=${t('custom.gpu.commandLabel')}>
        <button type="button" class="nv-command" aria-expanded=${open} aria-label=${t('custom.gpu.command')+' · PID '+p.pid+' · GPU '+p.index} onClick=${e=>{e.stopPropagation();selectRow(p);}}>
         <span class="nv-command-text">${p.command||'—'}</span><${Icon} name=${open?'chevUp':'chevDown'} size="xs"/>
        </button>
        ${open&&html`<div class="gpu-process-detail">
         <span>PID ${p.pid}</span><span>${p.type==='G'?t('custom.gpu.graphics'):p.type==='C'?t('custom.gpu.compute'):p.type}</span>
         <span>CPU ${percent(p.cpuPercent)}</span>
         ${Number.isFinite(p.gpuPercent)&&html`<span>GPU ${percent(p.gpuPercent)}</span>`}
         ${Number.isFinite(p.elapsedSeconds)&&html`<span>${t('custom.gpu.uptime',{time:fmtDur(p.elapsedSeconds*1000)})}</span>`}
        </div>`}
       </td>
      </tr>`;
     })}</tbody>
    </table></div>
    ${!rows.length&&html`<p class="gpu-empty-process">${t(search||botsOnly||gpu!=='all'?'custom.gpu.noMatch':'custom.gpu.noProcesses')}</p>`}
   </section>
  `}
  <footer class="nv-footer"><div class="nv-keys"><button type="button" onClick=${()=>sortControl.current?.focus()}><kbd>F6</kbd>${t('custom.gpu.sortShort')}</button><button type="button" aria-pressed=${paused} onClick=${()=>setPaused(v=>!v)}><kbd>Space</kbd>${t(paused?'custom.gpu.resume':'custom.gpu.pause')}</button><button type="button" onClick=${()=>searchControl.current?.focus()}><kbd>/</kbd>${t('custom.gpu.searchShort')}</button></div><span>${snapshot?.hostname||'—'} · ${t('custom.gpu.source')}${snapshot?.driverVersion?' '+snapshot.driverVersion:''}</span></footer></div>
 </div>`;
}
