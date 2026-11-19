import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type http from 'node:http';
import ssh2, {type ClientChannel} from 'ssh2';
import {readTerminalProfile,terminalAuthorized,terminalOrigin,type TerminalProfile} from './remote-terminal.js';
import {GPU_SAMPLER_COMMAND} from './gpu-sampler.js';

export const GPU_PATH='/amb/api/gpu/status';
export interface GpuProcess {pid:number;user:string|null;command:string;cpuPercent:number|null;ramMiB:number|null;elapsedSeconds:number|null;startTicks:number|null;type:string;memoryMiB:number|null}
export interface GpuCard {index:number;uuid:string;name:string;utilization:number|null;memoryUsedMiB:number|null;memoryTotalMiB:number|null;temperature:number|null;fan:number|null;powerWatts:number|null;powerLimitWatts:number|null;processes:GpuProcess[]}
export interface GpuSnapshot {sampledAt:number;hostname:string;driverVersion:string;gpus:GpuCard[]}
type Point={at:number;values:{uuid:string;utilization:number|null;memoryUsedMiB:number|null}[]};
type Options={dataDir:string;token:string;allowedOrigin:string;cacheDir?:string;profile?:()=>TerminalProfile|null;retryMs?:number;staleMs?:number;command?:string};
const numeric=(n:unknown):n is number|null=>n===null||typeof n==='number'&&Number.isFinite(n)&&n>=0;
export function validGpuSnapshot(v:any):v is GpuSnapshot {
 return !!v&&Number.isFinite(v.sampledAt)&&v.sampledAt>0&&typeof v.hostname==='string'&&typeof v.driverVersion==='string'&&Array.isArray(v.gpus)&&v.gpus.length<=32&&v.gpus.every((g:any)=>Number.isInteger(g.index)&&g.index>=0&&typeof g.uuid==='string'&&typeof g.name==='string'&&['utilization','memoryUsedMiB','memoryTotalMiB','temperature','fan','powerWatts','powerLimitWatts'].every(k=>numeric(g[k]))&&Array.isArray(g.processes)&&g.processes.length<=1024&&g.processes.every((p:any)=>Number.isInteger(p.pid)&&p.pid>0&&(p.user===null||typeof p.user==='string')&&typeof p.command==='string'&&p.command.length<=16384&&typeof p.type==='string'&&['cpuPercent','ramMiB','elapsedSeconds','startTicks','memoryMiB'].every(k=>numeric(p[k]))));
}
/** One persistent SSH sampler shared by every browser. HTTP reads never start work. */
export class GpuMonitor {
 private ssh?:ssh2.Client;private channel?:ClientChannel;private retry?:ReturnType<typeof setTimeout>;private watchdog?:ReturnType<typeof setInterval>;private closed=false;private failures=0;private state='connecting';private error='';private receivedAt=0;private lastLine=0;private snapshot:GpuSnapshot|null=null;private history:Point[]=[];private identity='';private lastSaved=0;private retryAt=0;
 constructor(private options:Options){this.connect();}
 private cacheFile(){return this.options.cacheDir?path.join(this.options.cacheDir,'gpu-latest.json'):null;}
 private loadCache(){const file=this.cacheFile();if(!file)return;try{const raw=fs.readFileSync(file,'utf8');if(raw.length>1024*1024)return;const c=JSON.parse(raw);if(c.identity===this.identity&&validGpuSnapshot(c.snapshot)&&Number.isFinite(c.receivedAt)&&c.receivedAt>0){this.snapshot=c.snapshot;this.receivedAt=c.receivedAt;this.history=[];}}catch{/* Cold start is valid. */}}
 private saveCache(){const file=this.cacheFile(),now=Date.now();if(!file||now-this.lastSaved<30000)return;try{fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file+'.next',JSON.stringify({identity:this.identity,snapshot:this.snapshot,receivedAt:this.receivedAt}),{mode:0o600});fs.renameSync(file+'.next',file);this.lastSaved=now;}catch{/* In-memory readings remain available. */}}
 private connect(){
  if(this.closed)return;let p:TerminalProfile|null;
  try{p=this.options.profile?this.options.profile():readTerminalProfile(this.options.dataDir);}catch{p=null;}
  if(!p){this.state='unconfigured';this.error='GPU_CONFIG';return;}
  const identity=crypto.createHash('sha256').update(JSON.stringify([p.host,p.port,p.username,p.hostKeySha256])).digest('hex');
  if(identity!==this.identity){this.identity=identity;this.snapshot=null;this.receivedAt=0;this.history=[];this.loadCache();}
  this.state=this.failures?'retrying':'connecting';this.retryAt=0;const ssh=this.ssh=new ssh2.Client();let failed=false;this.lastLine=Date.now();
  const fail=()=>{if(failed||this.closed||this.ssh!==ssh)return;failed=true;this.error='GPU_CONNECTION';this.state='retrying';this.channel?.destroy();this.channel=undefined;ssh.destroy();clearInterval(this.watchdog);const delay=this.options.retryMs??Math.min(30000,1000*2**Math.min(this.failures++,5));this.retryAt=Date.now()+delay;this.retry=setTimeout(()=>this.connect(),delay);};
  ssh.on('error',fail);ssh.on('close',fail);
  ssh.on('ready',()=>{if(this.closed){ssh.destroy();return;}ssh.exec(this.options.command||GPU_SAMPLER_COMMAND,(err,ch)=>{
   if(err){fail();return;}this.channel=ch;let pending='';
   ch.on('data',(b:Buffer)=>{pending+=b.toString('utf8');if(Buffer.byteLength(pending)>1024*1024){fail();return;}let i;
    while((i=pending.indexOf('\n'))>=0){const line=pending.slice(0,i);pending=pending.slice(i+1);this.lastLine=Date.now();let v:any;try{v=JSON.parse(line);}catch{continue;}
     if(v.error){this.error='GPU_QUERY';this.state='stale';continue;}if(!validGpuSnapshot(v)){this.error='GPU_DATA';this.state='stale';continue;}
     this.snapshot=v;this.receivedAt=Date.now();this.error='';this.state='live';this.failures=0;this.history.push({at:this.receivedAt,values:v.gpus.map(({uuid,utilization,memoryUsedMiB}:GpuCard)=>({uuid,utilization,memoryUsedMiB}))});if(this.history.length>120)this.history.splice(0,this.history.length-120);this.saveCache();
    }
   });ch.stderr.on('data',()=>{});ch.on('close',fail);ch.on('error',fail);
   this.watchdog=setInterval(()=>{if(Date.now()-this.lastLine>25000)fail();},5000);
  });});
  try{ssh.connect({host:p.host,port:p.port,username:p.username,password:p.password,privateKey:p.privateKey,hostHash:'sha256',hostVerifier:(h:string)=>h===p!.hostKeySha256,readyTimeout:15000,keepaliveInterval:10000,keepaliveCountMax:2});}catch{fail();}
 }
 view(){const now=Date.now(),stale=!!this.snapshot&&(this.state!=='live'||now-this.receivedAt>(this.options.staleMs??12000));return {id:'gzsia',state:stale?'stale':this.state,connection:this.state,now,receivedAt:this.receivedAt,stale,retryAt:this.retryAt,error:this.error,snapshot:this.snapshot,history:this.history};}
 close(){this.closed=true;clearTimeout(this.retry);clearInterval(this.watchdog);this.channel?.destroy();this.ssh?.destroy();}
}
export function gpuHandler(monitor:Pick<GpuMonitor,'view'>,options:Pick<Options,'token'|'allowedOrigin'>){
 return (req:http.IncomingMessage,res:http.ServerResponse)=>{
  if(req.url?.split('?')[0]!==GPU_PATH){res.writeHead(404).end();return;}
  res.setHeader('cache-control','no-store');res.setHeader('content-type','application/json; charset=utf-8');
  if(req.headers.origin&&!terminalOrigin(req,options.allowedOrigin)){res.writeHead(403).end(JSON.stringify({error:'Origin rejected'}));return;}
  if(terminalOrigin(req,options.allowedOrigin)){res.setHeader('access-control-allow-origin',options.allowedOrigin);res.setHeader('access-control-allow-credentials','true');res.setHeader('vary','Origin');}
  if(req.method==='OPTIONS'){res.setHeader('access-control-allow-methods','GET');res.writeHead(204).end();return;}
  if(!terminalAuthorized(req,options.token)){res.writeHead(401).end(JSON.stringify({error:'Login required'}));return;}
  if(req.method!=='GET'){res.setHeader('allow','GET');res.writeHead(405).end();return;}
  res.end(JSON.stringify(monitor.view()));
 };
}
