import{api}from'./api.js';
export const updateActive=s=>['preparing','waiting','backing-up','switching','verifying','rolling-back'].includes(s);
export const runtimeUpdate=(body)=>api('/runtime-update',body?{method:'POST',body,timeoutMs:16000}:{timeoutMs:6000});
