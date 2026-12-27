import crypto from 'node:crypto';
import http from 'node:http';

// A ticket authorizes retries of one file's ranges, never a message or a general API request.
const upload = /^\/amb\/api\/(?:bots\/[a-zA-Z0-9_-]{1,128}\/chat|groups\/[a-zA-Z0-9_-]{1,128})\/uploads$/;
const sessionId = /^[a-f0-9]{32}$/;
const allowedHeaders = ['content-type','content-range','x-upload-name','x-upload-session','x-upload-chunk-bytes','x-upload-encoding','x-boji-upload-ticket','x-amb-lang'];
const equal = (a,b) => a.length === b.length && crypto.timingSafeEqual(a,b);
export function attachmentIngress({primary, alternate, appToken, held, port = 3600}) {
  const secret = crypto.randomBytes(32);
  const sign = fields => crypto.createHmac('sha256', secret).update(JSON.stringify(fields)).digest('hex');
  const reply = (res,status,value) => {
    res.writeHead(status, {'content-type':'application/json','cache-control':'no-store'});
    res.end(JSON.stringify(value));
  };
  return (req,res) => {
    if (!alternate) return false;
    const h=req.headers, issue=req.url.endsWith('/ticket');
    const route=issue ? req.url.slice(0,-7) : req.url;
    if (!upload.test(route) || h.origin!==primary) return false;
    const name=h['x-upload-name'], session=h['x-upload-session'];
    if (issue && h.host===new URL(primary).host && req.method==='POST') {
      if (held()) { reply(res,503,{}); return true; }
      const token=appToken(), cookies=String(h.cookie||'').split(/;\s*/);
      if (!token || !cookies.some(c=>equal(Buffer.from(c),Buffer.from('amb_token='+encodeURIComponent(token))))) {
        reply(res,401,{}); return true;
      }
      const size=Number(h['x-upload-size']);
      if (!sessionId.test(session) || typeof name!=='string' || !name.length || name.length>2048 || !Number.isSafeInteger(size) || size<1 || size>10*1024*1024) {
        reply(res,400,{}); return true;
      }
      const expires=Date.now()+15*60_000;
      reply(res,200,{origin:alternate,ticket:expires+'.'+sign([route,session,name,size,expires])});
      return true;
    }
    if (issue || h.host!==new URL(alternate).host) return false;
    res.setHeader('access-control-allow-origin',primary);
    res.setHeader('vary','Origin');
    if (req.method==='OPTIONS') {
      res.writeHead(204,{'access-control-allow-methods':'POST','access-control-allow-headers':allowedHeaders.join(', '),'access-control-max-age':'600'}).end();
      return true;
    }
    if (req.method!=='POST' || held()) { reply(res,403,{}); return true; }
    const proof=/^(\d{13})\.([a-f0-9]{64})$/.exec(h['x-boji-upload-ticket']||'');
    const range=/^bytes \d+-\d+\/(\d+)$/.exec(h['content-range']||'');
    if (!proof || !range || !sessionId.test(session) || Number(proof[1])<Date.now() ||
        !equal(Buffer.from(proof[2]),Buffer.from(sign([route,session,name,Number(range[1]),Number(proof[1])])))) {
      reply(res,403,{}); return true;
    }
    const headers={'x-amb-token':appToken(),host:'127.0.0.1:'+port};
    for (const key of [...allowedHeaders,'content-length']) if (key!=='x-boji-upload-ticket' && h[key]!==undefined) headers[key]=h[key];
    const up=http.request({hostname:'127.0.0.1',port,path:route,method:'POST',headers},response=>{
      res.writeHead(response.statusCode,{'content-type':'application/json','cache-control':'no-store'});
      response.on('error',()=>res.destroy()); response.pipe(res);
    });
    up.on('error',()=>{if(!res.headersSent)reply(res,503,{});else res.destroy();});
    req.on('aborted',()=>up.destroy());res.on('close',()=>{if(!res.writableFinished)up.destroy();});
    req.pipe(up);
    return true;
  };
}
