export const percent=n=>n===null||n===undefined?'—':Math.round(n)+'%';
export const memory=n=>n===null||n===undefined?'—':n<1024?Math.round(n)+' MiB':(n/1024).toFixed(1)+' GiB';
export const gpuValue=(n,unit)=>n===null||n===undefined?'—':Math.round(n)+unit;
export function gpuProcesses(gpus=[]){
 const rows=new Map();
 for(const g of gpus)for(const p of g.processes||[]){const key=`${p.pid}:${p.startTicks??''}`;let row=rows.get(key);if(!row){row={...p,key,gpus:[],memoryMiB:0,hasMemory:false};rows.set(key,row);}row.gpus.push({index:g.index,uuid:g.uuid,memoryMiB:p.memoryMiB});if(p.memoryMiB!==null){row.memoryMiB+=p.memoryMiB;row.hasMemory=true;}}
 return [...rows.values()].map(p=>({...p,memoryMiB:p.hasMemory?p.memoryMiB:null}));
}
export function processLabel(command=''){const parts=command.replace(/\\/g,'/').split(/\s+/),script=parts.find(v=>/\.(py|sh|mjs|js)$/.test(v));return (script||parts[0]||'—').split('/').at(-1);}
export function visibleProcesses(rows,{gpu='all',search='',sort='memory'}={}){
 const needle=search.trim().toLowerCase(),rank=p=>sort==='cpu'?(p.cpuPercent??-1):sort==='pid'?p.pid:(p.memoryMiB??-1);
 return rows.filter(p=>(gpu==='all'||p.gpus.some(g=>String(g.index)===gpu))&&(!needle||`${p.pid} ${p.user||''} ${p.command}`.toLowerCase().includes(needle))).map(p=>gpu==='all'?p:{...p,memoryMiB:p.gpus.find(g=>String(g.index)===gpu).memoryMiB}).sort((a,b)=>rank(b)-rank(a)||a.pid-b.pid);
}
export function trendPoints(history,uuid){return history.map(h=>({at:h.at,value:h.values.find(v=>v.uuid===uuid)?.utilization??null}));}
export function trendPath(points){
 if(points.length<2)return '';const start=points[0].at,end=points.at(-1).at;let next=true;
 return points.map(p=>{if(p.value===null){next=true;return '';}const x=end===start?0:(p.at-start)/(end-start)*240,y=44-Math.min(100,Math.max(0,p.value))*.4,cmd=next?'M':'L';next=false;return `${cmd}${x.toFixed(1)},${y.toFixed(1)}`;}).join(' ');
}

// nvtop displays a process once per device. CPU/RAM are host-wide metrics.
export function nvtopRows(gpus=[],{gpu='all',search='',sort='device',bots=[]}={}){
 const needle=search.trim().toLowerCase(),rows=[];
 const botNames=new Map();
 for(const bot of bots||[]){
  if(bot.gpuTag)botNames.set(bot.gpuTag,bot.name);
 }
 for(const g of gpus){
  if(gpu!=='all'&&String(g.index)!==gpu)continue;
  for(const p of g.processes||[]){
   const ownCompute=p.ownAccount===true && p.type?.split('+').includes('C');
   const botName=ownCompute && botNames.get(p.gpuTag) || '';
   const owner=botName?'bot':ownCompute?'account':undefined;
   if(needle&&!`${p.pid} ${p.user||''} ${p.command} ${botName}`.toLowerCase().includes(needle))continue;
   rows.push({
    ...p,owner,botName,index:g.index,key:`${g.uuid}:${p.pid}:${p.startTicks??''}`,
    gpuPercent:p.gpuPercent??null,
    memoryPercent:p.memoryMiB!==null&&g.memoryTotalMiB>0?p.memoryMiB/g.memoryTotalMiB*100:null,
   });
  }
 }
 return rows.sort((a,b)=>{
  let order;
  switch(sort){
   case 'user': order=(a.user||'').localeCompare(b.user||''); break;
   case 'pid': order=b.pid-a.pid; break;
   case 'cpu': order=(b.cpuPercent??-1)-(a.cpuPercent??-1); break;
   default:
    order=(sort==='device' ? a.index-b.index : 0) || (b.memoryMiB??-1)-(a.memoryMiB??-1);
  }
  return order || a.pid-b.pid || a.index-b.index;
 });

}
// Count each device allocation once. Multiple PIDs on a card can belong to
// the same Bot, and a single PID can allocate memory on more than one card.
export function botAllocations(rows) {
 const allocations = new Map();
 for (const row of rows) {
  if (row.owner !== 'bot') continue;
  if (!allocations.has(row.index)) allocations.set(row.index, new Map());
  const card = allocations.get(row.index);
  const prior = card.get(row.gpuTag);
  const total = (prior?.memoryMiB ?? 0) + row.memoryMiB;
  const known = prior?.memoryMiB !== null && Number.isFinite(row.memoryMiB);
  card.set(row.gpuTag, { name: row.botName, memoryMiB: known ? total : null });
 }
 return allocations;
}

