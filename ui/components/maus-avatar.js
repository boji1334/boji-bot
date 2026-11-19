// OpenMausBot's original CursorAvatar engine, adapted only at the data boundary.
// Rendering, face geometry, shared animation clock and expression timing are upstream.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { h } from "preact";
import { CursorAvatar } from "../vendor/openmaus/mascot.js";
import { watchVisibleMotion } from "../lib/visible-motion.js";

const COLORS = { green:"#009957", blue:"#377FE6", red:"#D94B52", orange:"#E78531", purple:"#8057C8", cyan:"#0EA5C6", pink:"#D84F8B", yellow:"#D8A729", teal:"#01A492", coral:"#E5634E", silver:"#A8ADB4", chrome:"#B3BAC4" };
const DOMAIN = {boji:"green",law:"purple",health:"green",finance:"yellow",code:"blue",design:"pink",writing:"purple",education:"orange",science:"cyan",data:"teal",cooking:"coral",translate:"silver",marketing:"orange"};
const STATES = {replying:"writing",waiting:"alerting",sleep:"sleeping"};
function mix(a,b,amount) {const rgb=x=>x.match(/[a-f\d]{2}/gi).map(v=>parseInt(v,16));const aa=rgb(a),bb=rgb(b);return "#"+aa.map((v,i)=>Math.round(v+(bb[i]-v)*amount).toString(16).padStart(2,"0")).join("");}

export function MausAvatar({color="green",size=44,state="idle",cue,greet=false,lively=false,pokeable=false,neutral=false}) {
  const target=useRef(null),timer=useRef(0),previous=useRef(state);
  const [visible,setVisible]=useState(false),[shot,setShot]=useState(greet?"spawning":"");
  const [reduced,setReduced]=useState(false);
  useEffect(()=>watchVisibleMotion(target.current,setVisible),[]);
  useEffect(()=>{const mq=matchMedia("(prefers-reduced-motion: reduce)");const update=()=>setReduced(mq.matches||document.documentElement.dataset.motion==="off"||document.documentElement.dataset.motion==="reduce");update();mq.addEventListener("change",update);const ob=new MutationObserver(update);ob.observe(document.documentElement,{attributes:true,attributeFilter:["data-motion"]});return()=>{mq.removeEventListener("change",update);ob.disconnect();};},[]);
  const react=kind=>{clearTimeout(timer.current);setShot(kind);timer.current=setTimeout(()=>setShot(""),1600);};
  useEffect(()=>{if(cue?.at)react(cue.kind==="error"?"sad":cue.kind==="done"?"happy":"spawning");},[cue?.at]);
  useEffect(()=>{if(previous.current!==state && ["working","replying","thinking"].includes(previous.current) && state==="idle")react("happy");previous.current=state;},[state]);
  useEffect(()=>{if(greet)timer.current=setTimeout(()=>setShot(""),1600);return()=>clearTimeout(timer.current);},[]);
  const fill=neutral?COLORS.silver:COLORS[color]||COLORS[DOMAIN[color]]||COLORS.green;
  const gradient=useMemo(()=>[mix(fill,"#ffffff",.55),fill,mix(fill,"#000000",.42)],[fill]);
  return h("span",{ref:target,class:"maus-avatar",style:{width:size,height:size},"aria-hidden":"true","data-state":state,onClick:pokeable?()=>react("happy"):undefined},
    h(CursorAvatar,{size,state:shot||STATES[state]||state,gradient,lookAround:lively?.5:0,paused:!visible||reduced,spring:7,autoBlink:true,autoExpression:true,effects:true,glyphs:true}));
}
