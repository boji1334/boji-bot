import {describe,expect,it} from 'vitest';
// @ts-expect-error Browser-native display projection.
import {activityGroups,operationKind,operationLabelKey,operationFailurePreview,replyPresentation} from '../ui/lib/reply-process.js';
// @ts-expect-error Browser-native chronology helper.
import {chronologicalItems,shownText} from '../ui/lib/chat-timeline.js';

const tool=(id:string,title='bash',status='ok')=>({id,kind:'tool',title,status,at:100,input:'{}'});
describe('compact and faithful execution records',()=>{
 it('retains a result table and reply boundaries during a continuous turn without manufacturing completion',()=>{
   const table='| Seed | mAP | AP50 |\n| --- | ---: | ---: |\n| 3450 | 46.2006% | 78.8931% |';
   const notes=Array.from({length:102},(_,i)=>i===80?table:'Actual progress '+i);
   const item={kind:'msg',id:'original-turn',turn:'original-turn',role:'assistant',live:true,text:'',interim:notes,interruptions:[{id:'question',interimCount:97,userText:'Where is the result?',startedAt:200,text:'',fileCount:0}]};
   const original=JSON.stringify(item),rows=chronologicalItems([item]);
   expect(rows[0]).toMatchObject({frozen:true,continues:true});
   expect(replyPresentation(rows[0]).notes).toContain(table);
   expect(replyPresentation(rows[0]).answer).toBe('');
   expect(rows[2].live).toBe(true);
   expect(replyPresentation(rows[2]).notes).toHaveLength(5);
   expect(replyPresentation(rows[2]).answer).toBe('');
   expect(rows.map((r:any)=>shownText(r)).join('\n')).toContain(table);
   expect(JSON.stringify(item)).toBe(original);
   const completed=chronologicalItems([{...item,live:false,text:'Verified final answer'}]);
   expect(completed[0].continues).toBe(false);
   expect(replyPresentation(completed[2]).answer).toBe('Verified final answer');
 });
 it('positions each completed native answer at its original user input boundary',()=>{
   const replies=[{id:'native-first',at:150,text:'The first verified table'},{id:'native-second',at:250,text:'The next verified table'}];
   const item={kind:'msg',id:'original',turn:'original',role:'assistant',live:true,startedAt:100,at:100,text:'',interim:[],nativeReplies:replies,interruptions:[{id:'question',interimCount:0,userText:'Still training?',startedAt:200,text:'',fileCount:0,activityIds:[]}]};
   const before=JSON.stringify(item),rows=chronologicalItems([item]);
   expect(rows[0].nativeReplies).toEqual([replies[0]]);expect(rows[1].text).toBe('Still training?');expect(rows[2].nativeReplies).toEqual([replies[1]]);expect(rows[2].live).toBe(true);expect(JSON.stringify(item)).toBe(before);
 });
 it('localizes interim and continuation statuses without calling them completed goals',async()=>{
   for(const lang of ['zh-CN','en','ja','ko','ru']){
     const dict=(await import('../ui/locales/'+lang+'/activity.js')).default;
     for(const key of ['replyStillRunning','replyContinuesBelow','executionAfterReply','nativeReplyComplete'])expect(typeof dict[key]).toBe('string');
   }
 });

 it('provides every operation state label in all five interface languages',async()=>{
   for(const lang of ['zh-CN','en','ja','ko','ru']){
     const dict=(await import('../ui/locales/'+lang+'/activity.js')).default;
     for(const kind of ['command','edit','image','web','read','subagent','retry','error','compact','job','skill','unknown'])for(const status of ['ok','running'])for(const count of [1,3]){
       const key=operationLabelKey({kind,status,steps:Array(count).fill({})}).split('.').at(-1);
       expect(typeof dict.operations[key]).toBe('string');
     }
   }
 });
 it('keeps hundreds of command rows in execution order',()=>{
   const steps=Array.from({length:523},(_,i)=>tool(String(i))),before=JSON.stringify(steps),groups=activityGroups(steps);
   expect(groups.map((g:any)=>g.id)).toEqual(steps.map(step=>step.id));
   expect(groups.every((g:any)=>g.kind==='command'&&g.steps.length===1)).toBe(true);
   expect(JSON.stringify(steps)).toBe(before);
 });
 it('keeps failures and running tools separate from successful batches',()=>{
   const groups=activityGroups([tool('a','apply_patch'),tool('b','apply_patch'),tool('c','bash','error'),tool('d'),tool('e','bash','running')]);
   expect(groups.map((g:any)=>[g.status,g.steps.length])).toEqual([['ok',2],['error',1],['ok',1],['running',1]]);
 });
 it('previews only the failed operation output without changing the original record',()=>{
   const step={...tool('error','bash','error'),summary:'command input',output:'\n  Permission denied\n  at notes/example.txt  '},before=JSON.stringify(step);
   expect(operationFailurePreview(step)).toBe('Permission denied at notes/example.txt');
   expect(operationFailurePreview({...step,status:'ok'})).toBe('');expect(operationFailurePreview({...step,status:'running'})).toBe('');
   expect(operationFailurePreview({...step,output:''})).toBe('');expect(JSON.stringify(step)).toBe(before);
 });
 it('bounds a failure preview while keeping the full original output available',()=>{
   const step={...tool('error','bash','error'),output:'错误原因'.repeat(500)};
   expect(operationFailurePreview(step)).toBe(step.output.slice(0,180)+'…');expect(step.output.length).toBe(2000);
 });
 it('shows genuine image and edit tool categories and does not infer actions from progress prose',()=>{
   expect(operationKind(tool('a','apply_patch'))).toBe('edit');expect(operationKind(tool('b','mcp__image__view_image'))).toBe('image');
   expect(operationKind({...tool('c'),summary:'I edited a file and viewed an image'})).toBe('command');
   expect(activityGroups([{id:'model',kind:'model',status:'ok'},{id:'steer',kind:'steer',status:'ok'}])).toEqual([]);
 });
 it('preserves steps without usable arguments and unknown tool names',()=>{
   expect(activityGroups([{...tool('a','custom-tool'),input:'truncated {'}])[0]).toMatchObject({kind:'tool',steps:[{id:'a'}]});
 });
 it('keeps progress out of the final answer and preserves complete source content',()=>{
   const item={interim:['first','second'],text:'answer'},before=JSON.stringify(item);
   expect(replyPresentation(item)).toEqual({notes:['first','second'],answer:'answer'});expect(JSON.stringify(item)).toBe(before);
   expect(replyPresentation({interim:['first','answer'],text:'answer'})).toEqual({notes:['first'],answer:'answer'});
 });
 it('preserves progress versus final-answer boundaries across accepted user input',()=>{
   const item={kind:'msg',id:'a',role:'assistant',text:'answer',interim:['first','second'],interruptions:[{id:'hint',interimCount:1,userText:'new request',startedAt:200,text:'',fileCount:0}]};
   const rows=chronologicalItems([item]);
   expect(rows.map((r:any)=>shownText(r))).toEqual(['first','new request','second\n\nanswer']);
   expect(replyPresentation(rows[0])).toEqual({notes:['first'],answer:''});expect(replyPresentation(rows[2])).toEqual({notes:['second'],answer:'answer'});
 });
 it('preserves a partially streamed answer on each side of an interruption',()=>{
   const rows=chronologicalItems([{kind:'msg',id:'a',role:'assistant',text:'before after',interim:[],interruptions:[{id:'hint',interimCount:0,userText:'hint',startedAt:200,text:'before',fileCount:0}]}]);
   expect(replyPresentation(rows[0]).answer).toBe('before');expect(replyPresentation(rows[2]).answer).toBe(' after');
 });
});
