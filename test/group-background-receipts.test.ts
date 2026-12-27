import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Store } from '../src/store/db.js';
import { TaskService, type TaskNotification } from '../src/tasks/service.js';
import { DEFAULT_SETTINGS } from '../src/agent/settings.js';
let root:string,db:Store,svc:TaskService,now:number, group:string,other:string,conv:string,otherConv:string;
const saved=vi.fn(), prompts:Array<{sessionId:string;id:string}>=[];
const flush=()=>new Promise<void>(r=>setTimeout(r,12));
function start() {
  svc=new TaskService({store:db,now:()=>now,defaultModel:()=>'test',onSavedCompletion:saved,progressPollMs:10,timeZone:'UTC',host:{available:true,workspace:()=>root,settings:()=>DEFAULT_SETTINGS,memoryPrefix:()=>'',quiet:async()=>({quiet:true}),async prompt(_id,o){const id='i'+prompts.length;prompts.push({sessionId:o.sessionId,id});return id},async cancel(){},async stop(){},async steer(){return false}}});svc.start({collaborationOnly:true});
}
function restart() {svc.stop();db.close();db=new Store(path.join(root,'test.sqlite'));start();}
function make(what:'remind'|'check',at:number=now+1000) {const r=svc.createRule({botId:'b',conversationId:conv,kind:what,title:'验证',message:'提醒就绪',instruction:'核对既有回执', schedule:{kind:'once',at,tz:'UTC'}});expect(r.error).toBeUndefined();return r.rule!;}
async function turn(report:Record<string,unknown>) {await flush();const {sessionId:s,id}=prompts.at(-1)!;const evt=(type:string,data:object)=>svc.onEvent('b',s,{method:'session.event',params:{sessionId:s,event:{type,data,time:now}}} as TaskNotification);svc.onEvent('b',s,{method:'session.status',params:{sessionId:s,status:'running'}});evt('turn/start',{turn:1});evt('user/message',{id,role:'user',content:[{type:'text',text:'x'}]});expect(svc.report({sessionId:s,botId:'b',...report}).error).toBeUndefined();evt('turn/end',{turn:1,reason:{kind:'completed'}});svc.onEvent('b',s,{method:'session.status',params:{sessionId:s,status:'idle'}});await flush();}
beforeEach(()=>{root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-scope-'));db=new Store(path.join(root,'test.sqlite'));now=Date.UTC(2026,11,3,7);prompts.length=0;saved.mockReset();for(const id of ['b','d'])db.createBot({id,name:id});group=db.createGroup('原群',['b','d']).id;other=db.createGroup('另群',['b','d']).id;conv=db.ensureConversation('b','web','group:'+group,group,'group').id;otherConv=db.ensureConversation('b','web','group:'+other,other,'group').id;start()});
afterEach(()=>{svc.stop();db.close();fs.rmSync(root,{recursive:true,force:true})});
it('does not enroll old or future-dated restored rows; a fresh timer posts once, only to its original group, including after restart',()=>{
 const r=make('remind');db.insertRule({...r,id:'old',createdAt:now+999999,nextRunAt:now-9999});expect(svc.updateRule(r.id,{conversationId:otherConv}).error).toBeTruthy();restart();expect(svc.scheduler.wakeAt).toBe(now+1000);now+=1000;svc.fireDue();svc.fireDue();restart();expect(db.ruleRuns('old')).toHaveLength(0);expect(db.getRule('old')!.nextRunAt).toBe(now-10999);expect(db.ruleRuns(r.id)).toHaveLength(1);expect(db.listGroupMessages(group).filter(m=>m.content==='提醒就绪')).toHaveLength(1);expect(db.listGroupMessages(other)).toHaveLength(0);expect(saved).toHaveBeenCalledTimes(1);expect(prompts).toHaveLength(0);
});
it('an unfinished one-shot releases its slot, survives restart, then sends the actual attachment exactly once',async()=>{
 const r=make('check');now+=1000;svc.fireDue();await turn({state:'progress',summary:'原作业仍在运行'});expect(db.listRuns({states:['running','settling']})).toHaveLength(0);const due=db.getRule(r.id)!.nextRunAt;expect(due).toBe(now+300000);expect(saved).not.toHaveBeenCalled();restart();now=due;svc.fireDue();await flush();expect(prompts).toHaveLength(2);fs.writeFileSync(path.join(root,'result.csv'),'id,done\n7,true\n');expect(svc.report({sessionId:prompts.at(-1)!.sessionId,botId:'b',state:'done',message:'测试',files:['missing.csv']}).error).toBeTruthy();await turn({state:'done',summary:'作业 7 已完成',message:'已核验 7',files:['result.csv']});expect(db.getRule(r.id)!.nextRunAt).toBe(0);const [msg]=db.listGroupMessages(group);expect(msg).toMatchObject({content:'已核验 7',files:[fs.realpathSync(path.join(root,'result.csv'))]});expect(db.listGroupMessages(other)).toHaveLength(0);const terminal=db.ruleRuns(r.id)[0];db.updateRun(terminal.id,{delivery:''});restart();expect(db.listGroupMessages(group)).toHaveLength(1);expect(saved).toHaveBeenCalledTimes(1);expect(svc.groupBackground.latest(group)).toBe(msg.id);expect(svc.groupBackground.latest(other)).toBe(0);
});
it('ordinary group task uses a real background run and reports only in its originating conversation',async()=>{
 const source=db.addMessage('group:'+group,'user','原作业待验');const t=svc.create({botId:'b',conversationId:conv,title:'后台查收',brief:'只查既有结果'}).task!;expect(t).toBeDefined();await turn({state:'done',summary:'已验',message:'后台已验'});const m=db.listGroupMessages(group).at(-1)!;expect(m).toMatchObject({role:'assistant',content:'后台已验',botId:'b'});svc.groupBackground.linkForeground(conv,0,source+7);expect(db.db.prepare('SELECT group_source_id id FROM messages WHERE id=?').get(m.id)?.id).toBe(source);restart();expect(saved).toHaveBeenCalledTimes(1);expect(db.listGroupMessages(other)).toHaveLength(0);
});
it('does not run if the bot is no longer a member; rejects non-group work in restore mode',()=>{
 const r=make('remind'); db.updateGroup(group,{members:['d']});now+=2000;svc.scheduler.wake();expect(db.ruleRuns(r.id)).toHaveLength(0);expect(svc.scheduler.wakeAt).toBeGreaterThan(now-1000);const dm=db.ensureConversation('b','web','console');expect(svc.create({botId:'b',conversationId:dm.id,title:'x',brief:'x'}).error).toBeTruthy();expect(saved).not.toHaveBeenCalled();
});
it('retries a failed notification without rewriting group history or redoing the job',()=>{
 const r=make('remind');saved.mockReturnValue(false);now+=1000;svc.fireDue();expect(db.listGroupMessages(group)).toHaveLength(1);saved.mockReturnValue(true);restart();restart();expect(db.ruleRuns(r.id)).toHaveLength(1);expect(db.listGroupMessages(group)).toHaveLength(1);expect(new Set(saved.mock.calls.map(a=>a[0].id)).size).toBe(1);expect(db.db.prepare('select count(*) n from group_background_receipts where pending=1').get()?.n).toBe(0);
});

it('receipt cursor also works with the restored Mac history schema', () => {
  make('remind'); now += 1000; svc.fireDue();
  const id = db.listGroupMessages(group).at(-1)!.id;
  // Restore deployments compute supersession from edit history instead of storing a flag.
  // Expose only stable columns, even when running against a newer local Store.
  db.db.exec('CREATE TEMP VIEW messages AS SELECT id, conversation_id, role FROM main.messages');
  try {
    expect(svc.groupBackground.latest(group)).toBe(id);
    expect(svc.groupBackground.latest(other)).toBe(0);
  } finally { db.db.exec('DROP VIEW temp.messages'); }
});

it('reports background work and registered job checks only in their own group', async () => {
  const rule = make('check');
  expect(svc.groupWork(group)).toMatchObject({tasks:{scheduled:1, working:0, queued:0}, checks:{watching:1, reportedAt:0}});
  expect(svc.groupWork(other)).toMatchObject({tasks:{scheduled:0}, checks:{watching:0}});

  now += 1000;
  svc.fireDue();
  await turn({state:'progress', summary:'原作业仍在运行'});
  expect(svc.groupWork(group)).toMatchObject({tasks:{working:0, scheduled:1}, checks:{watching:1, completed:0, reportedAt:now}});
  restart();
  now = db.getRule(rule.id)!.nextRunAt;
  svc.fireDue();
  await turn({state:'done', summary:'已核对原作业的交付结果'});
  expect(svc.groupWork(group)).toMatchObject({tasks:{scheduled:0, completed:1}, checks:{watching:0, completed:1, reportedAt:now}});
  svc.setPaused('b', true, 'web');
  expect(svc.groupWork(group, true)).toMatchObject({
    tasks: { completed: 1, paused: 0, waiting: 0 }, checks: { completed: 1 }, items: [{ state: 'completed' }],
    latestResult: { state: 'completed' },
  });
  svc.setPaused('b', false, 'web');

  const task = svc.create({botId:'b', conversationId:otherConv, title:'另群任务', brief:'核对数据'}).task!;
  await flush();
  expect(svc.groupWork(other).tasks.working).toBe(1);
  expect(svc.groupWork(group).tasks.working).toBe(0);
  const taskRun = db.latestRun(task.id)!;
  db.updateRun(taskRun.id, {state:'ended', outcome:'needs_you'});
  expect(svc.groupWork(other).tasks.waiting).toBe(1);
  expect(svc.groupWork(group).tasks.waiting).toBe(0);
});
