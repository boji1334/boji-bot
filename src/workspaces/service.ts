import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Store } from '../store/db.js';
import type { AgentBridge } from '../agent/bridge.js';
import { DEFAULT_SETTINGS } from '../agent/settings.js';
import { RpcPeer, WIRE_LIMIT, WorkspaceError, probeSsh, sshConnect, sshExec, sftp, quote, type SshConfig } from './transport.js';
import { registerSecret } from '../log.js';
export { WorkspaceError } from './transport.js';
export type Mode = 'ask' | 'workspace' | 'full' | 'readonly';
export type Device = { id: string; name: string; kind: 'local' | 'connector' | 'ssh'; online: boolean; lastSeen: number; info?: any; config?: any; revoked?: boolean };
export type Workspace = { id: string; botId: string; deviceId: string; name: string; root: string; permission: Mode; revision: number; legacy: boolean; device: Device; active: boolean };
const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const inside = (root: string, file: string) => { const r = path.relative(root, file); return !path.isAbsolute(r) && r !== '..' && !r.startsWith('..' + path.sep); };
const mode = (m: any): Mode => { if (!['ask','workspace','full'].includes(m)) throw new WorkspaceError('请明确选择三档权限中的一档。'); return m; };
const text = (s: any, max = 160) => String(s || '').trim().slice(0, max);
type Binding = { id: string; workspace: Workspace; peer: RpcPeer; ws?: WebSocket; spec: any; controllers: Set<AbortController>; mapping: [string, string][]; uploaded: Map<string,string> };
export class WorkspaceService {
  private peers = new Map<string, RpcPeer>(); private infos = new Map<string, any>();
  private redeemRate = new Map<string,{time:number,count:number}>(); private unauthenticated=0;
  private pairCodes = new Map<string, { name: string; expires: number }>();
  private bindings = new Map<string, Binding>(); private grants = new Map<string, { spec: any; workspace: Workspace; expires: number }>();
  private changing = new Set<string>(); private connects = new Map<string, Promise<RpcPeer>>();
  private proxy?: http.Server; private proxyWs?: WebSocketServer; private publicWs?: WebSocketServer;
  private key: Buffer; private stopped = false;
  bridge?: AgentBridge;
  busy: (bot: string) => boolean = () => false;
  quiesce: (bot: string, reason?: 'offline') => Promise<void> = async () => {};
  reconnected: (bot: string) => Promise<void> = async () => {};
  private quiescing = new Map<string,Promise<void>>();
  constructor(readonly store: Store, readonly dataDir: string, readonly appRoot: string) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const keyFile = path.join(dataDir, 'device-vault.key');
    if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600, flag: 'wx' });
    this.key = fs.readFileSync(keyFile); if (this.key.length !== 32) throw new Error('Invalid device vault key');
    store.db.exec(`CREATE TABLE IF NOT EXISTS execution_devices(id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,token_hash TEXT NOT NULL DEFAULT '',config TEXT NOT NULL DEFAULT '{}',secret TEXT NOT NULL DEFAULT '',last_seen INTEGER NOT NULL DEFAULT 0,revoked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS bot_workspaces(id TEXT PRIMARY KEY,bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,device_id TEXT NOT NULL REFERENCES execution_devices(id),name TEXT NOT NULL,root TEXT NOT NULL,permission TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,legacy INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS active_workspaces(bot_id TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,workspace_id TEXT NOT NULL REFERENCES bot_workspaces(id));
      CREATE TABLE IF NOT EXISTS workspace_sessions(workspace_id TEXT NOT NULL REFERENCES bot_workspaces(id) ON DELETE CASCADE,conversation_id TEXT NOT NULL,session_id TEXT NOT NULL,PRIMARY KEY(workspace_id,conversation_id));
      CREATE TABLE IF NOT EXISTS workspace_approval_bindings(approval_id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,device_id TEXT NOT NULL,revision INTEGER NOT NULL);`);
    store.db.prepare("INSERT OR IGNORE INTO execution_devices(id,name,kind) VALUES('server','Bot 服务器','local')").run();
    for (const bot of store.listBots()) this.ensure(bot.id);
    store.db.exec(`CREATE TABLE IF NOT EXISTS execution_job_bindings(kind TEXT NOT NULL,id TEXT NOT NULL,workspace_id TEXT NOT NULL,PRIMARY KEY(kind,id));
      CREATE TRIGGER IF NOT EXISTS execution_task_binding AFTER INSERT ON tasks BEGIN INSERT OR IGNORE INTO execution_job_bindings SELECT 'task',NEW.id,workspace_id FROM active_workspaces WHERE bot_id=NEW.bot_id; END;
      CREATE TRIGGER IF NOT EXISTS execution_rule_binding AFTER INSERT ON rules BEGIN INSERT OR IGNORE INTO execution_job_bindings SELECT 'rule',NEW.id,workspace_id FROM active_workspaces WHERE bot_id=NEW.bot_id; END;
      INSERT OR IGNORE INTO execution_job_bindings SELECT 'task',t.id,a.workspace_id FROM tasks t JOIN active_workspaces a ON a.bot_id=t.bot_id;
      INSERT OR IGNORE INTO execution_job_bindings SELECT 'rule',r.id,a.workspace_id FROM rules r JOIN active_workspaces a ON a.bot_id=r.bot_id;`);
  }
  private seal(value: any): string { const iv = crypto.randomBytes(12); const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv); const bytes = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64'); }
  private unseal(value: string): any { const bytes = Buffer.from(value, 'base64'); const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0,12)); decipher.setAuthTag(bytes.subarray(12,28)); return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString()); }
  ensure(botId: string): void {
    if (this.store.db.prepare('SELECT 1 FROM active_workspaces WHERE bot_id=?').get(botId)) return;
    const bot = this.store.getBot(botId); if (!bot) throw new WorkspaceError('Bot 不存在');
    const id = crypto.randomUUID(); const root = path.resolve(this.dataDir, 'workspaces', botId); fs.mkdirSync(root, { recursive: true });
    const permission = bot.settings.permission ?? DEFAULT_SETTINGS.permission;
    this.store.db.prepare('INSERT INTO bot_workspaces(id,bot_id,device_id,name,root,permission,legacy) VALUES(?,?,?,?,?,?,1)').run(id,botId,'server','默认工作区',fs.realpathSync(root),permission);
    this.store.db.prepare('INSERT INTO active_workspaces(bot_id,workspace_id) VALUES(?,?)').run(botId,id);
  }
  private row(id: string): any { return this.store.db.prepare('SELECT * FROM bot_workspaces WHERE id=?').get(id); }
  device(id: string): Device {
    const r: any = this.store.db.prepare('SELECT * FROM execution_devices WHERE id=?').get(id); if (!r) throw new WorkspaceError('设备不存在');
    const cfg = JSON.parse(r.config); return { id:r.id,name:r.name,kind:r.kind,revoked:!!r.revoked,online:!r.revoked && (r.kind === 'local' || !!this.peers.get(id) && !this.peers.get(id)!.closed),lastSeen:r.last_seen,info:this.infos.get(id),config:r.kind === 'ssh' ? cfg : undefined };
  }
  devices(): Device[] { return (this.store.db.prepare('SELECT id FROM execution_devices WHERE revoked=0 ORDER BY rowid').all() as any[]).map(r => this.device(r.id)); }
  private workspace(r: any): Workspace { if (!r) throw new WorkspaceError('工作区不存在'); return { id:r.id,botId:r.bot_id,deviceId:r.device_id,name:r.name,root:r.root,permission:r.permission,revision:r.revision,legacy:!!r.legacy,device:this.device(r.device_id),active:!!this.store.db.prepare('SELECT 1 FROM active_workspaces WHERE workspace_id=?').get(r.id) }; }
  /** Read-only office snapshot: never creates a directory/session or connects a device. */
  peekActive(botId: string): Workspace | null {
    const r = this.store.db.prepare('SELECT w.* FROM bot_workspaces w JOIN active_workspaces a ON a.workspace_id=w.id WHERE a.bot_id=?').get(botId);
    return r ? this.workspace(r) : null;
  }
  active(botId: string): Workspace { this.ensure(botId); const r: any = this.store.db.prepare('SELECT w.* FROM bot_workspaces w JOIN active_workspaces a ON a.workspace_id=w.id WHERE a.bot_id=?').get(botId); return this.workspace(r); }
  list(botId: string): Workspace[] { this.ensure(botId); return (this.store.db.prepare('SELECT * FROM bot_workspaces WHERE bot_id=? ORDER BY rowid').all(botId) as any[]).map(r => this.workspace(r)); }
  signature(botId: string): string { const w = this.active(botId); return `${w.id}:${w.revision}`; }
  assertCurrent(w: Workspace): void { if(this.stopped)throw new WorkspaceError('工作区服务已停止'); const active = this.active(w.botId); if (this.changing.has(w.botId) || active.id !== w.id || active.revision !== w.revision || active.device.revoked) throw new WorkspaceError('工作区或权限已变化；请在当前工作区重新发起操作。'); }
  preflight(botId: string, expected?: string): Workspace { const w = this.active(botId); if (this.changing.has(botId) || expected && expected !== this.signature(botId)) throw new WorkspaceError('工作区已变化，旧消息已停止。'); if(w.device.kind==='local'&&fs.realpathSync(w.root)!==w.root)throw new WorkspaceError('工作区目录标识已变化，请重新选择文件夹'); if (w.device.revoked || w.device.kind === 'connector' && !w.device.online) throw new WorkspaceError(`设备「${w.device.name}」已离线；请接通原设备后继续，不会转到其他设备。`); return w; }
  directory(w: Workspace): string { if (w.device.kind === 'local') return w.root; const p = path.join(this.dataDir,'workspace-cache',w.id); fs.mkdirSync(p,{recursive:true,mode:0o700}); return p; }
  home(w: Workspace): string { return w.legacy ? path.join(this.dataDir,'dsh',w.botId) : path.join(this.dataDir,'dsh','workspaces',w.id); }
  async browse(deviceId: string, directory?: string): Promise<any> {
    const d = this.device(deviceId); if (d.revoked) throw new WorkspaceError('设备已撤销');
    if (d.kind !== 'local') return (await this.peer(deviceId)).call('browse',{path:directory});
    if (!directory) { const roots = [os.homedir()]; if (process.platform === 'win32') for(let i=65;i<=90;i++){const p=String.fromCharCode(i)+':\\';if(fs.existsSync(p))roots.push(p);} else roots.push('/'); return {path:'',parent:null,entries:[...new Set(roots)].map(p=>({name:p,path:p}))}; }
    const root = fs.realpathSync(directory); if(!fs.statSync(root).isDirectory())throw new WorkspaceError('请选择目录');
    const entries=fs.readdirSync(root,{withFileTypes:true}).flatMap(e=>{try{const p=path.join(root,e.name);return fs.statSync(p).isDirectory()?[{name:e.name,path:p}]:[];}catch{return [];}}).sort((a,b)=>a.name.localeCompare(b.name));
    return {path:root,parent:path.dirname(root),entries:entries.slice(0,1000),truncated:entries.length>1000};
  }
  async create(botId: string, b: any): Promise<Workspace> {
    this.ensure(botId);
    const permission = b.permission === undefined ? DEFAULT_SETTINGS.permission : mode(b.permission);
    const d=this.device(text(b.deviceId)); if(d.revoked)throw new WorkspaceError('设备已撤销');
    const requested=text(b.root,4096); if(!requested)throw new WorkspaceError('请选择文件夹');
    let root: string;
    if(d.kind==='local'){root=fs.realpathSync(requested);if(!fs.statSync(root).isDirectory())throw new WorkspaceError('请选择目录');const data=fs.realpathSync(this.dataDir);if(inside(root,data)||inside(data,root)&&!inside(path.join(data,'workspaces'),root))throw new WorkspaceError('Bot 私有数据目录不是项目文件夹');}
    else root=(await (await this.peer(d.id)).call('validate',{path:requested})).path;
    const id=crypto.randomUUID();this.store.db.prepare('INSERT INTO bot_workspaces(id,bot_id,device_id,name,root,permission) VALUES(?,?,?,?,?,?)').run(id,botId,d.id,text(b.name)||root.split(/[\\/]/).filter(Boolean).at(-1)||d.name,root,permission);
    return this.workspace(this.row(id));
  }
  async activate(botId: string, id: string): Promise<Workspace> {
    const r=this.row(id);if(!r||r.bot_id!==botId)throw new WorkspaceError('工作区不存在');if(this.active(botId).id===id)return this.active(botId);
    if(this.changing.has(botId)||this.busy(botId))throw new WorkspaceError('Bot 仍有消息、审批或后台任务，请先停止／完成后再切换工作区。');
    this.changing.add(botId);
    try {
      const old=this.active(botId); await this.quiesce(botId);
      this.store.db.exec('BEGIN IMMEDIATE');
      try {
        this.store.db.prepare('DELETE FROM workspace_sessions WHERE workspace_id=?').run(old.id);
        this.store.db.prepare('INSERT INTO workspace_sessions(workspace_id,conversation_id,session_id) SELECT ?,conversation_id,session_id FROM agent_sessions WHERE bot_id=?').run(old.id,botId);
        this.store.db.prepare('DELETE FROM agent_sessions WHERE bot_id=?').run(botId);
        this.store.db.prepare('INSERT INTO agent_sessions(conversation_id,bot_id,session_id,updated_at) SELECT conversation_id,?,session_id,? FROM workspace_sessions WHERE workspace_id=?').run(botId,Date.now(),id);
        this.store.db.prepare('UPDATE active_workspaces SET workspace_id=? WHERE bot_id=?').run(id,botId);
        const bot=this.store.getBot(botId)!;this.store.updateBot(botId,{settings:{...bot.settings,permission:r.permission}});
        this.store.db.exec('COMMIT');
      } catch(e){this.store.db.exec('ROLLBACK');throw e;}
      return this.active(botId);
    } finally {this.changing.delete(botId);}
  }
  async update(botId: string,id: string,b:any): Promise<Workspace> {
    const r=this.row(id);if(!r||r.bot_id!==botId)throw new WorkspaceError('工作区不存在');
    const permission=b.permission===undefined?r.permission:mode(b.permission);const changed=permission!==r.permission;
    if(this.changing.has(botId))throw new WorkspaceError('工作区正在更新');this.changing.add(botId);
    try{this.store.db.prepare('UPDATE bot_workspaces SET name=?,permission=?,revision=revision+? WHERE id=?').run(b.name===undefined?r.name:text(b.name)||r.name,permission,changed?1:0,id);if(changed&&this.active(botId).id===id){const bot=this.store.getBot(botId)!;this.store.updateBot(botId,{settings:{...bot.settings,permission}});this.invalidate(id);await this.quiesce(botId);}return this.workspace(this.row(id));}finally{this.changing.delete(botId);}
  }
  remove(botId:string,id:string):void {const r=this.row(id);if(!r||r.bot_id!==botId)throw new WorkspaceError('工作区不存在');if(this.active(botId).id===id)throw new WorkspaceError('请先切换到其他工作区');this.store.db.prepare('DELETE FROM bot_workspaces WHERE id=?').run(id);}
  assertJob(botId:string,kind:string,id:string):void { this.preflight(botId);const r:any=this.store.db.prepare('SELECT workspace_id FROM execution_job_bindings WHERE kind=? AND id=?').get(kind,id);if(!r||r.workspace_id!==this.active(botId).id)throw new WorkspaceError('该任务属于其他工作区，请切回创建它的工作区后继续。'); }
  bindApproval(id:string,botId:string):void {const w=this.active(botId);this.store.db.prepare('INSERT OR REPLACE INTO workspace_approval_bindings VALUES(?,?,?,?)').run(id,w.id,w.deviceId,w.revision);}
  approvalCurrent(id:string,botId:string):boolean {const r:any=this.store.db.prepare('SELECT * FROM workspace_approval_bindings WHERE approval_id=?').get(id);if(!r)return true;const w=this.active(botId);return !this.changing.has(botId)&&w.id===r.workspace_id&&w.deviceId===r.device_id&&w.revision===r.revision&&!w.device.revoked;}
  pair(name:string):any {const now=Date.now();for(const[k,v]of this.pairCodes)if(v.expires<now)this.pairCodes.delete(k);if(this.pairCodes.size>=30)throw new WorkspaceError('待配对请求过多');const code=crypto.randomBytes(24).toString('base64url');registerSecret(code);this.pairCodes.set(hash(code),{name:text(name)||'我的电脑',expires:now+10*60_000});return{code,expiresAt:now+10*60_000};}
  redeem(code:string,ip='local'):any {const now=Date.now();for(const[k,r]of this.redeemRate)if(now-r.time>60_000)this.redeemRate.delete(k);const rate=this.redeemRate.get(ip)||{time:now,count:0};if(++rate.count>30||this.redeemRate.size>1000)throw new WorkspaceError('配对请求过多，请稍后重试');this.redeemRate.set(ip,rate);const k=hash(code);const p=this.pairCodes.get(k);if(!p||p.expires<Date.now())throw new WorkspaceError('配对码已失效，请重新生成');this.pairCodes.delete(k);const id=crypto.randomUUID(),token=crypto.randomBytes(32).toString('base64url');registerSecret(token);this.store.db.prepare("INSERT INTO execution_devices(id,name,kind,token_hash) VALUES(?,?,'connector',?)").run(id,p.name,hash(token));return{id,token,protocol:1};}
  async revoke(id:string):Promise<void> {if(id==='server')throw new WorkspaceError('服务器设备保留');this.store.db.prepare('UPDATE execution_devices SET revoked=1,token_hash=\'\',secret=\'\' WHERE id=?').run(id);this.peers.get(id)?.close();for(const w of this.store.listBots().map(b=>this.active(b.id)))if(w.deviceId===id){this.store.db.prepare('UPDATE bot_workspaces SET revision=revision+1 WHERE id=?').run(w.id);this.invalidate(w.id);await this.quiesce(w.botId);}}
  private invalidate(workspaceId:string):void {for(const b of this.bindings.values())if(b.workspace.id===workspaceId){for(const c of b.controllers)c.abort();try{b.peer.send({type:'call',id:crypto.randomUUID(),method:'kill',args:{launch:b.id}});}catch{}b.ws?.close();}}
  accept(ws:WebSocket):void {
    if(this.unauthenticated>=32){ws.close(4429);return;}this.unauthenticated++;let counted=true;const uncount=()=>{if(counted){counted=false;this.unauthenticated--;}};
    const timer=setTimeout(()=>ws.close(4401,'Authentication required'),5000);let accepted=false;
    ws.once('message',async bytes=>{clearTimeout(timer);uncount();try{if(Buffer.byteLength(bytes as Buffer)>4096)throw Error();const f=JSON.parse(bytes.toString());if(f.type!=='hello'||typeof f.token!=='string')throw Error();const r:any=this.store.db.prepare("SELECT * FROM execution_devices WHERE kind='connector' AND token_hash=? AND revoked=0").get(hash(f.token));if(!r)throw Error();if(this.peers.has(r.id))throw new WorkspaceError('设备已连接，请先停止原连接器');const peer=RpcPeer.websocket(ws);accepted=true;this.attach(r.id,peer);ws.send(JSON.stringify({type:'hello',protocol:1}));const info=await peer.call('info');this.infos.set(r.id,info);}catch{ws.close(4401,'Device authentication failed');}});
    ws.once('close',()=>{clearTimeout(timer);uncount();});
  }
  attachPublic(server:http.Server):void {
    const wss=this.publicWs=new WebSocketServer({noServer:true,maxPayload:WIRE_LIMIT,perMessageDeflate:false});
    server.on('upgrade',(req,socket,head)=>{if(req.url?.split('?')[0]!=='/amb/connector'){socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n');return;}if(req.url!== '/amb/connector'||req.headers.origin){socket.destroy();return;}wss.handleUpgrade(req,socket,head,ws=>{(ws as any).alive=true;ws.on('pong',()=>{(ws as any).alive=true;});this.accept(ws);});});
    const heartbeat=setInterval(()=>{for(const ws of wss.clients){if((ws as any).alive===false){ws.terminate();continue;}(ws as any).alive=false;ws.ping();}},20_000);heartbeat.unref();wss.on('connection',ws=>{(ws as any).alive=true;ws.on('pong',()=>{(ws as any).alive=true;});});wss.once('close',()=>clearInterval(heartbeat));
  }
  attach(id:string,peer:RpcPeer):void {
    this.peers.set(id,peer);this.store.db.prepare('UPDATE execution_devices SET last_seen=? WHERE id=?').run(Date.now(),id);
    peer.on('frame',f=>this.frame(id,peer,f));
    peer.once('offline',()=>{
      const current=this.peers.get(id)===peer;if(current)this.peers.delete(id);
      for(const b of [...this.bindings.values()])if(b.peer===peer){for(const c of b.controllers)c.abort();b.ws?.close();this.bindings.delete(b.id);}
      if(!current||this.stopped||this.device(id).revoked)return;
      for(const bot of this.store.listBots())if(this.active(bot.id).deviceId===id&&!this.changing.has(bot.id)){
        this.changing.add(bot.id);this.quiescing??=new Map();
        const pending=Promise.resolve().then(()=>this.quiesce(bot.id,'offline')).catch(()=>{}).finally(()=>{this.changing.delete(bot.id);if(this.quiescing.get(bot.id)===pending)this.quiescing.delete(bot.id);});
        this.quiescing.set(bot.id,pending);
      }
    });
    void this.restorePeer(id,peer).catch(()=>{});
  }
  async restorePeer(id:string,peer:RpcPeer):Promise<void> {
    for(const bot of this.store.listBots()){
      await this.quiescing?.get(bot.id);
      if(this.stopped||peer.closed||this.peers.get(id)!==peer)return;
      if(this.active(bot.id).deviceId===id&&!this.changing.has(bot.id))await this.reconnected?.(bot.id).catch(()=>{});
    }
  }
  private async peer(id:string):Promise<RpcPeer>{const d=this.device(id);if(d.revoked)throw new WorkspaceError('设备已撤销');const peer=this.peers.get(id);if(peer&&!peer.closed)return peer;if(d.kind!=='ssh')throw new WorkspaceError('设备已离线；请启动原设备连接器。');let pending=this.connects.get(id);if(!pending){pending=this.connectSsh(id).finally(()=>this.connects.delete(id));this.connects.set(id,pending);}return pending;}
  async probe(b:any):Promise<any>{const host=text(b.host,255),port=Number(b.port||22);if(!host||!Number.isInteger(port)||port<1||port>65535)throw new WorkspaceError('SSH 主机或端口无效');return{fingerprint:await probeSsh(host,port)};}
  async addSsh(b:any):Promise<Device>{const cfg:SshConfig={host:text(b.host,255),port:Number(b.port||22),username:text(b.username),fingerprint:text(b.fingerprint),nodePath:text(b.nodePath,1024)||'node',...(b.password?{password:String(b.password)}:{}),...(b.privateKey?{privateKey:String(b.privateKey)}:{}),...(b.passphrase?{passphrase:String(b.passphrase)}:{})};if(!cfg.host||!cfg.username||!/^SHA256:[\w+/]+$/.test(cfg.fingerprint)||!Number.isInteger(cfg.port)||cfg.port<1||cfg.port>65535||(!cfg.password&&!cfg.privateKey))throw new WorkspaceError('请填写主机、账号、凭据，并确认探测的 SSH 指纹');for(const secret of [cfg.password,cfg.privateKey,cfg.passphrase])if(secret)registerSecret(secret);const c=await sshConnect(cfg);try{await sshExec(c,quote(cfg.nodePath!)+' -e '+quote("if(Number(process.versions.node.split('.')[0])<24)process.exit(24);console.log(process.platform)"));}finally{c.end();}const id=crypto.randomUUID();const {password,privateKey,passphrase,...publicCfg}=cfg;this.store.db.prepare("INSERT INTO execution_devices(id,name,kind,config,secret) VALUES(?,?,'ssh',?,?)").run(id,text(b.name)||cfg.host,JSON.stringify(publicCfg),this.seal({password,privateKey,passphrase}));try{await this.peer(id);}catch(e){this.store.db.prepare('DELETE FROM execution_devices WHERE id=?').run(id);throw e;}return this.device(id);}
  private async connectSsh(id:string):Promise<RpcPeer>{
    const r:any=this.store.db.prepare("SELECT * FROM execution_devices WHERE id=? AND kind='ssh' AND revoked=0").get(id);if(!r)throw new WorkspaceError('SSH 设备已撤销');const config={...JSON.parse(r.config),...this.unseal(r.secret)} as SshConfig;const client=await sshConnect(config);
    try{
      const node=config.nodePath||'node';const home=await sshExec(client,quote(node)+' -p '+quote("require('node:os').homedir()"));if(!home.startsWith('/')||home.includes('\n'))throw new WorkspaceError('SSH 连接器目前需要 Linux/macOS 及 Node.js 24；Windows 电脑请用本地连接器。');
      const root=home+'/.boji-connector-server';await sshExec(client,'mkdir -p '+quote(root) +' '+quote(root+'/runtime/plugins')+' '+quote(root+'/codex')+' && chmod 700 '+quote(root));const sf=await sftp(client);
      const upload=(local:string,remote:string)=>new Promise<void>((resolve,reject)=>sf.fastPut(local,remote,{mode:0o600},e=>e?reject(e):resolve()));
      for(const file of ['engine.mjs','stdio.mjs','install-runtime.mjs','terminal.mjs','codex-command.mjs','codex-install.mjs','codex-runtime.mjs','codex-hook.mjs','codex-mcp.mjs'])await upload(path.join(this.appRoot,'connector',file),root+'/'+file);
      for(const file of ['package.json','package-lock.json'])await upload(path.join(this.appRoot,'connector','codex',file),root+'/codex/'+file);
      const runtime=path.join(this.appRoot,'dsh-runtime');for(const file of ['package.json','package-lock.json'])await upload(path.join(runtime,file),root+'/runtime/'+file);
      for(const file of fs.readdirSync(path.join(runtime,'plugins')))if(file.endsWith('.mjs'))await upload(path.join(runtime,'plugins',file),root+'/runtime/plugins/'+file);
      sf.end();await sshExec(client,quote(node)+" -e "+quote("if(Number(process.versions.node.split('.')[0])<24)process.exit(24)")+" && cd "+quote(root+'/runtime')+" && (test -f node_modules/@deepseek-ai/dsh/package.json || npm ci --ignore-scripts --no-audit --no-fund) && "+quote(node)+" -e "+quote("const fs=require('fs'); const p='node_modules/@deepseek-ai/dsh/package.json';if(JSON.parse(fs.readFileSync(p)).version!=='0.2.1-rc.4')process.exit(25)"),240_000);
      const peer=await new Promise<RpcPeer>((resolve,reject)=>client.exec('BOJI_RUNTIME='+quote(root+'/runtime')+' BOJI_STATE='+quote(root+'/state')+' '+quote(node)+' '+quote(root+'/stdio.mjs'),(e,stream)=>{if(e)return reject(e);const p=new RpcPeer(f=>stream.write(JSON.stringify(f)+'\n'),()=>{stream.close();client.end();});let buffer='';stream.on('data',(data:Buffer)=>{buffer+=data.toString();if(Buffer.byteLength(buffer)>WIRE_LIMIT){p.close('SSH 协议帧过大');return;}let n;while((n=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,n);buffer=buffer.slice(n+1);try{p.receive(JSON.parse(line));}catch{p.close('SSH 协议错误');}}});stream.once('close',()=>p.close());stream.once('error',()=>p.close());client.once('close',()=>p.close());resolve(p);}));
      if(this.device(id).revoked){peer.close();throw new WorkspaceError('设备已撤销');}this.attach(id,peer);this.infos.set(id,await peer.call('info'));return peer;
    }catch(e){client.end();throw e;}
  }
  private async proxyStart():Promise<void>{if(this.proxy)return;const server=this.proxy=http.createServer((_q,r)=>r.writeHead(404).end());const wss=this.proxyWs=new WebSocketServer({noServer:true,maxPayload:WIRE_LIMIT,perMessageDeflate:false});server.on('upgrade',(req,socket,head)=>{const token=String(req.headers.authorization||'').replace(/^Bearer /,'');const g=this.grants.get(hash(token));this.grants.delete(hash(token));if(!g||g.expires<Date.now()||req.headers.origin){socket.destroy();return;}wss.handleUpgrade(req,socket,head,ws=>{void this.startBinding(g.workspace,g.spec,ws).catch(e=>{if(ws.readyState===1)ws.send(JSON.stringify({type:'error',error:String(e.message)}));ws.close();});});});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));}
  async launchRuntime(w:Workspace,spec:any,command:string):Promise<any>{spec={...spec,env:Object.fromEntries(Object.entries(spec.env||{}).filter(([k])=>!['AMB_BRIDGE_TOKEN','AMB_MAGPIE_KEY'].includes(k)))};this.assertCurrent(w);await this.peer(w.deviceId);await this.proxyStart();const token=crypto.randomBytes(32).toString('base64url');registerSecret(token);for(const[k,v]of this.grants)if(v.expires<Date.now())this.grants.delete(k);this.grants.set(hash(token),{spec,workspace:w,expires:Date.now()+30_000});return{root:w.root,command,args:[path.join(this.appRoot,'connector','process-proxy.mjs')],cwd:this.appRoot,environment:()=>({...Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(?:PATH|Path|SystemRoot|WINDIR|ComSpec|PATHEXT|TEMP|TMP|APPDATA|LOCALAPPDATA|USERPROFILE|HOME|ELECTRON_RUN_AS_NODE)$/.test(k))),BOJI_PROXY_URL:'ws://127.0.0.1:'+(this.proxy!.address() as any).port,BOJI_PROXY_TOKEN:token}),cancelNative:async(sessionIds:string[])=>{for(const b of this.bindings.values())if(b.workspace.id===w.id&&b.spec.engine==='codex')await b.peer.call('native-stop',{launch:b.id,sessionIds},12000);},description:'selected device agent runtime',initializeTimeoutMs:spec.initializeTimeoutMs,shutdownTimeoutMs:3000};}
  private async startBinding(w:Workspace,spec:any,ws:WebSocket):Promise<void>{this.assertCurrent(w);const peer=await this.peer(w.deviceId);const id=crypto.randomUUID();const b:Binding={id,workspace:w,peer,ws,spec,controllers:new Set(),mapping:[],uploaded:new Map()};this.bindings.set(id,b);let input=Promise.resolve();ws.on('message',bytes=>{try{const f=JSON.parse(bytes.toString());this.assertCurrent(w);if(f.type==='input')input=input.then(()=>peer.call('input',{...f,launch:id})).catch(()=>ws.close());if(f.type==='kill')void peer.call('kill',{launch:id}).catch(()=>{});}catch{ws.close();}});ws.once('close',()=>{for(const c of b.controllers)c.abort();void peer.call('kill',{launch:id}).catch(()=>{});this.bindings.delete(id);});
    try{if(spec.engine==='codex'){const info=await peer.call('info',{});if(!['0.167.0','0.169.0','0.169.1'].includes(info.capabilities?.nativeCodex))throw new WorkspaceError('请下载并运行新版电脑连接器的一键安装，原有配对和工作区会保留；本次任务尚未开始。');}const result=await peer.call('launch',{...spec,id,workspaceId:w.id,root:w.root},spec.engine==='codex'?360_000:90_000);b.mapping=[[spec.serverHome,result.home],[spec.serverWorkspace,result.root],[spec.serverRuntime,result.runtime||''],[spec.serverPrompt,result.prompt],[spec.serverBridge,result.bridge]];
      const inbox=path.join(this.directory(w),'inbox');if(fs.existsSync(inbox))for(const entry of fs.readdirSync(inbox,{withFileTypes:true}))if(entry.isFile())await this.push(b,'inbox/'+entry.name,path.join(inbox,entry.name));
      this.assertCurrent(w);if(ws.readyState===1)ws.send(JSON.stringify({type:'ready'}));
    }catch(e){this.bindings.delete(id);void peer.call('kill',{launch:id}).catch(()=>{});throw e;}
  }
  private frame(deviceId:string,peer:RpcPeer,f:any):void{const b=this.bindings.get(f.launch);if(!b||b.peer!==peer||b.workspace.deviceId!==deviceId)return;try{this.assertCurrent(b.workspace);}catch{this.invalidate(b.workspace.id);return;}if(f.type==='process'){if(b.ws?.readyState===1)b.ws.send(JSON.stringify(f));if(f.stream==='exit')this.bindings.delete(b.id);}else if(f.type==='bridge'){void this.bridgeRequest(b,f);}else if(f.type==='bridge-cancel'){for(const c of b.controllers)if((c as any).requestId===f.id)c.abort();}}
  private rewrite(value:any,b:Binding,toDevice:boolean):any{if(typeof value==='string'){let s=value;for(const[a,z]of b.mapping){if(!a||!z)continue;s=s.split(toDevice?a:z).join(toDevice?z:a);}return s;}if(Array.isArray(value))return value.map(v=>this.rewrite(v,b,toDevice));if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,this.rewrite(v,b,toDevice)]));return value;}
  private async bridgeRequest(b:Binding,f:any):Promise<void>{const c=new AbortController();(c as any).requestId=f.id;b.controllers.add(c);const send=(x:any)=>{try{b.peer.send({type:'bridge-response',id:f.id,...x});}catch{}};
    try{if(!this.bridge||!/^\/(?:v1\/(?:chat\/completions|responses(?:\/compact)?|messages)|dsh\/(?:ask|wait|cancel|memory|steward|media|search|connections|control\/(?:poll|result)|task-(?:report|settled|tool|config)))(?:\?.*)?$/.test(f.path)||f.method!=='POST')throw new WorkspaceError('设备桥路由无效');this.assertCurrent(b.workspace);let body=JSON.parse(Buffer.from(f.body,'base64').toString());if(f.path==='/dsh/media'){const refs:string[]=[];const scan=(v:any):void=>{if(typeof v==='string'&&/^workspace(?:-base64)?:/.test(v))refs.push(v.replace(/^workspace(?:-base64)?:/,''));else if(Array.isArray(v))v.forEach(scan);else if(v&&typeof v==='object')Object.values(v).forEach(scan);};scan(body);if(refs.length)await this.collect(b.workspace,refs);}if(f.path.startsWith('/dsh/')){body.botId=b.workspace.botId;if(body.sessionId){const conv=this.store.conversationForSession(String(body.sessionId));const task=this.store.taskBySession(String(body.sessionId));const run:any=this.store.db.prepare('SELECT bot_id FROM runs WHERE session_id=? LIMIT 1').get(String(body.sessionId));if(conv&&this.store.getConversation(conv)?.botId!==b.workspace.botId||task&&task.botId!==b.workspace.botId||run&&run.bot_id!==b.workspace.botId)throw new WorkspaceError('设备会话不属于此 Bot');}if(body.conversationId&&!String(body.conversationId).startsWith(b.workspace.botId+':'))throw new WorkspaceError('会话不属于此设备绑定的 Bot');if(['/dsh/wait','/dsh/cancel'].includes(f.path)){const row=this.store.getApproval(String(body.id||''));if(!row||row.botId!==b.workspace.botId||!this.approvalCurrent(row.id,row.botId))throw new WorkspaceError('审批已失效或属于其他工作区');}if(f.path==='/dsh/media')body=this.rewrite(body,b,false);if(f.path==='/dsh/task-report'&&Array.isArray(body.files)){const task=this.store.taskBySession(String(body.sessionId||''));if(task&&!this.store.collaboration.step(task.id)){const remote=b.workspace.device.info?.platform==='win32'?path.win32:path.posix;const paths=body.files.map((p:any)=>remote.isAbsolute(String(p))?String(p):remote.join(task.folder,String(p)));body.files=await this.collect(b.workspace,paths);}}}const headers={'content-type':'application/json',authorization:'Bearer '+this.bridge.token,'x-api-key':this.bridge.token,'x-amb-bot':b.workspace.botId,...(b.spec.engine==='codex'?{'x-amb-engine':'codex'}:{}),...(f.headers?.['anthropic-version']?{'anthropic-version':String(f.headers['anthropic-version'])}:{})};
      if(f.path==='/dsh/control/poll')await this.syncInputs(b.workspace);
      const response=await fetch(this.bridge.url+f.path,{method:'POST',headers,body:JSON.stringify(body),signal:c.signal});send({status:response.status,contentType:response.headers.get('content-type')||'application/json'});
      if(f.path.startsWith('/dsh/')){let result=await response.json();if(f.path==='/dsh/media')await this.pushArtifacts(b);result=this.rewrite(result,b,true);send({data:Buffer.from(JSON.stringify(result)).toString('base64'),end:true});}
      else{if(response.body)for await(const chunk of response.body as any)send({data:Buffer.from(chunk).toString('base64')});send({end:true});}
    }catch(e){if(!c.signal.aborted)send({status:502,data:Buffer.from(JSON.stringify({error:'工作区设备连接失败，操作已停止。'})).toString('base64'),end:true});}finally{b.controllers.delete(c);}}
  private async push(b:Binding,relative:string,local:string):Promise<void>{const st=fs.lstatSync(local);const signature=st.size+':'+st.mtimeMs;if(b.uploaded.get(relative)===signature)return;if(!st.isFile()||st.isSymbolicLink()||st.size>50*1024*1024)throw new WorkspaceError('附件必须是 50 MiB 以内的普通文件');const fd=fs.openSync(local,'r');try{let offset=0;do{const bytes=Buffer.alloc(Math.min(256*1024,st.size-offset));fs.readSync(fd,bytes,0,bytes.length,offset);await b.peer.call('file',{launch:b.id,path:relative,write:bytes.toString('base64'),offset,final:offset+bytes.length===st.size});offset+=bytes.length;}while(offset<st.size);}finally{fs.closeSync(fd);}b.uploaded.set(relative,signature);}
  private async pushArtifacts(b:Binding):Promise<void>{const root=this.directory(b.workspace);for(const folder of ['media','outbox','generated']){const dir=path.join(root,folder);if(!fs.existsSync(dir))continue;for(const e of fs.readdirSync(dir,{withFileTypes:true}))if(e.isFile())await this.push(b,folder+'/'+e.name,path.join(dir,e.name));}}
  async mkdir(w:Workspace,local:string):Promise<void>{if(w.device.kind==='local')return;const b=[...this.bindings.values()].find(b=>b.workspace.id===w.id);if(!b)throw new WorkspaceError('设备执行未连接');const relative=path.relative(this.directory(w),local);if(!inside(this.directory(w),local))throw new WorkspaceError('任务目录越界');await b.peer.call('mkdir',{launch:b.id,path:relative.split(path.sep).join('/')});}
  async transferFiles(w:Workspace,files:string[],signal?:AbortSignal):Promise<void>{if(w.device.kind==='local')return;this.assertCurrent(w);const peer=await this.peer(w.deviceId),id=crypto.randomUUID();await peer.call('files-open',{id,root:w.root});const b:Binding={id,workspace:w,peer,spec:{},controllers:new Set(),mapping:[],uploaded:new Map()};try{for(const local of files){signal?.throwIfAborted();this.assertCurrent(w);if(!inside(this.directory(w),local))throw new WorkspaceError('交付路径越界');await this.push(b,path.relative(this.directory(w),local).split(path.sep).join('/'),local);}}finally{await peer.call('files-close',{launch:id}).catch(()=>{});}}
  async syncInputs(w:Workspace):Promise<void>{if(w.device.kind==='local')return;const b=[...this.bindings.values()].find(b=>b.workspace.id===w.id);if(!b)return;const inbox=path.join(this.directory(w),'inbox');if(fs.existsSync(inbox))for(const e of fs.readdirSync(inbox,{withFileTypes:true}))if(e.isFile())await this.push(b,'inbox/'+e.name,path.join(inbox,e.name));}
  async refresh(w:Workspace,prompt:string):Promise<void>{if(w.device.kind==='local')return;const b=[...this.bindings.values()].find(b=>b.workspace.id===w.id);if(b)await b.peer.call('refresh',{launch:b.id,prompt});}
  async collect(w:Workspace,paths:string[], opts:{ exact?: boolean } = {}):Promise<string[]>{if(w.device.kind==='local')return paths;const b=[...this.bindings.values()].find(b=>b.workspace.id===w.id);if(!b)throw new WorkspaceError('设备执行已断开；文件未被当作已交付');const out:string[]=[];const targetPath=this.device(w.deviceId).info?.platform==='win32'||/^[A-Za-z]:[\\/]/.test(w.root)?path.win32:path.posix;
    for(const p of [...new Set(paths)].slice(0,8)){const absolute=targetPath.resolve(w.root,p),relative=targetPath.relative(w.root,absolute);if(targetPath.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+targetPath.sep))continue;const dest=path.resolve(this.directory(w),...relative.split(/[\\/]/));if(!inside(this.directory(w),dest))continue;try{fs.mkdirSync(path.dirname(dest),{recursive:true});const temp=dest+'.download-'+crypto.randomBytes(6).toString('hex');let offset=0;try{const fd=fs.openSync(temp,'wx',0o600);try{do{const chunk=await b.peer.call('file',{launch:b.id,path:absolute,offset,...(opts.exact?{exact:true}:{})});const data=Buffer.from(chunk.data,'base64');if(opts.exact&&chunk.exact!==true)throw new WorkspaceError('设备未确认附件的真实路径；请核对连接器版本。');if(chunk.size>50*1024*1024||chunk.next!==offset+data.length)throw new WorkspaceError('文件大小／分块校验失败');fs.writeSync(fd,data);offset=chunk.next;if(offset===chunk.size)break;if(!data.length)throw new WorkspaceError('空文件分块');}while(true);}finally{fs.closeSync(fd);}fs.renameSync(temp,dest);out.push(dest);}finally{fs.rmSync(temp,{force:true});}}catch{/* Unreadable/out-of-root present is omitted, as with local deliverables. */}}
    return out;
  }
  async close():Promise<void>{this.stopped=true;for(const p of this.peers.values())p.close();this.publicWs?.clients.forEach(ws=>ws.terminate());this.publicWs?.close();this.proxyWs?.clients.forEach(ws=>ws.terminate());this.proxyWs?.close();if(this.proxy)await new Promise<void>(resolve=>this.proxy!.close(()=>resolve()));}
}
