import type {IncomingMessage,ServerResponse} from 'node:http';
import {WebCompletion,WebPushError} from './web-completion.js';
// iOS also probes conventional Web Clip names without the chat session cookie.
const homeIcon = 'design/boji-cat-home-180-v1.png';
const assets = new Map([
    ['/boji-completion-text.js', 'locales/completion.js'],
    ['/boji-completion-sw.js', 'web-completion/sw.js'],
    ['/boji-manifest.json', 'web-completion/manifest.json'],
    ['/boji-icon-192.png', 'web-completion/icon-192.png'],
    ['/boji-icon-512.png', 'web-completion/icon-512.png'],
    ['/boji-cat-home-180-v1.png', homeIcon],
    ['/apple-touch-icon.png', homeIcon],
    ['/apple-touch-icon-precomposed.png', homeIcon],
    ['/apple-touch-icon-180x180.png', homeIcon],
    ['/apple-touch-icon-180x180-precomposed.png', homeIcon],
]);
export const publicPushAsset=(url:string)=>assets.get(url);
export async function handleWebPush(req:IncomingMessage,res:ServerResponse,p:string,service:WebCompletion,hasAuth:boolean){
  const out=(code:number,data:unknown)=>{res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}).end(JSON.stringify(data));};
  try{
    if(!hasAuth)throw new WebPushError(403,'启用访问验证后才能注册推送。');
    if(p==='/web-push/config'&&req.method==='GET')return out(200,service.config());
    if(p==='/web-push/delivery'&&req.method==='GET')return out(200,service.deliverySetting());
    if(!/^\/web-push\/(enable|disable|state|test|delivery)$/.test(p))return out(404,{error:'没有此接口。'});
    if(req.method!=='POST')return out(405,{error:'请使用 POST。'});
    const host=req.headers.host, origin=req.headers.origin; // entry has already checked the external origin and translated it to the local Host
    if(!host||typeof origin!=='string'||origin!==('encrypted' in req.socket && req.socket.encrypted ? 'https://' : 'http://')+host||req.headers['sec-fetch-site']==='cross-site'||req.headers['x-boji-web-push']!=='1')throw new WebPushError(403,'需要从本站操作。');
    if(!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type']||'')))throw new WebPushError(415,'需要 JSON 数据。');
    const chunks:Buffer[]=[];let count=0;for await(const chunk of req){const b=Buffer.from(chunk);count+=b.length;if(count>8192)throw new WebPushError(413,'订阅太长。');chunks.push(b);}
    let data;try{data=JSON.parse(Buffer.concat(chunks).toString());}catch{throw new WebPushError(400,'订阅格式不正确。');}
    if(p==='/web-push/delivery')return out(200,service.setDelivery(data?.enabled));
    const action=p.split('/').pop()!;return out(200,action==='test'?await service.test(data?.subscription):service.device(action,data?.subscription));
  }catch(e){const known=e instanceof WebPushError;out(known?e.status:503,{error:known?e.message:'完成提醒暂不可用，请稍后再试。'});}
}
