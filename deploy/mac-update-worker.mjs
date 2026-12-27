import fs from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import http from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {DatabaseSync,backup as backupDb} from 'node:sqlite';
import {appJson,readJson,saveJson,runtimeSnapshot,newer,hostsWithChildWork} from './codex-update-control.mjs';
import {probeRuntime} from './codex-updater-worker.mjs';
import {reference,orcaPackage,groupsVersion} from './mac-update-control.mjs';
import {prepareGroupEngine} from './orca-groups/sync.mjs';
import {webFingerprint} from './orca-groups/adapt.mjs';
import {installedVersion,prepareNative} from './mac-native-package.mjs';

const exec=promisify(execFile);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const hash=file=>fs.existsSync(file)?crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'):null;
const backendModules = [
  'account/model-info', 'agent/codex', 'agent/host', 'agent/manager', 'app',
  'core/runtime', 'custom-providers', 'llm/client', 'store/db',
  'web/group-service', 'web/orca-release', 'web/server',
];
const backendFiles = new Set(backendModules.flatMap(name => [
  'app/dist/src/'+name+'.js', 'source/src/'+name+'.ts',
]));
function write(file,bytes){
  const next=file+'.'+crypto.randomUUID()+'.next';
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(next,bytes,{mode:0o600});
  fs.renameSync(next,file);
}
function checkedFiles(base,pack){
  if(!pack)return [];
  assert.equal(pack.manifest.from,reference(base),'Orca 适配包基线不匹配');
  const changes=pack.manifest.files.map(({file,before,after})=>{
    if(typeof file!=='string'||file.split('/').some(s=>!s||s==='.'||s==='..'||s.includes('\\'))||
       (!/^(?:app|source)\/ui\//.test(file) && !backendFiles.has(file)))throw Error('Orca 更新路径不匹配');
    const target=path.join(base,file),source=path.join(pack.dir,file);
    assert.equal(hash(source),after,'适配包文件校验失败 '+file);
    const old=hash(target);
    if(old===after)return null;
    assert.equal(old,before,'线上文件已发生变化 '+file);
    return {file,target,source,old};
  }).filter(Boolean);
  return changes.sort((a,b)=>Number(a.file==='app/ui/index.html')-Number(b.file==='app/ui/index.html'));
}
export function blockingRuns(db) {
  // TaskService holds paused jobs in SQLite until the owner resumes them.
  // Only a never-started, explicitly paused task can survive this restart as-is.
  return db.prepare(`
    SELECT r.id, r.task_id, r.rule_id, r.bot_id,
      EXISTS(SELECT 1 FROM group_background_jobs j WHERE j.job = r.task_id) AS enrolled
    FROM runs r LEFT JOIN bots b ON b.id = r.bot_id
    WHERE r.state IN ('running','queued','settling')
      AND NOT (r.state = 'queued' AND r.started_at IS 0 AND r.task_id <> '' AND r.rule_id IS ''
        AND EXISTS(SELECT 1 FROM tasks t WHERE t.id = r.task_id AND t.bot_id = r.bot_id)
        AND CASE WHEN json_valid(b.settings) THEN json_type(b.settings, '$.paused') IS 'true' ELSE 0 END)
  `).all();
}
async function busy(base,permitted){
  const [state,groups,agent]=await Promise.all([runtimeSnapshot(base),appJson(base,'/groups'),appJson(base,'/agent?office=1')]);
  const db=new DatabaseSync(path.join(base,'data/anymodel.db'),{readOnly:true});
  try{
    const rows=blockingRuns(db);
    const others=rows.filter(r=>!r.enrolled||!permitted.includes(r.task_id));
    const found=new Set();
    const covered=new Set(rows.filter(r=>r.enrolled&&permitted.includes(r.task_id)).map(r=>r.bot_id));
    const {stdout}=await exec('/bin/ps',['-axo','pid=,ppid=,args='],{maxBuffer:8*1024*1024,timeout:5000});
    const processes=stdout.split('\n').map(line=>line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean)
      .map(m=>({pid:Number(m[1]),parent:Number(m[2]),command:m[3]}));
    const children=new Set(hostsWithChildWork(agent.hosts||{},processes));
    for(const id of new Set([...agent.busy,...Object.keys(agent.background||{}),...Object.keys(agent.hosts||{}),...Object.keys(state.native)])){
      const host=agent.hosts?.[id];
      if(!covered.has(id)&&(agent.busy.includes(id)||agent.background?.[id]>0||host?.activeTurns>0||state.native[id]?.running||children.has(id)))found.add('Bot '+id);
    }
    for(const r of others)found.add('任务 '+(r.task_id || r.rule_id || r.id));
    if(db.prepare("select 1 from group_turn_deliveries where state in ('queued','started') limit 1").get())found.add('群聊消息派发');
    for(const g of groups.groups)if(g.running||g.queued?.length)found.add(g.name||g.id);
    if(agent.attention>0||db.prepare("select count(*) n from approvals where status='pending' and (expires_at=0 or expires_at>?)").get(Date.now()).n)found.add('待处理审批');
    if(db.prepare("select count(*) n from group_collaborations where status='active'").get().n)found.add('团队协作');
    try {await exec('/usr/sbin/lsof',['-anP','-iTCP:3601','-sTCP:ESTABLISHED','-t'],{timeout:5000});found.add('远程终端');}catch(e){if(e.code!==1)throw e;}
    return [...found];
  }finally{db.close();}
}
async function restart(oldPid){
  await exec('/bin/launchctl',['kill','SIGTERM','gui/'+process.getuid()+'/com.boji.bot-restored']);
  for(let i=0;i<90;i++){
    await sleep(800);
    try{const r=await fetch('http://127.0.0.1:3600/',{signal:AbortSignal.timeout(1500)});if(r.status<500){
      const d=await appJson(oldPid.base,'/diagnostics');
      if(d.pid && d.pid!==oldPid.pid && d.gateway?.state==='running')return d.pid;
    }}catch{}
  }
  throw Error('等待 Bot 重启超时');
}
async function verify(base,version,tag,groupsTag,web){
  assert.equal(installedVersion(base),version);
  assert.equal(reference(base),tag);
  const [bots,groups]=await Promise.all([appJson(base,'/bots'),appJson(base,'/groups')]);
  assert(bots.bots.length>0);
  const {native}=await runtimeSnapshot(base);
  // Opening a dormant host can resume its goal. Prefer an existing handshake
  // or an idle Bot with no goal and leave explicitly paused Bots alone.
  const eligible=bots.bots.filter(b=>!b.settings?.paused && !native[b.id]?.goalStatus);
  const bot=eligible.find(b=>native[b.id]?.version===version) || eligible[0];
  if (bot) {
    const route='/bots/'+encodeURIComponent(bot.id);
    await appJson(base,route+'/skills');
    const n=await appJson(base,route+'/native');
    assert.equal(n.version,version,'线上 Codex 握手版本不匹配');
  } else {
    await probeMacRuntime(base,fs.readFileSync(path.join(base,'runtime/codex-path'),'utf8').trim(),version);
  }
  assert(Array.isArray(groups.groups));
  assert.equal(groupsVersion(base),groupsTag);
  assert.equal(groups.orcaGroups,groupsTag,'服务加载的 Orca 群聊引擎版本不匹配');
  const engine=readJson(path.join(base,'app/vendor/orca-groups/release.json'));
  assert(groups.groups.every(group=>group.orcaView===engine.sha256),'群聊页面与引擎版本不匹配');
  const token=fs.readFileSync(path.join(base,'data/ui-token'),'utf8').trim();
  const host=new URL(readJson(path.join(base,'migration/public.json')).origin).host;
  const served=url=>new Promise((resolve,reject)=>{
    const request=http.get({host:'127.0.0.1',port:3609,path:url,headers:{host,cookie:'amb_token='+token}},res=>{
      const chunks=[];res.on('data',d=>chunks.push(d));res.on('error',reject);
      res.on('end',()=>res.statusCode===200?resolve(Buffer.concat(chunks)):reject(Error('网页检查 HTTP '+res.statusCode)));
    });
    request.setTimeout(10000,()=>request.destroy(Error('网页验证超时')));request.on('error',reject);
  });
  const html=(await served('/')).toString('utf8');
  const entry=html.match(/src="(\/amb\/static\/built\/app-[A-Z0-9]+\.js)"/)?.[1];
  assert(entry && fs.existsSync(path.join(base,'app/ui',entry.slice(12))),'网页入口缺失');
  assert.equal(html,fs.readFileSync(path.join(base,'app/ui/index.html'),'utf8'),'网页入口未生效');
  assert.equal(crypto.createHash('sha256').update(await served(entry)).digest('hex'),hash(path.join(base,'app/ui',entry.slice(12))),'网页脚本未生效');
  if (web) {
    const catalog = await served(web.catalogUrl);
    assert.equal(crypto.createHash('sha256').update(catalog).digest('hex'),
      hash(path.join(base,'app/ui',web.catalogUrl.slice(12))), '网页模型适配未生效');
    assert(catalog.includes('data-orca-catalog') && catalog.includes('"' + tag + '"'), '网页模型适配版本不匹配');
  }
  return {version,tag,orcaGroups:groupsTag,entry,catalog:web?.catalogUrl,bots:bots.bots.length,groups:groups.groups.length};
}
async function probeMacRuntime(base, binary, version) {
  const {codexLaunch}=await import(pathToFileURL(path.join(base,'app/connector/codex-runtime.mjs')));
  await probeRuntime(binary,base,{id:crypto.randomUUID(),version},codexLaunch);
}
export async function performMacUpdate(base,id,host = { busy, restart, verify, appJson }) {
  const directory=path.join(base,'updates'),jobFile=path.join(directory,'job.json'),job=readJson(jobFile);
  assert(job?.id===id && job.state==='preparing');
  const match=/^(\d+\.\d+\.\d+)\+(v\d+\.\d+\.\d+)\+(v\d+\.\d+\.\d+)$/.exec(job.version);
  assert(match,'更新目标格式无效');
  const [,version,tag,groupsTag]=match, old=installedVersion(base),oldTag=reference(base);
  const oldGroups=groupsVersion(base);
  assert(groupsTag===oldGroups||newer(groupsTag.slice(1),oldGroups.slice(1)));
  assert(version===old||newer(version,old));
  assert(tag===oldTag||newer(tag.slice(1),oldTag.slice(1)));
  const pack=tag!==oldTag?orcaPackage(base,tag):null;
  const autoWeb = tag !== oldTag && !pack;
  assert(!autoWeb || tag === groupsTag, 'Orca 网页与群聊目标版本不一致');
  const gate=path.join(directory,'maintenance.json'),restore=path.join(base,'backups','web-update-'+id);
  const applied=[];
  let held=false,switched=false;
  const update=(state,percent,extra={})=>{
    const current=readJson(jobFile);
    assert.equal(current.id,id);
    saveJson(jobFile,{...current,state,percent,updatedAt:Date.now(),...extra});
  };
  const cancelled=()=>fs.existsSync(path.join(directory,id+'.cancel'));
  try{
    const changes=checkedFiles(base,pack);
    if(old!==version){
      const binary=await prepareNative(base,version,pct=>update('preparing',2+pct,{step:'下载并校验 Codex'}));
      update('preparing',28,{step:'验证会话创建和恢复'});
      await probeMacRuntime(base,binary,version);
      const pointer=path.join(base,'runtime/codex-path');
      changes.unshift({file:'runtime/codex-path',target:pointer,bytes:binary+'\n',old:hash(pointer)});
    }
    if(groupsTag!==oldGroups || autoWeb){
      const upstream=await prepareGroupEngine(base,groupsTag,(pct,step)=>update('preparing',pct,{step}),autoWeb ? oldTag : undefined);
      if (autoWeb) changes.push(...upstream);
      else changes.unshift(...upstream);
    }
    // Web updates drain active work. A one-off maintenance job can name recoverable tasks.
    const permitted=readJson(path.join(directory,id+'.permitted-tasks.json'),[]);
    let lastBusy=null;
    for(;;){
      if(cancelled()){update('cancelled',0);return;}
      const names=await host.busy(base,permitted);
      if(!names.length){
        try{fs.writeFileSync(gate,JSON.stringify({owner:id}),{flag:'wx',mode:0o600});held=true;}
        catch(e){if(e.code!=='EEXIST')throw e;names.push('其他维护操作');}
        if(held){
          const racing=await host.busy(base,permitted);
          if(!racing.length)break;
          fs.unlinkSync(gate);held=false;names.push(...racing);
        }
      }
      if(JSON.stringify(names)!==lastBusy){lastBusy=JSON.stringify(names);update('waiting',38,{busy:names,step:'等待进行中的任务'});}
      await sleep(3000);
    }
    if(cancelled()){update('cancelled',0);return;}
    update('backing-up',48,{busy:[],step:'备份会话和当前版本'});
    fs.mkdirSync(restore,{recursive:true,mode:0o700});
    const db=new DatabaseSync(path.join(base,'data/anymodel.db'),{readOnly:true});
    try{await backupDb(db,path.join(restore,'anymodel.db'));}finally{db.close();}
    for(const change of changes){
      assert.equal(hash(change.target),change.old,'线上文件已变化');
      if(change.old)write(path.join(restore,change.file),fs.readFileSync(change.target));
    }
    const racing=await host.busy(base,permitted);
    if(racing.length)throw Error('有新任务开始，请重试。'+racing.join(' / '));
    assert.equal(groupsVersion(base),oldGroups,'群聊引擎已发生变化，请刷新后重试');
    assert.equal(reference(base),oldTag,'网页基线已发生变化，请刷新后重试');
    const before=await host.appJson(base,'/diagnostics');
    const web = changes.at(-1)?.web;
    if (autoWeb) assert.equal(webFingerprint(base), web?.before, '等待更新期间网页源码已变化，请重试');
    for (const change of changes) assert.equal(hash(change.target), change.old, '切换前文件已变化 ' + change.file);
    update('switching',65,{step:'切换引擎和网页版'});
    for(const change of changes){
      write(change.target,change.bytes??fs.readFileSync(change.source));
      applied.push(change);
    }
    switched=true;
    await host.restart({base,pid:before.pid});
    update('verifying',88,{step:'检查线上引擎、群聊和网页入口'});
    const verified=await host.verify(base,version,tag,groupsTag,web);
    if (autoWeb) {
      for (const change of changes) assert.equal(hash(change.target), crypto.createHash('sha256').update(change.bytes).digest('hex'), change.file);
    }
    update('complete',100,{verified,busy:[],error:null,step:'更新完成'});
  }catch(error){
    console.error(error.stack);
    if(applied.length || switched){
      update('rolling-back',90,{step:'恢复上一版本'});
      try{
        for(const change of applied.reverse()){
          if(change.old)write(change.target,fs.readFileSync(path.join(restore,change.file)));
          else if(!change.file.startsWith('app/ui/built/'))fs.unlinkSync(change.target);
        }
        let pid;try{pid=(await host.appJson(base,'/diagnostics')).pid;}catch{}
        await host.restart({base,pid});
        await host.verify(base,old,oldTag,oldGroups);
        update('rolled-back',0,{error:'已恢复上一版本。'+error.message.slice(0,180)});
      }catch(e){console.error(e.stack);update('failed',0,{error:'恢复验证失败。'+e.message.slice(0,180)});}
    }else update('failed',0,{error:error.message.slice(0,220)});
  }finally{if(held&&readJson(gate)?.owner===id)fs.unlinkSync(gate);}
}


if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2), base=args[args.indexOf('--base')+1], id=args[args.indexOf('--job')+1];
  assert(path.isAbsolute(base) && /^[a-f0-9-]{36}$/.test(id));
  try { await performMacUpdate(base,id); }
  catch(e) {
    const file=path.join(base,'updates/job.json'),job=readJson(file);
    if(job?.id===id)saveJson(file,{...job,state:'failed',error:e.message.slice(0,220),updatedAt:Date.now()});
    console.error(e.stack);process.exitCode=1;
  }
}
