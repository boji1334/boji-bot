import {afterEach,describe,expect,it} from 'vitest';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
// @ts-expect-error Read-only Node entry module.
import {NativeReplyJournal} from '../deploy/native-replies.mjs';
const roots:string[]=[];afterEach(()=>{for(const root of roots)fs.rmSync(root,{recursive:true,force:true});roots.length=0;});
function fixture(nativeId='original-thread'){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'boji-native-replies-'));roots.push(base);const home=path.join(base,'data/dsh/fixture'),file=path.join(home,'codex/sessions/rollout.jsonl');fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(path.join(home,'codex-sessions.json'),JSON.stringify({sessions:[{alias:'alias',native:'original-thread',cwd:'/original/workspace',rolloutPath:file}]}));
 fs.writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id:nativeId}})+'\n');
 const reader=new NativeReplyJournal({base}),input={botId:'fixture',native:{engine:'codex',threadId:'original-thread',sessionId:'alias'},workspace:{id:'default',legacy:true,root:'/original/workspace'},since:0};
 const append=(row:any)=>fs.appendFileSync(file,JSON.stringify(row)+'\n');
 const receipt=(id:string,text:string,at=1000)=>({type:'event_msg',timestamp:new Date(at).toISOString(),payload:{type:'task_complete',turn_id:id,last_agent_message:text}});
 return {base,home,file,reader,input,append,receipt};
}
describe('completed native replies remain available while a goal continues',()=>{
 it('delivers only actual completed replies, filtering older messages without changing the journal',async()=>{
  const f=fixture();f.append(f.receipt('old','older reply',500));f.append({type:'response_item',payload:{type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:'not yet completed'}]}});f.append(f.receipt('done','Full result table\n\n| seed | mAP |\n| 3450 | 46.2% |',2000));f.append({type:'event_msg',timestamp:new Date(2100).toISOString(),payload:{type:'task_started',turn_id:'next'}});
  const before=fs.readFileSync(f.file);expect(await f.reader.read({...f.input,since:1000})).toEqual([{id:'done',at:2000,text:'Full result table\n\n| seed | mAP |\n| 3450 | 46.2% |'}]);expect(fs.readFileSync(f.file)).toEqual(before);
 });
 it('reads appended UTF-8 fragments once and preserves original turn identities across polls',async()=>{
  const f=fixture(),line=Buffer.from(JSON.stringify(f.receipt('done','三个种子的结果已交付。'))+'\n'),cut=line.indexOf(Buffer.from('种'))+1;
  fs.appendFileSync(f.file,line.subarray(0,cut));expect(await f.reader.read(f.input)).toEqual([]);fs.appendFileSync(f.file,line.subarray(cut));const [a,b]=await Promise.all([f.reader.read(f.input),f.reader.read(f.input)]);expect(a).toEqual([{id:'done',at:1000,text:'三个种子的结果已交付。'}]);expect(b).toEqual(a);expect(await f.reader.read(f.input)).toEqual(a);
 });
 it('rejects a different native thread, workspace or session alias',async()=>{
  const f=fixture();f.append(f.receipt('done','private answer'));
  for(const native of [{...f.input.native,threadId:'another-thread'},{...f.input.native,sessionId:'another-alias'}])expect(await f.reader.read({...f.input,native})).toEqual([]);
  expect(await f.reader.read({...f.input,workspace:{...f.input.workspace,root:'/different'}})).toEqual([]);
  const other=fixture('wrong-embedded-thread');other.append(other.receipt('done','another answer'));expect(await other.reader.read(other.input)).toEqual([]);
 });
 it('rejects journal paths outside the exact mapped session home',async()=>{
  const f=fixture(),outside=path.join(f.base,'other.jsonl');fs.writeFileSync(outside,fs.readFileSync(f.file)+JSON.stringify(f.receipt('done','outside answer'))+'\n');fs.writeFileSync(path.join(f.home,'codex-sessions.json'),JSON.stringify({sessions:[{alias:'alias',native:'original-thread',cwd:'/original/workspace',rolloutPath:outside}]}));expect(await f.reader.read(f.input)).toEqual([]);
 });
 it('skips an oversized tool line through its newline before parsing later receipts',async()=>{
  const f=fixture();fs.appendFileSync(f.file,'x'.repeat(9*1024*1024));expect(await f.reader.read(f.input)).toEqual([]);
  fs.appendFileSync(f.file,JSON.stringify(f.receipt('embedded','not a separate record'))+'\n');f.append(f.receipt('real','actual completed reply'));
  expect(await f.reader.read(f.input)).toEqual([{id:'real',at:1000,text:'actual completed reply'}]);
 });
 it('handles a truncated journal and ignores aborted, empty and malformed receipts',async()=>{
  const f=fixture();f.append(f.receipt('first','old text'));expect(await f.reader.read(f.input)).toHaveLength(1);
  fs.writeFileSync(f.file,JSON.stringify({type:'session_meta',payload:{id:'original-thread'}})+'\n');expect(await f.reader.read(f.input)).toEqual([]);
  f.append({...f.receipt('aborted','partial'),payload:{type:'turn_aborted',turn_id:'aborted',last_agent_message:'partial'}});f.append(f.receipt('empty',''));fs.appendFileSync(f.file,'{"task_complete":broken}\n');expect(await f.reader.read(f.input)).toEqual([]);
 });
});
