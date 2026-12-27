import{useEffect,useRef,useState}from'preact/hooks';
import{html,Icon,Sheet,Notice,Spinner,Portal}from'./ui.js';
import{confirmSheet,failed}from'../lib/store.js';
import{runtimeUpdate,updateActive}from'../lib/runtime-update.js';
import{t,useLang}from'../lib/i18n.js';
import { catalogVersion } from '../lib/orca-catalog.js';
const PHASE_KEYS={preparing:'custom.runtimeUpdate.phases.preparing',waiting:'custom.runtimeUpdate.phases.waiting','backing-up':'custom.runtimeUpdate.phases.backing-up',switching:'custom.runtimeUpdate.phases.switching',verifying:'custom.runtimeUpdate.phases.verifying','rolling-back':'custom.runtimeUpdate.phases.rolling-back','rolled-back':'custom.runtimeUpdate.phases.rolled-back',complete:'custom.runtimeUpdate.phases.complete',cancelled:'custom.runtimeUpdate.phases.cancelled',failed:'custom.runtimeUpdate.phases.failed'};

export function RuntimeUpdate(){
 useLang();const[data,setData]=useState(null),[open,setOpen]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState(''),alive=useRef(true);
 const reloadKey="boji-pending-web-update";
 const read=async()=>{try{const next=await runtimeUpdate();if(alive.current){setData(next);setError('');}return next;}catch(e){if(alive.current)setError(e.status===404?t('custom.runtimeUpdate.unavailable'):e.message);}};
 useEffect(()=>{alive.current=true;const timer=setTimeout(()=>void read(),1500);return()=>{alive.current=false;clearTimeout(timer);};},[]);
 const active=updateActive(data?.job?.state);
 const combined=data?.scope==='macmini-web';
 useEffect(()=>{
   const job=data?.job;
   if(!combined||!job)return;
   if(active){sessionStorage.setItem(reloadKey,job.id);return;}
   if(sessionStorage.getItem(reloadKey)!==job.id)return;
   sessionStorage.removeItem(reloadKey);
   if(job.state==='complete'&&job.verified?.entry)window.dispatchEvent(new Event('amb-web-update'));
 },[combined,active,data?.job?.id,data?.job?.state]);
 useEffect(()=>{if(!open&&!active&&!data?.checking&&!sessionStorage.getItem(reloadKey))return;const timer=setInterval(()=>{if(!document.hidden)void read();},active||data?.checking?2000:10000);return()=>clearInterval(timer);},[open,active,data?.checking]);
 const check=async()=>{setPending(true);try{setData(await runtimeUpdate({action:'check'}));setError('');}catch(e){setError(e.message);}finally{setPending(false);}};
 const install=async()=>{
  const state=data;if (!combined){setOpen(false);const yes=await confirmSheet({title:t('custom.runtimeUpdate.confirmTitle',{version:state.target}),body:t('custom.runtimeUpdate.confirmBody'),confirmLabel:t('custom.runtimeUpdate.confirmAction')});setOpen(true);if(!yes)return;}
  setPending(true);try{setData(await runtimeUpdate({action:'install',version:state.target,confirmation:state.confirmation}));setError('');}catch(e){setError(e.message);}finally{setPending(false);}
 };
 const cancel=async()=>{setPending(true);try{setData(await runtimeUpdate({action:'cancel'}));}catch(e){failed(e);}finally{setPending(false);}};
 const phase=data?.job?.state,badge=active?t('custom.runtimeUpdate.updating'):data?.available?t('custom.runtimeUpdate.available'):t('custom.runtimeUpdate.title');
 return html`<div class="runtime-update"><button type="button" class=${`runtime-update-trigger${data?.available?' has-update':''}`} aria-label=${t('custom.runtimeUpdate.title')} title=${`${t('custom.runtimeUpdate.title')}${data?.current?' · '+data.current:''}`} aria-haspopup="dialog" onClick=${()=>{setOpen(true);void read();}}>${active?html`<${Spinner}/>`:html`<${Icon} name="download" size="sm"/>`}<span>${badge}</span>${data?.available&&!active&&html`<i aria-hidden="true"/>`}</button>
 ${open&&html`<${Portal}><${Sheet} title=${t('custom.runtimeUpdate.title')} onClose=${()=>setOpen(false)}><div class="runtime-update-panel">
  ${!data && !error && html`<p role="status"><${Spinner}/> ${t('common.loading')}</p>`}
  ${!data && error && html`<button type="button" class="btn" onClick=${read}>${t('common.retry')}</button>`}
  ${data && html`<p class="muted">${combined?'Mac mini · Codex / Orca':t('custom.runtimeUpdate.subtitle')}</p>`}
  ${error&&html`<${Notice} tone="red">${error}<//>`}
  ${data && html`
  ${combined&&html`<dl class="runtime-update-versions">
    <div><dt>Codex</dt><dd>${data.current}</dd><small>${t('custom.runtimeUpdate.latest')} · ${data.latest||'—'}</small></div>
    <div><dt>${t(data.orcaGroupsCurrent?'custom.runtimeUpdate.orcaGroups':'custom.runtimeUpdate.orcaWeb')}</dt><dd>${data.orcaGroupsCurrent||data.orcaCurrent}</dd><small>${t('custom.runtimeUpdate.latest')} · ${data.orcaLatest||'—'}</small></div>
    ${data.orcaGroupsCurrent&&html`<div class="runtime-update-web" data-orca-catalog=${catalogVersion}><dt>${t('custom.runtimeUpdate.orcaWeb')}</dt><dd>${data.orcaCurrent}${data.orcaTarget&&data.orcaTarget!==data.orcaCurrent?' → '+data.orcaTarget:''}</dd></div>`}
  </dl>`}
  ${!combined&&html`<dl class="runtime-update-versions"><div><dt>${t('custom.runtimeUpdate.current')}</dt><dd>${data?.current||'—'}</dd></div><div><dt>${t('custom.runtimeUpdate.latest')}</dt><dd>${data?.latest||t('custom.runtimeUpdate.notChecked')}</dd></div></dl>`}
  ${data?.notes?.length>0&&html`<ul class="runtime-update-notes">${data.notes.map(note=>html`<li>${note}</li>`)}</ul>`}
  ${data?.releaseUrl&&html`<a href=${data.releaseUrl} target="_blank" rel="noopener noreferrer">${t('custom.runtimeUpdate.releaseNotes')}<${Icon} name="ext" size="xs"/></a>`}
  ${phase&&html`<div class="runtime-update-progress" role="status" aria-live="polite"><strong>${t(PHASE_KEYS[phase]||PHASE_KEYS.failed)}</strong>${active&&phase==='preparing'&&data.job.step&&html`<p>${data.job.step}</p>`}${(active||phase==='complete')&&html`<span>${data.job.percent||0}%</span><progress aria-label=${t('custom.runtimeUpdate.title')} max="100" value=${data.job.percent||0}></progress>`}${data.job.busy?.length>0&&html`<p>${t('custom.runtimeUpdate.waitingFor',{names:data.job.busy.join(' / ')})}</p>`}${data.job.cancelRequested&&active&&html`<p>${t('custom.runtimeUpdate.cancelling')}</p>`}${data.job.error&&html`<p role="alert">${data.job.error}</p>`}</div>`}
  ${data?.available&&!data.canInstall&&!active&&html`<p class="muted">${t('custom.runtimeUpdate.adaptation')}</p>`}
  <p class="runtime-update-scope muted">${t(combined?'custom.runtimeUpdate.refreshAfter':'custom.runtimeUpdate.scope')}</p>
  <div class="actions"><button type="button" class="btn" disabled=${pending||active||!!data?.checking} onClick=${check}>${pending||data?.checking?html`<${Spinner}/>`:html`<${Icon} name="refresh" size="sm"/>`}${t('custom.runtimeUpdate.check')}</button>${active&&['preparing','waiting'].includes(phase)?html`<button type="button" class="btn" disabled=${pending||data.job.cancelRequested} onClick=${cancel}>${t('custom.runtimeUpdate.cancelQueued')}</button>`:html`<button type="button" class="btn primary" disabled=${pending||active||!data?.canInstall} onClick=${install}><${Icon} name="download" size="sm"/>${t(combined?'custom.runtimeUpdate.installAll':'custom.runtimeUpdate.install')}</button>`}</div>
  ${data?.checkError&&html`<p class="muted" role="status">${data.checkError}</p>`}
  `}
 </div><//><//>`}</div>`;
}
