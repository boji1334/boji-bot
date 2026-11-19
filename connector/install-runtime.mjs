import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { cleanText } from './terminal.mjs';

export function readBootstrap(directory) {
  const file = path.join(directory, 'bootstrap.json');
  if (!fs.existsSync(file)) return {};
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  const u = new URL(value.server);
  if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.search || u.hash || u.pathname !== '/') throw Error('Invalid bootstrap server URL');
  // Only public connection information. Never import credentials from a downloaded package.
  return { server: u.origin };
}
export function identityCandidates(server, home = os.homedir()) {
  const host = new URL(server).hostname;
  const prefix = host.split('.')[0];
  const directory = path.join(home, '.ssh');
  try {
    return fs.readdirSync(directory, { withFileTypes: true })
      .filter(e => e.isFile() && /^id_(ed25519|rsa|ecdsa)(_|$)/.test(e.name) && !e.name.includes('.') && fs.existsSync(path.join(directory, e.name + '.pub')))
      .map(e => path.join(directory, e.name))
      .sort((a, b) => Number(path.basename(b).endsWith('vps' + prefix)) - Number(path.basename(a).endsWith('vps' + prefix)) || a.localeCompare(b));
  } catch { return []; }
}
export function findNpmCli(execPath = process.execPath, env = process.env) {
  const directories = [path.dirname(execPath), ...(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)];
  if (env.npm_execpath && path.basename(env.npm_execpath) === 'npm-cli.js' && fs.existsSync(env.npm_execpath)) return env.npm_execpath;
  for (const directory of directories) {
    for (const file of [path.join(directory, 'node_modules/npm/bin/npm-cli.js'), path.join(directory, '../lib/node_modules/npm/bin/npm-cli.js'), path.join(directory, 'npm')]) {
      try { const real = fs.realpathSync(file); if (real.endsWith(path.join('npm', 'bin', 'npm-cli.js'))) return real; } catch { /* next location */ }
    }
  }
  throw Error('npm was not found. Run the Windows double-click installer or install Node.js 24+ including npm.');
}
/** Check the complete installed package graph against the pinned lock, without running npm or network requests. */
export function inspectRuntime(runtime, { ignoreMarker = false } = {}) {
  try {
    const manifestText = fs.readFileSync(path.join(runtime, 'package.json'), 'utf8');
    const lockText = fs.readFileSync(path.join(runtime, 'package-lock.json'), 'utf8');
    const manifest = JSON.parse(manifestText), lock = JSON.parse(lockText);
    if (!manifest.dependencies || !Object.keys(manifest.dependencies).length || !lock.packages) return { ready: false };
    const fingerprint = crypto.createHash('sha256').update(manifestText).update('\0').update(lockText)
      .update([process.platform, process.arch, process.versions.modules].join(':')).digest('hex');
    const markerPath = path.join(runtime, 'node_modules', '.boji-runtime.json');
    if (!ignoreMarker && fs.existsSync(markerPath)) {
      const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      if (marker.schema !== 1 || marker.fingerprint !== fingerprint) return { ready: false };
    }
    const installed = JSON.parse(fs.readFileSync(path.join(runtime, 'node_modules', '.package-lock.json'), 'utf8')).packages;
    if (!installed || !Object.keys(installed).length) return { ready: false };
    for (const [name, version] of Object.entries(manifest.dependencies)) {
      const pinned=typeof version==='string'&&version.startsWith('npm:')?version.slice(version.lastIndexOf('@')+1):version;
      if (lock.packages['node_modules/' + name]?.version !== pinned) return { ready: false };
    }
    const applicable = (list, current) => !list || !list.includes('!' + current) && (list.every(v => v.startsWith('!')) || list.includes(current));
    for (const [name, expected] of Object.entries(lock.packages)) {
      if (!name || expected.dev || expected.link || !applicable(expected.os, process.platform) || !applicable(expected.cpu, process.arch)) continue;
      if (!name.startsWith('node_modules/') || name.split('/').some(part => part === '..' || part === '.')) return { ready: false };
      const actual = installed[name];
      if (!actual && expected.optional) continue;
      if (!actual || actual.version !== expected.version || expected.integrity && actual.integrity !== expected.integrity) return { ready: false };
      const directory = path.join(runtime, name), data = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
      if (data.version !== expected.version) return { ready: false };
      if (Object.hasOwn(manifest.dependencies, data.name)) {
        const entries = [...Object.values(typeof data.bin === 'string' ? { bin: data.bin } : data.bin || {}), data.main];
        const exports = value => { if (typeof value === 'string') entries.push(value); else if (value && typeof value === 'object') Object.values(value).forEach(exports); };
        exports(data.exports);
        for (const entry of entries.filter(v => typeof v === 'string' && !v.includes('*'))) {
          if (!fs.existsSync(path.join(directory, entry))) return { ready: false };
        }
      }
    }
    // Hidden npm lock entries from a different dependency set must not be accepted as a healthy cache.
    for (const name of Object.keys(installed)) if (!lock.packages[name]) return { ready: false };
    return { ready: true, fingerprint };
  } catch { return { ready: false }; }
}
function markRuntime(runtime, status) {
  const marker = path.join(runtime, 'node_modules', '.boji-runtime.json'), temporary = marker + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify({ schema: 1, fingerprint: status.fingerprint }) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, marker);
}
export async function setupRuntime(runtime, state, { npmCli, execPath = process.execPath, env = process.env, timeout = 300_000, force = false } = {}) {
  if (!fs.existsSync(path.join(runtime, 'package-lock.json'))) throw Error('Runtime lockfile is missing. Extract the complete connector ZIP first.');
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  const logFile = path.join(state, 'setup.log');
  const current = inspectRuntime(runtime);
  if (!force && current.ready) {
    markRuntime(runtime, current);
    fs.appendFileSync(logFile, '\n' + new Date().toISOString() + ' Pinned runtime verified; reused without npm\n', { mode: 0o600 });
    return logFile;
  }
  npmCli ||= findNpmCli(execPath, env);
  const log = fs.createWriteStream(logFile, { flags: 'a', mode: 0o600 });
  log.write('\n' + new Date().toISOString() + ' Installing pinned runtime\n');
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(execPath, [npmCli, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
        cwd: runtime, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
        env: { ...env, PATH: path.dirname(execPath) + path.delimiter + (env.PATH || env.Path || '') },
      });
      // npm output goes to a bounded, ANSI-free log, not into the spinner/protocol.
      let bytes = 0, pending = '';
      const output = chunk => {
        pending += chunk.toString('utf8');
        let index;
        while ((index = pending.indexOf('\n')) >= 0) { const line = pending.slice(0, index); pending = pending.slice(index + 1); write(line); }
        if (pending.length > 16384) { write(pending); pending = ''; }
      };
      const write = text => { if (bytes < 2 * 1024 * 1024) { const safe = cleanText(text) + '\n'; bytes += Buffer.byteLength(safe); log.write(safe); } };
      child.stdout.on('data', output); child.stderr.on('data', output);
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
      child.once('error', e => { clearTimeout(timer); reject(e); });
      child.once('close', code => { clearTimeout(timer); if (pending) write(pending); if (code === 0 && !timedOut) resolve(); else reject(Error((timedOut ? 'Runtime installation timed out' : 'Runtime installation failed (exit ' + code + ')') + '. Log: ' + logFile)); });
    });
    const installed = inspectRuntime(runtime, { ignoreMarker: true });
    if (!installed.ready) throw Error('Runtime verification failed after installation. Log: ' + logFile);
    markRuntime(runtime, installed);
  } finally { await new Promise(resolve => log.end(resolve)); }
  return logFile;
}
