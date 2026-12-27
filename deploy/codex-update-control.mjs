import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

export const activeUpdate=s=>['preparing','waiting','backing-up','switching','verifying','rolling-back'].includes(s);
export const newer=(a,b)=>/^\d+\.\d+\.\d+$/.test(a||'')&&/^\d+\.\d+\.\d+$/.test(b||'')&&a.split('.').map(Number).some((n,i,aa)=>n>Number(b.split('.')[i])&&aa.slice(0,i).every((v,j)=>v===Number(b.split('.')[j])));
export function saveJson(file,value){fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const next=file+'.'+process.pid+'.'+crypto.randomUUID()+'.next';fs.writeFileSync(next,JSON.stringify(value,null,2),{mode:0o600});fs.renameSync(next,file);}
export function readJson(file,fallback=null){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}}
export function runtimePin(base){const source=fs.readFileSync(path.join(base,'app/connector/codex-install.mjs'),'utf8');return source.match(/CODEX_VERSION\s*=\s*['"](\d+\.\d+\.\d+)['"]/)?.[1]||'';}
export async function appJson(base,route){const token=fs.readFileSync(path.join(base,'data/ui-token'),'utf8').trim();const response=await fetch('http://127.0.0.1:3600/amb/api'+route,{headers:{'x-amb-token':token},signal:AbortSignal.timeout(8000)});if(!response.ok)throw Error('Bot 服务暂未就绪');return response.json();}
export function hostsWithChildWork(hosts,processes){const busy=[];for(const[id,h]of Object.entries(hosts)){if(!h.pid)continue;const descendants=new Set([Number(h.pid)]);let changed=true;while(changed){changed=false;for(const p of processes)if(descendants.has(p.parent)&&!descendants.has(p.pid)){descendants.add(p.pid);changed=true;}}if(processes.some(p=>p.pid!==Number(h.pid)&&descendants.has(p.pid)&&!p.command.includes('codex-code-mode-host')&&!p.command.includes('connector/codex-mcp.mjs')))busy.push(id);}return busy;}
export async function runtimeSnapshot(base){
 const [agent,bots]=await Promise.all([appJson(base,'/agent?office=1'),appJson(base,'/bots')]);const native={};
 for(const bot of bots.bots){const n=await appJson(base,'/bots/'+encodeURIComponent(bot.id)+'/native');native[bot.id]={threadId:n.threadId,sessionId:n.sessionId,signature:n.signature,goalStatus:n.goal?.status,running:!!n.running,version:n.version};}
 const busy=new Set([...(agent.busy||[]),...Object.entries(agent.background||{}).filter(([,n])=>n>0).map(([id])=>id),...Object.entries(agent.hosts||{}).filter(([,h])=>h.activeTurns>0).map(([id])=>id),...Object.entries(native).filter(([,n])=>n.running||n.goalStatus==='active').map(([id])=>id)]);
 if(process.platform==='darwin'){const{stdout}=await promisify(execFile)('/bin/ps',['-axo','pid=,ppid=,args='],{timeout:5000,maxBuffer:8*1024*1024});const processes=stdout.split('\n').map(line=>line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean).map(m=>({pid:Number(m[1]),parent:Number(m[2]),command:m[3]}));for(const id of hostsWithChildWork(agent.hosts||{},processes))busy.add(id);}
 if(agent.attention>0)busy.add('pending-approval');
 return{busy:[...busy].map(id=>bots.bots.find(b=>b.id===id)?.name||id),native};
}
function authorized(req,token){let supplied=req.headers['x-amb-token'];if(!supplied){try{supplied=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('amb_token='))?.slice(10);supplied=supplied&&decodeURIComponent(supplied);}catch{return false;}}const a=Buffer.from(String(supplied||'')),b=Buffer.from(token);return a.length===b.length&&crypto.timingSafeEqual(a,b);}
async function jsonBody(req){let raw='';for await(const part of req){raw+=part;if(Buffer.byteLength(raw)>4096)throw Object.assign(Error('请求过大'),{status:413});}try{return JSON.parse(raw);}catch{throw Object.assign(Error('请求格式无效'),{status:400});}}
export class CodexUpdateControl{
 constructor({base,origin,plan,fetchLatest,snapshot,startWorker}={}){
  this.base=base;this.origin=origin;this.directory=path.join(base,'updates');this.jobFile=path.join(this.directory,'job.json');this.plan=plan||readJson(path.join(path.dirname(fileURLToPath(import.meta.url)),'codex-releases/0.169.1.json'));this.nonce=crypto.randomUUID();this.fetchLatest=fetchLatest||this.latestFromRegistry;this.snapshot=snapshot||(()=>runtimeSnapshot(base));this.startWorker=startWorker||((job)=>{const log=fs.openSync(path.join(this.directory,'worker.log'),'a',0o600);try{const child=spawn(process.execPath,[path.join(path.dirname(fileURLToPath(import.meta.url)),job.version.includes('+')?'mac-update-worker.mjs':'codex-updater-worker.mjs'),'--base',base,'--job',job.id],{detached:true,stdio:['ignore',log,log]});child.once('error',()=>{const current=readJson(this.jobFile);if(current?.id===job.id)saveJson(this.jobFile,{...current,state:'failed',error:'更新进程启动失败，当前版本保持不变',updatedAt:Date.now()});});child.unref();return child.pid;}finally{fs.closeSync(log);}});
  this.monitorWorker=!startWorker;fs.mkdirSync(this.directory,{recursive:true,mode:0o700});this.release=readJson(path.join(this.directory,'release.json'),{});this.checking=false;this.checkError='';
 }
 async latestFromRegistry(){const response=await fetch('https://registry.npmjs.org/@openai%2Fcodex/latest',{signal:AbortSignal.timeout(12000)});if(!response.ok)throw Error('官方版本检查暂时失败');const body=await response.json();if(!/^\d+\.\d+\.\d+$/.test(body.version||''))throw Error('官方版本格式不符合稳定版要求');return body.version;}
 async check(){if(this.checking)return;this.checking=true;try{const latest=await this.fetchLatest();if(!/^\d+\.\d+\.\d+$/.test(latest))throw Error('版本格式无效');this.release={latest,checkedAt:Date.now()};saveJson(path.join(this.directory,'release.json'),this.release);this.checkError='';}catch(e){this.checkError=e.message;}finally{this.checking=false;}}
 status(){const current=runtimePin(this.base),latest=this.release.latest||'',job=readJson(this.jobFile);if(job){job.cancelRequested=fs.existsSync(path.join(this.directory,job.id+'.cancel'));const worker=readJson(path.join(this.directory,job.id+'.worker.json'));if(this.monitorWorker&&activeUpdate(job.state)&&worker?.pid&&Date.now()-(worker.createdAt||0)>10000){try{process.kill(worker.pid,0);}catch(e){if(e.code==='ESRCH'){job.state='failed';job.error='更新进程已退出，请检查更新日志与当前版本后重试';job.updatedAt=Date.now();saveJson(this.jobFile,job);}}}}return{current,latest,available:newer(latest,current),canInstall:latest===this.plan.version&&newer(latest,current),target:this.plan.version,releaseUrl:'https://github.com/openai/codex/releases/'+(latest?'tag/rust-v'+latest:'latest'),notes:latest===this.plan.version?this.plan.notes:[],checkedAt:this.release.checkedAt||null,checking:this.checking,checkError:this.checkError,confirmation:this.nonce,job:job?Object.fromEntries(Object.entries(job).filter(([k])=>!['pid','snapshot','backup'].includes(k))):null,scope:'macmini',managed:true};}
 async handle(req,res){
  const pathname=(req.url||'').split('?',1)[0];if(pathname!=='/amb/api/runtime-update')return false;
  const send=(status,data)=>res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}).end(JSON.stringify(data));
  try{
   const token=fs.readFileSync(path.join(this.base,'data/ui-token'),'utf8').trim();if(!authorized(req,token)){send(401,{error:'请先登录 Bot'});return true;}
   if(req.method==='GET'){if(!this.checking&&Date.now()-(this.release.checkedAt||0)>6*3600000&&Date.now()-(this.lastAttempt||0)>60000){this.lastAttempt=Date.now();void this.check();}send(200,this.status());return true;}
   if(req.method!=='POST'){send(405,{error:'请求方法无效'});return true;}
   if(req.headers.origin!==this.origin){send(403,{error:'请从 Bot 页面执行更新'});return true;}
   const body=await jsonBody(req);
   if(body.action==='check'){if(!this.checking&&Date.now()-(this.manualCheckAt||0)>3000){this.manualCheckAt=Date.now();await this.check();}send(200,this.status());return true;}
   if(body.action==='cancel'){const job=readJson(this.jobFile);if(!job||!['preparing','waiting'].includes(job.state))throw Object.assign(Error('当前阶段已进入切换，请等待验证结果'),{status:409});fs.writeFileSync(path.join(this.directory,job.id+'.cancel'),'',{mode:0o600});send(202,this.status());return true;}
   if(body.action!=='install'||body.confirmation!==this.nonce||body.version!==this.plan.version)throw Object.assign(Error('请先查看版本并确认更新'),{status:400});
   if(activeUpdate(readJson(this.jobFile)?.state))throw Object.assign(Error('已有更新正在进行'),{status:409});
   if(this.launching)throw Object.assign(Error('更新正在准备'),{status:409});this.launching=true;
   try{await this.check();const status=this.status();if(!status.canInstall||body.version!==status.target)throw Object.assign(Error('此版本尚未通过当前 Bot 的兼容性验证'),{status:409});
    const job={id:crypto.randomUUID(),version:body.version,previous:status.current,state:'preparing',createdAt:Date.now(),updatedAt:Date.now(),percent:2,busy:[],cancelRequested:false};saveJson(this.jobFile,job);
    try{const pid=this.startWorker(job);saveJson(path.join(this.directory,job.id+'.worker.json'),{pid,createdAt:Date.now()});}catch(e){saveJson(this.jobFile,{...job,state:'failed',error:'更新准备失败，当前版本保持不变',updatedAt:Date.now()});throw e;}
    send(202,this.status());
   }finally{this.launching=false;}
  }catch(e){send(e.status||500,{error:e.message||'更新服务暂时不可用'});}return true;
 }
}
