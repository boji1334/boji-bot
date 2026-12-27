import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import ssh2, { type ClientChannel } from 'ssh2';
import { WebSocketServer, type WebSocket } from 'ws';

export const TERMINAL_PATH = '/amb/terminal/gzsia';
export const PROFILE_PATH = '/amb/api/terminal/profile';
export interface TerminalProfile { host: string; port: number; username: string; password?: string; privateKey?: string; hostKeySha256: string; gpuFallbackHost?: string }
type Options = { dataDir: string; token: string; profile?: () => TerminalProfile | null; allowedOrigin?: string };
const installed = Symbol.for('boji.remoteTerminal');
export function readTerminalProfile(dataDir: string): TerminalProfile | null {
  const file = path.join(dataDir, 'remote-terminal.json');
  if (!fs.existsSync(file)) return null;
  const p = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!p.host || !p.username || !Number.isInteger(p.port) || p.port < 1 || p.port > 65535 ||
      !/^[a-f0-9]{64}$/i.test(p.hostKeySha256) || !(p.password || p.privateKey)) throw Error('Invalid terminal profile');
  return p;
}
export function terminalAuthorized(req: http.IncomingMessage, token: string): boolean {
  if (!token) return false;
  let supplied = String(req.headers['x-amb-token'] || '');
  for (const part of String(req.headers.cookie || '').split(/;\s*/)) {
    if (part.startsWith('amb_token=')) { try { supplied = decodeURIComponent(part.slice(10)); } catch { return false; } }
  }
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(supplied).digest(), crypto.createHash('sha256').update(token).digest());
}
export function terminalOrigin(req: http.IncomingMessage, allowedOrigin?: string): boolean {
  try {
    const u = new URL(String(req.headers.origin));
    if (allowedOrigin) return u.origin === allowedOrigin;
    const scheme = 'encrypted' in req.socket && req.socket.encrypted ? 'https:' : 'http:';
    return u.host === req.headers.host && u.protocol === scheme;
  } catch { return false; }
}
export function terminalSize(value: any): { cols: number; rows: number } {
  return { cols: Math.max(20, Math.min(400, Math.floor(Number(value?.cols) || 120))),
    rows: Math.max(8, Math.min(160, Math.floor(Number(value?.rows) || 40))) };
}
/** Interpose only two fixed routes, preserving all existing HTTP/connector listeners. */
export function attachRemoteTerminal(server: http.Server, options: Options): { close(): void } {
  const existing = (server as any)[installed]; if (existing) return existing;
  const previousRequests = server.listeners('request') as Array<(q: http.IncomingMessage, r: http.ServerResponse) => void>;
  const previousUpgrades = server.listeners('upgrade') as Array<(q: http.IncomingMessage, s: Duplex, h: Buffer) => void>;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32768, perMessageDeflate: false });
  const sessions = new Set<WebSocket>();
  const profile = options.profile || (() => readTerminalProfile(options.dataDir));
  const request = (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (req.url?.split('?')[0] !== PROFILE_PATH) { for (const f of previousRequests) f.call(server, req, res); return; }
    res.setHeader('cache-control', 'no-store'); res.setHeader('content-type', 'application/json; charset=utf-8');
    if (options.allowedOrigin && terminalOrigin(req, options.allowedOrigin)) {
      res.setHeader('access-control-allow-origin', options.allowedOrigin);
      res.setHeader('access-control-allow-credentials', 'true');
      res.setHeader('vary', 'Origin');
    }
    if (!terminalAuthorized(req, options.token)) { res.writeHead(401).end(JSON.stringify({ error: 'Login required' })); return; }
    if (req.method !== 'GET') { res.writeHead(405).end(); return; }
    try { res.end(JSON.stringify({ id: 'gzsia', name: 'gzsia', command: 'nvtop', configured: !!profile() })); }
    catch { res.writeHead(503).end(JSON.stringify({ error: 'Terminal configuration unavailable' })); }
  };
  const upgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    if (req.url?.split('?')[0] !== TERMINAL_PATH) { for (const f of previousUpgrades) f.call(server, req, socket, head); return; }
    const reject = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (!terminalAuthorized(req, options.token) || !terminalOrigin(req, options.allowedOrigin)) { reject('403 Forbidden'); return; }
    if (sessions.size >= 4) { reject('429 Too Many Requests'); return; }
    let p: TerminalProfile | null; try { p = profile(); } catch { reject('503 Service Unavailable'); return; }
    if (!p) { reject('503 Service Unavailable'); return; }
    wss.handleUpgrade(req, socket, head, ws => connect(ws, p!));
  };
  function connect(ws: WebSocket, p: TerminalProfile): void {
    sessions.add(ws);
    const ssh = new ssh2.Client(); let channel: ClientChannel | undefined, started = false, closed = false, alive = true;
    let size = { cols: 120, rows: 40 };
    const send = (value: object) => { if (ws.readyState === 1) ws.send(JSON.stringify(value)); };
    const cleanup = () => {
      if (closed) return; closed = true; clearTimeout(startDeadline); clearInterval(heartbeat); clearInterval(drain);
      sessions.delete(ws); channel?.destroy(); ssh.destroy();
    };
    const fail = () => { send({ type: 'error', code: 'SSH_CONNECTION', message: 'SSH connection interrupted' }); ws.close(1011); };
    const startDeadline = setTimeout(() => ws.close(1008), 10_000);
    const heartbeat = setInterval(() => { if (!alive) { ws.terminate(); return; } alive = false; ws.ping(); }, 30_000);
    const drain = setInterval(() => { if (ws.bufferedAmount < 65536) channel?.resume(); }, 100);
    ws.on('pong', () => { alive = true; });
    ws.on('close', cleanup); ws.on('error', cleanup);
    ssh.on('error', fail);
    ssh.on('close', () => { if (!closed) ws.close(1011); });
    ssh.on('ready', () => {
      if (closed) { ssh.destroy(); return; }
      ssh.shell({ term: 'xterm-256color', ...size, width: 0, height: 0 }, (error, stream) => {
        if (error) { fail(); return; }
        if (closed) { stream.destroy(); return; }
        channel = stream; stream.setWindow(size.rows, size.cols, 0, 0);
        stream.on('data', (data: Buffer) => {
          if (ws.bufferedAmount > 1024 * 1024) { ws.close(1013); return; }
          if (ws.bufferedAmount > 262144) stream.pause();
          if (ws.readyState === 1) ws.send(data, { binary: true });
        });
        stream.stderr.on('data', (data: Buffer) => { if (ws.readyState === 1) ws.send(data, { binary: true }); });
        stream.on('error', fail); stream.on('close', () => { send({ type: 'exit' }); ws.close(1000); });
        send({ type: 'ready' }); stream.write('nvtop\r');
      });
    });
    ws.on('message', (data, binary) => {
      if (binary) { ws.close(1008); return; }
      let v: any; try { v = JSON.parse(data.toString()); } catch { ws.close(1008); return; }
      if (v.type === 'start' && !started) {
        started = true; clearTimeout(startDeadline); size = terminalSize(v);
        try { ssh.connect({ host: p.host, port: p.port, username: p.username, password: p.password, privateKey: p.privateKey,
          hostHash: 'sha256', hostVerifier: (hash: string) => hash === p.hostKeySha256, readyTimeout: 20000, keepaliveInterval: 15000, keepaliveCountMax: 3 }); }
        catch { fail(); }
      } else if (v.type === 'input' && channel && typeof v.data === 'string' && Buffer.byteLength(v.data) <= 16384) channel.write(v.data);
      else if (v.type === 'resize') { size = terminalSize(v); channel?.setWindow(size.rows, size.cols, 0, 0); }
      else if (v.type !== 'input') ws.close(1008);
    });
  }
  let disposed = false;
  const service = { close() {
    if (disposed) return; disposed = true;
    for (const ws of sessions) ws.terminate(); wss.close();
    server.removeListener('request', request); server.removeListener('upgrade', upgrade); server.removeListener('close', service.close);
    for (const f of previousRequests) server.on('request', f);
    for (const f of previousUpgrades) server.on('upgrade', f);
    delete (server as any)[installed];
  } };
  server.removeAllListeners('request'); server.removeAllListeners('upgrade');
  server.on('request', request); server.on('upgrade', upgrade); server.once('close', service.close);
  (server as any)[installed] = service; return service;
}
