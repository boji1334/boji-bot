import http from 'node:http';
import type {AddressInfo} from 'node:net';
import {expect, it} from 'vitest';
// @ts-expect-error Standalone Node entry proxy.
import {attachmentIngress} from '../deploy/attachment-ingress.mjs';

it('binds alternate ingress to the issued file and forwards only the authenticated upload', async () => {
  const primary='https://primary.test', alternate='https://upload.test', route='/amb/api/bots/alpha/chat/uploads';
  const file={'x-upload-name':'a.png','x-upload-session':'a'.repeat(32)};
  let calls=0;
  const upstream=http.createServer(async (req,res)=>{
    calls++;
    expect(req.url).toBe(route);expect(req.headers['x-amb-token']).toBe('fixture');
    expect(req.headers.cookie).toBeUndefined();expect(req.headers['x-boji-upload-ticket']).toBeUndefined();
    let content='';for await (const piece of req) content+=piece;
    expect(content).toBe('abc');res.writeHead(201).end('{"offset":3}');
  });
  const listen=async (s:http.Server)=>{await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));return (s.address() as AddressInfo).port;};
  const port=await listen(upstream);
  const handle=attachmentIngress({primary,alternate,port,appToken:()=> 'fixture',held:()=>false});
  const entry=http.createServer((q,r)=>{if(!handle(q,r))r.writeHead(404).end();});
  const local='http://127.0.0.1:'+await listen(entry);
  const post=(target:string,headers:Record<string,string>,body='')=>new Promise<Response>((resolve,reject)=>{
    const request=http.request(local+target,{method:'POST',headers},async response=>{
      const chunks=[];for await(const part of response)chunks.push(part);
      resolve(new Response(Buffer.concat(chunks),{status:response.statusCode,headers:response.headers as Record<string,string>}));
    });
    request.on('error',reject);request.end(body);
  });
  try {
    const issue=(cookie:string)=>post(route+'/ticket',{...file,host:'primary.test',origin:primary,cookie,'x-upload-size':'3'});
    expect((await issue('')).status).toBe(401);
    const {ticket,origin}=await (await issue('amb_token=fixture')).json();expect(origin).toBe(alternate);
    const headers={...file,origin:primary,host:'upload.test','content-type':'application/octet-stream','content-range':'bytes 0-2/3','x-boji-upload-ticket':ticket};
    const send=(target:string,extra:Record<string,string>)=>post(target,{...headers,...extra},'abc');
    for(const changes of [{'x-upload-name':'b.png'},{'content-range':'bytes 0-2/4'},{'x-upload-session':'b'.repeat(32)}] as Record<string,string>[])
      expect((await send(route,changes)).status).toBe(403);
    expect((await send(route.replace('alpha','beta'),{})).status).toBe(403);
    expect((await send('/amb/api/status',{})).status).toBe(404);
    expect((await send(route,{origin:'https://other.test'})).status).toBe(404);
    const ok=await send(route,{});expect(ok.status).toBe(201);expect(await ok.json()).toEqual({offset:3});
    expect(ok.headers.get('access-control-allow-origin')).toBe(primary);expect(calls).toBe(1);
  } finally {
    for(const s of [entry,upstream]){s.closeAllConnections();await new Promise<void>(r=>s.close(()=>r()));}
  }
});
