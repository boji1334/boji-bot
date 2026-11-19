import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { WebSocketServer } from 'ws';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { connectorBundle } from '../src/workspaces/bundle.js';
const terminal = await import(pathToFileURL(path.resolve('connector/terminal.mjs')).href);
const runtime = await import(pathToFileURL(path.resolve('connector/install-runtime.mjs')).href);
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boji-安装 test-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function output(isTTY = false) {
  const chunks: string[] = [];
  return { stream: { isTTY, columns: 90, write(s: string) { chunks.push(s); } }, text: () => chunks.join('') };
}
function unzip(bytes: Buffer) {
  const files = new Map<string, Buffer>(); let at = 0;
  while (bytes.readUInt32LE(at) === 0x04034b50) {
    const length = bytes.readUInt32LE(at + 18), names = bytes.readUInt16LE(at + 26), extra = bytes.readUInt16LE(at + 28);
    const name = bytes.subarray(at + 30, at + 30 + names).toString('utf8'), start = at + 30 + names + extra;
    files.set(name, bytes.subarray(start, start + length)); at = start + length;
  }
  return files;
}
describe('connector terminal feedback', () => {
  it('animates one TTY line, finalizes once and clears its timer', () => {
    const out = output(true); let tick!: () => void, removed = 0, time = 0;
    const ui = terminal.createTerminal({ stream: out.stream, env: {}, now: () => time, timers: { setInterval(fn: () => void) { tick = fn; return { unref() {} }; }, clearInterval() { removed++; } } });
    const task = ui.begin('配对设备', { step: 4, total: 6 });
    time = 100; tick(); time = 200; tick(); task.succeed('在线'); task.fail('duplicate');
    expect(out.text().match(/\x1b\[2K/g)!.length).toBeGreaterThan(2); expect(out.text().split('\n').length).toBe(2);
    expect(out.text()).toContain('✅ [4/6]'); expect(out.text()).toContain('在线'); expect(removed).toBe(1);
  });
  it.each([{ isTTY: false, env: {} }, { isTTY: true, env: { NO_COLOR: '' } }, { isTTY: true, env: { TERM: 'dumb' } }, { isTTY: true, env: { BOJI_NO_ANIMATION: '1' } }])('disables escapes for redirected output or opt-out: %j', async ({ isTTY, env }) => {
    const out = output(isTTY), ui = terminal.createTerminal({ stream: out.stream, env });
    await ui.task('Installing', async () => sleep(10));
    expect(ui.animated).toBe(false); expect(out.text()).not.toMatch(/[\x1b\r]/); expect(out.text().trim().split('\n')).toHaveLength(2);
  });
  it('stops failed stages and redacts secrets, credentials and terminal control characters', async () => {
    const out = output(), ui = terminal.createTerminal({ stream: out.stream, env: {} }); ui.secret('one-time-secret');
    await expect(ui.task('Pairing', async () => { throw Error('oops'); })).rejects.toThrow('oops');
    ui.error('\x1b[31mone-time-secret\nBearer long-token https://user:password@example.test');
    expect(out.text()).toContain('❌'); for (const secret of ['one-time-secret', 'long-token', 'user:password', '\x1b']) expect(out.text()).not.toContain(secret);
    await ui.task('Next stage', async () => {});
  });
  it('keeps dependency installation asynchronous and hides npm chatter from the spinner', async () => {
    const folder = path.join(dir, '执行 runtime'); fs.mkdirSync(folder);
    const pkg = { name: 'fixture-runtime', dependencies: { fixture: '1.0.0' } };
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify(pkg));
    fs.writeFileSync(path.join(folder, 'package-lock.json'), JSON.stringify({ packages: { '': pkg, 'node_modules/fixture': { version: '1.0.0' } } }));
    fs.mkdirSync(path.join(folder, 'node_modules/fixture'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'node_modules/.package-lock.json'), JSON.stringify({ packages: { 'node_modules/fixture': { version: '1.0.0' } } }));
    fs.writeFileSync(path.join(folder, 'node_modules/fixture/package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0', main: 'index.mjs' }));
    const fake = path.join(dir, 'fake npm.mjs');
    fs.writeFileSync(fake, `import fs from 'node:fs';process.stdout.write('noise https://user:password@example.test\\nBearer ');setTimeout(()=>{fs.writeFileSync('node_modules/fixture/index.mjs','export{}');process.stdout.write('top-secret\\n');process.exit(0)},350)`);
    const out = output(true), ui = terminal.createTerminal({ stream: out.stream, env: {}, interval: 40 });
    await ui.task('Runtime', () => runtime.setupRuntime(folder, dir, { npmCli: fake }));
    expect(out.text().match(/\x1b\[2K/g)!.length).toBeGreaterThan(3); expect(out.text()).not.toContain('noise');
    const log = fs.readFileSync(path.join(dir, 'setup.log'), 'utf8'); expect(log).toContain('noise');
    for (const secret of ['user:password', 'top-secret', '\x1b']) expect(log).not.toContain(secret);
  });
  it('fails setup with a log path, handles timeouts, and supports shell metacharacters in paths', async () => {
    const folder = path.join(dir, 'runtime & space'); fs.mkdirSync(folder); fs.writeFileSync(path.join(folder, 'package-lock.json'), '{}');
    const fake = path.join(dir, 'npm fixture.mjs'); fs.writeFileSync(fake, 'console.error("network failure");process.exit(7)');
    await expect(runtime.setupRuntime(folder, dir, { npmCli: fake })).rejects.toThrow('exit 7');
    expect(fs.readFileSync(path.join(dir, 'setup.log'), 'utf8')).toContain('network failure');
    fs.writeFileSync(fake, 'setTimeout(()=>{},30000)');
    await expect(runtime.setupRuntime(folder, dir, { npmCli: fake, timeout: 60 })).rejects.toThrow('timed out');
  });
});
describe('connector quick-install bundle', () => {
  it('includes all installer sources, Unicode entry name, BOM, and only a public bootstrap address', () => {
    const files = unzip(connectorBundle(process.cwd(), { server: 'https://bot.example.test:444' }));
    for (const name of ['双击安装.cmd', 'install-windows.ps1', 'terminal.mjs', 'install-runtime.mjs', 'ssh-discovery.mjs', 'cli.mjs', 'stdio.mjs', 'engine.mjs', 'README.md', 'runtime/package-lock.json', 'runtime/plugins/amb-operation-gate.mjs']) expect(files.has(name), name).toBe(true);
    expect([...files.keys()].some(name => /(?:connection|running)\.json|\.ssh|\.env/.test(name))).toBe(false);
    expect(files.get('install-windows.ps1')!.subarray(0, 3).toString('hex')).toBe('efbbbf');
    expect(JSON.parse(files.get('bootstrap.json')!.toString())).toEqual({ server: 'https://bot.example.test:444' });
    expect(unzip(connectorBundle(process.cwd())).has('bootstrap.json')).toBe(false);
  });
  it.each(['https://user:password@host.test', 'https://host.test/?token=secret', 'https://host.test/path', 'file:///tmp'])('rejects secret/non-origin bootstrap URLs: %s', server => {
    expect(() => connectorBundle(process.cwd(), { server })).toThrow();
  });
  it('ignores bootstrap credentials and suggests keys without attempting any SSH login', () => {
    fs.writeFileSync(path.join(dir, 'bootstrap.json'), JSON.stringify({ server: 'https://bot.test', token: 'untrusted', identity: 'untrusted' }));
    expect(runtime.readBootstrap(dir)).toEqual({ server: 'https://bot.test' });
    fs.writeFileSync(path.join(dir, 'bootstrap.json'), JSON.stringify({ server: 'http://user:secret@bot.test' }));
    expect(() => runtime.readBootstrap(dir)).toThrow();
    const ssh = path.join(dir, '.ssh'); fs.mkdirSync(ssh);
    for (const name of ['id_ed25519', 'id_ed25519_vps192', 'id_rsa', 'id_ed25519.invalid']) { fs.writeFileSync(path.join(ssh, name), 'fixture'); fs.writeFileSync(path.join(ssh, name + '.pub'), 'public'); }
    const keys = runtime.identityCandidates('http://192.0.2.10:13600', dir);
    expect(path.basename(keys[0])).toBe('id_ed25519_vps192'); expect(keys).toHaveLength(3);
  });
  it.skipIf(Number(process.versions.node.split('.')[0]) < 24)('preserves JSON stdout for status and rejects public HTTP without revealing the code', () => {
    const cli = path.resolve('connector/cli.mjs');
    expect(execFileSync(process.execPath, [cli, 'status', '--state', dir], { encoding: 'utf8' })).toBe('{"running":false}\n');
    let result: any; try { execFileSync(process.execPath, [cli, 'pair', '--state', dir, '--server', 'http://203.0.113.7:3600', '--code', 'secret-fixture'], { encoding: 'utf8', stdio: 'pipe' }); } catch (e) { result = e; }
    expect(result.status).toBe(1); expect(result.stdout).toBe(''); expect(result.stderr).toContain('HTTPS'); expect(result.stderr).not.toContain('secret-fixture');
  });
  it.skipIf(Number(process.versions.node.split('.')[0]) < 24)('reports connected only after server authentication and resets on revocation', async () => {
    const server = http.createServer(), wss = new WebSocketServer({ server });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const config = { server: 'http://127.0.0.1:' + (server.address() as any).port, id: 'fixture-device', token: 'private-fixture-token', runtime: path.resolve('dsh-runtime') };
    fs.writeFileSync(path.join(dir, 'connection.json'), JSON.stringify(config));
    let ws: any; wss.on('connection', socket => { ws = socket; });
    const child = spawn(process.execPath, [path.resolve('connector/cli.mjs'), 'start', '--state', dir], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let logs = ''; child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
    const status = async () => { const r = JSON.parse(fs.readFileSync(path.join(dir, 'running.json'), 'utf8')); return fetch('http://127.0.0.1:' + r.port + '/status', { method: 'POST', headers: { authorization: 'Bearer ' + r.token } }).then(r => r.json()) as Promise<any>; };
    const wait = async (fn: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { try { if (await fn()) return; } catch {} await sleep(30); } throw Error('fixture timeout'); };
    try {
      await wait(async () => !!ws && fs.existsSync(path.join(dir, 'running.json')));
      expect((await status()).connected).toBe(false);
      ws.send(JSON.stringify({ type: 'hello', protocol: 1 }));
      await wait(async () => (await status()).connected);
      ws.close(4401, 'revoked'); await wait(async () => { const value = await status(); return !value.connected && !!value.error; });
      expect((await status()).error).toContain('authentication'); expect(logs).not.toContain('private-fixture-token'); expect(logs).not.toContain('\x1b');
    } finally { child.kill(); wss.clients.forEach(s => s.terminate()); await new Promise<void>(resolve => wss.close(() => server.close(() => resolve()))); await new Promise<void>(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', () => resolve()); }); }
  });
  it.skipIf(process.platform !== 'win32')('exercises PowerShell 5.1 installer without touching user autostart', () => {
    const value = execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-File', path.resolve('scripts/test-connector-installer.ps1'), '-Workspace', process.cwd(), '-Fixture', dir], { encoding: 'utf8', windowsHide: true });
    expect(value).toContain('INSTALLER_TEST_OK');
  });
});
