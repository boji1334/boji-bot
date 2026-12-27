import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = path.resolve(process.env.AMB_DATA_DIR || path.join(os.homedir(), '.local/share/boji-bot'));
const tokenFile = path.join(dataDir, 'ui-token');
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
try {
  fs.writeFileSync(tokenFile, crypto.randomBytes(32).toString('base64url') + '\n', { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const tokenInfo = fs.lstatSync(tokenFile);
// Windows uses the data directory's ACL instead of POSIX group/other mode bits.
const publicMode = process.platform !== 'win32' && (tokenInfo.mode & 0o077) !== 0;
if (!tokenInfo.isFile() || publicMode) {
  throw new Error('The UI token must be a regular file with permissions 0600: ' + tokenFile);
}
const token = fs.readFileSync(tokenFile, 'utf8').trim();
if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) {
  throw new Error('The UI token must contain at least 32 URL-safe characters.');
}

process.env.AMB_DATA_DIR = dataDir;
process.env.AMB_UI_HOST = '127.0.0.1';
process.env.AMB_UI_TOKEN = token;
process.env.AMB_AGENT ??= 'off';
process.env.AMB_CATALOG ??= 'off';

const { runCli } = await import('../dist/src/main.js');
await runCli();
