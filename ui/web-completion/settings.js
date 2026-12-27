(() => {
  let language;
  try { language = localStorage.getItem('amb-lang'); } catch {}
  if (!language || language === 'system') language = navigator.language;
  const messages = self.completionMessages(language);
  document.documentElement.lang = language;
  document.title = messages.title + ' · Boji Bot';
  for (const el of document.querySelectorAll('[data-label]')) el.textContent = messages[el.getAttribute("data-label")];
  const $ = id => document.getElementById(id);
  const buttons = ['enable','test','disable','retry'].map(id => /** @type {HTMLButtonElement} */ ($(id)));
  const show = (title, hint = '', actions = []) => {
    $('state').textContent = title;
    $('hint').textContent = hint;
    for (const button of buttons) {
      button.hidden = !actions.includes(button.id);
      button.disabled = false;
    }
  };
  const busy = () => { for (const button of buttons) button.disabled = true; };
  const ios=/iP(?:hone|ad|od)/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const standalone=matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
  const openFromHome=messages.installHint;
  const enabled=()=>show(messages.enabled,messages.enabledHint,['test','disable']);
  const keyBytes=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(s.length/4)*4,'=')),c=>c.charCodeAt(0));
  let reg,sub,key;
  async function api(action,subscription){
    /** @type {RequestInit} */
    const opt={method:subscription?'POST':'GET',credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(13000)};
    if(subscription){opt.headers={'content-type':'application/json','x-boji-web-push':'1'};opt.body=JSON.stringify({subscription:subscription.toJSON()});}
    const r=await fetch('/amb/api/web-push/'+action,opt);let v;try{v=await r.json();}catch{}
    if(!r.ok||!v)throw Object.assign(new Error(r.status===401?messages.signIn:v?.error||messages.unavailable),{status:r.status});return v;
  }
  async function setup(){
    show(messages.checking);
    if(ios&&!standalone)return show(messages.install,openFromHome);
    if(!isSecureContext||!navigator.serviceWorker||!window.PushManager||!window.Notification)return show(messages.unsupported,openFromHome);
    try{
      const cfg=await api('config');key=keyBytes(cfg.publicKey);
      // Finish all setup before enabling the button; Safari needs a direct user gesture for subscribe().
      await navigator.serviceWorker.register('/boji-completion-sw.js?lang=' + encodeURIComponent(language),{scope:'/',updateViaCache:'none'});
      let readyTimer;try{reg=await Promise.race([navigator.serviceWorker.ready,new Promise((_,rej)=>{readyTimer=setTimeout(()=>rej(Error(messages.notReady)),10000);})]);}finally{clearTimeout(readyTimer);}
      sub=await reg.pushManager.getSubscription();
      if(Notification.permission==='denied')return show(messages.denied,messages.permission,sub?['disable','retry']:['retry']);
      if(sub?.options?.applicationServerKey){const previous=new Uint8Array(sub.options.applicationServerKey);if(previous.length!==key.length||!previous.every((v,i)=>v===key[i]))return show(messages.rebind,messages.rebindHint,['disable']);}
      if(sub&&(await api('state',sub)).enabled)return enabled();
      show(messages.off,messages.allow,['enable']);
    }catch(e){show(messages.disconnected,e.message,['retry']);}
  }
  $('retry').onclick=setup;
  $('enable').onclick=async()=>{
    busy();try{
      // subscribe itself requests system permission. Do not put a network await before this call.
      const current=sub||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});sub=current;
      await api('enable',current);enabled();
    }catch(e){show(messages.off,e.name==='NotAllowedError'?messages.allowAgain:e.message,['retry']);}
  };
  $('disable').onclick=async()=>{busy();try{if(sub){await api('disable',sub);await sub.unsubscribe();sub=null;}show(messages.disabled,messages.disabledHint,['enable']);}catch(e){show(messages.checkDisabled,e.message,['retry']);}};
  $('test').onclick=async()=>{busy();try{await api('test',sub);show(messages.sent,messages.sentHint,['test','disable']);}catch(e){if(e.status===410&&sub){await sub.unsubscribe().catch(()=>{});sub=null;}show(messages.failed,e.message,['retry']);}};
  void setup();
})();
