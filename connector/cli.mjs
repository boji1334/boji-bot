/** Boji device connector. Outbound-only transport; Node.js >=24. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DeviceEngine, handleController } from './engine.mjs';
import { createTerminal } from './terminal.mjs';
import { setupRuntime, readBootstrap, inspectRuntime } from './install-runtime.mjs';
import { ensureNativeCodex } from './codex-install.mjs';
import { discoverSsh, sshConnectionArgs } from './ssh-discovery.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2), command = argv.shift() || 'help';
const option = name => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : undefined; };
const chinese = (option('lang') || process.env.BOJI_LANG || '').startsWith('zh');
const tr = (zh, en) => chinese ? zh : en;
const ui = createTerminal();
const state = path.resolve(option('state') || path.join(os.homedir(), '.boji-connector'));
const configFile = path.join(state, 'connection.json'), runFile = path.join(state, 'running.json');
const runtime = path.resolve(option('runtime') || path.join(here, 'runtime'));
fs.mkdirSync(state, { recursive: true, mode: 0o700 });
const save = (file, value) => { const temp = file + '.tmp'; fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 }); fs.renameSync(temp, file); };
const load = () => JSON.parse(fs.readFileSync(configFile, 'utf8'));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let tunnel, engine, socket, control, exiting = false, authenticated = false, connectionError = '', cancelRetry;
function serverUrl(server) {
  const u = new URL(server);
  if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.search || u.hash || u.pathname !== '/') throw Error('Use an http(s):// server origin without credentials, query or path');
  return u;
}
function secure(server) {
  const u = serverUrl(server);
  if (u.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw Error(tr('公网 HTTP 需要 SSH 加密通道，请运行双击安装向导配置 SSH。', 'Use HTTPS or --tunnel USER@HOST --identity PRIVATE_KEY for encrypted SSH transport'));
  return u.origin;
}
async function endpoint(config) {
  if (!config.tunnel) return secure(config.server);
  const original = serverUrl(config.server);
  if (!/^(?:[a-zA-Z0-9_.-]+@)?[a-zA-Z0-9_.:[\]-]+$/.test(config.tunnel) || config.tunnel.startsWith('-')) throw Error('Invalid SSH destination');
  const reservation = net.createServer();
  await new Promise((resolve, reject) => { reservation.once('error', reject); reservation.listen(0, '127.0.0.1', resolve); });
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  tunnel = spawn('ssh', ['-N', ...sshConnectionArgs(config), '-L', `127.0.0.1:${port}:127.0.0.1:${original.port || (original.protocol === 'https:' ? 443 : 80)}`, config.tunnel], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let failure = false, diagnostic = '';
  const child = tunnel;
  child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-4096); });
  child.once('error', () => { failure = true; });
  child.once('exit', () => { failure = true; if (!exiting && tunnel === child) socket?.close(); });
  const error = () => Error(/host key|host identification|known_hosts/i.test(diagnostic)
    ? tr('SSH 主机指纹未验证或已变化。请先通过可信途径核对主机指纹，再写入本机 known_hosts。', 'SSH host key is missing or changed. Verify the fingerprint and update known_hosts first.')
    : tr('SSH 通道建立失败，请检查 SSH 客户端、用户名、私钥及 known_hosts。', 'SSH tunnel failed. Check your SSH client, username, private key and known_hosts.'));
  for (let i = 0; i < 100; i++) {
    if (failure || exiting) throw error();
    const ok = await new Promise(resolve => { const c = net.connect(port, '127.0.0.1'); c.once('connect', () => { c.destroy(); resolve(true); }); c.once('error', () => resolve(false)); });
    if (ok) return `http://127.0.0.1:${port}`;
    await pause(100);
  }
  throw error();
}
async function local(action) {
  try { const r = JSON.parse(fs.readFileSync(runFile, 'utf8')); const response = await fetch('http://127.0.0.1:' + r.port + '/' + action, { method: 'POST', headers: { authorization: 'Bearer ' + r.token }, signal: AbortSignal.timeout(3000) }); return response.ok ? await response.json() : null; }
  catch { return null; }
}
async function stopConnector() {
  const result = await local('stop');
  if (result) for (let i = 0; i < 100; i++) { if (!await local('status')) return true; await pause(100); }
  if (result) throw Error(tr('停止旧连接器超时，请检查后台进程后重试。', 'Timed out stopping the existing connector. Check the background process and try again.'));
  return false;
}
async function shutdown() {
  if (exiting) return;
  exiting = true; authenticated = false; cancelRetry?.(); socket?.close();
  await engine?.close(); tunnel?.kill(); control?.close(); fs.rmSync(runFile, { force: true });
}
async function start() {
  if (await local('status')) { ui.info(tr('连接器已在运行。', 'Connector already running.')); return; }
  const config = load(); ui.secret(config.token);
  const token = crypto.randomBytes(24).toString('base64url');
  control = http.createServer((q, r) => {
    if (q.headers.authorization !== 'Bearer ' + token) return void r.writeHead(401).end();
    if (q.url === '/stop') { r.writeHead(200, { 'content-type': 'application/json' }).end('{"stopped":true}'); void shutdown(); }
    else r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ running: true, connected: authenticated && socket?.readyState === 1, deviceId: config.id, ...(connectionError ? { error: connectionError } : {}) }));
  });
  await new Promise((resolve, reject) => { control.once('error', reject); control.listen(0, '127.0.0.1', resolve); });
  save(runFile, { port: control.address().port, token, pid: process.pid });
  let retry = 0;
  while (!exiting) {
    const task = ui.begin(tr('正在连接并验证设备身份', 'Connecting and authenticating device'), { icon: '🔗' });
    try {
      const server = await endpoint(config);
      await new Promise(resolve => {
        authenticated = false;
        socket = new WebSocket(server.replace(/^http/, 'ws') + '/amb/connector');
        engine = new DeviceEngine(f => { if (socket.readyState !== 1 || socket.bufferedAmount > 92 * 1024 * 1024) throw Error('Controller disconnected'); socket.send(JSON.stringify(f)); }, { runtime: config.runtime, stateDir: state });
        let ready = false;
        const timer = setTimeout(() => socket.close(), 10_000);
        socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'hello', protocol: 1, token: config.token })));
        socket.addEventListener('message', event => {
          try {
            if (typeof event.data !== 'string' || event.data.length > 92 * 1024 * 1024) throw Error('Invalid frame');
            const f = JSON.parse(event.data);
            if (f.type === 'hello' && f.protocol === 1) { ready = true; authenticated = true; connectionError = ''; retry = 0; clearTimeout(timer); task.succeed(tr('设备在线', 'Connected.')); }
            else if (ready) handleController(engine, f, frame => { if (socket.readyState === 1) socket.send(JSON.stringify(frame)); });
          } catch { socket.close(); }
        });
        socket.addEventListener('error', () => {});
        socket.addEventListener('close', event => {
          clearTimeout(timer); authenticated = false;
          if (event.code === 4401) connectionError = tr('设备身份验证失败，请重新生成配对码并重新配对。', 'Device authentication failed. Generate a new code and pair again.');
          if (!ready) task.fail(connectionError || tr('连接中断', 'Connection closed'));
          resolve();
        });
      });
    } catch (e) { connectionError = String(e.message).slice(0, 240); task.fail(connectionError); }
    await engine?.close(); tunnel?.kill(); authenticated = false;
    if (!exiting) {
      const ms = Math.min(30_000, 1000 * 2 ** Math.min(retry++, 5));
      ui.warn(tr(`连接断开，执行进程已停止；${ms / 1000} 秒后重连，不重放写操作。`, `Disconnected. Running processes stopped. Reconnecting in ${ms / 1000}s; writes are not replayed.`));
      await new Promise(resolve => { const timer = setTimeout(resolve, ms); cancelRetry = () => { clearTimeout(timer); resolve(); }; });
      cancelRetry = undefined;
    }
  }
}
async function system(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { ...options, stdio: 'ignore', windowsHide: true });
    child.once('error', reject); child.once('close', status => resolve({ status }));
  });
}
async function autostart(enable){const name='BojiConnector-'+load().id.slice(0,8);const args=[process.execPath,path.join(here,'cli.mjs'),'start','--state',state];
  if(process.platform==='win32'){const launcher=path.join(state,'start-hidden.vbs');const supervised=fs.existsSync(path.join(here,'watchdog.mjs'))?[process.execPath,path.join(here,'watchdog.mjs'),'--state',state,'--cli',path.join(here,'cli.mjs')]:args;const escaped=supervised.map(s=>'"'+s+'"').join(' ').replaceAll('"','""');if(enable)fs.writeFileSync(launcher,'\ufeffCreateObject("WScript.Shell").Run "'+escaped+'", 0, False\r\n','utf16le');const key='HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';if(!enable&&(await system('reg.exe',['query',key,'/v',name])).status!==0)return;const result=await system('reg.exe',enable?['add',key,'/v',name,'/t','REG_SZ','/d','wscript.exe "'+launcher+'"','/f']:['delete',key,'/v',name,'/f'],{windowsHide:true,encoding:'utf8'});if(result.status!==0)throw Error('Autostart registration failed');}
  else if(process.platform==='darwin'){const file=path.join(os.homedir(),'Library','LaunchAgents','com.boji.connector.'+name+'.plist');const xml=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');if(enable){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>com.boji.connector.'+name+'</string><key>ProgramArguments</key><array>'+args.map(s=>'<string>'+xml(s)+'</string>').join('')+'</array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/></dict></plist>');await system('launchctl',['load',file]);}else{await system('launchctl',['unload',file]);fs.rmSync(file,{force:true});}}
  else{const file=path.join(os.homedir(),'.config','systemd','user',name+'.service');if(enable){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'[Unit]\nDescription=Boji device connector\n[Service]\nExecStart='+args.map(s=>'"'+s.replaceAll('\\','\\\\').replaceAll('"','\\"')+'"').join(' ')+'\nRestart=on-failure\nRestartSec=5\n[Install]\nWantedBy=default.target\n');await system('systemctl',['--user','daemon-reload']);const r=await system('systemctl',['--user','enable',name]);if(r.status!==0)throw Error('systemd user service registration failed');}else{await system('systemctl',['--user','disable','--now',name]);fs.rmSync(file,{force:true});await system('systemctl',['--user','daemon-reload']);}}
}
async function pairDevice(config, code) {
  ui.secret(code);
  const server = await endpoint(config);
  try {
    const response = await fetch(server + '/amb/connector/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }), signal: AbortSignal.timeout(15_000) });
    const result = await response.json();
    if (!response.ok || !result.id || !result.token) throw Error(tr('配对失败：配对码可能已过期或已使用。请在网页刷新配对码后重试。', 'Pairing failed. The code may be expired or used; generate a new code in the web app.'));
    ui.secret(result.token);
    // A fresh pairing changes the device ID. Retire its old login entry before replacing the config.
    let previous; try { previous = load(); } catch { /* first pairing */ }
    if (previous?.id && previous.id !== result.id) await autostart(false);
    save(configFile, { ...config, ...result });
  } finally { tunnel?.kill(); }
}
async function launchBackground() {
  if (await local('status')) return;
  const log = fs.openSync(path.join(state, 'connector.log'), 'a', 0o600);
  try {
    const child = spawn(process.execPath, [path.join(here, 'cli.mjs'), 'start', '--state', state, ...(chinese ? ['--lang', 'zh-CN'] : [])], { detached: true, stdio: ['ignore', log, log], windowsHide: true });
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    child.unref();
  } finally { fs.closeSync(log); }
}
async function online() {
  let last;
  for (let i = 0; i < 80; i++) {
    last = await local('status');
    if (last?.connected) return;
    if (last?.error) throw Error(last.error);
    await pause(250);
  }
  throw Error(tr('后台已安装，但尚未确认在线。请检查网络及连接日志：', 'Background installed, but online status is not confirmed. Check the network and log: ') + path.join(state, 'connector.log'));
}
function discoveryMessage(error) {
  const messages = {
    SSH_MISSING: ['本机未检测到 SSH 客户端。请安装 Windows OpenSSH 客户端，或请管理员为 Bot 配置 HTTPS 后重新下载连接器。', 'OpenSSH was not found. Install the Windows OpenSSH client, or ask the administrator to enable HTTPS and download the connector again.'],
    SSH_HOST_KEY: ['服务器指纹尚未核对或已经变化。已停止自动连接；请管理员核对本机 known_hosts，或为 Bot 配置 HTTPS。', 'The server fingerprint is missing or changed. Automatic connection stopped; ask the administrator to verify known_hosts, or enable HTTPS.'],
    SSH_NO_KEY: ['本机未找到匹配服务器的 SSH 私钥。无需猜编号或输入服务器密码；请管理员为 Bot 配置 HTTPS，或通过高级参数指定已有的 SSH 连接。', 'No matching local SSH key was found. Do not guess a key number or enter a server password; ask the administrator to enable HTTPS, or configure an existing SSH connection with advanced options.'],
    SSH_AUTH: ['已自动检查候选连接，但身份验证未通过。请管理员检查服务器 SSH 账号和密钥，或为 Bot 配置 HTTPS；无需在这里逐个猜编号。', 'Candidate SSH connections were checked but authentication did not succeed. Ask the administrator to check the SSH account/key or enable HTTPS; no key-number selection is needed.'],
    SSH_NETWORK: ['服务器 SSH 暂时连接失败。请检查网络和服务器 SSH 服务后重试，或请管理员为 Bot 配置 HTTPS。', 'The SSH server is unreachable. Check the network and SSH service, or ask the administrator to enable HTTPS.'],
    SSH_PROXY: ['检测到使用跳板机或代理的 SSH 配置。请管理员通过高级参数配置连接，或为 Bot 配置 HTTPS。', 'This SSH config uses a jump host or proxy. Ask the administrator to configure the advanced connection options, or enable HTTPS.'],
  };
  return messages[error.code] ? tr(...messages[error.code]) : tr('自动识别加密连接失败。请管理员检查本机 SSH 配置，或为 Bot 配置 HTTPS。', 'Automatic encrypted-connection detection failed. Ask the administrator to check the local SSH config or enable HTTPS.');
}
async function wizard() {
  ui.heading(tr('Boji 电脑连接器 · 一键安装', 'Boji computer connector · quick install'));
  ui.info(tr('自动检查环境和加密连接；首次只需粘贴网页配对码。文件夹和权限稍后在网页选择。', 'Environment and encrypted transport are detected automatically. First-time setup only asks for the web pairing code; choose folders and permissions in the web app later.'));
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  const ask = async label => (await rl.question(label + ': ')).trim();
  try {
    let existing;
    try { existing = load(); ui.secret(existing.token); } catch { /* first install */ }
    const bootstrap = readBootstrap(here);
    const server = serverUrl(option('server') || bootstrap.server || existing?.server || await ask(tr('Bot 网页地址', 'Bot server URL'))).origin;
    const reuse = existing?.server === server && existing.id && existing.token && !argv.includes('--repair');
    await stopConnector();
    const ready = !argv.includes('--reinstall-runtime') && inspectRuntime(runtime).ready;
    await ui.task(tr(ready ? '验证已有执行环境（跳过重新下载）' : '安装固定版本执行环境', ready ? 'Verifying installed runtime (no download)' : 'Installing pinned execution runtime'), async () => { await setupRuntime(runtime, state, { force: argv.includes('--reinstall-runtime') }); await ensureNativeCodex({ stateDir: state }); }, { step: 3, total: 6 });
    if (reuse) {
      ui.info(tr('已找到本机配对，自动保留，无需再次输入配对码。需要重新配对时使用高级参数 --repair。', 'Existing pairing found and kept automatically. No code is needed; use --repair for explicit re-pairing.'));
      await ui.task(tr('保留现有设备配对', 'Keeping existing device pairing'), async () => save(configFile, { ...existing, runtime }), { step: 4, total: 6, icon: '🔗' });
    } else {
      const config = { server, runtime };
      if (server.startsWith('http:') && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(server).hostname)) {
        ui.info(tr('正在自动识别当前服务器的 SSH 加密连接；只验证匹配配置和常用密钥，不修改服务器，私钥留在本机。', 'Detecting encrypted SSH transport for this server only. Relevant configured/default keys are verified without changing the server; private keys stay local.'));
        try {
          Object.assign(config, await ui.task(tr('自动识别并验证加密连接', 'Detecting and verifying encrypted transport'), () => discoverSsh(server, { tunnel: option('tunnel'), identity: option('identity'), previous: existing }), { icon: '🔐' }));
        } catch (error) { throw Error(discoveryMessage(error)); }
        ui.success(tr('加密连接已自动确认，无需选择用户名或私钥编号。', 'Encrypted transport verified automatically. No username or key-number selection is needed.'));
      }
      ui.info(tr('现在只需在网页生成或刷新一次性配对码，再粘贴到下面（10 分钟有效；不是 SSH 私钥或服务器密码）。', 'Now generate or refresh the one-time code in the web app and paste it below (valid for 10 minutes; not an SSH key or server password).'));
      const code = await ask(tr('粘贴网页一次性配对码', 'Paste the web one-time pairing code'));
      if (!code) throw Error(tr('配对码为空，请重新运行安装并粘贴网页配对码。', 'The code is empty. Run the installer and paste the web pairing code.'));
      await ui.task(tr('加密连接并配对设备', 'Connecting securely and pairing device'), () => pairDevice(config, code), { step: 4, total: 6, icon: '🔗' });
    }
  } finally { rl.close(); }
  await ui.task(tr('设置登录自启并后台启动', 'Enabling login autostart and starting in background'), async () => { await autostart(true); await launchBackground(); }, { step: 5, total: 6, icon: '🚀' });
  await ui.task(tr('验证设备在线', 'Verifying authenticated online status'), online, { step: 6, total: 6, icon: '🔎' });
  ui.success(tr('安装完成！回到网页 → 查看设备 → 选择文件夹 → 选择权限模式。', 'Ready! Return to the web app → Check devices → Choose folder → Select permission mode.'));
  ui.info(tr('关闭此窗口和浏览器不影响连接。电脑请保持开机、联网、登录且不休眠。', 'You can close this window and browser. Keep this computer on, online, logged in and awake.'));
}
try {
  if (Number(process.versions.node.split('.')[0]) < 24) throw Error('Node.js 24 or later is required.');
  if (command === 'status') console.log(JSON.stringify(await local('status') || { running: false }));
  else if (command === 'setup') {
    await ui.task(tr('安装固定版本执行环境', 'Installing pinned execution runtime'), async () => { await setupRuntime(runtime, state, { force: argv.includes('--reinstall-runtime') }); await ensureNativeCodex({ stateDir: state }); });
    ui.success(tr('执行环境已就绪，可以配对设备。', 'Runtime ready. Pair this device next.'));
  } else if (command === 'wizard') await wizard();
  else if (command === 'pair') {
    if (await local('status')) throw Error('Stop the existing connector before pairing again.');
    const config = { server: option('server'), tunnel: option('tunnel'), identity: option('identity'), runtime };
    if (!config.server) throw Error('Use --server https://YOUR_BOT');
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    let code;
    try { code = option('code') || await rl.question(tr('一次性配对码：', 'One-time pairing code: ')); } finally { rl.close(); }
    if (!code.trim()) throw Error('Pairing code is empty');
    await ui.task(tr('加密连接并配对设备', 'Connecting securely and pairing device'), () => pairDevice(config, code.trim()), { icon: '🔗' });
    ui.success(tr('配对完成。运行 node cli.mjs install 即可后台启动与登录自启。', 'Paired. Run: node cli.mjs install (background + login autostart), or node cli.mjs start (foreground).'));
  } else if (command === 'start') {
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void shutdown());
    await start();
  } else if (command === 'install') {
    await ui.task(tr('设置登录自启并后台启动', 'Enabling login autostart and starting in background'), async () => { await autostart(true); await launchBackground(); }, { icon: '🚀' });
    await ui.task(tr('验证设备在线', 'Verifying authenticated online status'), online, { icon: '🔎' });
    ui.success(tr('连接器已在线；当前用户下次登录时自动启动。', 'Background connector is online. It starts at user login.'));
  } else if (command === 'stop') {
    const stopped = await ui.task(tr('停止连接器', 'Stopping connector'), stopConnector);
    ui.info(stopped ? tr('连接器已停止。', 'Connector stopped.') : tr('连接器当前未运行。', 'Connector is not running.'));
  } else if (command === 'uninstall') {
    await ui.task(tr('移除登录自启并停止连接器', 'Removing autostart and stopping connector'), async () => { await autostart(false); await stopConnector(); });
    ui.info(tr('自启已移除。本地凭据保留；请在网页设备管理中撤销访问。', 'Autostart removed. Revoke access in the Bot device manager; local credentials remain until revoked or deleted.'));
  } else for (const line of ['Boji connector (Node.js 24+)', 'node cli.mjs wizard', 'node cli.mjs setup', 'node cli.mjs pair --server https://YOUR_BOT [--tunnel USER@HOST --identity PRIVATE_KEY]', 'node cli.mjs install | start | status | stop | uninstall', 'Optional: --state DIRECTORY --runtime DIRECTORY --lang zh-CN']) ui.info(line);
} catch (e) {
  tunnel?.kill(); ui.error(String(e.message));
  if (command !== 'status') ui.info(tr('诊断日志目录：', 'Diagnostic logs: ') + state);
  process.exitCode = 1;
}
