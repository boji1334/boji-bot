import {describe,it,expect,afterEach} from 'vitest';
import http from 'node:http';import crypto from 'node:crypto';import {once} from 'node:events';
import ssh2 from 'ssh2';import WebSocket from 'ws';
import {attachRemoteTerminal,terminalSize,PROFILE_PATH,TERMINAL_PATH} from '../src/web/remote-terminal.js';
const host=ssh2.utils.generateKeyPairSync('ed25519');
const fingerprint=crypto.createHash('sha256').update(Buffer.from(host.public.split(' ')[1],'base64')).digest('hex');
const stops:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const stop of stops.splice(0))await stop();});
const wait=async(check:()=>boolean)=>{for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,10));}throw Error('Fixture timeout');};
async function fixture(pin=fingerprint,configured=true,allowedOrigin?:string){
 const peers=new Set<any>(),input:string[]=[],windows:any[]=[],channels:any[]=[];let authentications=0;
 const ssh=new ssh2.Server({hostKeys:[host.private]},client=>{
  peers.add(client);client.on('error',()=>{});client.on('close',()=>peers.delete(client));
  client.on('authentication',ctx=>{authentications++;if(ctx.method==='password'&&ctx.username==='fixture'&&ctx.password==='fixture-password')ctx.accept();else ctx.reject();});
  client.on('ready',()=>client.on('session',accept=>{const s=accept();s.on('pty',(ok,_no,info)=>{windows.push(info);ok?.();});s.on('window-change',(ok,_no,info)=>{windows.push(info);ok?.();});s.on('shell',accept=>{const stream=accept();channels.push(stream);stream.write('\x1b[2J\x1b[HDevice 0 NVIDIA GeForce RTX 3090\r\nF2 Setup F6 Sort');stream.on('data',(b:Buffer)=>input.push(b.toString()));});}));
 });
 ssh.listen(0,'127.0.0.1');await once(ssh,'listening');const port=(ssh.address() as any).port;
 const fallback=(q:any,r:any)=>r.writeHead(200).end('existing route');const legacy=(q:any,s:any)=>s.end('HTTP/1.1 404 Not Found\r\n\r\n');
 const server=http.createServer(fallback);server.on('upgrade',legacy);
 const profile={host:'127.0.0.1',port,username:'fixture',password:'fixture-password',hostKeySha256:pin};
 const service=attachRemoteTerminal(server,{dataDir:'fixture',token:'fixture-token',profile:()=>configured?profile:null,allowedOrigin});
 server.listen(0,'127.0.0.1');await once(server,'listening');const origin=`http://127.0.0.1:${(server.address() as any).port}`;
 const clients=new Set<WebSocket>();
 const open=async(headers:any={cookie:'amb_token=fixture-token',origin})=>{const ws=new WebSocket(origin.replace('http','ws')+TERMINAL_PATH,{headers});clients.add(ws);ws.on('error',()=>{});await once(ws,'open');return ws;};
 const reject=async(headers:any)=>{const ws=new WebSocket(origin.replace('http','ws')+TERMINAL_PATH,{headers});clients.add(ws);ws.on('error',()=>{});const [,res]=await once(ws,'unexpected-response');res.socket.destroy();return res.statusCode;};
 stops.push(async()=>{for(const ws of clients)ws.terminate();service.close();for(const peer of peers)peer.end();await new Promise<void>(r=>server.close(()=>r()));await new Promise<void>(r=>ssh.close(()=>r()));});
 return {server,service,origin,open,reject,input,windows,channels,authentications:()=>authentications,fallback,legacy};
}
describe('authenticated interactive GPU terminal',()=>{
 it('protects the profile, exposes no credentials and preserves existing routes',async()=>{
  const f=await fixture();expect((await fetch(f.origin+PROFILE_PATH)).status).toBe(401);
  const r=await fetch(f.origin+PROFILE_PATH,{headers:{'x-amb-token':'fixture-token'}});expect(await r.json()).toEqual({id:'gzsia',name:'gzsia',command:'nvtop',configured:true});
  expect(await(await fetch(f.origin+'/existing')).text()).toBe('existing route');expect(f.authentications()).toBe(0);
 });
 it('rejects unauthenticated and cross-origin WebSockets before contacting SSH',async()=>{
  const f=await fixture();expect(await f.reject({origin:f.origin})).toBe(403);expect(await f.reject({origin:'https://other.example',cookie:'amb_token=fixture-token'})).toBe(403);expect(f.authentications()).toBe(0);
 });
 it('requires an explicit configured profile',async()=>{const f=await fixture(fingerprint,false);expect(await f.reject({origin:f.origin,cookie:'amb_token=fixture-token'})).toBe(503);});
 it('accepts only the configured app origin for a separate terminal service',async()=>{
  const app='http://127.0.0.1:13600',f=await fixture(fingerprint,true,app);
  const r=await fetch(f.origin+PROFILE_PATH,{headers:{origin:app,cookie:'amb_token=fixture-token'}});
  expect(r.headers.get('access-control-allow-origin')).toBe(app);expect(r.headers.get('access-control-allow-credentials')).toBe('true');
  const ws=await f.open({origin:app,cookie:'amb_token=fixture-token'});expect(ws.readyState).toBe(1);
  expect(await f.reject({origin:f.origin,cookie:'amb_token=fixture-token'})).toBe(403);
 });
 it('relays the real PTY, arbitrary keyboard input and resize without executing model actions',async()=>{
  const f=await fixture(),ws=await f.open(),messages:any[]=[],output:Buffer[]=[];
  ws.on('message',(data,binary)=>binary?output.push(Buffer.from(data as Buffer)):messages.push(JSON.parse(data.toString())));
  ws.send(JSON.stringify({type:'start',cols:150,rows:48}));await wait(()=>messages.some(m=>m.type==='ready')&&f.input.join('').includes('nvtop\r'));
  await wait(()=>Buffer.concat(output).toString().includes('RTX 3090'));
  ws.send(JSON.stringify({type:'input',data:'\x1bOQ\x1b[B中文输入\r'}));ws.send(JSON.stringify({type:'resize',cols:180,rows:55}));
  await wait(()=>f.input.join('').includes('中文输入')&&f.windows.some(w=>w.cols===180&&w.rows===55));
  expect(f.windows[0]).toMatchObject({cols:150,rows:48,term:'xterm-256color'});expect(f.input.join('')).toContain('\x1bOQ');
  const ended=once(ws,'close');f.channels[0].end();const [code]=await ended;expect(code).toBe(1000);expect(messages.some(m=>m.type==='exit')).toBe(true);
 });
 it('verifies the SSH host key and does not leak credential details on failure',async()=>{
  const f=await fixture('0'.repeat(64)),ws=await f.open(),messages:string[]=[];ws.on('message',(d,b)=>{if(!b)messages.push(d.toString());});
  const closed=once(ws,'close');ws.send(JSON.stringify({type:'start'}));await closed;expect(messages.join('')).toContain('SSH_CONNECTION');expect(messages.join('')).not.toContain('fixture-password');expect(f.authentications()).toBe(0);
 });
 it('limits concurrent shells and cleans them up on browser disconnect',async()=>{
  const f=await fixture();const all=await Promise.all(Array.from({length:4},()=>f.open()));expect(await f.reject({origin:f.origin,cookie:'amb_token=fixture-token'})).toBe(429);
  const closed=once(all[0],'close');all[0].close();await closed;const next=await f.open();expect(next.readyState).toBe(1);
 });
 it('rejects malformed frames and bounds browser-controlled terminal dimensions',async()=>{
  const f=await fixture(),ws=await f.open();const closed=once(ws,'close');ws.send('not-json');expect((await closed)[0]).toBe(1008);
  expect(terminalSize({cols:10000,rows:-20})).toEqual({cols:400,rows:8});
 });
 it('is idempotent and restores the original web and connector listeners on rollback',async()=>{
  const f=await fixture();expect(attachRemoteTerminal(f.server,{dataDir:'unused',token:'unused'})).toBe(f.service);f.service.close();
  expect(f.server.listeners('request')).toEqual([f.fallback]);expect(f.server.listeners('upgrade')).toEqual([f.legacy]);expect(await(await fetch(f.origin+'/existing')).text()).toBe('existing route');
 });
});
