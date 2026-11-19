import {useEffect,useRef,useState} from 'preact/hooks';
import {html} from './ui.js';
import {botIdentity,BOT_DESIGN} from '../lib/bot-identity.js';
import {watchVisibleMotion} from '../lib/visible-motion.js';
import {watchBotPointer} from '../lib/bot-pointer.js';
import {headPath,HEAD_EYES} from '../lib/bot-head-art.js';

export function BojiBot({identity='blue',size=44,state='idle',working=false,cue,greet=false,lively=false,pokeable=false,neutral=false}){
  const p=botIdentity(neutral?'health':identity),ref=useRef(null),timer=useRef(0),previous=useRef(state);
  const [visible,setVisible]=useState(false),[shot,setShot]=useState(greet?'hello':'');
  const st=working&&state==='idle'?'working':state;
  const react=kind=>{clearTimeout(timer.current);setShot(kind);timer.current=setTimeout(()=>setShot(''),1400);};
  useEffect(()=>watchVisibleMotion(ref.current,setVisible),[]);
  useEffect(()=>visible?watchBotPointer(ref.current):undefined,[visible]);
  useEffect(()=>{if(greet)timer.current=setTimeout(()=>setShot(''),1400);return()=>clearTimeout(timer.current);},[]);
  useEffect(()=>{if(cue?.at)react(cue.kind);},[cue?.at]);
  useEffect(()=>{if(['working','thinking','replying'].includes(previous.current)&&st==='idle')react('done');previous.current=st;},[st]);
  const dimension=typeof size==='number'?`${size}px`:size;
  return html`<span ref=${ref} class=${`boji-bot${lively?' lively':''}`} style=${{width:dimension,height:dimension}} data-design=${BOT_DESIGN} data-identity=${p.key} data-profile=${p.profile} data-crop="head" data-animal=${p.animal} data-state=${st} data-animate=${visible?'on':'off'} data-shot=${shot||undefined} aria-hidden="true" onClick=${pokeable?()=>react('hello'):undefined}>
    <span class="bb-portrait"><svg viewBox="0 0 100 100" focusable="false" aria-hidden="true"><path class="bb-silhouette" d=${headPath(p.profile)} fill=${p.shell}/><g class="bb-gaze"><g class="bb-eyes">${HEAD_EYES.map(e=>html`<rect x=${e.x} y=${e.y} width=${e.width} height=${e.height} rx="4" fill=${p.face} transform=${`rotate(-24 ${e.x+4} ${e.y+10})`}/>` )}</g></g></svg></span>
  </span>`;
}
