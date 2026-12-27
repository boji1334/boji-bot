// Event-driven shared gaze: no per-avatar render loop or polling.
import {reducedMotion} from '../design/motion.js';
const targets=new Set();let frame=0,x=-1e5,y=-1e5;
const lastPose = new WeakMap();
function draw() {
  frame = 0;
  if (document.hidden || reducedMotion()) return;
  const updates = [];
  for (const el of targets) {
    const rect = el.getBoundingClientRect();
    if (!rect.width) continue;
    const dx = x - rect.left - rect.width/2, dy = y - rect.top - rect.height/2;
    const fall = Math.max(0, 1 - Math.hypot(dx,dy)/Math.max(220,rect.width*6));
    const lx = Math.max(-1, Math.min(1,dx/rect.width))*fall;
    const ly = Math.max(-1, Math.min(1,dy/rect.height))*fall;
    const pose = [(lx*3).toFixed(2)+'px',(ly*2).toFixed(2)+'px',(lx*9).toFixed(2)+'deg'];
    const previous = lastPose.get(el);
    if (previous && pose.every((v,i) => v===previous[i])) continue;
    updates.push([el,pose]);
  }
  // Read every visible face first so CSS writes never force layout on the next face.
  for (const [el,pose] of updates) {
    lastPose.set(el,pose);
    el.style.setProperty('--bb-look-x',pose[0]);
    el.style.setProperty('--bb-look-y',pose[1]);
    el.style.setProperty('--bb-tilt',pose[2]);
  }
}
const move=e=>{if(e.pointerType==='touch')return;x=e.clientX;y=e.clientY;if(!frame)frame=requestAnimationFrame(draw);};
const out=e=>{if(!e.relatedTarget){x=y=-1e5;if(!frame)frame=requestAnimationFrame(draw);}};
export function watchBotPointer(el){if(!targets.size){window.addEventListener('pointermove',move,{passive:true});window.addEventListener('pointerout',out);}targets.add(el);return()=>{targets.delete(el);if(!targets.size){window.removeEventListener('pointermove',move);window.removeEventListener('pointerout',out);if(frame)cancelAnimationFrame(frame);frame=0;}};}
