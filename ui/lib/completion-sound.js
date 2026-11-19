// One quiet, synthesized two-note chime. No media download, polling or audio loop.
let context,lastPlayed=-Infinity;
export async function armCompletionSound(){
  try{const Audio=window.AudioContext||window.webkitAudioContext;if(!Audio)return false;context??=new Audio();if(context.state==='suspended')await context.resume();return context.state==='running';}catch{return false;}
}
export function playCompletionSound(force=false){
  if(!context||context.state!=='running'||(!force&&performance.now()-lastPlayed<1500))return false;
  lastPlayed=performance.now();const start=context.currentTime;
  for(const [frequency,delay]of[[659.25,0],[880,.13]]){const tone=context.createOscillator(),gain=context.createGain();tone.type='sine';tone.frequency.value=frequency;gain.gain.setValueAtTime(0,start+delay);gain.gain.linearRampToValueAtTime(.035,start+delay+.012);gain.gain.exponentialRampToValueAtTime(.0001,start+delay+.25);tone.connect(gain);gain.connect(context.destination);tone.start(start+delay);tone.stop(start+delay+.27);tone.onended=()=>{tone.disconnect();gain.disconnect();};}
  return true;
}
