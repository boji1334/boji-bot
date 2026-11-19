import fs from 'node:fs';import http from 'node:http';import path from 'node:path';
import {GpuMonitor,gpuHandler} from './gpu-monitor.js';
const dataDir=process.env.AMB_DATA_DIR||'/data',token=fs.readFileSync(path.join(dataDir,'ui-token'),'utf8').trim(),allowedOrigin=process.env.AMB_GPU_ORIGIN;
if(!allowedOrigin||new URL(allowedOrigin).origin!==allowedOrigin)throw Error('An exact app origin is required');
const monitor=new GpuMonitor({dataDir,token,allowedOrigin,cacheDir:process.env.AMB_GPU_CACHE_DIR});
const handler=gpuHandler(monitor,{token,allowedOrigin});
const server=http.createServer((q,r)=>{if(q.url==='/healthz'&&q.method==='GET'){r.setHeader('cache-control','no-store');r.writeHead(monitor.view().state==='live'?200:503).end('gpu-monitor');return;}handler(q,r);});
server.listen(Number(process.env.AMB_GPU_PORT||3603),'127.0.0.1',()=>console.log('GPU monitor service ready'));
const close=()=>{monitor.close();server.close(()=>process.exit(0));};process.once('SIGTERM',close);process.once('SIGINT',close);
