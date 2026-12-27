/** Device-side executor. Only a paired controller may call this protocol. No model credentials. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { cancelNativeJobs } from './codex-command.mjs';
import { codexLaunch, CODEX_VERSION } from './codex-runtime.mjs';
import { fileURLToPath } from 'node:url';
export const PROTOCOL = 1;
export const MAX_FILE = 50 * 1024 * 1024;
const here = path.dirname(fileURLToPath(import.meta.url));
const inside = (root, file) => { const r = path.relative(root, file); return !path.isAbsolute(r) && r !== '..' && !r.startsWith('..' + path.sep); };
const id = value => { if (!/^[a-zA-Z0-9_.-]{1,100}$/.test(value)) throw Error('Invalid identity'); return value; };
export async function browse(directory) {
  if (!directory) {
    const roots = [os.homedir()];
    if (process.platform === 'win32') for (let n = 65; n <= 90; n++) { const p = String.fromCharCode(n) + ':\\'; if (fs.existsSync(p)) roots.push(p); }
    else roots.push('/');
    return { path: '', parent: null, entries: [...new Set(roots)].map(p => ({ name: p, path: p })) };
  }
  const root = fs.realpathSync(directory);
  if (!fs.statSync(root).isDirectory()) throw Error('Not a directory');
  const entries = fs.readdirSync(root, { withFileTypes: true }).flatMap(e => {
    try { const p = path.join(root, e.name); return fs.statSync(p).isDirectory() ? [{ name: e.name, path: p, symlink: e.isSymbolicLink() }] : []; } catch { return []; }
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { path: root, parent: path.dirname(root), entries: entries.slice(0, 1000), truncated: entries.length > 1000 };
}
export class DeviceEngine {
  processes = new Map(); requests = new Map(); scopes = new Map(); bridge; closed = false;
  constructor(send, options = {}) {
    this.send = frame => { if (this.closed) return; try { send(frame); } catch { void this.close(); } }; this.stateDir = options.stateDir || path.join(os.homedir(), '.boji-connector');
    this.runtime = options.runtime || path.join(here, 'runtime');
    fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 }); this.stateDir = fs.realpathSync(this.stateDir);
  }
  info() { return { capabilities: { nativeCodex: CODEX_VERSION }, protocol: PROTOCOL, platform: process.platform, arch: process.arch, hostname: os.hostname(), home: os.homedir(), node: process.version, runtimeReady: fs.existsSync(path.join(this.runtime, 'node_modules/@deepseek-ai/dsh/package.json')) }; }
  async call(method, args) {
    if (this.closed) throw Error('Connector has stopped');
    if (method === 'info') return this.info();
    if (method === 'browse') return browse(args.path);
    if (method === 'validate') {
      const real = fs.realpathSync(args.path); if (!fs.statSync(real).isDirectory()) throw Error('Not a directory');
      if (inside(fs.realpathSync(this.stateDir), real) || inside(real, fs.realpathSync(this.stateDir))) throw Error('Connector state is not a project directory');
      return { path: real, platform: process.platform };
    }
    if (method === 'launch') return this.launch(args);
    if (method === 'native-stop') { const scope=this.scopes.get(args.launch);if(!scope?.home)throw Error('Expired native execution');await cancelNativeJobs(scope.home,args.sessionIds);return {}; }
    if (method === 'input') { const p = this.processes.get(args.launch); if (!p) throw Error('Process is not running'); if (args.eof) p.stdin.end(); else { const scope = this.scopes.get(args.launch); scope.input += Buffer.from(args.data, 'base64').toString(); if (scope.input.length > 92 * 1024 * 1024) throw Error('Input frame too large'); let n; while ((n = scope.input.indexOf('\n')) >= 0) { const line = scope.input.slice(0, n); scope.input = scope.input.slice(n + 1); p.stdin.write(scope.rewrite(line) + '\n'); } } return {}; }
    if (method === 'kill') { await this.kill(args.launch); return {}; }
    if (method === 'file') return this.file(args);
    if (method === 'mkdir') { const {file}=this.scoped(args); fs.mkdirSync(file,{recursive:true}); return {}; }
    if (method === 'files-open') { id(args.id); const root=fs.realpathSync(args.root); if(root!==args.root||inside(root,this.stateDir)||inside(this.stateDir,root))throw Error('Invalid workspace root'); this.scopes.set(args.id,{id:args.id,root}); return {}; }
    if (method === 'files-close') { this.scopes.delete(args.launch); return {}; }
    if (method === 'refresh') { const s = this.scopes.get(args.launch); if (!s) throw Error('Expired execution'); fs.writeFileSync(s.prompt, String(args.prompt), { mode: 0o600 }); return {}; }
    throw Error('Unknown connector method');
  }
  scoped(args) {
    const scope = this.scopes.get(args.launch); if (!scope) throw Error('Expired workspace execution');
    const file = path.resolve(scope.root, String(args.path));
    let ancestor = file; while (!fs.existsSync(ancestor)) { const next = path.dirname(ancestor); if (next === ancestor) throw Error('No existing parent'); ancestor = next; }
    if (!inside(scope.root, fs.realpathSync(ancestor))) throw Error('File transfer is outside the selected workspace');
    return { scope, file };
  }
  file(args) {
    const { file } = this.scoped(args);
    if (args.write !== undefined) {
      const bytes = Buffer.from(args.write, 'base64'); const offset = Number(args.offset || 0);
      if (bytes.length > 256 * 1024 || !Number.isSafeInteger(offset) || offset < 0 || offset + bytes.length > MAX_FILE) throw Error('Invalid file chunk');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = file + '.boji-' + id(args.launch) + '.part';
      if (offset === 0) fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
      else { const st = fs.lstatSync(temp); if (!st.isFile() || st.isSymbolicLink() || st.size !== offset) throw Error('Invalid transfer offset'); fs.appendFileSync(temp, bytes); }
      if (args.final) fs.renameSync(temp, file);
      return { bytes: offset + bytes.length };
    }
    if (args.exact === true && fs.realpathSync(file) !== file) throw Error("The file is not at its declared path");
    const stat = fs.statSync(file); if (!stat.isFile() || stat.nlink > 1 || stat.size > MAX_FILE) throw Error('Expected a file up to 50 MiB');
    const offset = Number(args.offset || 0); if (!Number.isSafeInteger(offset) || offset < 0 || offset > stat.size) throw Error('Invalid file offset');
    const bytes = Buffer.alloc(Math.min(256 * 1024, stat.size - offset)); const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, bytes, 0, bytes.length, offset); } finally { fs.closeSync(fd); }
    return { ...(args.exact === true ? { exact: true } : {}), data: bytes.toString('base64'), size: stat.size, next: offset + bytes.length };
  }

  async httpBridge() {
    if (this.bridge) return;
    this.bridge = http.createServer(async (req, res) => {
      let requestId;
      try {
        const scope = [...this.scopes.values()].find(s => s.token && (req.headers.authorization === 'Bearer ' + s.token || req.headers['x-api-key'] === s.token));
        if (!scope) return void res.writeHead(401).end();
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 64 * 1024 * 1024) throw Error('Bridge body too large'); chunks.push(chunk); }
        requestId = crypto.randomUUID();
        const timeout = setTimeout(() => { res.destroy(); this.requests.delete(requestId); this.send({ type: 'bridge-cancel', id: requestId, launch: scope.id }); }, 30 * 60_000); timeout.unref();
        this.requests.set(requestId, { res, timeout });
        res.once('close', () => { clearTimeout(timeout); if (this.requests.delete(requestId)) this.send({ type: 'bridge-cancel', id: requestId, launch: scope.id }); });
        const headers = { 'content-type': String(req.headers['content-type'] || 'application/json'), 'anthropic-version': String(req.headers['anthropic-version'] || '') };
        this.send({ type: 'bridge', id: requestId, launch: scope.id, path: req.url, method: req.method, headers, body: Buffer.concat(chunks).toString('base64') });
      } catch { if (!res.headersSent) res.writeHead(502); res.end('Workspace bridge disconnected'); }
    });
    await new Promise(resolve => this.bridge.listen(0, '127.0.0.1', resolve));
  }
  bridgeMessage(frame) {
    const item = this.requests.get(frame.id); if (!item) return;
    if (frame.status && !item.res.headersSent) item.res.writeHead(frame.status, { 'content-type': frame.contentType || 'application/json' });
    if (frame.data) item.res.write(Buffer.from(frame.data, 'base64'));
    if (frame.end) { clearTimeout(item.timeout); this.requests.delete(frame.id); item.res.end(); }
  }
  async launch(spec) {
    id(spec.id); id(spec.workspaceId);
    if (this.processes.has(spec.id)) throw Error('Duplicate execution');
    const root = fs.realpathSync(spec.root); if (root !== spec.root) throw Error('Selected folder identity changed; reselect it'); if (!fs.statSync(root).isDirectory()) throw Error('Workspace is not a directory');
    const state = path.resolve(this.stateDir); if (inside(state, root) || inside(root, state)) throw Error('Connector state is not a project directory');
    const manifest = JSON.parse(fs.readFileSync(path.join(this.runtime, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8'));
    if (manifest.version !== spec.runtimeVersion) throw Error('Connector runtime version differs; update the connector package');
    const home = path.join(this.stateDir, 'agents', spec.workspaceId); fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    await this.httpBridge(); if (this.closed) throw Error('Connector has stopped');
    const bridge = 'http://127.0.0.1:' + this.bridge.address().port;
    const prompt = path.join(home, 'bot-prompt.md');
    const mapping = [[spec.serverHome, home], [spec.serverWorkspace, root], [spec.serverRuntime, this.runtime], [spec.serverPrompt, prompt], [spec.serverBridge, bridge]];
    const rewrite = input => {
      let text = String(input);
      for (const [from, to] of mapping) {
        if (!from) continue;
        text = text.split(JSON.stringify(from).slice(1, -1)).join(JSON.stringify(to).slice(1, -1));
        text = text.split(from).join(to);
      }
      return text;
    };
    for (const file of spec.files) {
      const dest = path.resolve(home, file.path); if (!inside(home, dest)) throw Error('Invalid runtime file path');
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 }); fs.writeFileSync(dest, rewrite(file.text), { mode: 0o600 });
    }
    fs.writeFileSync(prompt, rewrite(spec.prompt || ''), { mode: 0o600 });
    const token = crypto.randomBytes(24).toString('base64url');
    const env = {};
    for (const key of ['PATH','Path','SystemRoot','WINDIR','ComSpec','PATHEXT','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','ProgramFiles','ProgramFiles(x86)','HOMEDRIVE','HOMEPATH','USER','LOGNAME','SHELL','LANG','TZ','HTTP_PROXY','HTTPS_PROXY','NO_PROXY','ALL_PROXY']) if (process.env[key]) env[key] = process.env[key];
    // A server-local executable path is not a Codex override for the selected device.
    for (const [key, value] of Object.entries(spec.env || {})) if (/^(?:AMB_|DSH_|LANG$|TZ$)/.test(key) && !['AMB_MAGPIE_KEY','AMB_BRIDGE_TOKEN','AMB_CODEX_BIN'].includes(key)) env[key] = rewrite(value);
    Object.assign(env, { DSH_HOME: home, HOME: home, BOJI_CONNECTOR_STATE: this.stateDir, AMB_BRIDGE_URL: bridge, AMB_BRIDGE_TOKEN: token, AMB_MAGPIE_KEY: token, AMB_WORKSPACE_ROOT: root, AMB_DENY_READ: JSON.stringify([state]), AMB_ALLOW_READ: JSON.stringify([root, home]) });
    this.scopes.set(spec.id, { id: spec.id, root, token, home, prompt, rewrite, engine:spec.engine, input: '' });
    const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin.dsh;
    const launch = spec.engine === 'codex' ? await codexLaunch({ home, root, bridge, botId: env.AMB_BOT_ID, scripts: path.dirname(fileURLToPath(import.meta.url)), runtime: this.runtime, env, model: spec.model, permission: spec.permission }) : { command: process.execPath, args: [path.join(this.runtime, 'node_modules/@deepseek-ai/dsh', bin), '--profile', 'sdk', '--patch', path.join(home, 'amb.patch.yml')], env };
    if (spec.engine === 'codex') this.send({type:'process',launch:spec.id,stream:'stdout',data:Buffer.from(JSON.stringify({method:'boji/nativeContext',params:{skillRoots:launch.skillRoots}})+'\n').toString('base64')});
    const child = spawn(launch.command, launch.args, { cwd: root, env: launch.env, stdio: 'pipe', windowsHide: true, detached: process.platform !== 'win32' });
    this.processes.set(spec.id, child);
    for (const stream of ['stdout', 'stderr']) child[stream].on('data', bytes => { for (let offset = 0; offset < bytes.length; offset += 256 * 1024) this.send({ type: 'process', launch: spec.id, stream, data: bytes.subarray(offset, offset + 256 * 1024).toString('base64') }); });
    let exited = false; const exit = (code, signal) => { if (exited) return; exited = true; this.processes.delete(spec.id); if(spec.engine==='codex')void cancelNativeJobs(home).catch(()=>{}); this.scopes.delete(spec.id); this.send({ type: 'process', launch: spec.id, stream: 'exit', code: code ?? 1, signal }); };
    child.once('error', () => exit(1)); child.once('exit', exit);
    return { pid: child.pid, root, home, prompt, runtime: this.runtime, bridge, info: this.info() };
  }
  async kill(launch) {
    const child = this.processes.get(launch); if (!child) return;
    const scope=this.scopes.get(launch);
    if(scope?.engine==='codex')await cancelNativeJobs(scope.home).catch(()=>{});
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else { try { process.kill(-child.pid, 'SIGTERM'); } catch {} const timer = setTimeout(() => { if (this.processes.get(launch) === child) try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 2000); timer.unref(); }
  }
  async close() {
    if (this.closing) return this.closing;
    this.closed = true;
    this.closing = (async () => {
      const waits = [...this.processes.values()].map(child => new Promise(resolve => { const timer = setTimeout(resolve, 3500); child.once('close', () => { clearTimeout(timer); resolve(); }); }));
      await Promise.all([...this.processes.keys()].map(key=>this.kill(key)));
      for (const item of this.requests.values()) { clearTimeout(item.timeout); item.res.destroy(); } this.requests.clear();
      this.bridge?.closeAllConnections(); await new Promise(resolve => this.bridge ? this.bridge.close(resolve) : resolve()); this.bridge = undefined;
      await Promise.all(waits); this.scopes.clear();
    })();
    return this.closing;
  }
}
export function handleController(engine, frame, send) {
  if (frame.type === 'bridge-response') return engine.bridgeMessage(frame);
  if (frame.type !== 'call' || typeof frame.id !== 'string') return;
  Promise.resolve().then(() => engine.call(frame.method, frame.args || {})).then(value => send({ type: 'reply', id: frame.id, ok: true, value }), error => send({ type: 'reply', id: frame.id, ok: false, error: String(error.message).slice(0, 500) }));
}
