// Shared native Codex launch configuration; no upstream credentials are persisted here.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { jobDirectory } from './codex-command.mjs';
import { ensureNativeCodex, CODEX_VERSION } from './codex-install.mjs';
export { CODEX_VERSION };
export async function codexLaunch({ home, root, bridge, botId, scripts, runtime, env, model, permission = 'workspace', node = process.execPath }) {
  const nativeCommand = await ensureNativeCodex({ env, stateDir: env.BOJI_CONNECTOR_STATE || path.dirname(home) });
  const codexHome = path.join(home, 'codex'); fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  const quote = x => JSON.stringify(String(x));
  const command = file => process.platform === 'win32' ? "& '" + node.replaceAll("'", "''") + "' '" + path.join(scripts,file).replaceAll("'", "''") + "'" : quote(node) + ' ' + quote(path.join(scripts, file));
  // Native command-hook launcher failures are not blocking by default. Validate
  // the exact quoting with the platform shell before enabling any native tools.
  const healthCommand=command('codex-hook.mjs')+' --health-check';
  const health=await promisify(execFile)(process.platform==='win32'?'powershell.exe':'/bin/sh',process.platform==='win32'?['-NoProfile','-NonInteractive','-Command',healthCommand]:['-c',healthCommand],{env,windowsHide:true,timeout:15000,maxBuffer:10000});
  if(!health.stdout.includes('boji-hook-ready'))throw Error('Native operation gate did not pass startup validation.');
  const config = [
    'model_provider = "boji"', 'model = ' + quote(model),
    'web_search = "disabled"',
    'approval_policy = ' + quote(permission === 'full' ? 'never' : 'on-request'),
    'sandbox_mode = ' + quote(permission === 'full' ? 'danger-full-access' : permission === 'readonly' ? 'read-only' : 'workspace-write'),
    '[features]', 'multi_agent = true', 'hooks = true', 'code_mode = false', 'code_mode_host = true', 'plugins = false',
    '[agents]', 'max_concurrent_threads_per_session = 3', 'max_depth = 1',
    '[shell_environment_policy]', 'inherit = "core"', 'exclude = ["AMB_*", "BOJI_*", "CODEX_HOME"]',
    '[model_providers.boji]', 'name = "Bot model service"', 'base_url = ' + quote(bridge + '/v1'),
    'wire_api = "responses"', 'env_key = "AMB_MAGPIE_KEY"',
    'request_max_retries = 5', 'stream_max_retries = 5',
    '[model_providers.boji.http_headers]', 'x-amb-bot = ' + quote(botId), 'x-amb-engine = "codex"',
    '[mcp_servers.boji]', 'command = ' + quote(node), 'args = [' + quote(path.join(scripts, 'codex-mcp.mjs')) + ']',
    'env_vars = ["AMB_BOT_DENY_TOOLS", "AMB_BOT_ASK_TOOLS", "AMB_BRIDGE_URL", "AMB_BRIDGE_TOKEN", "AMB_BOT_ID", "AMB_MEMORY", "AMB_CONNECTIONS", "AMB_TASK_RULES", "AMB_NATIVE_RUNTIME", "AMB_WORKSPACE_ROOT", "AMB_PERMISSION_PRESET"]',
    'tool_timeout_sec = 900',
    '[[hooks.PreToolUse]]', 'matcher = ".*"', '[[hooks.PreToolUse.hooks]]',
    'type = "command"', 'command = ' + quote(command('codex-hook.mjs')), 'timeoutSec = 900',
  ];
  for(const [name,spec] of Object.entries(JSON.parse(env.AMB_NATIVE_MCP||'{}'))){
    if(name!=='computer-use'||!spec.command||!Array.isArray(spec.args))continue;
    config.push('[mcp_servers.'+quote(name)+']','command = '+quote(spec.command),'args = ['+spec.args.map(quote).join(', ')+']','tool_timeout_sec = 120');
    if(spec.env&&Object.keys(spec.env).length)config.push('[mcp_servers.'+quote(name)+'.env]',...Object.entries(spec.env).map(([k,v])=>quote(k)+' = '+quote(v)));
  }
  fs.writeFileSync(path.join(codexHome, 'config.toml'), config.join('\n') + '\n', { mode: 0o600 });
  // Hook configuration is supplied when opening a thread. Newer servers
  // reject the old -c override before the first protocol handshake.
  return { command: nativeCommand, args: ['app-server', '--listen', 'stdio://'], cwd: root,
    env: { ...env, CODEX_HOME: codexHome, AMB_BRIDGE_URL: bridge, AMB_BOT_ID: botId, AMB_NATIVE_RUNTIME: runtime, AMB_PERMISSION_PRESET: permission, AMB_NATIVE_JOB_DIR: jobDirectory(home), AMB_NATIVE_NODE: node },
    skillRoots: [path.join(os.homedir(), '.agents', 'skills'), path.join(os.homedir(), '.codex', 'skills'), path.join(home, 'skills')].filter(x => fs.existsSync(x)) };
}
