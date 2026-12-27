import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
const exec = promisify(execFile);
const bin = 'package/vendor/x86_64-apple-darwin/bin/codex';
export function installedVersion(base) {
  const pointer = path.join(base, 'runtime/codex-path');
  if (!fs.existsSync(pointer)) return '';
  const relative = path.relative(path.join(base, 'runtime/codex-versions'), fs.readFileSync(pointer,'utf8').trim());
  const [version, ...rest] = relative.split(path.sep);
  return /^\d+\.\d+\.\d+$/.test(version) && rest.join('/') === bin ? version : '';
}

export async function prepareNative(base, version, progress = () => {}) {
  if (process.platform !== 'darwin' || process.arch !== 'x64' || !/^\d+\.\d+\.\d+$/.test(version)) throw Error('运行平台或版本不匹配');
  const root = path.join(base, 'runtime/codex-versions');
  const target = path.join(root, version);
  const binary = path.join(target, bin);
  const verify = async file => {
    const result = await exec(file, ['--version'], {timeout:15000});
    if (result.stdout.trim() !== 'codex-cli '+version) throw Error('Codex 二进制版本不匹配');
  };
  if (fs.existsSync(binary)) { await verify(binary); return binary; }
  const stage = fs.mkdtempSync(path.join(root, '.candidate-'));
  try {
    const pkg = version+'-darwin-x64';
    const registry = 'https://registry.npmjs.org/';
    const meta = await fetch(registry+'@openai%2fcodex/'+pkg, {redirect:'error',signal:AbortSignal.timeout(20000)});
    if (!meta.ok) throw Error('读取 npm 正式版元数据失败');
    const {name,version:release,dist} = await meta.json();
    if (name !== '@openai/codex' || release !== pkg || dist.tarball !== registry+'@openai/codex/-/codex-'+pkg+'.tgz' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(dist.integrity)) throw Error('Codex 正式版发布信息不匹配');
    const response = await fetch(dist.tarball,{redirect:'error',signal:AbortSignal.timeout(600000)});
    if (!response.ok) throw Error('Codex 下载失败');
    const digest = crypto.createHash('sha512');
    const total = Number(response.headers.get('content-length'));
    let received=0, last=-1;
    const counter = new Transform({transform(chunk,_,done){
      digest.update(chunk); received+=chunk.length;
      const pct = total ? Math.min(25, Math.floor(25*received/total)) : 0;
      if (pct>last) { last=pct; progress(pct); }
      done(null,chunk);
    }});
    const archive = path.join(stage,'package.tgz');
    await pipeline(response.body,counter,fs.createWriteStream(archive,{flags:'wx',mode:0o600}));
    if ('sha512-'+digest.digest('base64') !== dist.integrity) throw Error('下载校验失败');
    await exec('/usr/bin/tar',['-xzf',archive,'-C',stage],{timeout:120000});
    fs.unlinkSync(archive);
    await verify(path.join(stage,bin));
    fs.renameSync(stage,target);
    return binary;
  } finally { if (fs.existsSync(stage)) fs.rmSync(stage,{recursive:true,force:true}); }
}
