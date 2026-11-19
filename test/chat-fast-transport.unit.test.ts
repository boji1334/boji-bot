import {afterEach,describe,expect,it} from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {brotliCompressSync,gzipSync} from 'node:zlib';
import {Readable} from 'node:stream';
// @ts-expect-error Entry service is a native Node module.
import {compactStep,compactLive,compactChat,compactEvents,FastChatTransport} from '../deploy/chat-fast-transport.mjs';
const step={id:'call1',kind:'tool',title:'bash',summary:'inspect result',input:'large arguments'.repeat(1000),output:'large output'.repeat(2000),status:'ok',at:100,updatedAt:120,ms:20};
const turn={id:'original-turn',userText:'latest user request',text:'latest verified answer',interim:['phase one','phase two'],steps:[step],files:[{path:'result.md'}],prompts:[{requestId:'approval'}],interruptions:[{id:'input',activityIds:['call1'],userText:'additional requirement'}],startedAt:100,stopping:false};
async function projected(input:Buffer[]){const output=[];for await(const chunk of Readable.from(input).pipe(compactEvents()))output.push(chunk);return Buffer.concat(output).toString('utf8');}
const servers:http.Server[]=[];
async function listen(handler:http.RequestListener){const server=http.createServer(handler);servers.push(server);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));return (server.address()as any).port;}
afterEach(async()=>{for(const server of servers.splice(0)){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}});
describe('compact conversation transport',()=>{
 it('keeps original text, approvals, file identities and interruption anchors',()=>{const original=JSON.stringify(turn),out=compactLive(turn);expect(out.text).toBe(turn.text);expect(out.interim).toEqual(turn.interim);expect(out.files).toEqual(turn.files);expect(out.prompts).toEqual(turn.prompts);expect(out.interruptions).toEqual(turn.interruptions);expect(out.steps[0].input).toBeUndefined();expect(out.steps[0].output).toBeUndefined();expect(out.steps[0].deferred).toBe(true);expect(JSON.stringify(out).length).toBeLessThan(original.length/10);expect(JSON.stringify(turn)).toBe(original);});
 it('limits only the initial history window and advertises earlier history',()=>{const data={conversationId:'original',messages:Array.from({length:200},(_,id)=>({id,content:'unabridged '+id})),live:[turn]};const result=compactChat(data);expect(result.messages).toHaveLength(40);expect(result.messages[0].id).toBe(160);expect(result.hasEarlier).toBe(true);expect(data.messages).toHaveLength(200);expect(compactChat({messages:[{id:1}],live:[]}).hasEarlier).toBe(false);});
 it('retains bounded failure evidence but full command output is deferred',()=>{const result=compactStep({...step,status:'error'});expect(result.output).toHaveLength(320);expect(result.summary).toBe(step.summary);expect(result.id).toBe(step.id);expect(result.updatedAt).toBe(step.updatedAt);});
 it('projects complete UTF-8 SSE frames across arbitrarily split network chunks',async()=>{const text='实时中文 🦊';const input=`event: snapshot\r\ndata: ${JSON.stringify({...turn,text})}\r\n\r\nevent: text\ndata: ${JSON.stringify({text})}\n\n: heartbeat\n\n`;const bytes=Buffer.from(input),chunks=Array.from(bytes,(_,i)=>bytes.subarray(i,i+1)),out=await projected(chunks);expect(out).toContain(text);expect(out).not.toContain(step.output);expect(out).toContain(': heartbeat\n\n');expect(out).toContain('event: text\ndata: '+JSON.stringify({text})+'\n\n');});
 it('preserves activity event identity and all non-tool protocol frames',async()=>{const other='event: input\ndata: {"id":"original-turn"}\n\nevent: done\ndata: {"ok":true}\n\n',out=await projected([Buffer.from(`event: activity\ndata: ${JSON.stringify(step)}\n\n`+other)]);expect(out).toContain('"deferred":true');expect(out).toContain(other);expect(out).not.toContain(step.input);});
 it('leaves malformed and unknown events intact',async()=>{const input='event: activity\ndata: not-json\n\nevent: unknown\ndata: {"original":1}\n\n';expect(await projected([Buffer.from(input)])).toBe(input);});
 it('forwards caller auth for bootstrap and on-demand details without any writes',async()=>{
  const reads:string[]=[];const core=await listen((req,res)=>{reads.push(req.method+' '+req.url);res.setHeader('content-type','application/json');if(req.headers.cookie!=='amb_token=fixture'){res.writeHead(401).end('Authentication required');return;}res.end(JSON.stringify(req.url?.includes('/chat')?{messages:Array.from({length:90},(_,id)=>({id,content:'message '+id})),live:[turn]}:{ok:true}));});
  const transport=new FastChatTransport({port:core}),entry=await listen(async(req,res)=>{if(!await transport.handle(req,res))res.writeHead(404).end();}),base='http://127.0.0.1:'+entry;
  expect((await fetch(base+'/amb/api/bootstrap?bot=default')).status).toBe(401);
  const response=await fetch(base+'/amb/api/bootstrap?bot=default',{headers:{cookie:'amb_token=fixture'}}),data=await response.json();expect(response.headers.get('cache-control')).toBe('no-store');expect(data.data['/bots/default/chat?tail=40&compact=1'].messages).toHaveLength(40);expect(data.data['/bots/default/chat?tail=40&compact=1'].live[0].steps[0].input).toBeUndefined();
  const detail=await fetch(base+'/amb/api/bots/default/chat/activity?turn=original-turn&ids=call1',{headers:{cookie:'amb_token=fixture'}});expect((await detail.json()).steps).toEqual([step]);
  expect((await fetch(base+'/amb/api/bots/default/chat/activity?turn=original-turn&ids=call1')).status).toBe(401);expect((await fetch(base+'/amb/api/bootstrap',{method:'POST'})).status).toBe(405);expect(reads.every(x=>x.startsWith('GET '))).toBe(true);
 });
 it('requires caller authentication and the original live turn before reading completed native replies',async()=>{
  let journalReads=0;const methods:string[]=[];
  const core=await listen((req,res)=>{methods.push(req.method||'');res.setHeader('content-type','application/json');if(req.headers.cookie!=='amb_token=fixture'){res.writeHead(401).end('{"error":"auth"}');return;}res.end(JSON.stringify(req.url?.endsWith('/native')?{engine:'codex',threadId:'native-original'}:req.url?.endsWith('/workspaces')?{active:{id:'original'}}:{live:[{...turn,startedAt:1000}]}));});
  const transport=new FastChatTransport({port:core,replyJournal:{read:async(data:any)=>{journalReads++;expect(data).toMatchObject({botId:'default',since:1000,native:{threadId:'native-original'},workspace:{id:'original'}});return [{id:'completed-turn',at:2000,text:'Actual final reply'}];}}}),entry=await listen(async(req,res)=>{if(!await transport.handle(req,res))res.writeHead(404).end();}),base='http://127.0.0.1:'+entry;
  const url=base+'/amb/api/bots/default/chat/replies?turn=original-turn';
  expect((await fetch(url)).status).toBe(401);expect(journalReads).toBe(0);
  expect((await fetch(url.replace('original-turn','different-turn'),{headers:{cookie:'amb_token=fixture'}})).status).toBe(404);expect(journalReads).toBe(0);
  const response=await fetch(url,{headers:{cookie:'amb_token=fixture'}});expect(response.headers.get('cache-control')).toBe('no-store');expect(await response.json()).toEqual({turn:'original-turn',replies:[{id:'completed-turn',at:2000,text:'Actual final reply'}]});expect(journalReads).toBe(1);
  expect((await fetch(url,{method:'POST'})).status).toBe(405);expect(methods.every(m=>m==='GET')).toBe(true);
 });
 it('rejects invalid detail selections and finished turn identity',async()=>{const core=await listen((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({live:[]}));}),transport=new FastChatTransport({port:core}),entry=await listen(async(req,res)=>{await transport.handle(req,res);}),base='http://127.0.0.1:'+entry;
  expect((await fetch(base+'/amb/api/bots/default/chat/activity?ids=a')).status).toBe(400);expect((await fetch(base+'/amb/api/bots/default/chat/activity?turn=ended&ids=a')).status).toBe(404);
 });
 it('projects opt-in history and streams through the real HTTP response path',async()=>{
  const core=await listen((req,res)=>{if(req.url?.includes('/live')){res.writeHead(200,{'content-type':'text/event-stream'}).end('event: snapshot\ndata: '+JSON.stringify(turn)+'\n\n');}else{res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({messages:Array.from({length:90},(_,id)=>({id})),live:[turn]}));}}),transport=new FastChatTransport({port:core});
  const entry=await listen((req,res)=>{http.get({hostname:'127.0.0.1',port:core,path:req.url},up=>{if(!transport.proxy(req,up,res,up.headers)){res.writeHead(up.statusCode||502,up.headers);up.pipe(res);}});}),base='http://127.0.0.1:'+entry;
  const full=await fetch(base+'/amb/api/bots/default/chat').then(r=>r.json());expect(full.messages).toHaveLength(90);expect(full.live[0].steps[0].input).toBe(step.input);
  const compact=await fetch(base+'/amb/api/bots/default/chat?tail=40&compact=1').then(r=>r.json());expect(compact.messages).toHaveLength(40);expect(compact.live[0].steps[0].deferred).toBe(true);
  const stream=await fetch(base+'/amb/api/bots/default/chat/live?turn=original-turn&compact=1').then(r=>r.text());expect(stream).toContain('"deferred":true');expect(stream).not.toContain(step.input);
 });
 it('serves precompressed immutable assets only after upstream authentication succeeds',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'amb-fast-assets-'));fs.mkdirSync(path.join(root,'built'));const text='console.log("original asset")';fs.writeFileSync(path.join(root,'built','app-HASH123.js.br'),brotliCompressSync(Buffer.from(text)));
  try{
   const core=await listen((req,res)=>{if(req.headers.cookie!=='amb_token=fixture'){res.writeHead(401,{'content-type':'application/json'}).end('{"error":"auth"}');return;}res.writeHead(200,{'content-type':'text/javascript','content-encoding':'gzip','cache-control':'private, max-age=31536000, immutable'}).end(gzipSync(text));}),transport=new FastChatTransport({port:core,staticRoot:root});
   const entry=await listen((req,res)=>{http.get({hostname:'127.0.0.1',port:core,path:req.url,headers:{cookie:req.headers.cookie||''}},up=>{if(!transport.proxy(req,up,res,up.headers)){res.writeHead(up.statusCode||502,up.headers);up.pipe(res);}});}),url='http://127.0.0.1:'+entry+'/amb/static/built/app-HASH123.js';
   expect((await fetch(url,{headers:{'accept-encoding':'br'}})).status).toBe(401);
   const response=await fetch(url,{headers:{cookie:'amb_token=fixture','accept-encoding':'br'}});expect(response.headers.get('content-encoding')).toBe('br');expect(response.headers.get('cache-control')).toContain('private');expect(await response.text()).toBe(text);
   const gzip=await fetch(url,{headers:{cookie:'amb_token=fixture','accept-encoding':'gzip'}});expect(gzip.headers.get('content-encoding')).toBe('gzip');expect(await gzip.text()).toBe(text);
  }finally{expect(path.resolve(root)).toBe(root);expect(root.startsWith(path.join(os.tmpdir(),'amb-fast-assets-'))).toBe(true);fs.rmSync(root,{recursive:true,force:true});}
 });

});
