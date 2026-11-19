import {describe,it,expect} from 'vitest';
// @ts-expect-error Native browser module.
import {reduceLiveReply} from '../ui/lib/live-reply.js';
describe('unified live reply projection',()=>{
 it('reconnect snapshots replace stale state while retaining unconfirmed local input',()=>{
  const item={text:'stale',activity:[{id:'old'}],files:[{path:'old'}],interim:['old'],interruptions:[{id:'pending',pending:true},{id:'confirmed'}]};
  const data={text:'current',steps:[{id:'tool'}],files:[{path:'new'}],interim:['new'],startedAt:20,interruptions:[{id:'confirmed'}]};
  const next=reduceLiveReply(item,'snapshot',data);
  expect(next.activity).toEqual(data.steps);expect(next.interruptions.map((x:any)=>x.id)).toEqual(['confirmed','pending']);expect(item.text).toBe('stale');
  expect(reduceLiveReply(next,'snapshot',data)).toEqual(next);
 });
 it('late tool updates and repeated events retain one identity and original order',()=>{
  let item={activity:[{id:'one',status:'running'},{id:'two',status:'ok'}]};
  item=reduceLiveReply(item,'activity',{id:'one',status:'error',output:'reason'});item=reduceLiveReply(item,'activity',{id:'one',status:'error',output:'reason'});
  expect(item.activity).toEqual([{id:'one',status:'error',output:'reason'},{id:'two',status:'ok'}]);
 });
 it('accepted input confirmations retain attachment references and do not duplicate markers',()=>{
  let item={interruptions:[{id:'local',optimisticId:'local',pending:true,userText:'hint',userFiles:[{path:'inbox/a.md'}]}]};
  const accepted={id:'server',userText:'hint',messageId:7};item=reduceLiveReply(item,'interruption',accepted);item=reduceLiveReply(item,'interruption',accepted);
  expect(item.interruptions).toHaveLength(1);expect(item.interruptions[0]).toMatchObject({messageId:7,pending:false,userFiles:[{path:'inbox/a.md'}]});
 });
 it('delivered files are idempotent without discarding genuinely repeated commentary',()=>{
  let item={files:[],interim:[]};for(let i=0;i<2;i++){item=reduceLiveReply(item,'file',{path:'inbox/a.md'});item=reduceLiveReply(item,'interim',{text:'same update'});}
  expect(item.files).toHaveLength(1);expect(item.interim).toEqual(['same update','same update']);
 });
});
