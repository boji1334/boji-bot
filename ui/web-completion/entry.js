/* Small opt-in entry only. Never asks for permission on page load. */
(async () => {
  if(location.protocol!=='https:'&&location.hostname!=='localhost'&&location.hostname!=='127.0.0.1')return;
  const mobile=/iP(?:hone|ad|od)/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const standalone=window.matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
  if(!mobile&&!standalone)return;
  try {
    await import('/boji-completion-text.js');
  } catch {
    // A partial network outage should leave chat usable and the welcome flag unset.
    return;
  }
  const dest='/amb/static/web-completion/settings.html';
  let link;const attach=()=>{
    const foot=document.querySelector('.side-foot'); if(foot&&!foot.querySelector('[data-boji-push-link]')){
      const a=document.createElement('a');a.href=dest;a.dataset.bojiPushLink='';
      foot.append(a);link=a;
    }
    if (link) {
      const messages = self.completionMessages(document.documentElement.lang);
      link.textContent = messages.title;
      link.title = messages.manage;
    }
  };
  let scheduled=false;const sync=()=>{if(link?.isConnected)return;if(!scheduled){scheduled=true;requestAnimationFrame(()=>{scheduled=false;attach();});}};
  const nav=new MutationObserver(sync);nav.observe(document.body,{childList:true,subtree:true});attach();
  new MutationObserver(attach).observe(document.documentElement, {attributes:true, attributeFilter:["lang"]});
  // A newly installed Home Screen app opens the settings once; a notification deep link is never diverted.
  try {if(standalone&&!location.hash&&new URLSearchParams(location.search).size===0&&!localStorage.getItem('boji-completion-welcome-v1')){
    localStorage.setItem('boji-completion-welcome-v1','1');location.replace(dest);
  }}catch{}
})();
