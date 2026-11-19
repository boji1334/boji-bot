// Read-only delivery of native replies that have a real task_complete receipt.
// A continuously active goal can start its next turn before the web turn closes.
import fs from 'node:fs';
import path from 'node:path';
import {StringDecoder} from 'node:string_decoder';
const inside=(root,file)=>file.startsWith(root+path.sep);
export class NativeReplyJournal {
 constructor({base}){this.root=path.join(base,'data','dsh');this.cache=new Map();}
 async read({botId,native,workspace,since}){
  if(native?.engine!=='codex'||!native.threadId||!native.sessionId||!workspace||!Number.isFinite(since))return [];
  if(!/^[a-zA-Z0-9_-]{1,100}$/.test(botId)||!/^[a-zA-Z0-9_-]{1,160}$/.test(workspace.id||''))return [];
  const home=workspace.legacy?path.join(this.root,botId):path.join(this.root,'workspaces',workspace.id);
  let journal;
  try{
   const index=JSON.parse(await fs.promises.readFile(path.join(home,'codex-sessions.json'),'utf8'));
   const session=index.sessions?.find(s=>s.alias===native.sessionId&&s.native===native.threadId&&s.cwd===workspace.root);
   if(!session?.rolloutPath)return [];
   const [root,file]=await Promise.all([fs.promises.realpath(home),fs.promises.realpath(session.rolloutPath)]);
   if(!inside(root,file))return [];
   journal=file;
  }catch{return [];}
  let state=this.cache.get(native.threadId+'|'+journal);
  if(!state){state={offset:0,partial:'',decoder:new StringDecoder('utf8'),entries:new Map(),nativeId:native.threadId};this.cache.set(native.threadId+'|'+journal,state);if(this.cache.size>16)this.cache.delete(this.cache.keys().next().value);}
  if(!state.flight)state.flight=this.scan(journal,state).finally(()=>{state.flight=null;});
  await state.flight;
  return [...state.entries.values()].filter(r=>r.at>=since).sort((a,b)=>a.at-b.at).slice(-128);
 }
 async scan(file,state){
  const stat=await fs.promises.stat(file);
  if(state.ino!==stat.ino||stat.size<state.offset){state.offset=0;state.partial='';state.skipping=false;state.decoder=new StringDecoder('utf8');state.entries.clear();state.authorized=false;state.ino=stat.ino;}
  if(stat.size===state.offset)return;
  for await(const chunk of fs.createReadStream(file,{start:state.offset,end:stat.size-1,highWaterMark:256*1024})){
   state.offset+=chunk.length;let text=state.decoder.write(chunk);
   if(state.skipping){const newline=text.indexOf('\n');if(newline<0)continue;text=text.slice(newline+1);state.skipping=false;}
   const lines=(state.partial+text).split('\n');state.partial=lines.pop();
   for(const line of lines){
    if(!state.authorized){
     if(line.includes('"session_meta"'))try{const meta=JSON.parse(line);state.authorized=meta.type==='session_meta'&&meta.payload?.id===state.nativeId;}catch{}
     continue;
    }
    if(!line.includes('"task_complete"'))continue;
    try{
     const row=JSON.parse(line),p=row.payload,at=Date.parse(row.timestamp);
     if(row.type!=='event_msg'||p?.type!=='task_complete'||typeof p.turn_id!=='string'||typeof p.last_agent_message!=='string'||!p.last_agent_message.trim()||!Number.isFinite(at))continue;
     state.entries.set(p.turn_id,{id:p.turn_id,at,text:p.last_agent_message});
     if(state.entries.size>256)state.entries.delete(state.entries.keys().next().value);
    }catch{/* Partial, malformed or nonterminal records are never promoted to replies. */}
   }
   // Native tool output can be large; discard only a nonterminal oversized line.
   if(state.partial.length>8*1024*1024){state.partial='';state.skipping=true;}
  }
 }
}
