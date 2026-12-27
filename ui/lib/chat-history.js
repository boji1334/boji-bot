// Session memory only. Never stores credentials, tool output, approvals or live status.
const entries=new Map(),MAX_BYTES=2_000_000,MAX_CHATS=8;
export const CHAT_WINDOW=40;
export function cachedChat(id,{forPaint=false,busy=false}={}){const value=entries.get(id);if(!value||forPaint&&(busy||value.volatile||Date.now()-value.at>60000))return null;entries.delete(id);entries.set(id,value);return value.data;}
export function rememberChat(id,data){
 const messages=(data.messages||[]).slice(-200).map(({activity,...m})=>m),value={conversationId:data.conversationId,model:data.model||'',fastModels:data.fastModels||[],canOpen:!!data.canOpen,hasEarlier:!!data.hasEarlier,messages};
 const bytes=JSON.stringify(value).length*2;entries.delete(id);if(bytes>MAX_BYTES)return;
 entries.set(id,{data:value,bytes,at:Date.now(),volatile:!!data.live?.length||!!data.pending?.length});let total=[...entries.values()].reduce((n,v)=>n+v.bytes,0);
 while(entries.size>MAX_CHATS||total>MAX_BYTES){const first=entries.keys().next().value;total-=entries.get(first).bytes;entries.delete(first);}
}
export function markChatActive(id){const entry=entries.get(id);if(entry)entry.volatile=true;}
export function clearChatHistoryCache(){entries.clear();}
export function historyTail(messages,limit=CHAT_WINDOW){return messages.slice(-limit);}
