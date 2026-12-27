import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
let take:any,peek:any;
beforeEach(async () => {
  vi.resetModules();
  const m = await import('../ui/lib/startup.js');
  take = m.takeBootstrap;
  peek = m.peekBootstrap;
});
afterEach(()=>vi.unstubAllGlobals());
const boot=(path:string,value:any,age=0)=>{const data={version:1,data:{[path]:value}};vi.stubGlobal('__ambBootstrap',Promise.resolve(data));vi.stubGlobal('__ambBootstrapData',data);vi.stubGlobal('__ambBootstrapAt',Date.now()-age);};
describe('bounded authenticated startup seed',()=>{
 it('uses each preloaded API value once, leaving subsequent reloads fresh',async()=>{boot('/bots',{bots:[{id:'original'}]});expect(peek('/bots').bots[0].id).toBe('original');expect(await take('/bots')).toEqual({bots:[{id:'original'}]});expect(await take('/bots')).toBeUndefined();});
 it('rejects an outdated live conversation snapshot rather than replaying it',async()=>{const path='/bots/default/chat?tail=40&compact=1';boot(path,{live:[{id:'old'}]},4000);expect(peek(path)).toBeUndefined();expect(await take(path)).toBeUndefined();});
 it('lets unrelated APIs run without waiting for startup',async()=>{vi.stubGlobal('__ambBootstrap',new Promise(()=>{}));expect(await take('/tasks')).toBeUndefined();});
 it('cancels a conversation read immediately when the user switches away',async()=>{vi.stubGlobal('__ambBootstrap',new Promise(()=>{}));const controller=new AbortController(),read=take('/bots/default/chat?tail=40&compact=1',controller.signal);controller.abort();await expect(read).rejects.toHaveProperty('name','AbortError');});
 it('falls through when a development server has no bootstrap support',async()=>{vi.stubGlobal('__ambBootstrap',Promise.resolve(null));expect(await take('/bots')).toBeUndefined();});
 it('consumes a prefetched group only on its exact route and only once',async()=>{
  const path='/groups/alpha',data={messages:[{id:1}]};
  vi.stubGlobal('__ambGroupBootstrap',{path,data,at:Date.now(),pending:Promise.resolve()});
  expect(await take('/groups/beta')).toBeUndefined();
  expect(await take(path)).toEqual(data);
  expect(await take(path)).toBeUndefined();
 });
 it('discards a stale group snapshot',async()=>{
  vi.stubGlobal('__ambGroupBootstrap',{path:'/groups/alpha',data:{},at:Date.now()-4000,pending:Promise.resolve()});
  expect(await take('/groups/alpha')).toBeUndefined();
 });
});
