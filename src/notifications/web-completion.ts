import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash, createECDH, ECDH } from 'node:crypto';
import { GroupPush, groupPushSchema } from './group-push.js';
import type { Conversation, Store } from '../store/db.js';

export type SavedCompletion = { id: string; conversationId: string; messageId: number; kind?: "reply" | "goal" };
/** Only the owner's console and current members of a web team have a notification destination. */
export function webCompletionRoute(store: Store, conv: Conversation | undefined): string | undefined {
  if (conv?.channel !== 'web') return;
  const validId = /^[A-Za-z0-9_-]{1,100}$/;
  if (conv.kind === 'dm' && conv.peerId === 'console' && validId.test(conv.botId)) return `/#/chat/${conv.botId}`;
  if (conv.kind !== 'group' || !conv.peerId.startsWith('group:')) return;
  const id = conv.peerId.slice('group:'.length);
  if (validId.test(id) && store.getGroup(id)?.members.includes(conv.botId)) return `/#/group/${id}`;
}

export type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };
type Keys = { publicKey: string; privateKey: string };
type Notice = { version: 1; name: string; route: string; tag: string; test?: true; reply?: true };
type Send = (sub: Subscription, body: Notice, keys: Keys) => Promise<number>;
export class WebPushError extends Error { constructor(readonly status: number, why: string) { super(why); } }
const digest = (s:string) => createHash('sha256').update(s).digest('base64url');
const DAY = 86400000, EXPIRY = 6*3600000;
const isApplePush = (host:string) => /^(?:[a-z0-9-]+\.)+push\.apple\.com$/.test(host);
const bad = (s:string):never => { throw new WebPushError(400,s); };
export function checkSubscription(v: any): Subscription {
  if (!v || typeof v.endpoint !== 'string' || v.endpoint.length > 2048 || typeof v.keys?.p256dh !== 'string' || typeof v.keys?.auth !== 'string') return bad('订阅格式不正确，请重新开启提醒。');
  let u:URL; try { u=new URL(v.endpoint); } catch { return bad('无效的推送地址。'); }
  const apple = isApplePush(u.hostname);
  const standard = apple || u.hostname === 'fcm.googleapis.com' || u.hostname === 'updates.push.services.mozilla.com' || u.hostname === 'push.services.mozilla.com';
  if (!standard || u.protocol !== 'https:' || u.username || u.password || u.port || u.hash || u.search || u.href!==v.endpoint || !/^\/[A-Za-z0-9_:.~/-]+$/.test(u.pathname)) return bad('不支持这个推送服务地址。');
  const {p256dh,auth}=v.keys;
  if (!/^[A-Za-z0-9_-]{87}$/.test(p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(auth)) return bad('订阅密钥格式不正确。');
  const pk=Buffer.from(p256dh,'base64url');
  try { if(pk[0]!==4 || pk.toString('base64url')!==p256dh || Buffer.from(auth,'base64url').toString('base64url')!==auth) throw 0; ECDH.convertKey(pk,'prime256v1'); }
  catch { return bad('订阅密钥无效。'); }
  return {endpoint:u.href,keys:{p256dh,auth}};
}
const transport:Send = async (sub,body,keys) => {
  // No third-party relay or vendor account: a standard encrypted push to the browser's own service.
  const lib = await import('web-push');
  // Apple's Web Push service rejected our optional wire Topic (400 BadWebPushTopic).
  // The encrypted notification tag and the local outbox still deduplicate the event.
  const wireTopic = isApplePush(new URL(sub.endpoint).hostname) ? {} : {topic:body.tag};
  const subject = process.env.AMB_WEB_PUSH_SUBJECT?.trim() || 'https://github.com/boji1334/boji-bot';
  try {
    const response = await lib.sendNotification(sub, JSON.stringify(body), {
      TTL: Math.floor(EXPIRY / 1000), urgency: 'normal', ...wireTopic,
      timeout: 8000, vapidDetails: { subject, ...keys },
    });
    return response.statusCode;
  }
  catch (e) { return Number((e as {statusCode?:number})?.statusCode) || 0; }
};
const schema=`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1500;
 CREATE TABLE IF NOT EXISTS creds(id INTEGER PRIMARY KEY CHECK (id=1), pub TEXT NOT NULL, priv TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, sub TEXT NOT NULL, tested INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, receipt INTEGER NOT NULL UNIQUE, stamp INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS pending(event TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE, device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, payload TEXT NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(event,device));
 CREATE TABLE IF NOT EXISTS delivery_setting(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)));
 INSERT OR IGNORE INTO delivery_setting VALUES(1,1);
 CREATE TRIGGER IF NOT EXISTS skip_muted_push BEFORE INSERT ON pending
 WHEN (SELECT enabled FROM delivery_setting WHERE id=1)=0 BEGIN SELECT RAISE(IGNORE); END;`;
/** The opt-in subscriptions and VAPID identity are private server state, never part of conversation exports. */
export class WebCompletion {
  private db?:DatabaseSync; private timer?:NodeJS.Timeout; private pump?:Promise<void>; private closed=false;
  private groups?:GroupPush; private groupTimer?:NodeJS.Timeout;
  private readonly dir:string; private readonly dbPath:string;
  constructor(private readonly store:Store, dataDir:string, private warn:(s:string)=>void=()=>{}, private send:Send=transport, private now=Date.now, private groupOnly=false) {
    this.dir=path.join(dataDir,'private-web-push'); this.dbPath=path.join(this.dir,'push.sqlite');
    if(fs.existsSync(this.dbPath)) { try { this.open(); } catch { this.warn('Web Push storage unavailable'); } }
  }
  private open():DatabaseSync {
    if(this.closed) throw new WebPushError(503,'提醒服务正在关闭。');
    if(this.db) return this.db;
    fs.mkdirSync(this.dir,{recursive:true,mode:0o700}); const db=new DatabaseSync(this.dbPath);
    try {
      fs.chmodSync(this.dbPath,0o600); db.exec(schema+groupPushSchema);
      if(!db.prepare('SELECT 1 FROM creds WHERE id=1').get()) { const ec=createECDH('prime256v1');ec.generateKeys();db.prepare('INSERT OR IGNORE INTO creds VALUES(1,?,?)').run(ec.getPublicKey().toString('base64url'),Buffer.from(ec.getPrivateKey().toString('hex').padStart(64,'0'),'hex').toString('base64url')); }
      this.db=db;
      this.groups=new GroupPush(this.store.db,db);
      this.groups.discover();
      this.checkGroupsSoon();
      this.timer=setInterval(()=>{void this.flush();},30_000);this.timer.unref(); return db;
    } catch(e) {db.close();throw e;}
  }
  private checkGroupsSoon() {
    if(this.closed||this.groupOnly||this.groupTimer)return;
    this.groupTimer=setTimeout(()=>{this.groupTimer=undefined;void this.flush();},250);
    this.groupTimer.unref();
  }
  private keys():Keys { const r=this.open().prepare('SELECT pub AS publicKey, priv AS privateKey FROM creds WHERE id=1').get()!;return r as unknown as Keys; }
  config() {return {publicKey:this.keys().publicKey};}
  deliverySetting() {
    return {enabled: this.open().prepare('SELECT enabled FROM delivery_setting WHERE id=1').get()?.enabled === 1};
  }
  setDelivery(enabled: unknown) {
    if (typeof enabled !== 'boolean') throw new WebPushError(400, '请选择开启或关闭消息通知。');
    const db = this.open();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE delivery_setting SET enabled=? WHERE id=1').run(Number(enabled));
      if (!enabled) db.exec('DELETE FROM pending; DELETE FROM group_push; DELETE FROM group_quiet;');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return {enabled};
  }
  device(action:string, value:unknown) {
    const sub=checkSubscription(value), id=digest(sub.endpoint), db=this.open();
    if(action==='disable') {db.prepare('DELETE FROM devices WHERE id=?').run(id);return {enabled:false};}
    const row=db.prepare('SELECT sub FROM devices WHERE id=?').get(id);
    if(action==='state') return {enabled:row?.sub===JSON.stringify(sub)};
    if(action!=='enable') throw new WebPushError(404,'未知操作。');
    if(!row && Number(db.prepare('SELECT count(*) AS n FROM devices').get()?.n)>=32) throw new WebPushError(409,'已达到设备数量上限，请先关闭不用的设备。');
    db.prepare('INSERT INTO devices(id,sub) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET sub=excluded.sub').run(id,JSON.stringify(sub));
    return {enabled:true};
  }
  async test(value:unknown) {
    const sub=checkSubscription(value),id=digest(sub.endpoint),db=this.open();const raw=JSON.stringify(sub);
    const row=db.prepare('SELECT tested FROM devices WHERE id=? AND sub=?').get(id,raw);
    if(!row)throw new WebPushError(409,'请先开启这台手机的完成提醒。');
    if(Number(row.tested)>this.now()-15_000)throw new WebPushError(429,'刚发送过测试，请稍等 15 秒。');
    db.prepare('UPDATE devices SET tested=? WHERE id=?').run(this.now(),id);
    const result=await this.send(sub,{version:1,name:'Boji Bot',route:'/',tag:'boji-test',test:true},this.keys()).catch(()=>0);
    if(result>=200&&result<300)return {accepted:true};
    if(result===404||result===410){db.prepare('DELETE FROM devices WHERE id=? AND sub=?').run(id,raw);throw new WebPushError(410,'此订阅已失效，请重新开启。');}
    throw new WebPushError(502,'推送服务没有接收测试，请稍后再试。');
  }
  saved(e:SavedCompletion):boolean {
    const db=this.db;if(this.closed)return false;if(!db)return true; // until the first opt-in this is free
    try {
      if(!db.prepare('SELECT 1 FROM devices LIMIT 1').get())return true;
      const receipt=this.store.db.prepare('SELECT role,conversation_id FROM messages WHERE id=?').get(e.messageId);
      const c=this.store.getConversation(e.conversationId);
      if(!c||receipt?.role!=='assistant'||receipt.conversation_id!==c.id)return true;
      const route=webCompletionRoute(this.store,c);if(!route)return true;
      const name=Array.from((this.store.getBot(c.botId)?.name||'').replace(/[\s\p{Cc}\p{Cf}]+/gu,' ').trim()).slice(0,48).join('');if(!name)return true;
      const key=digest(e.id), tag=key.slice(0,32), at=this.now();const body:Notice={version:1,name,route,tag};
      if(e.kind==='reply')body.reply=true;
      db.exec('BEGIN IMMEDIATE');try{
        if(db.prepare('INSERT OR IGNORE INTO events VALUES(?,?,?)').run(key,e.messageId,at).changes)db.prepare('INSERT INTO pending(event,device,payload,due) SELECT ?,id,?,? FROM devices').run(key,JSON.stringify(body),at);
        db.exec('COMMIT');
      }catch(err){db.exec('ROLLBACK');throw err;}
      if(c.kind==='group')this.checkGroupsSoon();
      void this.flush();return true;
    }catch{this.warn('Could not queue a saved web completion');return false;}
  }
  flush():Promise<void> {
    if(this.pump)return this.pump;
    if(this.closed||!this.db)return Promise.resolve();
    this.pump=Promise.resolve().then(()=>this.drain()).catch(()=>this.warn('Web completion delivery deferred')).finally(()=>{this.pump=undefined;});return this.pump;
  }
  private async drain() {
    const db=this.db!; const now=this.now();
    if(!this.groupOnly){
      db.prepare('DELETE FROM events WHERE stamp<?').run(now-30*DAY);
      db.prepare('DELETE FROM pending WHERE event IN (SELECT id FROM events WHERE stamp<?)').run(now-EXPIRY);
    }
    db.prepare('DELETE FROM group_push WHERE attempts>0 AND event IN (SELECT id FROM events WHERE stamp<?)').run(now-EXPIRY);
    if(db.prepare('SELECT 1 FROM group_quiet LIMIT 1').get()){
      db.exec('BEGIN IMMEDIATE');
      try {
        if(this.groups!.reconcile(now))this.checkGroupsSoon();
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');this.checkGroupsSoon();throw e;}
    }
    for(const table of (this.groupOnly?['group_push']:['pending','group_push'])){
     for(let n=0;n<32&&!this.closed;n++){
      const r=db.prepare('SELECT p.*,d.sub FROM '+table+' p JOIN devices d ON d.id=p.device WHERE due<=? ORDER BY due LIMIT 1').get(this.now());if(!r)break;
      const mark=db.prepare('DELETE FROM '+table+' WHERE event=? AND device=?');
      const args=[String(r.event),String(r.device)];
      const lease=db.prepare('UPDATE '+table+' SET due=?,attempts=attempts+1 WHERE event=? AND device=? AND due<=?').run(this.now()+Math.min(1800000,30000*2**Math.min(6,Number(r.attempts))),...args,this.now());
      if(!lease.changes)continue;
      const code=await this.send(JSON.parse(String(r.sub)),JSON.parse(String(r.payload)),this.keys()).catch(()=>0);
      if(code===410||code===404)db.prepare('DELETE FROM devices WHERE id=? AND sub=?').run(String(r.device),String(r.sub));
      if((code>=200&&code<300)||(code>=400&&code<500&&![408,429].includes(code))){mark.run(...args);if([401,403].includes(code))this.warn('Push service rejected Web Push identity');}
    }
  }
  }
  async close(){clearTimeout(this.groupTimer);this.closed=true;clearInterval(this.timer);await this.pump;this.db?.close();this.db=undefined;}
}
