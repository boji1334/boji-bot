import type http from 'node:http';
import type { App } from '../app.js';
import { connectorBundle } from './bundle.js';
import { WorkspaceError } from './service.js';
export async function workspaceApi(app:App,req:http.IncomingMessage,res:http.ServerResponse,url:URL,seg:string[],read:()=>Promise<any>,send:(r:http.ServerResponse,status:number,data:any)=>void):Promise<boolean>{
  const m=req.method||'GET',w=app.workspaces;
  const result=(data:any,status=200)=>{send(res,status,data);return true;};
  if(seg[0]==='connector'&&seg[1]==='download'&&m==='GET'){const zip=connectorBundle(w.appRoot,{server:url.searchParams.get('server')||undefined});res.writeHead(200,{'content-type':'application/zip','content-disposition':'attachment; filename="boji-connector.zip"','content-length':zip.length,'cache-control':'no-store'}).end(zip);return true;}
  if(seg[0]==='devices'){
    if(seg.length===1&&m==='GET')return result({devices:w.devices()});
    if(seg[1]==='pair'&&m==='POST')return result(w.pair((await read()).name),201);
    if(seg[1]==='ssh'&&seg[2]==='probe'&&m==='POST')return result(await w.probe(await read()));
    if(seg[1]==='ssh'&&seg.length===2&&m==='POST')return result({device:await w.addSsh(await read())},201);
    if(seg.length===2&&m==='DELETE'){await w.revoke(seg[1]);return result({ok:true});}
    if(seg[2]==='browse'&&m==='GET')return result(await w.browse(seg[1],url.searchParams.get('path')||undefined));
    if(seg[2]==='reconnect'&&m==='POST'){await w.browse(seg[1]);return result({device:w.device(seg[1])});}
  }
  if(seg[0]==='bots'&&seg[2]==='workspaces'){
    const bot=seg[1];if(!app.store.getBot(bot))throw new WorkspaceError('Bot 不存在');
    if(seg.length===3&&m==='GET')return result({workspaces:w.list(bot),active:w.active(bot)});
    if(seg.length===3&&m==='POST'){const b=await read();const created=await w.create(bot,b);return result({workspace:created},201);}
    if(seg.length===4&&m==='PUT')return result({workspace:await w.update(bot,seg[3],await read())});
    if(seg.length===4&&m==='DELETE'){w.remove(bot,seg[3]);return result({ok:true});}
    if(seg[4]==='activate'&&m==='POST')return result({workspace:await w.activate(bot,seg[3])});
  }
  return false;
}
