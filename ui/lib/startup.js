// One-use, authenticated startup read. Never a persistent cache of live status.
const consumed=new Set();
export function peekBootstrap(path){
 const boot=globalThis.__ambBootstrapData;
 if(!boot||boot.version!==1||Date.now()-(globalThis.__ambBootstrapAt||0)>(path.includes('/chat?')?3500:15000))return undefined;
 return boot.data?.[path];
}
export async function takeBootstrap(path,signal){
 const group=globalThis.__ambGroupBootstrap;
 const isGroup=group?.path===path;
 const pending=isGroup?group.pending:globalThis.__ambBootstrap;
 if(consumed.has(path)||!pending)return undefined;
 if(signal?.aborted)throw new DOMException('Aborted','AbortError');
 // Only startup keys wait for the bounded early read; unrelated polling is free.
 if(!isGroup&&!['/modelflare','/status','/settings','/bots'].includes(path)&&!/^\/bots\/[^/]+\/(?:chat\?tail=40&compact=1|workspaces)$/.test(path))return undefined;
 let cancel;
 try{
  if(signal)await Promise.race([pending,new Promise((_,reject)=>{cancel=()=>reject(new DOMException('Aborted','AbortError'));signal.addEventListener('abort',cancel,{once:true});})]);
  else await pending;
 }finally{if(cancel)signal.removeEventListener('abort',cancel);}
 if(signal?.aborted)throw new DOMException('Aborted','AbortError');
 if(consumed.has(path))return undefined;
 consumed.add(path);
 if(isGroup){
  delete globalThis.__ambGroupBootstrap;
  return Date.now()-group.at<=3500?group.data??undefined:undefined;
 }
 return peekBootstrap(path);
}
