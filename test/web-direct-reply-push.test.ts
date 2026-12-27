import { expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createECDH, randomBytes } from 'node:crypto';
import { App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { BotRuntime, type RuntimeOptions } from '../src/core/runtime.js';
import type { InboundEvent } from '../src/core/types.js';
import type { TurnObserver } from '../src/agent/host.js';
import type { AgentManager } from '../src/agent/manager.js';
import type { SavedCompletion } from '../src/notifications/web-completion.js';
import { Store } from '../src/store/db.js';
import { until } from './helpers.js';

const { wire } = vi.hoisted(() => ({ wire: vi.fn(async (_sub: unknown, _body: string) => ({statusCode: 201})) }));
vi.mock('web-push', () => ({ sendNotification: wire }));

it('ordinary chat POSTs produce exactly one opted-in system push, including when the SSE client leaves mid-reply', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'boji-dm-push-'));
  const app = new App(loadConfig({dataDir: root, env: { AMB_UI_PORT:'0', AMB_UI_TOKEN:'fixture-only', AMB_AGENT:'off', AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1', AMB_MAGPIE_API_KEY:'fixture', AMB_DEFAULT_MODEL:'fixture' }}), {fileLog:false});
  const ec=createECDH('prime256v1'); ec.generateKeys();
  const sub={endpoint:'https://web.push.apple.com/non-routing-fixture',keys:{auth:randomBytes(16).toString('base64url'), p256dh:ec.getPublicKey().toString('base64url')}};
  const pending: Array<(answer:string)=>void> = [];
  vi.spyOn(app.models, 'streamChat').mockImplementation(async (_req, delta) => { delta('private fragment'); return new Promise<string>(resolve => pending.push(resolve)); });
  try {
    await app.start(); app.store.updateBot('default',{name:'boji1334yd'});
    const base = new URL(app.web!.url).origin;
    const post=(route:string,body:unknown,signal?:AbortSignal)=>fetch(base+'/amb/api'+route,{method:'POST',headers:{cookie:'amb_token=fixture-only',origin:base,'x-boji-web-push':'1','content-type':'application/json'},body:JSON.stringify(body),signal});
    expect(await (await post('/web-push/enable',{subscription:sub})).json()).toEqual({enabled:true});
    const flags=[{enabled:true,leave:false},{enabled:true,leave:true},{enabled:false,leave:false}];
    for(const [i,{enabled,leave}] of flags.entries()) {
      if(!enabled)expect(await (await post('/web-push/disable',{subscription:sub})).json()).toEqual({enabled:false});
      const controller=new AbortController(), response=await post('/bots/default/chat/stream',{text:`private question ${i}`},controller.signal);
      expect(response.status).toBe(200); await until(()=>pending.length===i+1);
      const count=wire.mock.calls.length; expect(count).toBe(i);
      if(leave) controller.abort();
      const reply=`private final result ${i}`; pending[i](reply);
      if(!leave)expect(await response.text()).toContain('event: done');
      await until(()=>app.store.listMessages('default:web:console').at(-1)?.content===reply);
      await app.webCompletion.flush(); expect(wire).toHaveBeenCalledTimes(count+(enabled?1:0));
      if(enabled){const payload=JSON.parse(wire.mock.calls[count][1]);expect(payload).toMatchObject({version:1,reply:true,name:'boji1334yd',route:'/#/chat/default'});expect(wire.mock.calls[count][1]).not.toContain('private');expect(payload.test).toBeUndefined();}
    }
    expect(JSON.parse(wire.mock.calls[0][1]).tag).not.toBe(JSON.parse(wire.mock.calls[1][1]).tag);
  } finally {
    pending.forEach(done=>done('teardown')); await app.stop();
    if(path.dirname(fs.realpathSync(root))===fs.realpathSync(os.tmpdir())&&path.basename(root).startsWith('boji-dm-push-'))fs.rmSync(root,{recursive:true,force:true});
  }
});

const dm: InboundEvent={id:'fixture',botId:'test',channel:'web',sender:{id:'console'},conversation:{kind:'dm',id:'console'},parts:[{type:'text',text:'普通消息'}],receivedAt:0,replyHandle:{}};
const out={apply:async()=>{}};
it.each(['reply','goal','files','interim only','failed','cancelled','native command','unknown group','group reply','group files','group goal','left group','other channel','other peer'] as const)('agent completion boundary: %s', async scenario=>{
  const store=new Store(':memory:'), controller=new AbortController(), events:SavedCompletion[]=[], savedRoles:string[]=[];store.createBot({id:'test',name:'boji1334yd'});
  const group=store.createGroup('team',['test','other']);
  const isTeam=scenario.startsWith('group ')||scenario==='left group';
  if(scenario==='left group')store.updateGroup(group.id,{members:['other']});
  const agent={available:true,host:()=>({engine:'codex',state:'running',workspace:os.tmpdir()}),settings:()=>({memory:{enabled:false}}),approvals:{bindSink:()=>()=>{}},useCodexSegment:()=>false,prepareCodexSegment:()=>{},peekSeed:()=>'',takeSeed:()=>'',stopTurn:()=>true,
    runTurn:async (_bot:string,input:{observer:TurnObserver})=>{input.observer.onStart?.();input.observer.onInterim?.('planning');if(scenario==='goal'||scenario==='group goal')input.observer.onEvent?.('goal/updated',{completedInTurn:true,goal:{status:'complete'}});if(scenario==='failed')throw Error('fixture');if(scenario==='cancelled')controller.abort();return {text:scenario==='files'||scenario==='group files'||scenario==='interim only'?'':'result',files:scenario==='files'||scenario==='group files'?['/fixture/report']:[]};}} as unknown as AgentManager;
  const runtime=new BotRuntime({store,agent,models:{listModels:async()=>[],streamChat:async()=>{throw Error('unexpected fallback');}},defaultModel:()=>'m',contextMessages:10,contextChars:3000,onSavedCompletion:e=>{events.push(e);savedRoles.push(store.getMessage(e.messageId)?.role??'missing');}});
  const event={...dm,channel:scenario==='other channel'?'weixin' as const:dm.channel, parts:scenario==='native command'?[{type:'text' as const,text:'/compact'}]:dm.parts,conversation:isTeam?{kind:'group' as const,id:'group:'+group.id}:scenario==='unknown group'?{kind:'group' as const,id:'group:fixture'}:scenario==='other peer'?{kind:'dm' as const,id:'other'}:dm.conversation};
  try {await runtime.handle(event,out,{signal:controller.signal});const kind=['goal','group goal'].includes(scenario)?'goal':['reply','files','group reply','group files'].includes(scenario)?'reply':undefined;expect(events.map(e=>e.kind)).toEqual(kind?[kind]:[]);expect(savedRoles).toEqual(kind?['assistant']:[]);if(kind)expect(events[0].id).toBe(`${kind}:test:web:${event.conversation.id}:${events[0].messageId}`);}finally{store.close();}
});

it.each(['text','blank','error after delta','stopped','image','empty image','image failure'] as const)('plain chat and image completion boundary: %s',async scenario=>{
 const store=new Store(':memory:'), events:SavedCompletion[]=[], controller=new AbortController();store.createBot({id:'test',name:'test'});
 const img=scenario.includes('image');const opts:RuntimeOptions={store,defaultModel:()=>'fixture',contextMessages:10,contextChars:3000,modelKind:()=>img?'image':'chat',onSavedCompletion:e=>events.push(e),
 models:{listModels:async()=>[],streamChat:async(_req,delta)=>{if(scenario==='blank')return ' ';delta('delta');if(scenario==='error after delta')throw Error('fixture');if(scenario==='stopped')controller.abort();return '';}},generateImage:async()=>{if(scenario==='image failure')throw Error('fixture');return scenario==='image'?[{name:'result.png',path:'/fixture/result.png'}]:[];}};
 try{await new BotRuntime(opts).handle(dm,out,{signal:controller.signal});expect(events.map(e=>e.kind)).toEqual(['text','image'].includes(scenario)?['reply']:[]);}finally{store.close();}
});
