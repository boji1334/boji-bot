import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { WebSocketServer } from 'ws';
import { pathToFileURL } from 'node:url';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
const ssh = await import(pathToFileURL(path.resolve('connector/ssh-discovery.mjs')).href);
const runtime = await import(pathToFileURL(path.resolve('connector/install-runtime.mjs')).href);
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boji-auto 检查-')); fs.mkdirSync(path.join(dir, '.ssh')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const key = (name: string) => { const file = path.join(dir, '.ssh', name); fs.writeFileSync(file, 'fixture-private-must-not-be-read-or-uploaded'); fs.writeFileSync(file + '.pub', 'public fixture'); return file; };
const metadata = (hostname: string, keys: string[], user = 'root', port = 22, tail = '') => `hostname ${hostname}\nuser ${user}\nport ${port}\n${keys.map(k => 'identityfile ' + k).join('\n')}\n${tail}`;
const success = { code: 0, stdout: '', stderr: '', timedOut: false };
const denied = { code: 255, stdout: '', stderr: 'Permission denied (publickey).', timedOut: false };

describe('automatic connector SSH selection', () => {
  it.each(['https://bot.test', 'http://127.0.0.1:13600', 'http://localhost:13600', 'http://[::1]:13600'])('does not search keys or launch SSH for direct transport %s', async server => {
    expect(await ssh.discoverSsh(server, { home: dir, run: () => { throw Error('SSH must not run'); } })).toEqual({});
  });
  it('uses a host-specific SSH alias, custom username, port and identity without a number prompt', async () => {
    const identity = key('company_bot_identity'), fallback = key('id_ed25519');
    fs.writeFileSync(path.join(dir, '.ssh/config'), 'Host office-bot\n HostName bot.test\n User worker\n IdentityFile company_bot_identity\n Port 2222\n');
    const probes: string[][] = [];
    const config = await ssh.discoverSsh('http://bot.test:13600', { home: dir, run: async (args: string[]) => {
      if (args.includes('-G')) return { ...success, stdout: args.at(-1) === 'office-bot' ? metadata('bot.test', [identity], 'worker', 2222) : metadata('bot.test', [fallback]) };
      probes.push(args); return success;
    } });
    expect(config).toMatchObject({ tunnel: 'worker@bot.test', identity, sshPort: 2222, sshIsolated: true });
    expect(probes).toHaveLength(1); expect(probes[0].slice(-2)).toEqual(['worker@bot.test', 'exit 0']);
    expect(probes[0]).toContain('StrictHostKeyChecking=yes'); expect(probes[0]).toContain('IdentitiesOnly=yes');
    expect(probes[0]).toContain('PasswordAuthentication=no'); expect(probes[0]).toContain('BatchMode=yes');
    expect(probes[0].slice(0, 2)).toEqual(['-F', 'none']); expect(probes[0]).toContain('PermitLocalCommand=no');
    expect(probes[0]).not.toContain(fallback); expect(JSON.stringify(config)).not.toContain('fixture-private');
  });
  it('does not trust key order: validates the first match, then uses the second only after successful authentication', async () => {
    const first = key('id_ed25519_vps192'), second = key('id_ed25519'), unrelated = key('id_ed25519_unrelated_cloud');
    const used: string[] = [];
    const config = await ssh.discoverSsh('http://192.0.2.10:13600', { home: dir, run: async (args: string[]) => {
      if (args.includes('-G')) return { ...success, stdout: metadata('192.0.2.10', [second]) };
      const file = args[args.indexOf('-i') + 1]; used.push(file); return file === second ? success : denied;
    } });
    expect(used).toEqual([first, second]); expect(config.identity).toBe(second); expect(used).not.toContain(unrelated);
  });
  it.each(['Host key verification failed.', 'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!', 'No ED25519 host key is known for bot.test and you have requested strict checking.'])('stops immediately on untrusted or changed fingerprints: %s', async stderr => {
    const one = key('id_ed25519'), two = key('id_rsa'); let attempts = 0;
    await expect(ssh.discoverSsh('http://bot.test', { home: dir, run: async (args: string[]) => {
      if (args.includes('-G')) return { ...success, stdout: metadata('bot.test', [one, two]) };
      attempts++; return { ...denied, stderr };
    } })).rejects.toMatchObject({ code: 'SSH_HOST_KEY' }); expect(attempts).toBe(1);
  });
  it.each([{ stderr: 'Connection refused', timedOut: false }, { stderr: '', timedOut: true }])('does not cycle through keys after a network failure: %j', async failure => {
    const one = key('id_ed25519'), two = key('id_rsa'); let attempts = 0;
    await expect(ssh.discoverSsh('http://bot.test', { home: dir, run: async (args: string[]) => {
      if (args.includes('-G')) return { ...success, stdout: metadata('bot.test', [one, two]) };
      attempts++; return { ...denied, ...failure };
    } })).rejects.toMatchObject({ code: 'SSH_NETWORK' }); expect(attempts).toBe(1);
  });
  it('bounds authentication probes to three even when many configured identities exist', async () => {
    const keys = [1, 2, 3, 4, 5].map(n => key('configured_key_' + n)); let attempts = 0;
    await expect(ssh.discoverSsh('http://bot.test', { home: dir, maxAttempts: 99, run: async (args: string[]) => {
      if (args.includes('-G')) return { ...success, stdout: metadata('bot.test', keys) };
      attempts++; return denied;
    } })).rejects.toMatchObject({ code: 'SSH_AUTH' }); expect(attempts).toBe(3);
  });
  it('does not guess a password or use an unrelated key when no applicable key exists', async () => {
    key('id_ed25519_other_server'); let attempts = 0;
    await expect(ssh.discoverSsh('http://bot.test', { home: dir, run: async (args: string[]) => {
      if (args.includes('-G')) return { ...success, stdout: metadata('bot.test', []) };
      attempts++; return success;
    } })).rejects.toMatchObject({ code: 'SSH_NO_KEY' }); expect(attempts).toBe(0);
  });
  it('reports a missing SSH binary without attempting another transport or leaking secrets', async () => {
    await expect(ssh.discoverSsh('http://bot.test', { home: dir, run: async () => { throw Object.assign(Error('not installed'), { code: 'SSH_MISSING' }); } })).rejects.toMatchObject({ code: 'SSH_MISSING' });
  });
  it('rejects a destination that looks like an SSH option before launching a subprocess', async () => {
    await expect(ssh.discoverSsh('http://bot.test', { home: dir, tunnel: '-oProxyCommand=bad', run: async () => { throw Error('must not run'); } })).rejects.toMatchObject({ code: 'SSH_DESTINATION' });
  });
  it('does not connect when resolved SSH settings point to a different server', async () => {
    const identity = key('id_ed25519'); let attempts = 0;
    await expect(ssh.discoverSsh('http://bot.test', { home: dir, run: async (args: string[]) => {
      if (args.includes('-G')) return { ...success, stdout: metadata('other.test', [identity]) };
      attempts++; return success;
    } })).rejects.toMatchObject({ code: 'SSH_CONFIG' }); expect(attempts).toBe(0);
  });
  it('leaves jump-host/proxy configurations for explicit advanced setup instead of guessing', async () => {
    await expect(ssh.discoverSsh('http://bot.test', { home: dir, run: async () => ({ ...success, stdout: metadata('bot.test', [], 'root', 22, 'proxyjump jump.test\n') }) })).rejects.toMatchObject({ code: 'SSH_PROXY' });
  });
  it('keeps an explicit private-key override exclusive and never substitutes an arbitrary key', async () => {
    const explicit = key('chosen_identity'), fallback = key('id_ed25519'); const used: string[] = [];
    await expect(ssh.discoverSsh('http://bot.test', { home: dir, identity: explicit, run: async (args: string[]) => {
      if (args.includes('-G')) return { ...success, stdout: metadata('bot.test', [fallback]) };
      used.push(args[args.indexOf('-i') + 1]); return denied;
    } })).rejects.toMatchObject({ code: 'SSH_AUTH' }); expect(used).toEqual([explicit]);
  });
  it('checks a previous pairing transport first but never returns the old token or code', async () => {
    const previousKey = key('previous_key'), fallback = key('id_ed25519'); const used: string[] = [];
    const previous = { server: 'http://bot.test:13600', tunnel: 'root@bot.test', identity: previousKey, token: 'private-token', id: 'device-id', runtime: 'private-runtime', code: 'private-code' };
    const config = await ssh.discoverSsh(previous.server, { home: dir, previous, run: async (args: string[]) => {
      if (args.includes('-G')) return { ...success, stdout: metadata('bot.test', [fallback]) };
      used.push(args[args.indexOf('-i') + 1]); return success;
    } });
    expect(used).toEqual([previousKey]); expect(config.identity).toBe(previousKey);
    for (const value of ['private-token', 'private-code', 'device-id', 'private-runtime']) expect(JSON.stringify(config)).not.toContain(value);
  });
  it('supports known_hosts paths with spaces and preserves strict fingerprint checks', async () => {
    const identity = key('id_ed25519'), known = path.join(dir, '.ssh', 'known hosts');
    const config = await ssh.discoverSsh('http://bot.test', { home: dir, run: async (args: string[]) => args.includes('-G')
      ? { ...success, stdout: metadata('bot.test', [identity], 'worker', 2222, 'userknownhostsfile "' + known + '"\nhostkeyalias bot.example\n') } : success });
    expect(config.sshKnownHosts).toEqual([known]); expect(config.sshHostKeyAlias).toBe('bot.example');
    const args = ssh.sshConnectionArgs(config); expect(args).toContain('StrictHostKeyChecking=yes');
    expect(args.some((a: string) => a.startsWith('UserKnownHostsFile="'))).toBe(true);
  });
});

