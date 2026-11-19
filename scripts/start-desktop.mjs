/** Source desktop entry. Shares the CLI data directory so connected accounts and model services are retained. */
import fs from 'node:fs';
import path from 'node:path';
import { desktopRuntime } from './desktop-runtime.mjs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = desktopRuntime();
if (!fs.existsSync(electron)) throw new Error('Electron runtime is missing; run node node_modules/electron/install.js first.');
const env = { ...process.env, AMB_DATA_DIR: process.env.AMB_DATA_DIR || path.join(root, 'data') };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit', windowsHide: false });
child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code) => { process.exitCode = code ?? 1; });
