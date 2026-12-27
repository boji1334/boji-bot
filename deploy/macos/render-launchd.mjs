import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [publicOrigin, frpcArg, frpcConfigArg] = process.argv.slice(2);
const user = os.userInfo();
if (!publicOrigin || !frpcArg || !frpcConfigArg || user.uid === 0) {
  throw new Error('Run as the Bot user: node deploy/macos/render-launchd.mjs https://bot.example.com /path/to/frpc /path/to/frpc.toml');
}
const origin = new URL(publicOrigin);
if (origin.protocol !== 'https:' || origin.origin !== publicOrigin) throw new Error('Enter the exact HTTPS origin.');
const root = fileURLToPath(new URL('../../', import.meta.url));
const dataDir = path.resolve(process.env.AMB_DATA_DIR || path.join(user.homedir, '.local/share/boji-bot'));
const frpc = path.resolve(frpcArg);
const frpcConfig = path.resolve(frpcConfigArg);
fs.accessSync(frpc, fs.constants.X_OK);
fs.accessSync(frpcConfig, fs.constants.R_OK);
fs.accessSync(path.join(root, 'dist/src/main.js'), fs.constants.R_OK);
const output = path.join(dataDir, 'launchd-local');
const logs = path.join(dataDir, 'logs');
fs.mkdirSync(output, { recursive: true, mode: 0o700 });
fs.mkdirSync(logs, { recursive: true, mode: 0o700 });
const env = {
  AMB_DATA_DIR: dataDir,
  AMB_UI_PORT: process.env.AMB_UI_PORT || '3600',
  BOJI_ENTRY_PORT: process.env.BOJI_ENTRY_PORT || '3609',
  BOJI_PUBLIC_ORIGIN: publicOrigin,
  AMB_AGENT: process.env.AMB_AGENT || 'off',
  PATH: [path.dirname(process.execPath), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
};
if (process.env.AMB_GPU_MONITOR === '1') env.AMB_GPU_MONITOR = '1';
if (process.env.AMB_GPU_CACHE_DIR) env.AMB_GPU_CACHE_DIR = path.resolve(process.env.AMB_GPU_CACHE_DIR);
if (process.env.AMB_MAGPIE_BIN) env.AMB_MAGPIE_BIN = path.resolve(process.env.AMB_MAGPIE_BIN);
if (process.env.AMB_AGENT_ENGINE) env.AMB_AGENT_ENGINE = process.env.AMB_AGENT_ENGINE;
const xml = value => '<string>' + value.replace(/[<>&]/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[char]) + '</string>';
const property = (key, value) => '<key>' + key + '</key>' + value;

for (const [part, args] of [
  ['app', [process.execPath, path.join(root, 'deploy/start-bot.mjs')]],
  ['entry', [process.execPath, path.join(root, 'deploy/https-entry.mjs')]],
  ['frpc', [frpc, '-c', frpcConfig]],
]) {
  const label = 'org.bojibot.' + part;
  const doc = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    property('Label', xml(label)),
    property('UserName', xml(user.username)),
    property('WorkingDirectory', xml(root)),
    property('ProgramArguments', '<array>' + args.map(xml).join('') + '</array>'),
    property('EnvironmentVariables', '<dict>' + Object.entries(env).map(([key, value]) => property(key, xml(value))).join('') + '</dict>'),
    property('RunAtLoad', '<true/>'),
    property('KeepAlive', '<true/>'),
    property('ThrottleInterval', '<integer>15</integer>'),
    property('StandardOutPath', xml(path.join(logs, part + '.out.log'))),
    property('StandardErrorPath', xml(path.join(logs, part + '.err.log'))),
    '</dict></plist>',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(output, label + '.plist'), doc, { mode: 0o600 });
}
console.log(output);
