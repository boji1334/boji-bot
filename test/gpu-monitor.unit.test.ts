import{describe,it,expect,afterEach,vi}from'vitest';import http from'node:http';import{once}from'node:events';import crypto from'node:crypto';import fs from'node:fs';import os from'node:os';import path from'node:path';import ssh2 from'ssh2';
import{GpuMonitor,gpuHandler,GPU_PATH,validGpuSnapshot}from'../src/web/gpu-monitor.js';
import { gpuBotTag } from '../src/agent/gpu-tag.js';
// @ts-expect-error Browser-native projection.
import{gpuProcesses,visibleProcesses,trendPath,memory,percent,nvtopRows,nvtopPaths,gpuLoadTrend}from'../ui/lib/gpu.js';
const host=ssh2.utils.generateKeyPairSync('ed25519'),pin=crypto.createHash('sha256').update(Buffer.from(host.public.split(' ')[1],'base64')).digest('hex'),stops:(()=>Promise<void>|void)[]=[];
const sample=(at=Date.now())=>({sampledAt:at,hostname:'fixture',driverVersion:'580',gpus:[{index:0,uuid:'GPU-a',name:'NVIDIA RTX 3090',utilization:90,memoryUsedMiB:10240,memoryTotalMiB:24576,temperature:75,fan:80,powerWatts:290,powerLimitWatts:350,processes:[{pid:123,user:'fixture',command:'python /tmp/train.py',cpuPercent:120,ramMiB:2048,elapsedSeconds:120,startTicks:10,type:'C',memoryMiB:10240}]}]});
afterEach(async()=>{for(const stop of stops.splice(0))await stop();});
const wait=async(fn:()=>boolean)=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}throw Error('GPU fixture timeout');};
async function fixture({wrongPin=false,cacheDir=undefined as string|undefined}={}){
 const peers=new Set<any>(),channels:any[]=[],commands:string[]=[];let authentications=0;
 const ssh=new ssh2.Server({hostKeys:[host.private]},client=>{peers.add(client);client.on('error',()=>{});client.on('close',()=>peers.delete(client));client.on('authentication',ctx=>{authentications++;ctx.accept();});client.on('ready',()=>client.on('session',accept=>{const session=accept();session.on('exec',(accept,_reject,info)=>{commands.push(info.command);const channel=accept();channels.push(channel);channel.write(JSON.stringify(sample())+'\n');});}));});ssh.listen(0,'127.0.0.1');await once(ssh,'listening');
 const profile={host:'127.0.0.1',port:(ssh.address()as any).port,username:'fixture',password:'fixture-secret',hostKeySha256:wrongPin?'0'.repeat(64):pin},options={dataDir:'unused',token:'fixture-token',allowedOrigin:'http://app.example',profile:()=>profile,retryMs:30,cacheDir};
 const monitor=new GpuMonitor(options),server=http.createServer(gpuHandler(monitor,options));server.listen(0,'127.0.0.1');await once(server,'listening');const origin=`http://127.0.0.1:${(server.address()as any).port}`;
 stops.push(async()=>{monitor.close();for(const p of peers)p.end();await new Promise<void>(r=>server.close(()=>r()));await new Promise<void>(r=>ssh.close(()=>r()));});return{monitor,server,origin,channels,commands,profile,options,peers,authentications:()=>authentications};
}
describe('shared read-only GPU monitor',()=>{
 it('serves many authenticated reads from one sampler with no credentials',async()=>{const f=await fixture();await wait(()=>f.monitor.view().state==='live');const all=await Promise.all(Array.from({length:8},()=>fetch(f.origin+GPU_PATH,{headers:{cookie:'amb_token=fixture-token',origin:'http://app.example'}})));expect(all.every(r=>r.ok)).toBe(true);expect(f.commands).toHaveLength(1);expect(f.commands[0]).toContain('nvidia-smi');expect(f.authentications()).toBe(1);const data=await all[0].json();expect(data.snapshot.gpus[0].processes[0].pid).toBe(123);expect(JSON.stringify(data)).not.toContain('fixture-secret');expect(all[0].headers.get('access-control-allow-origin')).toBe('http://app.example');});
 it('requires login and app origin and exposes no command/control endpoint',async()=>{const f=await fixture();expect((await fetch(f.origin+GPU_PATH)).status).toBe(401);expect((await fetch(f.origin+GPU_PATH,{headers:{cookie:'amb_token=fixture-token',origin:'http://other.example'}})).status).toBe(403);expect((await fetch(f.origin+GPU_PATH,{method:'POST',headers:{cookie:'amb_token=fixture-token'}})).status).toBe(405);expect((await fetch(f.origin+'/unknown')).status).toBe(404);});
 it('retains the last verified sample during disconnect and reconnects without browser help',async()=>{const f=await fixture();await wait(()=>f.monitor.view().state==='live');const at=f.monitor.view().receivedAt;f.channels[0].end();await wait(()=>f.monitor.view().stale);expect(f.monitor.view().snapshot?.gpus[0].utilization).toBe(90);expect(f.monitor.view().receivedAt).toBe(at);await wait(()=>f.commands.length===2&&f.monitor.view().state==='live');expect(f.monitor.view().receivedAt).toBeGreaterThanOrEqual(at);});
 it('uses the pinned backup host when the primary refuses the SSH connection', async () => {
  const f = await fixture();
  f.monitor.close();
  const monitor = new GpuMonitor({...f.options, profile: () => ({
   ...f.profile, host: '127.0.0.2', gpuFallbackHost: '127.0.0.1',
  })});
  stops.push(() => monitor.close());
  await wait(() => monitor.view().state === 'live');
  const at = monitor.view().receivedAt;
  const channel = f.channels.at(-1);
  channel.write(JSON.stringify(sample(at + 1)) + '\n');
  await wait(() => monitor.view().snapshot?.sampledAt === at + 1);
  expect(monitor.view().stale).toBe(false);
 });
 it('marks query errors stale instead of overwriting a valid reading with zeros',async()=>{const f=await fixture();await wait(()=>f.monitor.view().state==='live');f.channels[0].write('{"error":"GPU_QUERY"}\n');await wait(()=>f.monitor.view().stale);expect(f.monitor.view().snapshot?.gpus[0].utilization).toBe(90);f.channels[0].write(JSON.stringify(sample())+'\n');await wait(()=>f.monitor.view().state==='live');});
 it('verifies the host key before authenticating and reports only bounded error codes',async()=>{const f=await fixture({wrongPin:true});await wait(()=>f.monitor.view().error==='GPU_CONNECTION');expect(f.authentications()).toBe(0);expect(f.commands).toHaveLength(0);expect(JSON.stringify(f.monitor.view())).not.toContain('fixture-secret');});
 it('restores a private last sample on startup but identifies it as stale',async()=>{const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-cache-'));const f=await fixture({cacheDir});await wait(()=>f.monitor.view().state==='live');const file=path.join(cacheDir,'gpu-latest.json');expect(fs.existsSync(file)).toBe(true);expect(JSON.parse(fs.readFileSync(file,'utf8')).snapshot.gpus).toHaveLength(1);f.monitor.close();const restored=new GpuMonitor({...f.options,profile:()=>({...f.profile,host:'127.0.0.1'})});stops.push(()=>restored.close());expect(restored.view().snapshot?.gpus).toHaveLength(1);expect(restored.view().stale).toBe(true);if(process.platform!=='win32')expect(fs.statSync(file).mode&0o777).toBe(0o600);});
 it('rejects malformed readings and bounds rolling history',async()=>{expect(validGpuSnapshot(sample())).toBe(true);expect(validGpuSnapshot({...sample(),gpus:[{...sample().gpus[0],utilization:'90'}]})).toBe(false);const f=await fixture();await wait(()=>f.monitor.view().state==='live');for(let i=0;i<130;i++)f.channels[0].write(JSON.stringify(sample())+'\n');await wait(()=>f.monitor.view().history.length===120);expect(f.monitor.view().history).toHaveLength(120);});
});
describe('GPU process projection',()=>{
 it('attributes compute allocations only by a recognized tag on the sampled account',()=>{
  const card=sample().gpus[0], base=card.processes[0];
  const gpuTag=gpuBotTag('bot-a');
  const bots=[{name:'Trainer',gpuTag},{name:'Reviewer',gpuTag:gpuBotTag('bot-b')}];
  const tagged={...base,ownAccount:true,gpuTag};
  const devices=[
   {...card,processes:[
    tagged,
    {...tagged,pid:124,gpuTag:undefined},
    {...tagged,pid:125,gpuTag:gpuBotTag('removed')},
    {...tagged,pid:126,ownAccount:false},
    {...tagged,pid:127,type:'G'},
    {...tagged,pid:128,gpuTag:bots[1].gpuTag,type:'C+G'},
   ]},
   {...card,index:1,uuid:'GPU-b',processes:[tagged]},
  ];
  const rows=nvtopRows(devices,{bots});
  expect(rows.map((row:any)=>row.owner)).toEqual(['bot','account','account',undefined,undefined,'bot','bot']);
  expect(nvtopRows(devices,{bots,search:'tRaInEr'}).map((row:any)=>row.index)).toEqual([0,1]);
  expect(nvtopRows(devices,{bots,search:'reviewer'})[0].pid).toBe(128);
  expect(nvtopRows(devices,{bots:null})[0].owner).toBe('account');
  expect(nvtopRows([{...card,processes:[{...base,startTicks:11}]}],{bots})[0].owner).toBeUndefined();
 });
 it('accepts older samples and rejects inconsistent or noncanonical tags',()=>{
  const data=sample(), process=data.gpus[0].processes[0];
  expect(validGpuSnapshot(data)).toBe(true);
  Object.assign(process,{gpuTag:gpuBotTag('bot-a')});
  expect(validGpuSnapshot(data)).toBe(false);
  Object.assign(process,{ownAccount:true});
  expect(validGpuSnapshot(data)).toBe(true);
  Object.assign(process,{gpuTag:'untrusted'});
  expect(validGpuSnapshot(data)).toBe(false);
 });
 it('sorts numeric device indices first, then memory descending and PID ascending',()=>{
  const card=sample().gpus[0],base=card.processes[0];
  const devices=[10,2,3,1,0].map(index=>({...card,index,uuid:'gpu-'+index,processes:[{...base,pid:40,memoryMiB:null},{...base,pid:30,memoryMiB:12},{...base,pid:20,memoryMiB:12}]}));
  const rows=nvtopRows(devices);
  expect(rows.filter((_:unknown,i:number)=>i%3===0).map((p:any)=>p.index)).toEqual([0,1,2,3,10]);
  expect(rows.slice(0,3).map((p:any)=>p.pid)).toEqual([20,30,40]);
 });
 it('shows per-device process memory like nvtop without inventing process GPU load',()=>{const a=sample().gpus[0],b={...a,index:1,uuid:'GPU-b',processes:[{...a.processes[0],memoryMiB:2048}]},rows=nvtopRows([a,b]);expect(rows).toHaveLength(2);expect(rows.map((p:any)=>p.memoryMiB)).toEqual([10240,2048]);expect(rows[0].gpuPercent).toBe(null);expect(rows[0].memoryPercent).toBeCloseTo(41.6667);expect(nvtopRows([a,b],{gpu:'1',search:'TRAIN.PY'})[0].memoryMiB).toBe(2048);expect(nvtopRows([a,b],{search:'no-such-command'})).toHaveLength(0);});
 it('plots memory occupancy separately with a fixed time axis and gaps for unknown samples',()=>{const gpu=sample().gpus[0],h=[{at:1000,values:[{uuid:gpu.uuid,utilization:0,memoryUsedMiB:12288}]},{at:4000,values:[{uuid:gpu.uuid,utilization:null,memoryUsedMiB:null}]},{at:7000,values:[{uuid:gpu.uuid,utilization:100,memoryUsedMiB:6144}]}],d=nvtopPaths(h,gpu);expect(d.gpu).toBe('M590.00,200.00 M600.00,0.00');expect(d.memory).toBe('M590.00,100.00 M600.00,150.00');expect(nvtopPaths([],gpu)).toEqual({gpu:'',memory:''});expect(nvtopPaths(h,{...gpu,memoryTotalMiB:null}).memory).toBe('');});
 it('uses raw six-minute samples for the overview peak and aligns the latest reading with its scale',()=>{
  const rows = [[0,100],[1000,95],[352000,20],[355000,0],[358000,100],[361000,0]].map(([at,utilization])=>({at,values:[{uuid:'a',utilization}]}));
  const trend=gpuLoadTrend(rows,'a');
  expect(trend.peak).toBe(100);expect(trend.tip).toBe(37);expect(trend.segments).toHaveLength(2);
  expect(trend.segments[1].line).toContain('23.40');expect(trend.segments[1].line.endsWith('98.00 37.00')).toBe(true);
  expect(gpuLoadTrend(rows.slice(0,-1),'a').tip).toBe(3);
  expect(gpuLoadTrend([rows[0],rows.at(-1)],'a').peak).toBe(0);
  expect(gpuLoadTrend([...rows,{at:362000,values:[]}],'a').tip).toBeNull();
  expect(gpuLoadTrend(rows,'absent')).toEqual({segments:[],peak:null,tip:null});
 });
 it('shows 30-second means in the overview and preserves a brief spike in the peak and detailed trace',()=>{
  const gpu = sample().gpus[0];
  const rows = Array.from({length:121}, (_,i)=>({
   at:5000+i*3000,values:[{uuid:gpu.uuid,utilization:i===25 ? 100 : i%2 ? 40 : 20}]
  }));
  const trend = gpuLoadTrend(rows,gpu.uuid);
  expect(trend.segments).toHaveLength(1);
  const line = trend.segments[0].line;
  expect(line).toMatch(/^M5\.60 26\.80h0\.01/);
  expect(line.match(/ C/g)).toHaveLength(12);
  expect(line).toContain('21.60 24.76'); // The bin with the spike averages 36%.
  expect(line.endsWith('98.00 30.20')).toBe(true);
  expect(trend.tip).toBeCloseTo(30.2);
  expect(trend.peak).toBe(100);
  const raw = nvtopPaths(rows,gpu).gpu;
  expect(raw.match(/ H/g)).toHaveLength(120);
  expect(raw).toContain('H125.00 V0.00');
 });
 it('keeps missing samples inside one averaging interval as gaps',()=>{
  const rows = [30,null,50,50].map((value,i)=>({
   at:1000+i*3000,values:value===null ? [] : [{uuid:'a',utilization:value}]
  }));
  const {segments} = gpuLoadTrend(rows,'a');
  expect(segments).toHaveLength(2);
  expect(segments[0].line).toBe('M95.60 26.80h0.01');
  expect(segments[1].line.startsWith('M97.20 20.00')).toBe(true);
 });
 it('breaks both traces across a sampler outage',()=>{
  const gpu=sample().gpus[0];
  const points=[1000,4000,34000].map(at=>({at,values:[{uuid:gpu.uuid,utilization:90,memoryUsedMiB:2048}]}));
  const paths=nvtopPaths(points,gpu);
  for(const line of [paths.gpu,paths.memory]){expect(line.match(/M/g)).toHaveLength(2);expect(line.match(/H/g)).toHaveLength(1);}
 });
 it('merges multi-GPU processes without doubling CPU/RAM and retains per-card memory',()=>{const a=sample().gpus[0],b={...a,index:1,uuid:'GPU-b',processes:[{...a.processes[0],memoryMiB:2048}]},rows=gpuProcesses([a,b]);expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({memoryMiB:12288,cpuPercent:120,ramMiB:2048});expect(rows[0].gpus).toHaveLength(2);expect(visibleProcesses(rows,{gpu:'1',search:'train.py'})[0].memoryMiB).toBe(2048);expect(visibleProcesses(rows,{gpu:'3'})).toHaveLength(0);});
 it('separates PID reuse and keeps unavailable data distinct from zero',()=>{const g=sample().gpus[0];expect(gpuProcesses([g,{...g,index:1,processes:[{...g.processes[0],startTicks:11}]}])).toHaveLength(2);expect(memory(null)).toBe('—');expect(percent(null)).toBe('—');expect(percent(0)).toBe('0%');});
 it('leaves gaps in history rather than drawing invented values',()=>{expect(trendPath([{at:1,value:0},{at:2,value:null},{at:3,value:50}])).toBe('M0.0,44.0  M240.0,24.0');expect(trendPath([{at:1,value:50}])).toBe('');});
});

// @ts-expect-error Browser-native source selection.
import {gpuStatusReader} from '../ui/lib/gpu-status.js';
describe('GPU status endpoint selection',()=>{
 const origin='https://gpu.example',route='/amb/api/gpu/status',config='/amb/static/assets/gpu-endpoint.json';
 const signal=new AbortController().signal;
 afterEach(()=>vi.unstubAllGlobals());
 it('keeps the public origin through live samples and transient errors',async()=>{
  vi.stubGlobal('location',new URL(origin));
  const fetcher=vi.fn().mockResolvedValueOnce(Response.json({history:[]})).mockResolvedValueOnce(new Response(null,{status:503})).mockResolvedValueOnce(Response.json({history:[]}));
  vi.stubGlobal('fetch',fetcher);
  const read=gpuStatusReader();await read(signal);await expect(read(signal)).rejects.toThrow('503');await read(signal);
  expect(fetcher.mock.calls.map(([url])=>url)).toEqual([origin+route,origin+route,origin+route]);
 });
 it('retains a working standalone endpoint and rediscovers the public route after failure',async()=>{
  vi.stubGlobal('location',new URL(origin));
  const alternate=origin+':7777'+route;
  const fetcher=vi.fn().mockResolvedValueOnce(new Response(null,{status:404})).mockResolvedValueOnce(Response.json({port:7777})).mockResolvedValueOnce(Response.json({history:[]})).mockResolvedValueOnce(Response.json({history:[]})).mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(Response.json({history:[]}));
  vi.stubGlobal('fetch',fetcher);
  const read=gpuStatusReader();await read(signal);await read(signal);await expect(read(signal)).rejects.toThrow('offline');await read(signal);
  expect(fetcher.mock.calls.map(([url])=>url)).toEqual([origin+route,config,alternate,alternate,alternate,origin+route]);
 });
});
