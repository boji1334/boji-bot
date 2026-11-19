import fs from 'node:fs';import http from 'node:http';import path from 'node:path';
import {attachGoalActions} from './goal-actions.js';
const dataDir=process.env.AMB_DATA_DIR||'/data',token=fs.readFileSync(path.join(dataDir,'ui-token'),'utf8').trim();
const allowedOrigin=process.env.AMB_GOAL_ORIGIN;
if(!allowedOrigin||new URL(allowedOrigin).origin!==allowedOrigin)throw Error('An exact app origin is required');
const server=http.createServer((_q,r)=>r.writeHead(404).end());
const control=attachGoalActions(server,{directory:process.env.AMB_GOAL_QUEUE_DIR||'/queue',upstream:process.env.AMB_GOAL_UPSTREAM||'http://boji1334yd-bot:3600',token,allowedOrigin});
server.listen(Number(process.env.AMB_GOAL_PORT||3602),'127.0.0.1',()=>console.log('Goal control ready'));
const close=()=>{control.close();server.close(()=>process.exit(0));};process.once('SIGTERM',close);process.once('SIGINT',close);
