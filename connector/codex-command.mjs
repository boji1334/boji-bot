// Managed shell process groups let Stop clean up long-running native commands.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn,execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
export const jobDirectory=home=>path.join(os.tmpdir(),'boji-native-jobs-'+crypto.createHash('sha256').update(path.resolve(home)).digest('hex').slice(0,24));
const key=id=>crypto.createHash('sha256').update(String(id)).digest('hex');
export async function cancelNativeJobs(home,sessionIds){
  const dir=jobDirectory(home);fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const liveJobs=()=>fs.readdirSync(dir).filter(f=>f.endsWith('.json')).flatMap(f=>{try{const j=JSON.parse(fs.readFileSync(path.join(dir,f),'utf8'));try{process.kill(j.owner||j.pid,0);}catch(e){if(e.code==='ESRCH'){fs.rmSync(path.join(dir,f),{force:true});return [];}}return [j];}catch{return [];}});
  // An omitted list is used only when closing the entire authenticated Bot scope.
  if(sessionIds===undefined)sessionIds=[...new Set(liveJobs().map(j=>j.session).filter(Boolean))];
  for(const id of sessionIds)fs.writeFileSync(path.join(dir,key(id)+'.stop'),String(Date.now()),{mode:0o600});
  const end=Date.now()+5000;
  while(Date.now()<end){const jobs=liveJobs().filter(j=>sessionIds.includes(j.session));if(!jobs.length)return;await new Promise(r=>setTimeout(r,100));}
  throw Error('Native command cleanup timed out; this execution needs a restart.');
}
async function main(payload){
  const p=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
  if(typeof p.command!=='string'||typeof p.session!=='string'||typeof p.dir!=='string')throw Error('Invalid managed command');
  fs.mkdirSync(p.dir,{recursive:true,mode:0o700});
  const stopFile=path.join(p.dir,key(p.session)+'.stop');
  if(fs.existsSync(stopFile)&&Number(fs.readFileSync(stopFile,'utf8'))>=p.issued)throw Error('Command cancelled before it started.');
  const file=path.join(p.dir,key(p.session)+'-'+crypto.randomUUID()+'.json');
  const shell=process.platform==='win32'?(p.shell||'powershell.exe'):(p.shell||'/bin/bash');
  const args=process.platform==='win32'?['-NoProfile','-NonInteractive','-Command',p.command]:['-lc',p.command];
  const child=spawn(shell,args,{cwd:process.cwd(),env:process.env,stdio:'inherit',windowsHide:true,detached:process.platform!=='win32'});
  fs.writeFileSync(file,JSON.stringify({session:p.session,pid:child.pid,owner:process.pid,issued:p.issued}),{mode:0o600});
  let stopped=false;
  const stop=()=>{if(stopped||!child.pid)return;stopped=true;if(process.platform==='win32')execFile('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>{});else{try{process.kill(-child.pid,'SIGTERM')}catch{}setTimeout(()=>{try{process.kill(-child.pid,'SIGKILL')}catch{}},500).unref();}};
  const parent=process.ppid;
  const watch=setInterval(()=>{if(process.ppid!==parent){stop();return;}try{process.kill(parent,0);}catch{stop();return;}try{if(Number(fs.readFileSync(stopFile,'utf8'))>=p.issued)stop()}catch{}},100);
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,stop);
  try{const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',c=>resolve(c??130))});process.exitCode=Number(code);}finally{clearInterval(watch);fs.rmSync(file,{force:true});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main(process.argv[2]).catch(e=>{console.error(e.message);process.exitCode=1});