function installedRuntime() {
  const root = path.join(dir, 'runtime'), dependency = path.join(root, 'node_modules/fixture');
  fs.mkdirSync(dependency, { recursive: true });
  const pkg = { name: 'fixture-runtime', dependencies: { fixture: '1.0.0' } };
  const packages = { 'node_modules/fixture': { version: '1.0.0', integrity: 'fixture-integrity' } };
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg));
  fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ packages: { '': pkg, ...packages } }));
  fs.writeFileSync(path.join(root, 'node_modules/.package-lock.json'), JSON.stringify({ packages }));
  fs.writeFileSync(path.join(dependency, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0', main: 'index.mjs' }));
  fs.writeFileSync(path.join(dependency, 'index.mjs'), 'export{}');
  return { root, dependency };
}
describe('connector runtime reuse', () => {
  it('adopts an existing complete install and reuses it twice without invoking npm', async () => {
    const { root } = installedRuntime(); expect(runtime.inspectRuntime(root).ready).toBe(true);
    for (let i = 0; i < 2; i++) await runtime.setupRuntime(root, dir, { npmCli: path.join(dir, 'must-not-run.js') });
    expect(runtime.inspectRuntime(root).ready).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'setup.log'), 'utf8').match(/reused without npm/g)).toHaveLength(2);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'node_modules/.boji-runtime.json'), 'utf8')).schema).toBe(1);
  });
  it('does not treat the mere presence of a package.json as a complete install', () => {
    const { root, dependency } = installedRuntime(); fs.unlinkSync(path.join(dependency, 'index.mjs'));
    expect(runtime.inspectRuntime(root).ready).toBe(false);
  });
  it('rejects a mismatched installed dependency version', () => {
    const { root, dependency } = installedRuntime(); fs.writeFileSync(path.join(dependency, 'package.json'), JSON.stringify({ name: 'fixture', version: '0.9.0' }));
    expect(runtime.inspectRuntime(root).ready).toBe(false);
  });
  it('rejects a changed manifest or root lock', () => {
    const { root } = installedRuntime(); fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { fixture: '2.0.0' } }));
    expect(runtime.inspectRuntime(root).ready).toBe(false);
  });
  it('rejects a marker from a different Node ABI, architecture or dependency fingerprint', async () => {
    const { root } = installedRuntime(); await runtime.setupRuntime(root, dir);
    fs.writeFileSync(path.join(root, 'node_modules/.boji-runtime.json'), JSON.stringify({ schema: 1, fingerprint: 'old-node-or-lock' }));
    expect(runtime.inspectRuntime(root).ready).toBe(false);
  });
  it('rejects a partial dependency tree even if its hidden lock remains', () => {
    const { root, dependency } = installedRuntime(); fs.unlinkSync(path.join(dependency, 'package.json'));
    expect(runtime.inspectRuntime(root).ready).toBe(false);
  });
  it('allows npm to omit optional packages for a different platform', () => {
    const { root } = installedRuntime(), file = path.join(root, 'package-lock.json'), lock = JSON.parse(fs.readFileSync(file, 'utf8'));
    lock.packages['node_modules/optional-platform'] = { version: '1.0.0', optional: true, os: ['other-platform'] };
    fs.writeFileSync(file, JSON.stringify(lock)); expect(runtime.inspectRuntime(root).ready).toBe(true);
  });
  it('rejects extraneous packages from a different hidden lock', () => {
    const { root } = installedRuntime(), file = path.join(root, 'node_modules/.package-lock.json'), lock = JSON.parse(fs.readFileSync(file, 'utf8'));
    lock.packages['node_modules/unrelated'] = { version: '9.0.0' }; fs.writeFileSync(file, JSON.stringify(lock));
    expect(runtime.inspectRuntime(root).ready).toBe(false);
  });
  it('repairs a missing critical entry via npm rather than falsely skipping installation', async () => {
    const { root, dependency } = installedRuntime(); fs.unlinkSync(path.join(dependency, 'index.mjs'));
    const fake = path.join(dir, 'npm-repair.mjs'); fs.writeFileSync(fake, `import fs from 'node:fs';fs.writeFileSync('node_modules/fixture/index.mjs','export{}');`);
    await runtime.setupRuntime(root, dir, { npmCli: fake }); expect(runtime.inspectRuntime(root).ready).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'setup.log'), 'utf8')).toContain('Installing pinned runtime');
  });
  it('honors explicit forced reinstall even when the cache matches', async () => {
    const { root } = installedRuntime(), marker = path.join(dir, 'npm-was-run'), fake = path.join(dir, 'npm-force.mjs');
    fs.writeFileSync(fake, `import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(marker)},'yes');`);
    await runtime.setupRuntime(root, dir, { npmCli: fake, force: true }); expect(fs.existsSync(marker)).toBe(true);
  });
  it('does not report success when npm exits zero but leaves an incomplete runtime', async () => {
    const { root, dependency } = installedRuntime(); fs.unlinkSync(path.join(dependency, 'index.mjs'));
    const fake = path.join(dir, 'broken-npm.mjs'); fs.writeFileSync(fake, 'process.exit(0)');
    await expect(runtime.setupRuntime(root, dir, { npmCli: fake })).rejects.toThrow('verification failed');
    expect(fs.existsSync(path.join(root, 'node_modules/.boji-runtime.json'))).toBe(false);
  });
});


