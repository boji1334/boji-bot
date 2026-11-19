// Entry-side projections: old clients keep their full protocol; compact clients
// receive all conversation text/anchors but load verbose tool details on demand.
// Every read forwards the caller's credentials to the core; no service token.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {Transform,pipeline} from 'node:stream';
import {StringDecoder} from 'node:string_decoder';
import {gzip} from 'node:zlib';
import {promisify} from 'node:util';
const zip=promisify(gzip),MAX_BODY=16*1024*1024;
const clip=(value,n)=>typeof value==='string'?value.slice(0,n):value;
const commandStep=step=>step?.kind==='tool'&&/^(bash|shell|exec_command|commandExecution|terminal|exec)$/i.test(step.title||'');
export function compactStep(step,{preview=false}={}){
 if(!step||typeof step!=='object')return step;
 const {input,output,outputTail,...rest}=step;
 const tail=preview&&commandStep(step)?String(outputTail??output??'').slice(-2000):'';
 const deferred=input!==undefined||output!==undefined||String(step.summary||'').length>300;
 return {...rest,summary:clip(step.summary,300),...(deferred?{deferred:true}:{}),...(tail?{outputPreview:tail}:{}),...(step.status==='error'&&output?{output:clip(output,320)}:{})};
}
export function compactLive(turn){
 if(!turn||typeof turn!=='object')return turn;
 const steps=turn.steps||[],commands=steps.filter(commandStep),visible=new Set([...commands.filter(s=>s.status==='running').slice(-3),...commands.slice(-1)].map(s=>s.id));
 return {...turn,steps:steps.map(step=>compactStep(step,{preview:visible.has(step.id)}))};
}
export function compactChat(data,tail=40){
 const messages=Array.isArray(data.messages)?data.messages:[];
 return {...data,messages:messages.slice(-tail),hasEarlier:!!data.hasEarlier||messages.length>tail,live:(data.live||[]).map(compactLive)};
}
function projectFrame(frame){
 const lines=frame.split(/\r?\n/),type=lines.find(x=>x.startsWith('event:'))?.slice(6).trim();
 if(type!=='snapshot'&&type!=='activity')return frame;
 const raw=lines.filter(x=>x.startsWith('data:')).map(x=>x.slice(5).replace(/^ /,'')).join('\n');
 try{
  const value=JSON.parse(raw),data=type==='snapshot'?compactLive(value):compactStep(value,{preview:true});
  return [...lines.filter(x=>!x.startsWith('data:')),`data: ${JSON.stringify(data)}`].join('\n');
 }catch{return frame;}
}
export function compactEvents(){
 const decoder=new StringDecoder('utf8');let pending='';
 return new Transform({
  transform(chunk,encoding,done){
   pending+=decoder.write(chunk);let match;
   while((match=/\r?\n\r?\n/.exec(pending))){this.push(projectFrame(pending.slice(0,match.index))+'\n\n');pending=pending.slice(match.index+match[0].length);}
   if(Buffer.byteLength(pending)>MAX_BODY)return done(Error('Live frame exceeds transport limit'));
   done();
  },
  flush(done){pending+=decoder.end();if(pending)this.push(projectFrame(pending)+'\n\n');done();}
 });
}
function encodingAccepted(value,encoding){
 const values=new Map(String(value||'').toLowerCase().split(',').map(item=>{const [name,...p]=item.trim().split(';'),q=p.find(x=>x.trim().startsWith('q='));return [name,q===undefined?1:Number(q.trim().slice(2))];}));
 return (values.get(encoding)??values.get('*')??0)>0;
}
function readBody(stream){return new Promise((resolve,reject)=>{const chunks=[];let length=0;stream.on('data',chunk=>{length+=chunk.length;if(length>MAX_BODY){stream.destroy(Error('JSON exceeds transport limit'));return;}chunks.push(chunk);});stream.once('end',()=>resolve(Buffer.concat(chunks)));stream.once('error',reject);stream.once('aborted',()=>reject(Error('Upstream aborted')));});}
export class FastChatTransport{
 constructor({port=3600,headers=req=>req.headers,staticRoot,replyJournal}={}){this.replyJournal=replyJournal;this.port=port;this.headers=headers;this.staticRoot=staticRoot;this.assets=new Map();}
 read(req,path){return new Promise((resolve,reject)=>{
  const headers={...this.headers(req),'accept-encoding':'identity'};delete headers['content-length'];delete headers['content-type'];
  const up=http.request({hostname:'127.0.0.1',port:this.port,path,method:'GET',headers},async response=>{
   try{const body=await readBody(response),status=response.statusCode||502;let data;try{data=JSON.parse(body.toString('utf8'));}catch(error){if(status===200)throw error;data={error:body.toString('utf8').slice(0,512)||'Core read rejected'};}resolve({status,data});}catch(error){reject(error);}
  });
  up.setTimeout(6000,()=>up.destroy(Error('Core read timed out')));up.once('error',reject);
  const cancel=()=>{if(!req.complete||req.destroyed)up.destroy();};req.once('aborted',cancel);
  up.once('close',()=>req.removeListener('aborted',cancel));up.end();
 });}
 async json(req,res,status,data,extra={}){
  let body=Buffer.from(JSON.stringify(data));const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',...extra};
  if(body.length>512&&encodingAccepted(req.headers['accept-encoding'],'gzip')){body=await zip(body);headers['content-encoding']='gzip';headers.vary='Accept-Encoding';}
  if(res.destroyed)return;
  headers['content-length']=body.length;res.writeHead(status,headers).end(body);
 }
 async handle(req,res){
  const url=new URL(req.url,'http://entry'),bootstrap=url.pathname==='/amb/api/bootstrap',detail=/^\/amb\/api\/bots\/([^/]+)\/chat\/activity$/.exec(url.pathname);
  const replies=/^\/amb\/api\/bots\/([a-zA-Z0-9_-]{1,100})\/chat\/replies$/.exec(url.pathname);
  if(!bootstrap&&!detail&&!replies)return false;
  if(req.method!=='GET'){await this.json(req,res,405,{error:'Read-only endpoint'},{allow:'GET'});return true;}
  try{
   if(replies){
    const turn=url.searchParams.get('turn');
    if(!turn||turn.length>160){await this.json(req,res,400,{error:'An active web turn is required'});return true;}
    const result=await this.read(req,`/amb/api/bots/${replies[1]}/chat`);
    if(result.status!==200){await this.json(req,res,result.status,result.data);return true;}
    const live=(result.data.live||[]).find(x=>x.id===turn&&!x.steered);
    if(!live){await this.json(req,res,404,{error:'The requested web turn has finished'});return true;}
    const [native,workspace]=await Promise.all([this.read(req,`/amb/api/bots/${replies[1]}/native`),this.read(req,`/amb/api/bots/${replies[1]}/workspaces`)]);
    for(const response of [native,workspace])if(response.status!==200){await this.json(req,res,response.status,response.data);return true;}
    const completed=this.replyJournal?await this.replyJournal.read({botId:replies[1],native:native.data,workspace:workspace.data.active,since:live.startedAt}):[];
    await this.json(req,res,200,{turn,replies:completed});
   }else if(bootstrap){
    const bot=url.searchParams.get('bot')||'',valid=bot&&/^[a-zA-Z0-9_-]{1,100}$/.test(bot);
    const paths=['/modelflare','/status','/settings','/bots',...(valid?[`/bots/${encodeURIComponent(bot)}/chat?tail=40&compact=1`,`/bots/${encodeURIComponent(bot)}/workspaces`]:[])];
    const results=await Promise.allSettled(paths.map(p=>this.read(req,'/amb/api'+p))),auth=results[0];
    if(auth.status==='rejected')throw auth.reason;
    if(auth.value.status!==200){await this.json(req,res,auth.value.status,auth.value.data);return true;}
    const data={};for(let i=0;i<paths.length;i++){const result=results[i];if(result.status==='fulfilled'&&result.value.status===200)data[paths[i]]=paths[i].includes('/chat?')?compactChat(result.value.data):result.value.data;}
    await this.json(req,res,200,{version:1,data});
   }else{
    const turn=url.searchParams.get('turn'),ids=(url.searchParams.get('ids')||'').split(',').filter(Boolean);
    if(!turn||turn.length>160||!ids.length||ids.length>64||ids.some(x=>x.length>200)){await this.json(req,res,400,{error:'A turn and 1–64 activity IDs are required'});return true;}
    const result=await this.read(req,`/amb/api/bots/${detail[1]}/chat`);
    if(result.status!==200){await this.json(req,res,result.status,result.data);return true;}
    const live=(result.data.live||[]).find(x=>x.id===turn);
    if(!live){await this.json(req,res,404,{error:'This turn has finished. Reopen its saved execution record.'});return true;}
    const wanted=new Set(ids);await this.json(req,res,200,{steps:(live.steps||[]).filter(x=>wanted.has(x.id))});
   }
  }catch{await this.json(req,res,502,{error:'Conversation sync interrupted. Please retry.'});}
  return true;
 }
 proxy(req,upstream,res,responseHeaders){
  const url=new URL(req.url,'http://entry');
  // Authentication remains the core's decision. Only its successful, immutable
  // hashed asset response may be replaced with the identical precompressed file.
  const asset=/^\/amb\/static\/built\/([a-zA-Z0-9_/-]+\.(?:js|css))$/.exec(url.pathname);
  if(this.staticRoot&&asset&&req.method==='GET'&&upstream.statusCode===200&&encodingAccepted(req.headers['accept-encoding'],'br')){
   try{
    let body=this.assets.get(asset[1]);
    if(!body){body=fs.readFileSync(path.join(this.staticRoot,'built',asset[1]+'.br'));this.assets.set(asset[1],body);if(this.assets.size>64)this.assets.delete(this.assets.keys().next().value);}
    const h={...responseHeaders,'content-encoding':'br','content-length':body.length,vary:'Accept-Encoding'};delete h.etag;delete h['transfer-encoding'];
    upstream.resume();res.writeHead(200,h).end(body);return true;
   }catch{/* Old builds and local development retain the original response. */}
  }
  if(url.searchParams.get('compact')!=='1'||!/^\/amb\/api\/bots\/[^/]+\/chat(?:\/(?:live|stream))?$/.test(url.pathname)||upstream.statusCode!==200)return false;
  const h={...responseHeaders,'cache-control':'no-store'};delete h['content-length'];delete h.etag;
  if(/^text\/event-stream\b/i.test(String(h['content-type']))){
   h['x-accel-buffering']='no';res.writeHead(200,h);res.flushHeaders();pipeline(upstream,compactEvents(),res,error=>{if(error)res.destroy();});
  }else if(/^application\/json\b/i.test(String(h['content-type']))&&!h['content-encoding']){
   readBody(upstream).then(body=>this.json(req,res,200,compactChat(JSON.parse(body.toString('utf8'))))).catch(()=>{if(!res.headersSent)this.json(req,res,502,{error:'Conversation sync interrupted. Please retry.'});else res.destroy();});
  }else return false;
  return true;
 }
}
