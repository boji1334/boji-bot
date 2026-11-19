/** Lightweight Windows supervisor. Pairing stays in the existing state directory. */
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {spawn} from 'node:child_process';import {pathToFileURL,fileURLToPath} from 'node:url';
const alive=pid=>{if(!Number.isSafeInteger(pid)||pid<1)return false;try{process.kill(pid,0);return true;}catch{return false;}};
export async function watchConnectorTick({state,initial=false,probe,processAlive=alive,launch}){
 const request=path.join(state,'watchdog-start'),requested=fs.existsSync(request);if(requested)fs.rmSync(request,{force:true});
 const file=path.join(state,'running.json');let running;try{running=JSON.parse(fs.readFileSync(file,'utf8'));}catch{}
 if(running){if(await probe(running))return 'running';if(processAlive(running.pid))return 'reconnecting';}
 else if(!initial&&!requested)return 'manually-stopped';
 if(!fs.existsSync(path.join(state,'connection.json')))return 'not-paired';
 await launch();return 'restarted';
}
export async function supervise({state,cli,interval=5000}){
 fs.mkdirSync(state,{recursive:true,mode:0o700});const lock=path.join(state,'watchdog.json');
 const nudge=()=>fs.writeFileSync(path.join(state,'watchdog-start'),String(Date.now()));
 if(fs.existsSync(lock)){
  let current;try{current=JSON.parse(fs.readFileSync(lock,'utf8'));}catch{}
  if(alive(current?.pid)||!current&&Date.now()-fs.statSync(lock).mtimeMs<10000){nudge();return;}
  fs.rmSync(lock,{force:true});
 }
 let fd;try{fd=fs.openSync(lock,'wx',0o600);}catch(e){if(e.code==='EEXIST'){nudge();return;}throw e;}
 fs.writeFileSync(fd,JSON.stringify({pid:process.pid,startedAt:Date.now()}));fs.closeSync(fd);
 let busy=false,first=true;
 const tick=async()=>{if(busy)return;busy=true;try{
  await watchConnectorTick({state,initial:first,probe:async r=>{if(!Number.isSafeInteger(r.port)||r.port<1||r.port>65535||typeof r.token!=='string')return false;try{const res=await fetch('http://127.0.0.1:'+r.port+'/status',{method:'POST',headers:{authorization:'Bearer '+r.token},signal:AbortSignal.timeout(2500)});return res.ok&&(await res.json()).running===true;}catch{return false;}},launch:async()=>{
   const log=path.join(state,'connector-background.log');if(fs.existsSync(log)&&fs.statSync(log).size>2*1024*1024)fs.renameSync(log,log+'.previous');
   const fd=fs.openSync(log,'a',0o600),child=spawn(process.execPath,[cli,'start','--state',state,'--lang','zh-CN'],{windowsHide:true,stdio:['ignore',fd,fd]});child.on('error',()=>{});child.unref();fs.closeSync(fd);
  }});
 }finally{first=false;busy=false;}};
 await tick();const timer=setInterval(()=>void tick().catch(()=>{}),interval);
 const stop=()=>{clearInterval(timer);try{const saved=JSON.parse(fs.readFileSync(lock,'utf8'));if(saved.pid===process.pid)fs.rmSync(lock,{force:true});}catch{}};process.once('exit',stop);for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{stop();process.exit(0);});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const args=process.argv.slice(2),value=k=>args[args.indexOf('--'+k)+1];const state=path.resolve(args.includes('--state')?value('state'):path.join(os.homedir(),'.boji-connector')),cli=path.resolve(args.includes('--cli')?value('cli'):path.join(path.dirname(fileURLToPath(import.meta.url)),'cli.mjs'));await supervise({state,cli});}