describe('real wizard interaction with isolated autostart boundary', () => {
  it.skipIf(Number(process.versions.node.split('.')[0]) < 24)('asks only for the web code on first setup, then keeps pairing and skips npm on the second run', async () => {
    const { root } = installedRuntime(), state = path.join(dir, 'wizard-state'), hooks = path.join(dir, 'mock-autostart.mjs');
    fs.mkdirSync(state);
    const intercepted = path.join(dir, 'autostart-boundary.jsonl');
    fs.writeFileSync(hooks, `import cp from 'node:child_process';import fs from 'node:fs';import {EventEmitter} from 'node:events';import {syncBuiltinESMExports,registerHooks} from 'node:module';registerHooks({resolve(s,c,n){if(s.endsWith('/codex-install.mjs')||s==='./codex-install.mjs')return {url:'data:text/javascript,export async function ensureNativeCodex(){return process.execPath};export const CODEX_VERSION="0.167.0";',shortCircuit:true};return n(s,c)}});const real=cp.spawn;cp.spawn=function(file,args,options){if(['reg.exe','launchctl','systemctl'].includes(file)){fs.appendFileSync(${JSON.stringify(intercepted)},JSON.stringify({file,args})+'\\n');const child=new EventEmitter();queueMicrotask(()=>{child.emit('spawn');child.emit('close',0)});return child;}return real(file,args,options)};syncBuiltinESMExports();`);
    const pairCode = 'fixture-one-time-code', token = 'fixture-device-token'; let pairs = 0;
    const server = http.createServer(async (req, res) => {
      if (req.url !== '/amb/connector/pair') { res.writeHead(404).end(); return; }
      let text = ''; for await (const chunk of req) text += chunk;
      if (JSON.parse(text).code !== pairCode) { res.writeHead(400).end('{}'); return; }
      pairs++; res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'fixture-device-id', token }));
    });
    const wss = new WebSocketServer({ server });
    wss.on('connection', socket => socket.on('message', data => {
      const value = JSON.parse(data.toString());
      if (value.type === 'hello' && value.token === token) socket.send(JSON.stringify({ type: 'hello', protocol: 1 }));
      else socket.close(4401, 'invalid fixture token');
    }));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + (server.address() as any).port;
    const runWizard = async (allowCode: boolean) => {
      const child = spawn(process.execPath, ['--import', pathToFileURL(hooks).href, path.resolve('connector/cli.mjs'), 'wizard', '--server', url, '--state', state, '--runtime', root, '--lang', 'zh-CN'], {
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, HOME: dir, USERPROFILE: dir, BOJI_NO_ANIMATION: '1' },
      });
      let out = '', err = '', sent = false;
      child.stdout.on('data', b => { out += b; });
      child.stderr.on('data', b => {
        err += b;
        if (allowCode && !sent && err.includes('粘贴网页一次性配对码:')) { sent = true; child.stdin.write(pairCode + '\n'); }
      });
      const timer = setTimeout(() => child.kill(), 12_000);
      const code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
      clearTimeout(timer); expect(code, err).toBe(0); expect(out).toBe(''); expect(err).not.toContain(token);
      expect(err).not.toContain('SSH 用户@'); expect(err).not.toContain('输入编号'); expect(err).toContain('跳过重新下载');
      return { err, sent };
    };
    try {
      const first = await runWizard(true); expect(first.sent).toBe(true); expect(first.err).toContain('安装完成'); expect(pairs).toBe(1);
      const second = await runWizard(false); expect(second.sent).toBe(false); expect(second.err).not.toContain('粘贴网页一次性配对码:');
      expect(second.err).toContain('自动保留'); expect(second.err).toContain('安装完成'); expect(pairs).toBe(1);
      expect(fs.readFileSync(path.join(state, 'setup.log'), 'utf8').match(/reused without npm/g)).toHaveLength(2);
      expect(fs.existsSync(intercepted)).toBe(true);
    } finally {
      try {
        const running = JSON.parse(fs.readFileSync(path.join(state, 'running.json'), 'utf8'));
        await fetch('http://127.0.0.1:' + running.port + '/stop', { method: 'POST', headers: { authorization: 'Bearer ' + running.token }, signal: AbortSignal.timeout(3000) });
        for (let i = 0; i < 60 && fs.existsSync(path.join(state, 'running.json')); i++) await new Promise(r => setTimeout(r, 50));
        if (fs.existsSync(path.join(state, 'running.json'))) { try { process.kill(running.pid); } catch {} }
      } catch { /* the fixture may have failed before background launch */ }
      wss.clients.forEach(socket => socket.terminate());
      await new Promise<void>(resolve => wss.close(() => server.close(() => resolve())));
    }
  }, 30_000);
});
