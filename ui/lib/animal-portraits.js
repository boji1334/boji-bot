// One cached image per identity, requested after the first chat paint.
const atlases=new Map();
export function watchAnimalAtlas(key,ready){let active=true,timer;
 const load=()=>{if(!active)return;let item=atlases.get(key);if(!item){const image=new Image();item={image,ready:false,listeners:new Set()};atlases.set(key,item);image.onload=()=>{item.ready=true;for(const fn of item.listeners)fn(true);item.listeners.clear();};image.onerror=()=>item.listeners.clear();image.src=`/amb/static/assets/pixel-robots-1/${key}.webp`;}if(item.ready)ready(true);else item.listeners.add(notify);};
 const notify=()=>{if(active)ready(true);};timer=setTimeout(load,500);return()=>{active=false;clearTimeout(timer);atlases.get(key)?.listeners.delete(notify);};
}
