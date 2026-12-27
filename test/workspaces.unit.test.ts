import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { beforeEach,afterEach,describe,it,expect,vi } from 'vitest';
import { Store } from '../src/store/db.js';
import { WorkspaceService } from '../src/workspaces/service.js';
import { RpcPeer, WorkspaceError, probeSsh, sshConnect } from '../src/workspaces/transport.js';
import { ApprovalCenter } from '../src/agent/approvals.js';
import { normalizeSettings } from '../src/agent/settings.js';
import { connectorBundle } from '../src/workspaces/bundle.js';
let dir:string,store:Store,w:WorkspaceService;
beforeEach(()=>{dir=fs.mkdtempSync(path.join(os.tmpdir(),'boji-workspaces-'));store=new Store(path.join(dir,'state.db'));store.createBot({id:'a',name:'A'});store.createBot({id:'b',name:'B'});store.updateBot('a',{settings:normalizeSettings({permission:'ask'})});w=new WorkspaceService(store,dir,process.cwd());});
afterEach(async()=>{await w.close();store.close();fs.rmSync(dir,{recursive:true,force:true});});
const folder=(s:string)=>{const p=path.join(dir,'workspaces','fixture-'+s);fs.mkdirSync(p,{recursive:true});return p;};
describe('workspace ownership and persistence',()=>{
 it('gives a new Bot and its first workspace workspace access and persists later choices', async () => {
   expect(store.getBot('b')?.settings.permission).toBe('workspace');
   const initial = w.active('b');
   expect(initial.permission).toBe('workspace');
   await w.update('b',initial.id,{permission:'ask'});
   expect(w.active('b').permission).toBe('ask');
   expect(w.active('a').permission).toBe('ask');
 });
 it('migrates legacy directories and permission without splitting the console conversation',()=>{expect(w.active('a')).toMatchObject({root:path.join(dir,'workspaces','a'),permission:'ask',legacy:true});const c=store.ensureConversation('a','web','console');expect(c.id).toBe('a:web:console');expect(w.home(w.active('a'))).toBe(path.join(dir,'dsh','a'));});
 it('defaults to workspace and validates explicit permissions, directory and bot ownership',async()=>{
   expect((await w.create('a',{root:folder('default'),deviceId:'server'})).permission).toBe('workspace');
   await expect(w.create('a',{root:folder('invalid'),deviceId:'server',permission:'invalid'})).rejects.toThrow('三档');
   await expect(w.create('a',{root:dir,deviceId:'server',permission:'full'})).rejects.toThrow('私有');const x=await w.create('a',{root:folder('one'),deviceId:'server',permission:'workspace'});await expect(w.activate('b',x.id)).rejects.toThrow('不存在');});
 it('preserves each folder/mode/home and restores independent agent sessions; web history stays fixed',async()=>{const old=w.active('a');const c=store.ensureConversation('a','web','console');store.addMessage(c.id,'user','retained');store.setAgentSession(c.id,'a','old-session');const next=await w.create('a',{root:folder('two'),deviceId:'server',permission:'full',name:'Second'});await w.activate('a',next.id);expect(store.getAgentSession(c.id)).toBeUndefined();store.setAgentSession(c.id,'a','second-session');expect(w.home(w.active('a'))).not.toBe(w.home(old));await w.activate('a',old.id);expect(store.getAgentSession(c.id)).toBe('old-session');await w.activate('a',next.id);expect(store.getAgentSession(c.id)).toBe('second-session');expect(store.listConversations('a')).toHaveLength(1);expect(w.active('a').permission).toBe('full');const fresh=new WorkspaceService(store,dir,process.cwd());expect(fresh.active('a').id).toBe(next.id);await fresh.close();});
 it('rejects busy switches, blocks new messages while changing, and invalidates previous permissions',async()=>{const old=w.active('a'),next=await w.create('a',{root:folder('busy'),deviceId:'server',permission:'ask'});w.busy=()=>true;await expect(w.activate('a',next.id)).rejects.toThrow('停止');let done!:()=>void;w.quiesce=()=>new Promise(r=>done=r);const update=w.update('a',old.id,{permission:'full'});expect(()=>w.preflight('a')).toThrow('变化');expect(()=>w.assertCurrent(old)).toThrow('变化');done();await update;expect(w.active('a').revision).toBe(old.revision+1);expect(()=>w.preflight('a',old.id+':'+old.revision)).toThrow('旧消息');expect(()=>w.remove('a',old.id)).toThrow('先切换');});
 it('approval decisions are scoped and cannot be recycled after a mode change',async()=>{const c=new ApprovalCenter(store);c.bindScope=(id,bot)=>w.bindApproval(id,bot);c.validScope=(id,bot)=>w.approvalCurrent(id,bot);const a=c.create({kind:'approval',botId:'a',conversationId:store.ensureConversation('a','web','console').id,sessionId:'s',tool:'write',detail:'file',reason:''});expect(w.approvalCurrent(a.id,'a')).toBe(true);await w.update('a',w.active('a').id,{permission:'workspace'});expect(c.decide(a.id,true,'owner')).toBe(false);expect(store.getApproval(a.id)?.status).toBe('cancelled');});
});
describe('device transport',()=>{
 it('ignores stale socket closure and resumes only after the disconnected peer finishes quiescing',async()=>{
  const device=w.redeem(w.pair('reconnect fixture').code),peer=()=>{let p:RpcPeer;p=new RpcPeer(f=>queueMicrotask(()=>p.receive({type:'reply',id:f.id,ok:true,value:{path:'/same/project'}})),()=>{});return p;};
  const first=peer();w.attach(device.id,first);const selected=await w.create('a',{deviceId:device.id,root:'/same/project',permission:'ask'});await w.activate('a',selected.id);
  let release!:()=>void;const gate=new Promise<void>(r=>release=r),quiesce=vi.fn(async()=>gate),online=vi.fn(async()=>{});w.quiesce=quiesce;w.reconnected=online;
  const second=peer();w.attach(device.id,second);await new Promise(r=>setTimeout(r,0));first.close();await new Promise(r=>setTimeout(r,0));expect(quiesce).not.toHaveBeenCalled();expect(w.active('a').device.online).toBe(true);
  second.close();await new Promise(r=>setTimeout(r,0));expect(quiesce).toHaveBeenCalledWith('a','offline');const third=peer();w.attach(device.id,third);await new Promise(r=>setTimeout(r,0));expect(online).toHaveBeenCalledTimes(1);
  release();await new Promise(r=>setTimeout(r,0));expect(online).toHaveBeenCalledTimes(2);expect(w.active('a').deviceId).toBe(device.id);
 });
 it('uses one-time expiring pairing and does not store raw tokens',()=>{const pair=w.pair('Office');const credentials=w.redeem(pair.code);expect(()=>w.redeem(pair.code)).toThrow('失效');const row:any=store.db.prepare('SELECT * FROM execution_devices WHERE id=?').get(credentials.id);expect(JSON.stringify(row)).not.toContain(credentials.token);expect(w.device(credentials.id).online).toBe(false);});
 it('keeps two devices with identical paths distinct; offline has no fallback',async()=>{const a=w.redeem(w.pair('Office A').code),b=w.redeem(w.pair('Office B').code);const calls:string[]=[];for(const d of[a,b]){let peer:RpcPeer;peer=new RpcPeer(f=>{calls.push(d.id);queueMicrotask(()=>peer.receive({type:'reply',id:f.id,ok:true,value:{path:'/same/project',platform:'linux'}}));},()=>{});w.attach(d.id,peer);}const wa=await w.create('a',{deviceId:a.id,root:'/same/project',permission:'ask'}),wb=await w.create('a',{deviceId:b.id,root:'/same/project',permission:'full'});expect(wa.deviceId).not.toBe(wb.deviceId);expect(w.directory(wa)).not.toBe(w.directory(wb));expect(calls).toEqual([a.id,b.id]);await w.activate('a',wa.id);await w.revoke(a.id);expect(()=>w.preflight('a')).toThrow('离线');expect(w.active('a').deviceId).toBe(a.id);});
 it('fails pending calls on disconnect, without replaying writes',async()=>{let writes=0;const p=new RpcPeer(()=>writes++,()=>{});const call=p.call('file',{write:'eA=='});p.close();await expect(call).rejects.toThrow('重放');expect(writes).toBe(1);await expect(p.call('file')).rejects.toThrow('离线');});
 it('packages connector sources with lockfile and plugins into a valid ZIP',()=>{const zip=connectorBundle(process.cwd());expect(zip.readUInt32LE(0)).toBe(0x04034b50);expect(zip.includes(Buffer.from('runtime/package-lock.json'))).toBe(true);expect(zip.includes(Buffer.from('amb-operation-gate.mjs'))).toBe(true);});
 it('encrypts SSH credentials and pins host keys before authentication',async()=>{const {Server}=await import('ssh2');const {privateKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs1',format:'pem'},publicKeyEncoding:{type:'pkcs1',format:'pem'}});let auth=0;const server=new Server({hostKeys:[privateKey]},client=>{client.on('error',()=>{});client.on('authentication',ctx=>{auth++;ctx.reject();});});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));try{const port=(server.address() as any).port;const fp=await probeSsh('127.0.0.1',port);expect(fp).toMatch(/^SHA256:/);expect(auth).toBe(0);await expect(sshConnect({host:'127.0.0.1',port,username:'fixture',fingerprint:'SHA256:wrong',password:'not-for-other-host'})).rejects.toThrow('指纹');expect(auth).toBe(0);const seal=(w as any).seal({password:'fixture-secret'});expect(seal).not.toContain('fixture-secret');expect((w as any).unseal(seal)).toEqual({password:'fixture-secret'});}finally{await new Promise<void>(r=>server.close(()=>r()));}},20000);
});
describe('device executor file fence',()=>{
 it('validates target folders and transfers in bounded atomic chunks, rejecting traversal/symlinks',async()=>{const mod=await import(pathToFileURL(path.join(process.cwd(),'connector','engine.mjs')).href);const root=folder('engine'),state=path.join(dir,'connector-state');const e=new mod.DeviceEngine(()=>{},{stateDir:state,runtime:path.join(process.cwd(),'dsh-runtime')});try{const validated=await e.call('validate',{path:root});expect(validated.path).toBe(fs.realpathSync(root));e.scopes.set('fixture',{root});await e.call('file',{launch:'fixture',path:'chunks.bin',write:Buffer.from('one').toString('base64'),offset:0});expect(fs.existsSync(path.join(root,'chunks.bin'))).toBe(false);await e.call('file',{launch:'fixture',path:'chunks.bin',write:Buffer.from('two').toString('base64'),offset:3,final:true});expect(fs.readFileSync(path.join(root,'chunks.bin'),'utf8')).toBe('onetwo');expect((await e.call('file',{launch:'fixture',path:'chunks.bin'})).size).toBe(6);await expect(e.call('file',{launch:'fixture',path:'../../outside',write:'eA==',final:true})).rejects.toThrow('outside');await expect(e.call('validate',{path:state})).rejects.toThrow('state');if(process.platform!=='win32'){fs.symlinkSync(dir,path.join(root,'link'));await expect(e.call('file',{launch:'fixture',path:'link/state.db'})).rejects.toThrow('outside');}}finally{await e.close();}await expect(e.call('info',{})).rejects.toThrow('stopped');});
});
