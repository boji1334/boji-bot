import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import type http from 'node:http';
import {terminalAuthorized,terminalOrigin} from './remote-terminal.js';
import {goalChange} from '../agent/goals.js';
type Pending={id:string;botId:string;signature:string;threadId:string;objectiveHash?:string;tokenBudget?:number;createdAt:number;state:'queued'|'failed';error?:string};
type Options={directory:string;upstream:string;token:string;allowedOrigin:string;intervalMs?:number};
/** Durable user actions; this worker never sends prompts or creates experiments. */
export class GoalActions {
 readonly jobs=new Map<string,Pending>();private locks=new Map<string,Promise<any>>();private timer?:NodeJS.Timeout;private file:string;
 constructor(private o:Options){
  fs.mkdirSync(o.directory,{recursive:true,mode:0o700});this.file=path.join(o.directory,'goal-actions.json');
  try{for(const job of JSON.parse(fs.readFileSync(this.file,'utf8')))this.jobs.set(job.botId,job);}catch(e:any){if(e.code!=='ENOENT')throw e;}
 }
 private save(){const next=this.file+'.next';fs.writeFileSync(next,JSON.stringify([...this.jobs.values()]),{mode:0o600});fs.renameSync(next,this.file);}
 private serial<T>(id:string,fn:()=>Promise<T>):Promise<T>{const work=(this.locks.get(id)||Promise.resolve()).catch(()=>{}).then(fn);this.locks.set(id,work);void work.finally(()=>{if(this.locks.get(id)===work)this.locks.delete(id);}).catch(()=>{});return work;}
 private async call(botId:string,path:string,body?:any):Promise<any>{
  const response=await fetch(`${this.o.upstream}/amb/api/bots/${encodeURIComponent(botId)}/${path}`,{method:body?'PUT':'GET',headers:{'x-amb-token':this.o.token,'content-type':'application/json','x-amb-lang':'zh-CN'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30_000)});
  const data=await response.json() as any;if(!response.ok)throw Object.assign(Error(data.error||'目标服务暂时不可用'),{status:response.status});return data;
 }
 async read(botId:string){const data=await this.call(botId,'goal');return {...data,...(this.jobs.has(botId)?{pending:this.jobs.get(botId)}:{})};}
 async change(botId:string,body:any){return this.serial(botId,async()=>{
  try{goalChange(body);}catch(e){throw Object.assign(e as Error,{status:400});}
  if(body.action!=='resume'){
   this.jobs.delete(botId);this.save();return this.call(botId,'goal',body);
  }
  const data=await this.call(botId,'goal');
  if(body.signature!==data.signature)throw Object.assign(Error('工作区已改变，请重新打开目标面板。'),{status:409});
  if(!data.goal)throw Object.assign(Error('当前没有可继续的目标。'),{status:409});
  if(data.goal.status==='active'){this.jobs.delete(botId);this.save();return data;}
  // Reuse the original native thread and preserve any existing background task.
  const native=await this.call(botId,'native');
  if(!native.running){
   try{const result=await this.call(botId,'goal',body);if(result.goal?.status!=='active')throw Error('目标尚未恢复，请刷新状态后重试。');this.jobs.delete(botId);this.save();return result;}
   catch(e:any){if(!/当前回合完成/.test(e.message))throw e;}
  }
  const previous=this.jobs.get(botId);
  const job=previous?.state==='queued'&&previous.signature===data.signature&&previous.tokenBudget===body.tokenBudget?previous:{id:crypto.randomUUID(),botId,signature:data.signature,threadId:data.goal.threadId,objectiveHash:crypto.createHash('sha256').update(data.goal.objective).digest('hex'),...(body.tokenBudget!==undefined?{tokenBudget:body.tokenBudget}:{}),createdAt:Date.now(),state:'queued' as const};
  this.jobs.set(botId,job);this.save();return {...data,pending:job};
 });}
 async tick(){await Promise.allSettled([...this.jobs.values()].filter(j=>j.state==='queued').map(job=>this.serial(job.botId,async()=>{
  if(this.jobs.get(job.botId)!==job)return;
  try{
   const data=await this.call(job.botId,'goal');
   if(data.signature!==job.signature||data.goal?.threadId!==job.threadId||!data.goal||(job.objectiveHash&&crypto.createHash('sha256').update(data.goal.objective).digest('hex')!==job.objectiveHash))throw Object.assign(Error('工作区或目标已改变，请重新确认后继续。'),{status:409});
   if(data.goal.status==='active'||data.goal.status==='complete'){this.jobs.delete(job.botId);this.save();return;}
   const native=await this.call(job.botId,'native');if(native.running)return;
   const result=await this.call(job.botId,'goal',{action:'resume',signature:job.signature,...(job.tokenBudget!==undefined?{tokenBudget:job.tokenBudget}:{})});
   if(result.goal?.status!=='active')throw Error('目标恢复未获确认。');this.jobs.delete(job.botId);this.save();
  }catch(e:any){
   if(/当前回合完成/.test(e.message)||e.name==='TimeoutError'||e.name==='TypeError')return;
   job.state='failed';job.error=e.message;this.save();
  }
 })));}
 start(){if(!this.timer)this.timer=setInterval(()=>void this.tick(),this.o.intervalMs||2000);void this.tick();}
 close(){clearInterval(this.timer);this.timer=undefined;}
}
export function attachGoalActions(server:http.Server,o:Options){
 const actions=new GoalActions(o),previous=server.listeners('request') as Array<(q:http.IncomingMessage,r:http.ServerResponse)=>void>;
 const handler=(req:http.IncomingMessage,res:http.ServerResponse)=>{
  const pathname=req.url?.split('?')[0]||'',status=pathname==='/amb/api/goal-actions';
  const match=/^\/amb\/api\/goal-actions\/([a-zA-Z0-9_-]{1,80})$/.exec(pathname);
  if(!match&&!status){for(const f of previous)f.call(server,req,res);return;}
  const send=(status:number,data:any)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}).end(JSON.stringify(data));};
  if(terminalOrigin(req,o.allowedOrigin)){res.setHeader('access-control-allow-origin',o.allowedOrigin);res.setHeader('access-control-allow-credentials','true');res.setHeader('vary','Origin');}
  if(req.method==='OPTIONS'){
   if(!terminalOrigin(req,o.allowedOrigin))return send(403,{error:'Origin rejected'});
   res.setHeader('access-control-allow-methods','GET, PUT, OPTIONS');res.setHeader('access-control-allow-headers','content-type');res.writeHead(204).end();return;
  }
  if(!terminalAuthorized(req,o.token))return send(401,{error:'Login required'});
  if(req.method==='PUT'&&!terminalOrigin(req,o.allowedOrigin))return send(403,{error:'Origin rejected'});
  if(status)return send(req.method==='GET'?200:405,{goalActions:true});
  void(async()=>{
   if(req.method==='GET')return send(200,await actions.read(match![1]));
   if(req.method!=='PUT')return send(405,{error:'Method not allowed'});
   let text='';for await(const chunk of req){text+=chunk;if(Buffer.byteLength(text)>65536)return send(413,{error:'Request too large'});}
   const body=JSON.parse(text);if(!['set','resume','pause','clear','complete'].includes(body.action))return send(400,{error:'Invalid goal action'});
   const result=await actions.change(match![1],body);send(result.pending?202:200,result);
  })().catch(e=>send(e.status||500,{error:e.message}));
 };
 server.removeAllListeners('request');server.on('request',handler);actions.start();
 return {actions,close(){actions.close();server.removeListener('request',handler);for(const f of previous)server.on('request',f);}};
}
