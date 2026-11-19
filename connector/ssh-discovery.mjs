/** Bounded SSH discovery for this Bot only. Private-key contents never leave OpenSSH. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { identityCandidates } from './install-runtime.mjs';

const destinationPattern = /^(?:[a-zA-Z0-9_.-]+@)?[a-zA-Z0-9_.:[\]-]+$/;
const host = value => String(value).replace(/^\[|\]$/g, '').toLowerCase();
const fileExists = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const words = value => (value.match(/"[^"\r\n]*"|'[^'\r\n]*'|[^\s#]+/g) || []).map(s => s.replace(/^(["'])(.*)\1$/, '$2'));
const problem = code => Object.assign(new Error(code), { code });
const outputPaths = value => /[\"']/.test(value.replaceAll('\\', '')) ? words(value) : value.trim().split(/\s+(?=(?:[a-zA-Z]:[/\\]|[/~]|__PROGRAMDATA__))/);
const defaults = new Set(['id_ed25519', 'id_ecdsa', 'id_rsa', 'id_ed25519_sk', 'id_ecdsa_sk']);

export function sshConnectionArgs(config) {
  if (!destinationPattern.test(config.tunnel || '') || config.tunnel.startsWith('-')) throw problem('SSH_DESTINATION');
  const args = ['-T', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no', '-o', 'ConnectionAttempts=1',
    '-o', 'ConnectTimeout=8', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3'];
  if (config.sshIsolated) args.unshift('-F', 'none');
  if (config.sshPort !== undefined) {
    if (!Number.isInteger(config.sshPort) || config.sshPort < 1 || config.sshPort > 65535) throw problem('SSH_PORT');
    args.push('-p', String(config.sshPort));
  }
  if (config.identity) {
    if (typeof config.identity !== 'string' || /[\0\r\n]/.test(config.identity)) throw problem('SSH_IDENTITY');
    args.push('-i', config.identity);
  }
  if (config.sshIsolated) {
    // An unrelated SSH identity, proxy, LocalCommand or shared master must not make a probe look successful.
    args.push('-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'PermitLocalCommand=no', '-o', 'ForwardAgent=no', '-o', 'UpdateHostKeys=no');
    for (const [name, paths] of [['UserKnownHostsFile', config.sshKnownHosts], ['GlobalKnownHostsFile', config.sshGlobalKnownHosts]]) {
      if (paths !== undefined) {
        if (!Array.isArray(paths) || !paths.length || paths.some(p => typeof p !== 'string' || /[\0\r\n"]/u.test(p))) throw problem('SSH_KNOWN_HOSTS');
        args.push('-o', name + '=' + paths.map(p => '"' + (process.platform === 'win32' ? p.replaceAll('\\', '/') : p) + '"').join(' '));
      }
    }
    if (config.sshHostKeyAlias) {
      if (!/^[a-zA-Z0-9_.:[\]-]+$/.test(config.sshHostKeyAlias)) throw problem('SSH_HOST_ALIAS');
      args.push('-o', 'HostKeyAlias=' + config.sshHostKeyAlias);
    }
  }
  return args;
}

export async function runSsh(args, timeout = 12_000) {
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '', timedOut = false;
    child.stdout.on('data', b => { stdout = (stdout + b).slice(-64 * 1024); });
    child.stderr.on('data', b => { stderr = (stderr + b).slice(-16 * 1024); });
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
    child.once('error', e => { clearTimeout(timer); reject(problem(e.code === 'ENOENT' ? 'SSH_MISSING' : 'SSH_START')); });
    child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); });
  });
}

function expand(value, home, hostname, user) {
  return value.replace(/^~(?=[/\\]|$)/, home).replace(/%([dhr%])/g, (_, token) => ({ d: home, h: hostname, r: user, '%': '%' })[token]);
}
function aliasesFor(hostname, home) {
  try {
    const file = path.join(home, '.ssh', 'config');
    if (fs.statSync(file).size > 128 * 1024) return [];
    const result = []; let aliases = [];
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = /^\s*(HostName|Host|Match)\s*(?:=\s*|\s+)(.*?)\s*$/i.exec(line);
      if (!match) continue;
      const key = match[1].toLowerCase(), values = words(match[2]);
      if (key === 'host') aliases = values.filter(v => /^[a-zA-Z0-9_.-]+$/.test(v) && !v.startsWith('-'));
      else if (key === 'match') aliases = [];
      else if (host(values[0]) === host(hostname)) result.push(...aliases);
    }
    return [...new Set(result)].slice(0, 4);
  } catch { return []; }
}
function settingsFrom(text, hostname, home) {
  const settings = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^(\S+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase(); (settings[key] ||= []).push(match[2]);
  }
  if (host(settings.hostname?.[0]) !== host(hostname)) return null; // Never follow an unrelated HostName.
  const user = settings.user?.[0], port = Number(settings.port?.[0] || 22);
  if (!/^[a-zA-Z0-9_.-]+$/.test(user || '') || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (settings.proxyjump?.[0] && settings.proxyjump[0] !== 'none' || settings.proxycommand?.[0] && settings.proxycommand[0] !== 'none') throw problem('SSH_PROXY');
  const transport = { tunnel: user + '@' + hostname, sshPort: port, sshIsolated: true };
  for (const [key, name] of [['userknownhostsfile', 'sshKnownHosts'], ['globalknownhostsfile', 'sshGlobalKnownHosts']]) {
    if (settings[key]) transport[name] = outputPaths(settings[key][0]).map(p => expand(p, home, hostname, user));
  }
  if (settings.hostkeyalias?.[0] && settings.hostkeyalias[0] !== 'none') transport.sshHostKeyAlias = settings.hostkeyalias[0];
  return { transport, identities: (settings.identityfile || []).map(p => expand(p.replace(/^(["'])(.*)\1$/, '$2'), home, hostname, user)).filter(p => p && p !== 'none') };
}
function relevantKey(file, hostname) {
  const name = path.basename(file).toLowerCase(), compact = hostname.replace(/[^a-z0-9]/gi, '').toLowerCase();
  return name.endsWith('vps' + hostname.split('.')[0]) || compact.length >= 4 && name.replace(/[^a-z0-9]/g, '').includes(compact);
}
function classify(result) {
  if (/host key verification failed|host identification has changed|no .*host key is known|offending .*key|known_hosts.*(?:failed|invalid)/i.test(result.stderr)) return 'SSH_HOST_KEY';
  if (result.timedOut || /connection (?:refused|timed out|closed|reset)|no route to host|could not resolve hostname|network is unreachable/i.test(result.stderr)) return 'SSH_NETWORK';
  if (/permission denied|load key|bad permissions|invalid format|no such identity|passphrase/i.test(result.stderr)) return 'SSH_AUTH';
  return 'SSH_PROBE';
}

export async function discoverSsh(server, { home = os.homedir(), tunnel, identity, previous, run = runSsh, maxAttempts = 3, timeout = 12_000 } = {}) {
  const url = new URL(server), hostname = url.hostname;
  if (url.protocol === 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) return {};
  if (url.protocol !== 'http:' || !destinationPattern.test(hostname) || hostname.startsWith('-')) throw problem('SSH_DESTINATION');
  if (tunnel && (!destinationPattern.test(tunnel) || tunnel.startsWith('-'))) throw problem('SSH_DESTINATION');
  const saved = previous?.server === url.origin ? previous : undefined;
  const requests = tunnel ? [tunnel] : [...aliasesFor(hostname, home), hostname];
  const settings = [];
  for (const destination of requests) {
    const result = await run(['-G', '-o', 'BatchMode=yes', '-o', 'CanonicalizeHostname=no', destination], 5000);
    if (result.timedOut) throw problem('SSH_CONFIG');
    if (result.code !== 0) continue;
    const parsed = settingsFrom(result.stdout, hostname, home);
    if (parsed) settings.push(parsed);
  }
  // The old HTTP installer used root@Bot-host. Keep this fallback, but only after an explicit host-specific config.
  if (!tunnel && settings.length === 1 && settings[0].transport.tunnel.split('@')[0] === os.userInfo().username) {
    const direct = settings[0]; settings.unshift({ ...direct, transport: { ...direct.transport, tunnel: 'root@' + hostname } });
  }
  if (!settings.length) throw problem('SSH_CONFIG');
  const names = identityCandidates(server, home);
  const hostKeys = names.filter(file => relevantKey(file, hostname));
  const defaultKeys = names.filter(file => defaults.has(path.basename(file)));
  const candidates = [];
  if (saved?.tunnel && host(saved.tunnel.split('@').at(-1)) === host(hostname) && saved.identity && !tunnel && !identity && fileExists(saved.identity)) {
    const setting = settings.find(s => s.transport.tunnel === saved.tunnel) || settings[0];
    const cached = { ...setting.transport, tunnel: saved.tunnel, identity: path.resolve(saved.identity) };
    for (const field of ['sshPort', 'sshKnownHosts', 'sshGlobalKnownHosts', 'sshHostKeyAlias']) if (saved[field] !== undefined) cached[field] = saved[field];
    candidates.push(cached);
  }
  for (const setting of settings) {
    const keys = identity ? [expand(identity, home, hostname, setting.transport.tunnel.split('@')[0])] : [
      ...setting.identities.filter(file => !defaults.has(path.basename(file))), ...hostKeys,
      ...setting.identities.filter(file => defaults.has(path.basename(file))), ...defaultKeys,
    ];
    for (const file of [...new Set(keys)]) if (fileExists(file)) candidates.push({ ...setting.transport, identity: path.resolve(file) });
  }
  if (!candidates.length) throw problem('SSH_NO_KEY');
  const seen = new Set(); let attempts = 0;
  for (const config of candidates) {
    const tag = JSON.stringify([config.tunnel, config.sshPort || 22, config.identity]);
    if (seen.has(tag)) continue; seen.add(tag);
    if (++attempts > Math.min(3, Math.max(1, maxAttempts))) break;
    const result = await run([...sshConnectionArgs(config), '-o', 'ClearAllForwardings=yes', config.tunnel, 'exit 0'], timeout);
    if (result.code === 0 && !result.timedOut) {
      // Return only transport fields. No pairing token, code or downloaded bootstrap credential is imported.
      const clean = {};
      for (const field of ['tunnel', 'identity', 'sshPort', 'sshIsolated', 'sshKnownHosts', 'sshGlobalKnownHosts', 'sshHostKeyAlias']) if (config[field] !== undefined) clean[field] = config[field];
      return clean;
    }
    const code = classify(result);
    if (code !== 'SSH_AUTH') throw problem(code);
  }
  throw problem('SSH_AUTH');
}
