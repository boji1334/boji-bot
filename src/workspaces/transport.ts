import { EventEmitter } from 'node:events';
import { randomUUID, createHash } from 'node:crypto';
import ssh2, { type Client as SshClient, type ConnectConfig, type SFTPWrapper } from 'ssh2';
const { Client } = ssh2;
import type WebSocket from 'ws';

export const WIRE_LIMIT = 92 * 1024 * 1024;
export class WorkspaceError extends Error { code = 'WORKSPACE'; constructor(message: string) { super(message); this.name = 'WorkspaceError'; } }
export class RpcPeer extends EventEmitter {
  private calls = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  closed = false;
  constructor(private write: (frame: any) => void, private end: () => void) { super(); }
  send(frame: any): void { if (this.closed) throw new WorkspaceError('设备已离线，请重新连接原设备后继续。'); this.write(frame); }
  receive(frame: any): void {
    if (!frame || typeof frame !== 'object') return;
    if (frame.type === 'reply') { const p = this.calls.get(frame.id); if (!p) return; clearTimeout(p.timer); this.calls.delete(frame.id); frame.ok ? p.resolve(frame.value) : p.reject(new WorkspaceError(String(frame.error || 'Device operation failed'))); }
    else this.emit('frame', frame);
  }
  call(method: string, args: any = {}, timeout = 30_000): Promise<any> {
    if (this.calls.size >= 64) return Promise.reject(new WorkspaceError('设备请求队列已满。'));
    const id = randomUUID();
    return new Promise((resolve, reject) => { const timer = setTimeout(() => { this.calls.delete(id); reject(new WorkspaceError('设备响应超时；该操作不会自动重放。')); }, timeout); timer.unref(); this.calls.set(id, { resolve, reject, timer }); try { this.send({ type: 'call', id, method, args }); } catch (e) { clearTimeout(timer); this.calls.delete(id); reject(e); } });
  }
  close(reason = '设备连接已断开，未完成操作不会自动重放。'): void { if (this.closed) return; this.closed = true; for (const p of this.calls.values()) { clearTimeout(p.timer); p.reject(new WorkspaceError(reason)); } this.calls.clear(); this.end(); this.emit('offline'); }
  static websocket(ws: WebSocket): RpcPeer { const p = new RpcPeer(f => { if (ws.bufferedAmount > WIRE_LIMIT) throw new WorkspaceError('设备连接拥塞'); ws.send(JSON.stringify(f)); }, () => ws.close()); ws.on('message', data => { try { p.receive(JSON.parse(data.toString())); } catch { p.close('设备协议错误'); } }); ws.on('close', () => p.close()); ws.on('error', () => p.close()); return p; }
}
export type SshConfig = { host: string; port: number; username: string; fingerprint: string; password?: string; privateKey?: string; passphrase?: string; nodePath?: string };
export const fingerprint = (key: Buffer) => 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
export async function probeSsh(host: string, port: number): Promise<string> {
  return new Promise((resolve, reject) => { const client = new Client(); let done = false; const timer = setTimeout(() => { if (!done) { done = true; reject(new WorkspaceError('SSH 指纹探测超时')); } client.destroy(); }, 15_000);
    client.on('error', () => { if (!done) { done = true; clearTimeout(timer); reject(new WorkspaceError('SSH 连接失败，请检查主机和端口')); } });
    client.connect({ host, port, username: 'fingerprint-probe', readyTimeout: 12_000, hostVerifier(key: Buffer) { if (!done) { done = true; clearTimeout(timer); resolve(fingerprint(key)); } queueMicrotask(() => client.destroy()); return false; } });
  });
}
export async function sshConnect(config: SshConfig): Promise<SshClient> {
  return new Promise((resolve, reject) => { const client = new Client(); let mismatch = false; client.once('ready', () => resolve(client)); client.once('error', () => { client.destroy(); reject(new WorkspaceError(mismatch ? 'SSH 主机指纹已变化，连接已阻止；请核实服务器后重新添加设备。' : 'SSH 连接或认证失败，请检查主机、账号和凭据。')); });
    client.connect({ ...config, readyTimeout: 20_000, keepaliveInterval: 15_000, keepaliveCountMax: 3, hostVerifier: (key: Buffer) => { mismatch = fingerprint(key) !== config.fingerprint; return !mismatch; } } as ConnectConfig);
  });
}
export const sftp = (client: SshClient) => new Promise<SFTPWrapper>((resolve, reject) => client.sftp((e, s) => e ? reject(e) : resolve(s)));
export const sshExec = (client: SshClient, command: string, timeout = 180_000): Promise<string> => new Promise((resolve, reject) => { client.exec(command, (err, stream) => { if (err) return reject(err); let text = ''; const timer = setTimeout(() => { stream.close(); reject(new WorkspaceError('SSH 初始化超时')); }, timeout); stream.on('data', (b: Buffer) => { text += b.toString(); if (text.length > 64_000) text = text.slice(-64_000); }); stream.stderr.on('data', () => {}); stream.once('error', (e: Error) => { clearTimeout(timer); reject(e); }); stream.once('close', (code: number) => { clearTimeout(timer); code === 0 ? resolve(text.trim()) : reject(new WorkspaceError('SSH 初始化失败，请检查 Node.js 24、npm、网络和目录权限（退出码 ' + code + '）。')); }); }); });
export const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
