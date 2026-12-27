import { expect, it, vi } from 'vitest';
import { createECDH, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { until } from './helpers.js';

const { wire } = vi.hoisted(() => ({ wire: vi.fn(async (_sub: unknown, _body: string) => ({statusCode: 201})) }));
vi.mock('web-push', () => ({ sendNotification: wire }));

it('a handoff stays silent until its last reply; an unrelated question has its own quiet period', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'boji-group-push-'));
  const app = new App(loadConfig({dataDir: root, env: { AMB_UI_PORT: '0', AMB_UI_TOKEN: 'fixture-only', AMB_AGENT: 'off',
    AMB_MAGPIE_BASE_URL: 'http://127.0.0.1:9/v1', AMB_MAGPIE_API_KEY: 'fixture', AMB_DEFAULT_MODEL: 'fixture' }}), { fileLog: false });
  const ec = createECDH('prime256v1'); ec.generateKeys();
  const subscription = { endpoint: 'https://web.push.apple.com/team-fixture', keys: {auth: randomBytes(16).toString('base64url'), p256dh: ec.getPublicKey().toString('base64url')} };
  const turns: Array<(reply: string) => void> = [];
  vi.spyOn(app.models, 'streamChat').mockImplementation(async (_req, delta) => { delta('private interim'); return new Promise<string>(resolve => turns.push(resolve)); });
  try {
    await app.start();
    const base = new URL(app.web!.url).origin;
    const post = async (route: string, body: object) => {
      const response = await fetch(base+'/amb/api'+route, {method: 'POST', headers: {cookie: 'amb_token=fixture-only', origin: base,
        'x-boji-web-push': '1', 'content-type': 'application/json'}, body: JSON.stringify(body)});
      expect(response.status).toBe(200); return response.json();
    };
    app.store.updateBot('default',{name:'Alpha'}); app.store.createBot({id:'beta',name:'Beta'});
    const {group} = await post('/groups', {members:['default','beta'],name:'private team'});
    await post('/web-push/enable', {subscription});
    const ask = (text: string) => post(`/groups/${group.id}/messages`, {text});
    await ask('@Alpha private question'); await until(() => turns.length === 1);
    expect(wire).not.toHaveBeenCalled();  // no notifications for the user message or streaming fragments
    turns[0]('@Beta please handle the private result'); await until(() => turns.length === 2);
    const route = '/#/group/'+group.id;
    const notices = () => wire.mock.calls.map(([,body]) => JSON.parse(body));
    await ask('@Alpha separate question'); await until(() => turns.length===3);
    turns[2]('private unrelated answer');
    await until(()=>app.store.listGroupMessages(group.id).some(m=>m.content==='private unrelated answer'));
    await app.webCompletion.flush(); expect(wire).not.toHaveBeenCalled();
    await until(()=>notices().length===1,7500);
    expect(notices()[0]).toMatchObject({name:'Alpha',route,reply:true});
    expect(app.store.getMessage(notices()[0].messageId)?.content).toBe('private unrelated answer');
    turns[1]('private final from Beta');
    await until(()=>notices().length===2,7500);
    expect(notices()[1]).toMatchObject({name:'Beta',route,reply:true});
    expect(app.store.getMessage(notices()[1].messageId)?.content).toBe('private final from Beta');
    await ask('@Alpha @Beta answer independently'); await until(()=>turns.length===5);
    turns[3]('private parallel A');await until(()=>app.store.listGroupMessages(group.id).some(m=>m.content==='private parallel A'));
    turns[4]('private parallel B');await until(()=>notices().length===3,7500);
    expect(app.store.getMessage(notices()[2].messageId)?.content).toBe('private parallel B');
    const messages=app.store.listGroupMessages(group.id).filter(m=>m.role==='assistant');
    for(const m of messages)app.webCompletion.saved({id:'replayed:'+m.id,conversationId:m.conversationId,messageId:m.id,kind:'reply'});
    await app.webCompletion.flush();expect(notices()).toHaveLength(3);
    expect(JSON.stringify(notices())).not.toContain('private');
    await post('/web-push/disable', {subscription});
    await ask('@Alpha last request'); await until(() => turns.length===6); turns[5]('private muted result');
    await until(() => app.store.listGroupMessages(group.id).some(m => m.content==='private muted result'));
    await app.webCompletion.flush(); expect(wire).toHaveBeenCalledTimes(3);
  } finally {
    turns.forEach(done => done('teardown')); await app.stop();
    if (path.dirname(fs.realpathSync(root))===fs.realpathSync(os.tmpdir()) && path.basename(root).startsWith('boji-group-push-')) fs.rmSync(root,{recursive:true,force:true});
  }
},30000);
