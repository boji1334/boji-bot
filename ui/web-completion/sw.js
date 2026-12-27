/// <reference lib="webworker" />
const worker = /** @type {ServiceWorkerGlobalScope & { completionMessages: Window["completionMessages"] }} */ (/** @type {unknown} */ (self));
worker.importScripts('/boji-completion-text.js');
const messages = worker.completionMessages(new URL(worker.location.href).searchParams.get('lang') || worker.navigator.language);
/* Deliberately no fetch handler or offline cache: chat, files and login stay on the server. */
worker.addEventListener('install', event=>event.waitUntil(worker.skipWaiting()));
worker.addEventListener('activate', event=>event.waitUntil(worker.clients.claim()));
const route = s => typeof s === 'string' && /^\/#\/(?:chat|group)\/[A-Za-z0-9_-]{1,100}$/.test(s) ? s : '/';
worker.addEventListener('push', event=>{
  let p={}; try {const v=event.data?.json(); if(v?.version===1)p=v;}catch{}
  const name=Array.from(String(p.name||'Bot').replace(/[\s\u0000-\u001f\u007f]+/g,' ').trim()).slice(0,48).join('');
  const title = p.test === true ? messages.testTitle : name + ' ' + (p.reply === true ? messages.reply : messages.complete);
  const dest = route(p.route);
  const messageId = dest.startsWith('/#/group/') && Number.isSafeInteger(p.messageId) && p.messageId>0 ? p.messageId : 0;
  event.waitUntil(worker.registration.showNotification(title,{
    body:p.test===true?messages.received:dest.startsWith('/#/group/')?messages.group:messages.direct,icon:'/boji-icon-192.png',
    tag:typeof p.tag==='string'&&/^[a-zA-Z0-9_-]{1,32}$/.test(p.tag)?p.tag:undefined, data:{route:dest,messageId}
  }));
});
worker.addEventListener('notificationclick',event=>{
  const data=event.notification.data, group=route(data?.route);
  const suffix=group.startsWith('/#/group/') && Number.isSafeInteger(data?.messageId) && data.messageId>0 ? '/message/'+data.messageId : '';
  const dest=new URL(group+suffix,worker.location.origin).href;event.notification.close();
  event.waitUntil((async()=>{
    const open=await worker.clients.matchAll({type:'window',includeUncontrolled:true});
    const same=open.find(client=>client.url===dest);if(same){try{await same.focus();return;}catch{}}
    await worker.clients.openWindow(dest);
  })());
});