// Average the overview in 30-second intervals. The last reading gets its own
// point on the right boundary, and every raw reading still counts for the peak.
export function gpuLoadTrend(history, uuid) {
 const runs = [], end = history.at(-1)?.at, start = end - 360000;
 const yFor = value => 37 - .34 * Math.max(0, Math.min(100, value));
 let run, previous, peak = null, tip = null;
 for (const point of history) {
  if (point.at < start) continue;
  const value = point.values.find(device => device.uuid === uuid)?.utilization;
  if (!Number.isFinite(value)) { run = null; continue; }
  if (!run || point.at - previous > 12000) {
   run = [];
   runs.push(run);
  }
  previous = point.at;
  peak = peak === null ? value : Math.max(peak, value);
  const elapsed = point.at - start;
  const slot = Math.floor(elapsed / 30000);
  let bucket = run.at(-1);
  if (bucket?.slot !== slot) {
   bucket = {slot, elapsed: 0, total: 0, count: 0};
   run.push(bucket);
  }
  bucket.elapsed += elapsed;
  bucket.total += value;
  bucket.count++;
  if (point.at === end) tip = yFor(value);
 }
 const segments = runs.map(buckets => {
  const points = buckets.map(({elapsed, total, count}) => ({
   x: 2 + 96 * (elapsed / count) / 360000,
   y: yFor(total / count)
  }));
  const first = points[0], last = points.at(-1);
  let line = `M${first.x.toFixed(2)} ${first.y.toFixed(2)}h0.01`;
  for (let i = 1; i < points.length; i++) {
   const a = points[i - 1], b = points[i], middle = ((a.x + b.x) / 2).toFixed(2);
   line += ` C${middle} ${a.y.toFixed(2)} ${middle} ${b.y.toFixed(2)} ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
  }
  return {line, area: `${line} L${last.x.toFixed(2)} 37 H${first.x.toFixed(2)} Z`};
 });
 return {segments, peak, tip};
}

// Fixed six-minute axis; sparse startup data stays on the right. Missing
// readings break the trace, never turning into invented zeros.
export function nvtopPaths(history,gpu){
 const end=history.at(-1)?.at;if(!end)return{gpu:'',memory:''};const start=end-360000;
 const series=field=>{let drawing=false,previous=0;const commands=[];for(const point of history){if(point.at<start)continue;if(point.at-previous>12000)drawing=false;previous=point.at;const v=point.values.find(v=>v.uuid===gpu.uuid),value=field==='gpu'?v?.utilization:v?.memoryUsedMiB!==null&&v?.memoryUsedMiB!==undefined&&gpu.memoryTotalMiB>0?v.memoryUsedMiB/gpu.memoryTotalMiB*100:null;if(!Number.isFinite(value)){drawing=false;continue;}const x=(point.at-start)/360000*600,y=200-Math.max(0,Math.min(100,value))*2;commands.push(drawing?`H${x.toFixed(2)} V${y.toFixed(2)}`:`M${x.toFixed(2)},${y.toFixed(2)}`);drawing=true;}return commands.join(' ');};
 return{gpu:series('gpu'),memory:series('memory')};
}
