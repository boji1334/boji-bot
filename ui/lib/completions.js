import {createStore} from './store.js';
import {api} from './api.js';
import {prefs} from './prefs.js';
import {notify} from './notify.js';
import {t} from './i18n.js';
import {successfulReply,createCompletionTracker} from './completion-state.js';
import {armCompletionSound,playCompletionSound} from './completion-sound.js';

const KEY='boji-completions-v1',tracker=createCompletionTracker(),pending=new Map();
function read(){try{const d=JSON.parse(localStorage.getItem(KEY)||'{}');return {seen:Array.isArray(d.seen)?d.seen.filter(x=>typeof x==='string').slice(-200):[],entries:d.entries&&typeof d.entries==='object'?d.entries:{}};}catch{return {seen:[],entries:{}};}}
export const completions=createStore(read().entries);
export const viewedConversation=createStore(undefined);
const inFlight=new Set(),history=new Map(),baselines=new Map();let names={},baseTitle=document.title;
export function rememberCompletionHistory(botId,chat){const m=(chat.messages||[]).findLast(item=>item.role==='assistant');if(m)history.set(botId,{id:m.id,conversationId:chat.conversationId});}
export function markCompletionTurn(botId,since){baselines.set(botId,history.get(botId));tracker.start(botId,since);}
export const completionLabel=event=>t(`custom.finish.${event.kind==='goal'?'goalDone':event.kind==='attention'?'attention':'replyDone'}`);
export function setCompletionBots(bots=[]){names=Object.fromEntries(bots.map(b=>[b.id,b.name]));}
function save(entries,seen=read().seen){try{localStorage.setItem(KEY,JSON.stringify({entries,seen:seen.slice(-200)}));}catch{}completions.set(entries);}
export function acknowledgeCompletion(botId, expectedId) {
  const {entries,seen} = read(), entry = entries[botId];
  if (entry?.unread && (!expectedId || entry.id === expectedId)) save({...entries,[botId]:{...entry,unread:false}},seen);
}
export function clearCompletion(botId){const entries=completions.get();if(entries[botId]){const next={...entries};delete next[botId];save(next);}}
export function publishCompletion(event){if(!event.botId)return false;const saved=read();if(saved.seen.includes(event.id))return false;
  const item={...event,at:event.at||Date.now(),unread:true};save({...saved.entries,[event.botId]:item},[...saved.seen,event.id]);
  if(prefs.get().completionSound)playCompletionSound();
  notify(event.name||names[event.botId]||'boji1334yd-bot',completionLabel(item),`boji-finish-${event.botId}`);return true;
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
export function observeGroupCompletion(group, message) {
  if (!message || !successfulReply(message)) return;
  publishCompletion({id:`group:${group.id}:${message.id}`,botId:`group:${group.id}`,kind:"reply",at:message.createdAt, name:group.name});
}

const groupHeads = new Map();
export function observeGroupHeads(groups) {
  for (const group of groups || []) {
    const previous = groupHeads.get(group.id);
    groupHeads.set(group.id, { running: group.running, id: group.last?.id });
    if (!previous || group.running || !group.last || (!previous.running && previous.id === group.last.id)) continue;
    const last = group.last;
    if (last.role === "assistant") observeGroupCompletion(group, {id:last.id,role:last.role,content:last.text,createdAt:last.at});
  }
}

function watchedCompletion() {
  if (document.visibilityState !== "visible" || !document.hasFocus()) return;
  const key = viewedConversation.get();
  const entry = key && completions.get()[key];
  if (entry?.unread && entry.kind !== "attention") return { key, id: entry.id };
}

function badge(link,baseIcon){const list=Object.values(completions.get()).filter(e=>e.unread&&Date.now()-e.at<86400_000),count=list.length,attention=list.some(e=>e.kind==='attention');
  document.title=count?`${attention?'●':'✓'} ${count} · ${t('custom.finish.tabReady')} · ${baseTitle}`:baseTitle;
  if(!link||!baseIcon)return;
  const icon=(count&&(attention?link.dataset.attentionIcon:link.dataset.completeIcon))||baseIcon;
  if(link.getAttribute('href')!==icon)link.setAttribute('href',icon);
}
export function installCompletionSignals(){baseTitle=document.title;
  const link=document.querySelector('link[rel="icon"]'),baseIcon=link?.getAttribute('href');
  let timer, watching;
  function sync() {
    badge(link,baseIcon);
    const current = watchedCompletion();
    if (watching?.key === current?.key && watching?.id === current?.id) return;
    clearTimeout(timer);
    watching = current;
    if (current) timer = setTimeout(() => {
      const active = watchedCompletion();
      if (active?.key === current.key && active.id === current.id) acknowledgeCompletion(active.key,active.id);
    }, 1000);
  }
  const off=completions.subscribe(sync), offView=viewedConversation.subscribe(sync);sync();
  for (const event of ["focus","blur"]) window.addEventListener(event,sync);
  document.addEventListener("visibilitychange",sync);
  const unlock=()=>{if(prefs.get().completionSound)void armCompletionSound();};
  const storage=e=>{if(e.key===KEY){completions.set(read().entries);}};
  document.addEventListener('pointerdown',unlock,{capture:true,passive:true});document.addEventListener('keydown',unlock,true);window.addEventListener('storage',storage);
  return()=>{off();offView();clearTimeout(timer);
    for (const event of ["focus","blur"]) window.removeEventListener(event,sync);
    document.removeEventListener("visibilitychange",sync);
    document.removeEventListener('pointerdown',unlock,true);document.removeEventListener('keydown',unlock,true);window.removeEventListener('storage',storage);document.title=baseTitle;if(link&&baseIcon&&link.getAttribute('href')!==baseIcon)link.setAttribute('href',baseIcon);};
}
