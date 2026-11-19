// Event-driven shared gaze: no per-avatar render loop or polling.
import {reducedMotion} from '../design/motion.js';
const targets=new Set();let frame=0,x=-1e5,y=-1e5;
function draw(){frame=0;if(document.hidden||reducedMotion())return;for(const el of targets){const r=el.getBoundingClientRect();if(!r.width)continue;const dx=x-r.x-r.width/2,dy=y-r.y-r.height/2,fall=Math.max(0,1-Math.hypot(dx,dy)/Math.max(220,r.width*6)),lx=Math.max(-1,Math.min(1,dx/r.width))*fall,ly=Math.max(-1,Math.min(1,dy/r.height))*fall;el.style.setProperty('--bb-look-x',(lx*3).toFixed(2)+'px');el.style.setProperty('--bb-look-y',(ly*2).toFixed(2)+'px');el.style.setProperty('--bb-tilt',(lx*9).toFixed(2)+'deg');}}
const move=e=>{x=e.clientX;y=e.clientY;if(!frame)frame=requestAnimationFrame(draw);};
const out=e=>{if(!e.relatedTarget){x=y=-1e5;if(!frame)frame=requestAnimationFrame(draw);}};
export function watchBotPointer(el){if(!targets.size){window.addEventListener('pointermove',move,{passive:true});window.addEventListener('pointerout',out);}targets.add(el);return()=>{targets.delete(el);if(!targets.size){window.removeEventListener('pointermove',move);window.removeEventListener('pointerout',out);if(frame)cancelAnimationFrame(frame);frame=0;}};}
