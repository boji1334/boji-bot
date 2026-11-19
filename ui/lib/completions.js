import {createStore} from './store.js';
import {api} from './api.js';
import {prefs} from './prefs.js';
import {notify} from './notify.js';
import {t} from './i18n.js';
import {successfulReply,createCompletionTracker} from './completion-state.js';
import {armCompletionSound,playCompletionSound} from './completion-sound.js';
import {ANIMAL_ART} from './bot-animal-art.js';
import {botIdentity} from './bot-identity.js';

const STORAGE_SLOT='boji-completions-v1',tracker=createCompletionTracker(),pending=new Map();
function read(){try{const d=JSON.parse(localStorage.getItem(STORAGE_SLOT)||'{}');return {seen:Array.isArray(d.seen)?d.seen.filter(x=>typeof x==='string').slice(-200):[],entries:d.entries&&typeof d.entries==='object'?d.entries:{}};}catch{return {seen:[],entries:{}};}}
export const completions=createStore(read().entries);
const inFlight=new Set(),history=new Map(),baselines=new Map();let names={},baseTitle=document.title;
export function rememberCompletionHistory(botId,chat){const m=(chat.messages||[]).findLast(item=>item.role==='assistant');if(m)history.set(botId,{id:m.id,conversationId:chat.conversationId});}
export function markCompletionTurn(botId,since){baselines.set(botId,history.get(botId));tracker.start(botId,since);}
export const completionLabel=event=>t(`custom.finish.${event.kind==='goal'?'goalDone':event.kind==='attention'?'attention':'replyDone'}`);
export function setCompletionBots(bots=[]){names=Object.fromEntries(bots.map(b=>[b.id,b.name]));}
function save(entries,seen=read().seen){try{localStorage.setItem(STORAGE_SLOT,JSON.stringify({entries,seen:seen.slice(-200)}));}catch{}completions.set(entries);}
export function acknowledgeCompletion(botId){const entries=completions.get();if(entries[botId]?.unread)save({...entries,[botId]:{...entries[botId],unread:false}});}
export function clearCompletion(botId){const entries=completions.get();if(entries[botId]){const next={...entries};delete next[botId];save(next);}}
export function publishCompletion(event){if(!event.botId)return false;const saved=read();if(saved.seen.includes(event.id))return false;
  const item={...event,at:event.at||Date.now(),unread:true};save({...saved.entries,[event.botId]:item},[...saved.seen,event.id]);
  if(prefs.get().completionSound)playCompletionSound();
  notify(names[event.botId]||'boji1334yd-bot',completionLabel(item),`boji-finish-${event.botId}`);return true;
}
export async function checkReplyCompletion(botId,since){
  if(inFlight.has(botId))return false;inFlight.add(botId);
  try{const chat=await api(`/bots/${encodeURIComponent(botId)}/chat`);if(chat.live?.length)return false;
    const message=(chat.messages||[]).findLast(m=>m.role==='assistant'),baseline=baselines.get(botId);
    if(baseline?.conversationId===chat.conversationId&&baseline.id===message?.id)return false;
    if(!successfulReply(message,baseline?0:since))return false;
    pending.delete(botId);return publishCompletion({id:`reply:${botId}:${chat.conversationId}:${message.id}`,botId,kind:'reply',at:message.createdAt});
  }catch{return false;}finally{inFlight.delete(botId);}
}
export function observeCompletionAgent(snapshot){for(const check of tracker.agent(snapshot,Date.now()))pending.set(check.botId,{...check,tries:0});
  for(const item of pending.values()){if(item.tries++>=3){pending.delete(item.botId);continue;}void checkReplyCompletion(item.botId,item.since);}
}
export function observeCompletionTasks(list){for(const event of tracker.tasks(list))publishCompletion(event);}
export async function pollCompletionTasks(){try{observeCompletionTasks((await api('/tasks?recent=30&limit=100')).tasks||[]);}catch{}}
function badge(){const list=Object.values(completions.get()).filter(e=>e.unread&&Date.now()-e.at<86400_000),count=list.length,attention=list.some(e=>e.kind==='attention');
  document.title=count?`${attention?'●':'✓'} ${count} · ${t('custom.finish.tabReady')} · ${baseTitle}`:baseTitle;
  const link=document.querySelector('link[rel="icon"]');if(!link)return;
  if(!count){link.href='/amb/static/assets/boji-animals.svg';return;}
  const p=botIdentity('boji'),a=ANIMAL_ART.cat,svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="${a.tail}" fill="none" stroke="${p.shellShade}" stroke-width="8" stroke-linecap="round"/><path d="${a.body}" fill="${p.shell}"/><path d="${a.head}" fill="${p.shell}"/><circle cx="40" cy="43" r="2" fill="${p.eye}"/><circle cx="60" cy="43" r="2" fill="${p.eye}"/><circle cx="78" cy="77" r="20" fill="${attention?'#d8ad55':'#38b981'}" stroke="#121212" stroke-width="5"/>${attention?'<path d="M78 67v10m0 8v1" stroke="#12261c" stroke-width="5" stroke-linecap="round"/>':'<path d="m68 77 7 7 13-15" fill="none" stroke="#12261c" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>'}</svg>`;link.href='data:image/svg+xml,'+encodeURIComponent(svg);
}
export function installCompletionSignals(){baseTitle=document.title;const off=completions.subscribe(badge);badge();
  const unlock=()=>{if(prefs.get().completionSound)void armCompletionSound();};
  const storage=e=>{if(e.key===STORAGE_SLOT){completions.set(read().entries);}};
  document.addEventListener('pointerdown',unlock,{capture:true,passive:true});document.addEventListener('keydown',unlock,true);window.addEventListener('storage',storage);
  return()=>{off();document.removeEventListener('pointerdown',unlock,true);document.removeEventListener('keydown',unlock,true);window.removeEventListener('storage',storage);document.title=baseTitle;};
}
