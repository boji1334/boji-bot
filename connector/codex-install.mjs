// Pinned native runtime, isolated from the user's global CLI/config/auth.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {findNpmCli,setupRuntime} from './install-runtime.mjs';
export const CODEX_VERSION='0.169.1';
const run=promisify(execFile), installs=new Map();
const target=()=>({linux:{x64:'x86_64-unknown-linux-musl',arm64:'aarch64-unknown-linux-musl'},darwin:{x64:'x86_64-apple-darwin',arm64:'aarch64-apple-darwin'},win32:{x64:'x86_64-pc-windows-msvc',arm64:'aarch64-pc-windows-msvc'}}[process.platform]?.[process.arch]);
export function codexFiles(prefix){const triplet=target();if(!triplet)throw Error('Native Codex does not support this operating system/architecture.');const exe=process.platform==='win32'?'.exe':'';const bases=[path.join(prefix,'node_modules','@openai','codex-native'),path.join(prefix,'node_modules','@openai','codex-'+process.platform+'-'+process.arch),path.join(prefix,'node_modules','@openai','codex')];for(const p of bases){const dir=path.join(p,'vendor',triplet,'bin');if(fs.existsSync(path.join(dir,'codex'+exe))&&fs.existsSync(path.join(dir,'codex-code-mode-host'+exe)))return path.join(dir,'codex'+exe);}return undefined;}
async function compatible(command,expected=CODEX_VERSION){try{const {stdout}=await run(command,['--version'],{windowsHide:true,timeout:15000,maxBuffer:10000});return stdout.trim()==='codex-cli '+expected;}catch{return false;}}
export async function ensureNativeCodex({env=process.env,stateDir=path.join(os.homedir(),'.boji-connector'),source=path.join(path.dirname(fileURLToPath(import.meta.url)),'codex'),execPath=process.execPath}={}){
 if(env.AMB_CODEX_BIN){
  // The restored Mac mini pins a separate, vetted local binary. Pairing and the default connector lockfile retain CODEX_VERSION.
  const relative=path.relative(path.join(os.homedir(),'.boji-bot/runtime/codex-versions'),env.AMB_CODEX_BIN);
  const match=/^(\d+\.\d+\.\d+)\/package\/vendor\/x86_64-apple-darwin\/bin\/codex$/.exec(relative);
  const expected=process.platform==='darwin'&&process.arch==='x64'&&match?match[1]:CODEX_VERSION;
  if(!await compatible(env.AMB_CODEX_BIN,expected))throw Error('Configured native Codex must be version '+expected+'. Check the local runtime pin.');
  return env.AMB_CODEX_BIN;
 }
 for(const dir of (env.PATH||env.Path||'').split(path.delimiter).filter(Boolean)){const file=path.join(dir,process.platform==='win32'?'codex.exe':'codex');if(fs.existsSync(file)&&await compatible(file))return file;}
 const prefix=path.join(stateDir,'native-codex-'+CODEX_VERSION);const existing=codexFiles(prefix);if(existing&&await compatible(existing))return existing;
 if(!installs.has(prefix))installs.set(prefix,(async()=>{fs.mkdirSync(prefix,{recursive:true,mode:0o700});const template=JSON.parse(fs.readFileSync(path.join(source,'package-lock.json'),'utf8'));const pkg=template.packages['node_modules/@openai/codex-'+process.platform+'-'+process.arch];if(!pkg)throw Error('Missing pinned native package for this platform');const dependency='npm:@openai/codex@'+pkg.version;const manifest={name:'boji-native-codex-runtime',private:true,version:'1.0.0',dependencies:{'@openai/codex-native':dependency}};const {optional,...required}=pkg;const lock={name:manifest.name,version:manifest.version,lockfileVersion:3,requires:true,packages:{'':manifest,'node_modules/@openai/codex-native':required}};fs.writeFileSync(path.join(prefix,'package.json'),JSON.stringify(manifest,null,2));fs.writeFileSync(path.join(prefix,'package-lock.json'),JSON.stringify(lock,null,2));await setupRuntime(prefix,stateDir,{npmCli:findNpmCli(execPath,env),execPath,env,timeout:300000});const command=codexFiles(prefix);if(!command||!await compatible(command))throw Error('Native Codex installation is incomplete; rerun the connector installer.');return command;})().finally(()=>installs.delete(prefix)));
 return installs.get(prefix);
}
