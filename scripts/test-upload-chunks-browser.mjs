// Real browser/XHR against an isolated upload cache. No conversations or external services.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
const {WebUploads}=await import(pathToFileURL(path.resolve(process.env.BOJI_UPLOAD_IMPL || 'dist/src/web/uploads.js')));
const block=1024*1024;
const {chromium}=await import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE));
const {outputFiles:[{text:js}]}=await build({stdin:{contents:'export {uploadChatFile,uploadGroupFile} from "./ui/lib/api.js"',resolveDir:process.cwd()},bundle:true,format:'esm',write:false,logLevel:'silent'});
const parent=await fs.mkdtemp(path.join(os.tmpdir(),'boji-range-browser-')), uploads=new WebUploads(parent);
const events=[], lost=new Set(), acks=[]; let mode='loss', release=()=>{};
const server=http.createServer(async(req,res)=>{
  try {
    if(req.url==='/')return res.writeHead(200,{'content-type':'text/html'}).end('<html lang="zh-CN"><title>Upload fixture</title>');
    if(req.url==='/api.js')return res.writeHead(200,{'content-type':'application/javascript'}).end(js);
    if(!['/amb/api/bots/test/chat/uploads','/amb/api/groups/test/uploads'].includes(req.url))return res.writeHead(404).end();
    const range=req.headers['content-range'] || '', cancel=req.headers['x-upload-cancel']==='1'; events.push({range,cancel,path:req.url});
    const result=await uploads.receive(req,req.url,'ws');
    if(cancel)return res.writeHead(200).end(JSON.stringify(result));
    if((mode==='cancel' && result.offset===block) || mode==='ack' || (mode==='stall' && !acks.includes('stall')))await new Promise(resolve=>{release=resolve;acks.push(mode);});
    if(mode==='loss' && !lost.has(range) && (result.offset===2*block || result.complete)){lost.add(range);return res.writeHead(503).end();}
    return res.writeHead(201,{'content-type':'application/json'}).end(JSON.stringify(result));
  }catch(e){if(!res.destroyed)res.writeHead(e.status || 500,{'content-type':'application/json'}).end(JSON.stringify({error:e.message}));}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.BOJI_CHROME_BIN}); const page=await browser.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.evaluate(async()=>{const api=await import('/api.js'); window.start=(size,group)=>{ const b=Uint8Array.from({length:size},(_,i)=>i%251); window.ac=new AbortController(); window.pending=(group?api.uploadGroupFile:api.uploadChatFile)('test',new File([b],'附件.png',{type:'image/png'}),ac.signal,p=>window.last=p).then(result=>result,e=>({error:e.name}));};});
  const size=4*block+73; await page.evaluate(n=>start(n,false),size); const result=await page.evaluate(()=>pending);
  assert.equal(result.size,size); assert.equal(lost.size,2);assert.equal(events.length,Math.ceil(size/block)+2);
  assert.equal(events.filter(e=>e.range.startsWith('bytes 0-')).length,1);
  const taken=await uploads.take([result.id],'/amb/api/bots/test/chat/uploads','ws');assert.deepEqual(taken.parts[0].data,Buffer.from(Uint8Array.from({length:size},(_,i)=>i%251))); await taken.release();
  mode='ack'; const saved=events.length; await page.clock.install(); await page.evaluate(()=>start(192,true)); await page.waitForFunction(()=>last?.confirming && last.size===192);
  for(let i=0;!acks.includes('ack')&&i<100;i++)await wait(10); assert(acks.includes('ack'));await page.clock.fastForward(46_000); assert.equal(events.length,saved+1);release(); const ack=await page.evaluate(()=>pending); assert.equal(ack.size,192); const g=await uploads.take([ack.id],'/amb/api/groups/test/uploads','ws');await g.release();
  mode='stall';const beforeStall=events.length;
  await page.evaluate(n=>start(n,true),2*block);
  for(let i=0;!acks.includes('stall')&&i<150;i++)await wait(10);assert(acks.includes('stall'));
  await page.clock.fastForward(12_001);await page.clock.runFor(400);
  const resumed=await page.evaluate(()=>pending);release();assert.equal(resumed.size,2*block);
  assert.equal(events.length-beforeStall,3);assert.equal(events[beforeStall].range,events[beforeStall+1].range);
  const retried=await uploads.take([resumed.id],'/amb/api/groups/test/uploads','ws');await retried.release();
  mode='cancel';await page.evaluate(n=>start(n,true),size);for(let i=0;!acks.includes('cancel')&&i<150;i++)await wait(10);assert(acks.includes('cancel'));
  await page.evaluate(()=>ac.abort());assert.equal((await page.evaluate(()=>pending)).error,'AbortError');release();
  for(let i=0;(!(events.some(e=>e.cancel))||(await fs.readdir(uploads.root)).length)&&i<150;i++)await wait(10);assert(events.some(e=>e.cancel));assert.deepEqual(await fs.readdir(uploads.root),[]);
  console.log('PASS: real XHR; lost middle and final acknowledgements; same bytes and one receipt; delayed ACK past 45s; cancelled group upload removed; zero chat requests.');
}finally{release();await browser?.close();uploads.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));if(path.dirname(parent)===os.tmpdir())await fs.rm(parent,{recursive:true,force:true});}
