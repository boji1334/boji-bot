import {useEffect,useState} from 'preact/hooks';
import {html} from './ui.js';
import {t} from '../lib/i18n.js';
// Route-level imports, not hidden screens in the initial conversation bundle.
export function lazyScreen(importer,name){
 let module,pending;
 const read=()=>pending||(pending=importer().then(value=>(module=value)).catch(error=>{pending=null;throw error;}));
 return function DeferredScreen(props){
  const [loaded,setLoaded]=useState(()=>module),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
  useEffect(()=>{if(loaded)return;let stopped=false;setError('');read().then(value=>{if(!stopped)setLoaded(value);},e=>{if(!stopped)setError(e.message);});return()=>{stopped=true;};},[loaded,attempt]);
  if(loaded){const View=loaded[name];return html`<${View} ...${props} />`;}
  return html`<div class="empty-state" role="status">${error||t('common.loading')}${error&&html`<button type="button" class="text" onClick=${()=>setAttempt(n=>n+1)}>${t('common.retry')}</button>`}</div>`;
 };
}
