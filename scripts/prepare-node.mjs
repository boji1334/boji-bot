#!/usr/bin/env node
// Pin the agent's Node runtime independently of Electron. Verify official release checksums.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const NODE_VERSION = '24.22.2';
const SHA = {
  'win32-x64': 'ca1bff5d8ead13c9f2ea404a176db46bd430704d5b5113734049fa365e7799e2',
  'win32-arm64': 'f47968c213105077f64c6510f007632c0ca2574802a0b5067c327c49abe1c468',
  'darwin-arm64': 'aa9549349e47dffaa42dcf95d6e06ade8c4bdafc980979883b88767670df385a',
  'darwin-x64': 'd5e336d588c45be0c37dbd52cc29895593009ca4997a77a1fd02815131ed0e52',
  'linux-arm64': '95c264150aceb7f3437a29fd6984924f5f8d1511ea3cbd6c508b83f6c555dae2',
  'linux-x64': '361718c444e49af2ca5a110c83ba6a8901143f23ab285ebbef0341f391f482a9',
};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function download(file) {
  const response = await fetch('https://nodejs.org/dist/v'+NODE_VERSION+'/'+file, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error('Node download failed: HTTP '+response.status);
  return Buffer.from(await response.arrayBuffer());
}
export async function prepareNodeRuntime(os = process.platform, cpu = process.arch) {
  const expected = SHA[os+'-'+cpu];
  if (!expected) throw new Error('Unsupported agent Node target: '+os+'-'+cpu);
  const out = path.join(ROOT, 'build', 'node', os+'-'+cpu);
  const executable = os === 'win32' ? 'node.exe' : 'node';
  const target = path.join(out, executable);
  const stamp = path.join(out, 'runtime.json');
  try {
    const meta = JSON.parse(fs.readFileSync(stamp, 'utf8'));
    if (meta.version === NODE_VERSION && meta.distributionSha256 === expected && hash(fs.readFileSync(target)) === meta.executableSha256 && fs.existsSync(path.join(out,'LICENSE'))) return out;
  } catch { /* missing or damaged cache */ }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = fs.mkdtempSync(path.join(path.dirname(out), os+'-'+cpu+'-prepare-'));
  try {
    const platform = os === 'win32' ? 'win' : os;
    const prefix = 'node-v'+NODE_VERSION+'-'+platform+'-'+cpu;
    const extension = os === 'win32' ? '.zip' : '.tar.gz';
    const bytes = await download(prefix+extension);
    if (hash(bytes) !== expected) throw new Error('Node archive checksum mismatch');
    const archive = path.join(tmp,'node'+extension);
    fs.writeFileSync(archive, bytes);
    const bin = os === 'win32' ? 'node.exe' : 'bin/node';
    execFileSync('tar', ['-xf',archive,'-C',tmp,prefix+'/'+bin,prefix+'/LICENSE'], { windowsHide:true });
    const binary = fs.readFileSync(path.join(tmp,prefix,bin));
    const license = fs.readFileSync(path.join(tmp,prefix,'LICENSE'));
    fs.mkdirSync(out, { recursive:true });
    const pending = target+'.'+process.pid+'.tmp';
    fs.writeFileSync(pending,binary,{mode:0o755}); fs.renameSync(pending,target);
    fs.writeFileSync(path.join(out,'LICENSE'),license);
    fs.writeFileSync(stamp,JSON.stringify({version:NODE_VERSION,distributionSha256:expected,executableSha256:hash(binary)})+'\n');
    console.log('Agent Node '+NODE_VERSION+' prepared for '+os+'-'+cpu);
    return out;
  } finally {
    const resolved = path.resolve(tmp);
    if (path.dirname(resolved) !== path.resolve(ROOT,'build','node')) throw new Error('Unexpected Node staging path');
    fs.rmSync(resolved,{recursive:true,force:true});
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg=(key,fallback)=>{const i=process.argv.indexOf('--'+key);return i<0?fallback:process.argv[i+1];};
  await prepareNodeRuntime(arg('os',process.platform),arg('cpu',process.arch));
}
