import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createECDH,randomBytes} from 'node:crypto';
import {expect,it,vi,afterEach} from 'vitest';
import {WebCompletion,checkSubscription,type SavedCompletion} from '../src/notifications/web-completion.js';
import {Store,groupPeer} from '../src/store/db.js';import {TaskService} from '../src/tasks/service.js';import {App} from '../src/app.js';import {loadConfig} from '../src/config.js';
const cleanup:(()=>unknown)[]=[];afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
function temp(){const p=fs.mkdtempSync(path.join(os.tmpdir(),'boji-web-notice-'));cleanup.push(()=>{if(path.dirname(fs.realpathSync(p))===fs.realpathSync(os.tmpdir())&&path.basename(p).startsWith('boji-web-notice-'))fs.rmSync(p,{recursive:true,force:true});});return p;}
function subscription(){const ec=createECDH('prime256v1');ec.generateKeys();return {endpoint:'https://web.push.apple.com/'+randomBytes(15).toString('hex'),keys:{p256dh:ec.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};}
it('persists global mute across writers and resumes only new single and group receipts',async()=>{
 const f=fixture();
 f.alerts.device('enable',f.sub);
 const other=new WebCompletion(f.store,f.root,()=>{},f.send,()=>f.clock.now);
 cleanup.push(()=>other.close());
 expect(other.deliverySetting()).toEqual({enabled:true});
 f.alerts.saved(f.event('pending-group',f.gc.id));
 f.alerts.saved(f.event('pending-direct'));
 other.setDelivery(false);
 f.alerts.saved(f.event('muted-direct'));
 const muted=f.event('muted-group',f.gc.id);
 f.alerts.saved(muted);
 await f.alerts.flush();
 await other.close();
 expect(f.alerts.device('state',f.sub)).toEqual({enabled:true});
 const reopened=new WebCompletion(f.store,f.root,()=>{},f.send,()=>f.clock.now);
 cleanup.push(()=>reopened.close());
 expect(reopened.deliverySetting()).toEqual({enabled:false});
 reopened.setDelivery(true);
 f.alerts.saved(muted);
 f.clock.now+=6000;
 await f.alerts.flush();
 expect(f.send).not.toHaveBeenCalled();
 f.alerts.saved(f.event('resumed-direct'));
 f.alerts.saved(f.event('resumed-group',f.gc.id));
 await f.alerts.flush();
 f.clock.now+=6000;
 await f.alerts.flush();
 expect(f.send.mock.calls.map(call=>(call[1] as {route:string}).route)).toEqual(['/#/chat/rgb','/#/group/'+f.group.id]);
});
function fixture(){const root=temp(),store=new Store(':memory:');cleanup.push(()=>store.close());store.createBot({id:'rgb',name:'RGB自监督'});store.createBot({id:'worker',name:'优化模型'});const conv=store.ensureConversation('rgb','web','console'),group=store.createGroup('team',['rgb','worker']),gc=store.ensureConversation('worker','web',groupPeer(group.id),'','group');const send=vi.fn(async(_s:unknown,_b:unknown,_k:unknown)=>201);const clock={now:Date.now()}; const alerts=new WebCompletion(store,root,()=>{},send,()=>clock.now);cleanup.push(()=>alerts.close());const sub=subscription();const event=(id:string,conversationId=conv.id,role:'user'|'assistant'='assistant')=>({id,conversationId,messageId:store.addMessage(conversationId,role,'do not send this message',undefined,{files:['/private/notes.csv']})});return{store,alerts,root,conv,gc,group,send,clock,sub,event};}
it.each(['http://web.push.apple.com/path','https://127.0.0.1/a','https://example.org/anything','https://web.push.apple.com.example.org/test','https://web.push.apple.com@localhost/test','https://web.push.apple.com:9999/test','https://web.push.apple.com/x?y=z','https://web.push.apple.com/x#end'])('rejects unsafe endpoint %s',endpoint=>{expect(()=>checkSubscription({...subscription(),endpoint})).toThrow();});
it('requires real uncompressed P256 points and a 16-byte auth secret',()=>{const s=subscription();expect(checkSubscription(s)).toEqual(s);expect(()=>checkSubscription({...s,keys:{...s.keys,p256dh:Buffer.alloc(65,4).toString('base64url')}})).toThrow();expect(()=>checkSubscription({...s,keys:{...s.keys,auth:'x'}})).toThrow();});
it('only enabled devices get saved receipts; wrong conversation, user, repeats and secrets are excluded',async()=>{const f=fixture();f.alerts.saved(f.event('old'));expect(f.send).not.toHaveBeenCalled();f.alerts.device('enable',f.sub);const e=f.event('new');f.alerts.saved({...e,conversationId:f.gc.id});f.alerts.saved(f.event('user',f.conv.id,'user'));f.alerts.saved(e);f.alerts.saved(e);f.alerts.saved({...e,id:'another id'});await f.alerts.flush();expect(f.send).toHaveBeenCalledTimes(1);expect(f.send.mock.calls[0][1]).toMatchObject({name:'RGB自监督',route:'/#/chat/rgb'});expect(JSON.stringify(f.send.mock.calls[0][1])).not.toMatch(/notes|send this|privateKey/);f.alerts.saved(f.event('group-final',f.gc.id));await f.alerts.flush();expect(f.send).toHaveBeenCalledTimes(1);f.clock.now+=5000;await f.alerts.flush();expect(f.send.mock.calls[1][1]).toMatchObject({name:'优化模型',route:'/#/group/'+f.group.id});f.alerts.device('disable',f.sub);f.alerts.saved(f.event('off'));await f.alerts.flush();expect(f.send).toHaveBeenCalledTimes(2);});
it('keeps the same VAPID key and outbox after restart; retries temporary failures, expires and removes 410 devices',async()=>{const f=fixture();const key=f.alerts.config();f.alerts.device('enable',f.sub);f.send.mockResolvedValueOnce(503);const e=f.event('retry');f.alerts.saved(e);await f.alerts.flush();await f.alerts.close();f.clock.now+=40000;const second=new WebCompletion(f.store,f.root,()=>{},f.send,()=>f.clock.now);cleanup.push(()=>second.close());expect(second.config()).toEqual(key);second.saved(e);await second.flush();expect(f.send).toHaveBeenCalledTimes(2);expect(f.send.mock.calls[0][1]).toEqual(f.send.mock.calls[1][1]);f.send.mockResolvedValueOnce(410);second.saved(f.event('stale'));await second.flush();expect(second.device('state',f.sub)).toEqual({enabled:false});});
it('reports test acceptance not display and rate-limits repeated sends',async()=>{const f=fixture();await expect(f.alerts.test(f.sub)).rejects.toMatchObject({status:409});f.alerts.device('enable',f.sub);expect(await f.alerts.test(f.sub)).toEqual({accepted:true});await expect(f.alerts.test(f.sub)).rejects.toMatchObject({status:429});expect(f.send).toHaveBeenCalledTimes(1);f.clock.now+=20000;f.send.mockResolvedValueOnce(410);await expect(f.alerts.test(f.sub)).rejects.toMatchObject({status:410});expect(f.alerts.device('state',f.sub)).toEqual({enabled:false});});
it('background task delivery is after assistant persistence and only once on success',()=>{const f=fixture(),events:SavedCompletion[]=[];const tasks=new TaskService({store:f.store,host:{workspace:()=>os.tmpdir()} as never,onSavedCompletion:e=>{expect(f.store.getMessage(e.messageId)?.content).toBe('result');expect(f.store.getRun('done-run')?.delivery).toBe(e.id);events.push(e);}});const task={id:'task',conversationId:f.conv.id,botId:'rgb',title:'test',folder:'boji-test'};for(const outcome of ['failed','done'] as const){const id=outcome+'-run';f.store.insertRun({id,botId:'rgb',taskId:'task',sessionId:id,cause:'launch',queuedAt:Date.now()});f.store.updateRun(id,{outcome,state:'ended'});for(let n=0;n<2;n++)(tasks as any).deliver(task,id,outcome,{message:'result'},'fixture');}expect(events).toHaveLength(1);});
it('real app HTTP routes: public shell assets, private settings and API, validated JSON/origin and opt-out',async()=>{const root=temp();const app=new App(loadConfig({dataDir:root,env:{AMB_UI_PORT:'0',AMB_UI_TOKEN:'fixture-only',AMB_AGENT:'off',AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1',AMB_MAGPIE_API_KEY:'fixture',AMB_DEFAULT_MODEL:'test'}}),{fileLog:false});cleanup.push(()=>app.stop());await app.start();const o=new URL(app.web!.url).origin,auth={cookie:'amb_token=fixture-only'},sub=subscription();const get=(p:string,headers={})=>fetch(o+p,{headers});const post=(p:string,headers:Record<string,string>,body:any={subscription:sub})=>fetch(o+'/amb/api/web-push/'+p,{method:'POST',headers:{'content-type':'application/json','x-boji-web-push':'1',...headers},body:JSON.stringify(body)});
expect((await get('/boji-completion-sw.js')).headers.get('content-type')).toContain('javascript');expect(await(await get('/boji-manifest.json')).json()).toMatchObject({scope:'/',start_url:'/',display:'standalone'});expect((await get('/boji-icon-192.png')).headers.get('content-type')).toBe('image/png');expect(await(await get('/')).text()).toContain('/boji-manifest.json');expect((await get('/amb/static/web-completion/settings.html')).status).toBe(401);expect((await get('/amb/api/web-push/config')).status).toBe(401);expect(await(await get('/amb/api/web-push/config',auth)).json()).toEqual({publicKey:expect.any(String)});expect((await post('enable',{origin:o})).status).toBe(401);expect((await post('enable',auth)).status).toBe(403);expect((await post('enable',{...auth,origin:'https://other.invalid'})).status).toBe(403);const headers={...auth,origin:o};expect((await post('enable',{...headers,'content-type':'text/plain'})).status).toBe(415);expect((await post('enable',headers,{subscription:{...sub,endpoint:'http://localhost/test'}})).status).toBe(400);expect(await(await post('enable',headers)).json()).toEqual({enabled:true});expect(await(await post('state',headers)).json()).toEqual({enabled:true});expect(await(await post('disable',headers)).json()).toEqual({enabled:false});});
import {CodexHarness} from '../src/agent/codex.js';
it.each(['real completed turn','manual completion','no active turn','job still running','active child','duplicate status','subagent'] as const)('native goal is a completion only for a qualifying transition: %s',scenario=>{
 const root=temp();const h=new CodexHarness({home:root,cwd:root,model:'fixture',env:{},scripts:root,runtimeDir:root,permission:'ask',prompt:()=>'',requestApproval:async()=>({approved:false})} as any) as any;
 h.scheduleGoal=()=>{};h.sessions.set('main',{alias:'main',native:'native-main',count:1,goal:{status:scenario==='duplicate status'?'complete':'active'}});if(scenario!=='no active turn')h.activeTurns.set('native-main','turn1');if(scenario==='manual completion')h.manualGoalCompletions.add('main');if(scenario==='job still running')h.jobs.set('j',{thread:'native-main'});if(scenario==='active child'){h.parents.set('other','main');h.children.set('other',{active:true});}let id='native-main';if(scenario==='subagent'){h.sessions.set('child',{alias:'child',native:'native-child',count:1,goal:{status:'active'}});h.parents.set('child','main');h.activeTurns.set('native-child','turn2');id='native-child';}
 const seen:any[]=[];h.client.subscribe((n:any)=>seen.push(n));h.notification('thread/goal/updated',{threadId:id,goal:{status:'complete'}});const data=seen.find(n=>n.params?.event?.type==='goal/updated')?.params.event.data;expect(data?.goal.status).toBe('complete');expect(data?.completedInTurn===true).toBe(scenario==='real completed turn');
});

it('keeps queued work, a native wake and a restart on one group question until five quiet seconds',async()=>{
 const f=fixture();
 const {GroupDeliveries}=await import('../src/store/group-deliveries.js');
 const deliveries=new GroupDeliveries(f.store.db);
 f.alerts.device('enable',f.sub);
 const source=f.store.addMessage(groupPeer(f.group.id),'user','group task');
 const reply=(id:string)=>{
   const messageId=f.store.addMessage(f.gc.id,'assistant',id,undefined,{groupSourceId:source});
   f.alerts.saved({id,conversationId:f.gc.id,messageId,kind:'reply'});return messageId;
 };
 const id=deliveries.add(f.group.id,'worker',source,source);
 reply('first step');await f.alerts.flush();f.clock.now+=8000;await f.alerts.flush();
 expect(f.send).not.toHaveBeenCalled();
 deliveries.claim(id);reply('second step');deliveries.retire(id);
 await f.alerts.flush();f.clock.now+=3000;f.store.setKV('inflight:'+f.gc.id,'wake');
 await f.alerts.flush();f.clock.now+=6000;await f.alerts.flush();expect(f.send).not.toHaveBeenCalled();
 const final=reply('final result');f.store.deleteKV('inflight:'+f.gc.id);await f.alerts.flush();
 await f.alerts.close();
 const resumed=new WebCompletion(f.store,f.root,()=>{},f.send,()=>f.clock.now);
 cleanup.push(()=>resumed.close());f.clock.now+=4999;await resumed.flush();expect(f.send).not.toHaveBeenCalled();
 f.clock.now+=1;await resumed.flush();expect(f.send).toHaveBeenCalledTimes(1);
 expect(f.send.mock.calls[0][1]).toMatchObject({messageId:final});
});
it('accepts only the final collaboration receipt even when a stage arrives late',async()=>{
 const f=fixture();f.alerts.device('enable',f.sub);
 const source=f.store.addMessage(groupPeer(f.group.id),'user','collab');
 const receipt=(id:string)=>{const messageId=f.store.addMessage(f.gc.id,'assistant',id,undefined,{groupSourceId:source,groupCollaborationId:'example'});
 f.alerts.saved({id,conversationId:f.gc.id,messageId});return messageId;};
 receipt('collaboration-step:one');await f.alerts.flush();f.clock.now+=10000;await f.alerts.flush();expect(f.send).not.toHaveBeenCalled();
 const final=receipt('collaboration:example');receipt('collaboration-step:late');await f.alerts.flush();
 f.clock.now+=5000;await f.alerts.flush();expect(f.send).toHaveBeenCalledTimes(1);expect(f.send.mock.calls[0][1]).toMatchObject({messageId:final});
});
