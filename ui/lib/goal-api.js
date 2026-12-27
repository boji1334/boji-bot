import {api,ApiError} from './api.js';
import {requestJson} from './json-request.js';
let discovery;
async function endpoint(){
 if(!discovery||Date.now()-discovery.at>30_000){
  discovery={at:Date.now(),value:(async()=>{
   try{
    const config=await(await fetch('/amb/static/assets/goal-endpoint.json',{cache:'no-store',signal:AbortSignal.timeout(5000)})).json();
    if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) return null;
    const base=new URL(location.origin);base.port=String(config.port);
    const profile=await(await fetch(base.origin+'/amb/api/goal-actions',{credentials:'include',signal:AbortSignal.timeout(5000)})).json();
    return profile.goalActions?base.origin:null;
   }catch{return null;}
  })()};
 }
 return discovery.value;
}
export async function requestGoal(botId,opts={}){
 const base=await endpoint();if(!base)return api(`/bots/${encodeURIComponent(botId)}/goal`,opts);
 const {response,data}=await requestJson(`${base}/amb/api/goal-actions/${encodeURIComponent(botId)}`,{
  method:opts.method||'GET',credentials:'include',headers:opts.body?{'content-type':'application/json'}:undefined,
  body:opts.body?JSON.stringify(opts.body):undefined,signal:opts.signal,
 },{timeoutMs:opts.timeoutMs});
 if(!response.ok)throw new ApiError(data.error||`HTTP ${response.status}`,response.status,data);return data;
}
