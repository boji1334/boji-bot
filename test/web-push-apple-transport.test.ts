import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createECDH, randomBytes} from 'node:crypto';
import {expect, it, vi} from 'vitest';
import {Store} from '../src/store/db.js';
import {WebCompletion} from '../src/notifications/web-completion.js';

const {send} = vi.hoisted(() => ({ send: vi.fn(async (_sub:unknown, _body:string, _options:{topic?:string}) => ({statusCode:201})) }));
vi.mock('web-push', () => ({sendNotification:send}));

it('omits wire Topic for both Apple tests and saved results, keeps encrypted tags and other providers unchanged', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-topic-test-'));
  const store=new Store(':memory:'); const service=new WebCompletion(store,root);
  try {
    const ec=createECDH('prime256v1'); ec.generateKeys();
    const payloadKeys={p256dh:ec.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')};
    const providers=['web.push.apple.com','test.push.apple.com','fcm.googleapis.com'];
    for(const host of providers){
      const sub={endpoint:`https://${host}/fixture`,keys:payloadKeys};
      service.device('enable',sub); await expect(service.test(sub)).resolves.toEqual({accepted:true});
    }
    store.createBot({id:'example',name:'Example'});
    const conv=store.ensureConversation('example','web','console');
    const event={id:'same-result',conversationId:conv.id,messageId:store.addMessage(conv.id,'assistant','not for push')};
    service.saved(event); service.saved(event); await service.flush();
    expect(send).toHaveBeenCalledTimes(6);
    for(const [sub,raw,opts] of send.mock.calls){
      const notice=JSON.parse(raw), host=new URL((sub as {endpoint:string}).endpoint).hostname;
      expect(notice.tag).toMatch(notice.test?/^boji-test$/:/^[A-Za-z0-9_-]{32}$/);
      if(host.endsWith('.push.apple.com'))expect(opts).not.toHaveProperty('topic');
      else expect(opts.topic).toBe(notice.tag);
      expect(raw).not.toContain('not for push');
    }
  } finally {
    await service.close(); store.close();
    const safe=fs.realpathSync(root);
    if(path.dirname(safe)===fs.realpathSync(os.tmpdir())&&path.basename(safe).startsWith('boji-topic-test-'))fs.rmSync(safe,{recursive:true,force:true});
  }
});
