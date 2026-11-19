import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import{execFile}from'node:child_process';import{promisify}from'node:util';import{fileURLToPath}from'node:url';
import{readJson,saveJson,runtimePin,runtimeSnapshot,appJson}from'./codex-update-control.mjs';
const exec=promisify(execFile),sleep=ms=>new Promise(r=>setTimeout(r,ms)),here=path.dirname(fileURLToPath(import.meta.url));
const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function binaryAt(prefix){return path.join(prefix,'node_modules/@openai/codex-native/vendor/x86_64-apple-darwin/bin/codex');}
export function patchesFor(base,plan){
 const changes=new Map(),version=plan.version,old=runtimePin(base);
 for(const area of ['app','source']){
  const install=path.join(base,area,'connector/codex-install.mjs'),text=fs.readFileSync(install,'utf8');const next=text.replace(/CODEX_VERSION\s*=\s*['"]\d+\.\d+\.\d+['"]/,`CODEX_VERSION='${version}'`);if(next===text&&old!==version)throw Error('运行时版本入口不匹配');changes.set(install,Buffer.from(next));
  changes.set(path.join(base,area,'connector/codex/package.json'),Buffer.from(JSON.stringify({name:'boji-native-codex-runtime',private:true,version:'1.0.0',dependencies:{'@openai/codex':version}},null,2)+'\n'));
  changes.set(path.join(base,area,'connector/codex/package-lock.json'),Buffer.from(JSON.stringify(plan.lock,null,2)+'\n'));
  // During rollout retain the existing paired Windows connector as well as the
  // tested new protocol version. Never re-pair or move its workspace.
  const service=path.join(base,area,area==='app'?'dist/src/workspaces/service.js':'src/workspaces/service.ts');let code=fs.readFileSync(service,'utf8');
  if(!/^\d+\.\d+\.\d+$/.test(version))throw Error('运行时版本格式无效');
  const gate=/info\.capabilities\?\.nativeCodex\s*!==\s*['"]0\.167\.0['"]/g;
  const vetted=/!\[([\s'"\d.,]+)\]\.includes\(info\.capabilities\?\.nativeCodex\)/g;
  let matched=false;
  const replacement=values=>{matched=true;const versions=[...new Set([...values,'0.167.0',version])];return `![${versions.map(v=>"'"+v+"'").join(',')}].includes(info.capabilities?.nativeCodex)`;};
  code=code.replace(gate,()=>replacement([])).replace(vetted,(_all,list)=>replacement([...list.matchAll(/['"](\d+\.\d+\.\d+)['"]/g)].map(m=>m[1])));
  if(!matched)throw Error('连接器兼容性入口已改变');
  changes.set(service,Buffer.from(code));
 }
 return changes;
}
export async function installRuntime(base,plan){
 const prefix=path.join(base,'runtime','native-codex-'+plan.version),pkg=plan.lock.packages['node_modules/@openai/codex-darwin-x64'];
 if(!pkg?.integrity?.startsWith('sha512-')||!pkg.resolved.startsWith('https://registry.npmjs.org/@openai/codex/-/codex-'))throw Error('发布校验信息不完整');
 const node=path.join(base,'runtime/node/bin/node'),npm=path.resolve(path.dirname(fs.realpathSync(node)),'../lib/node_modules/npm/bin/npm-cli.js');if(!fs.existsSync(npm))throw Error('更新所需的 npm 运行时缺失');
 if(!fs.existsSync(binaryAt(prefix))){
  fs.mkdirSync(prefix,{recursive:true,mode:0o700});const {optional,...required}=pkg,manifest={name:'boji-native-codex-runtime',private:true,version:'1.0.0',dependencies:{'@openai/codex-native':'npm:@openai/codex@'+pkg.version}};
  saveJson(path.join(prefix,'package.json'),manifest);saveJson(path.join(prefix,'package-lock.json'),{name:manifest.name,version:'1.0.0',lockfileVersion:3,requires:true,packages:{'':manifest,'node_modules/@openai/codex-native':required}});
  await exec(node,[npm,'ci','--ignore-scripts','--no-audit','--no-fund','--prefix',prefix],{timeout:300000,maxBuffer:2*1024*1024,env:{...process.env,PATH:path.dirname(node)+':/usr/bin:/bin'}});
 }
 const binary=binaryAt(prefix),v=await exec(binary,['--version'],{timeout:15000});if(v.stdout.trim()!=='codex-cli '+plan.version)throw Error('新版运行时版本验证失败');return binary;
}
export async function probeThreadRoundTrip(call,home){
 // Native 0.169 persists a new rollout lazily. Materialize a probe-only item
 // before resume; this sends no turn/start and never requests a model.
 const started=await call('thread/start',{cwd:home,model:'probe',approvalPolicy:'never',sandbox:'read-only'});const id=started.thread?.id;if(!id)throw Error('新版会话创建验证失败');await call('thread/inject_items',{threadId:id,items:[{type:'message',role:'developer',content:[{type:'input_text',text:'Offline compatibility probe. No model turn requested.'}]}]});const resumed=await call('thread/resume',{threadId:id,excludeTurns:true});if(resumed.thread?.id!==id)throw Error('新版会话恢复验证失败');
}
export async function probeRuntime(binary,base,job){
 const home=path.join(base,'updates','probe-'+job.id);fs.mkdirSync(home,{recursive:true,mode:0o700});fs.writeFileSync(path.join(home,'config.toml'),'model_provider="probe"\nmodel="probe"\nweb_search="disabled"\n[features]\nhooks=true\ncode_mode=false\ncode_mode_host=true\nplugins=false\n[model_providers.probe]\nname="Offline compatibility probe"\nbase_url="http://127.0.0.1:9/v1"\nwire_api="responses"\n',{mode:0o600});
 const{spawn}=await import('node:child_process'),{createInterface}=await import('node:readline');const child=spawn(binary,['app-server','--listen','stdio://','-c','bypass_hook_trust=true'],{cwd:home,env:{...process.env,CODEX_HOME:home},stdio:['pipe','pipe','pipe']});let sequence=0;const pending=new Map();let errors='';child.stderr.on('data',d=>errors=(errors+d).slice(-2000));const rl=createInterface({input:child.stdout});rl.on('line',line=>{let m;try{m=JSON.parse(line);}catch{return;}if(pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error('新版协议验证失败')):p.resolve(m.result);}});child.on('error',()=>{for(const p of pending.values())p.reject(Error('新版运行时启动失败'));});
 const call=(method,params)=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error('新版协议验证超时'));},20000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,method,params})+'\n');});
 try{const init=await call('initialize',{clientInfo:{name:'boji-update-probe',version:'1'},capabilities:{experimentalApi:true,requiredHumanApproval:true}});if(!String(init.userAgent).includes(job.version))throw Error('新版初始化信息不匹配');child.stdin.write('{"method":"initialized"}\n');await probeThreadRoundTrip(call,home);}
 finally{for(const p of pending.values())clearTimeout(p.timer);pending.clear();child.stdin.end();await Promise.race([new Promise(r=>child.once('exit',r)),sleep(1000)]);if(child.exitCode===null)child.kill('SIGTERM');rl.close();}
}
async function restartBot(base){
 const{stdout}=await exec('/usr/sbin/lsof',['-t','-iTCP:3600','-sTCP:LISTEN'],{timeout:5000});const pid=Number(stdout.trim());if(!Number.isInteger(pid)||pid<2)throw Error('Bot 主服务进程核对失败');process.kill(pid,'SIGTERM');await sleep(1500);
 for(let i=0;i<60;i++){try{await appJson(base,'/bots');return;}catch{await sleep(1000);}}throw Error('更新后的 Bot 启动验证超时');
}
async function backupNativeDatabases(base,backup){
 const python=path.join(base,'runtime/python/bin/python3');await exec(python,['-c',`import pathlib,sqlite3,json,shutil\nb=pathlib.Path(${JSON.stringify(base)});out=pathlib.Path(${JSON.stringify(backup)})\nfor p in [b/'data/anymodel.db',*(b/'data/dsh').rglob('*.sqlite')]:\n if p.is_file():\n  target=out/'databases'/p.relative_to(b);target.parent.mkdir(parents=True,exist_ok=True);src=sqlite3.connect('file:'+str(p)+'?mode=ro',uri=True);dest=sqlite3.connect(target);src.backup(dest);dest.close();src.close()\nfor p in (b/'data').rglob('codex-sessions.json'):\n target=out/'sessions'/p.relative_to(b);target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(p,target)\n`],{timeout:120000});
}
async function rollbackProduction(base,backup,restoreFiles){
 const flag=path.join(base,'migration/production.enabled');if(!fs.existsSync(flag))throw Error('Bot 启动标识发生变化');const enabled=fs.readFileSync(flag);fs.unlinkSync(flag);
 try{
  let stopped=false;for(let i=0;i<150;i++){try{await exec('/usr/sbin/lsof',['-t','-iTCP:3600','-iTCP:3601','-iTCP:3602','-iTCP:3603','-sTCP:LISTEN'],{timeout:2000});}catch{stopped=true;break;}await sleep(200);}if(!stopped)throw Error('等待旧服务退出超时');await sleep(1000);
  restoreFiles();await exec(path.join(base,'runtime/python/bin/python3'),['-c',`import pathlib,shutil\nb=pathlib.Path(${JSON.stringify(base)});backup=pathlib.Path(${JSON.stringify(backup)})\nfor root in [backup/'databases/data/dsh',backup/'sessions/data']:\n if root.exists():\n  for saved in root.rglob('*'):\n   if not saved.is_file():continue\n   relative=saved.relative_to(backup/'databases')if 'databases' in saved.relative_to(backup).parts else saved.relative_to(backup/'sessions');target=b/relative\n   assert target.is_relative_to(b/'data')\n   target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(saved,target)\n   if target.suffix=='.sqlite':\n    for suffix in ['-wal','-shm']:pathlib.Path(str(target)+suffix).unlink(missing_ok=True)\n`],{timeout:120000});
 }finally{fs.writeFileSync(flag,enabled,{mode:0o600});}
 let ready=false;for(let i=0;i<60;i++){try{await appJson(base,'/bots');ready=true;break;}catch{await sleep(1000);}}if(!ready)throw Error('原版本启动未获确认');await appJson(base,'/bots/default/skills');const native=await appJson(base,'/bots/default/native');if(native.version!==runtimePin(base))throw Error('原引擎恢复未获确认');
}
function sameThreads(before,after){return Object.entries(before.native).every(([id,n])=>{const a=after.native[id];return a&&a.threadId===n.threadId&&a.sessionId===n.sessionId&&a.signature===n.signature;});}
export async function performUpdate({base,jobId,plan,install=installRuntime,probe=probeRuntime,snapshot=()=>runtimeSnapshot(base),restart=()=>restartBot(base),backupDatabases,delay=sleep}={}){
 const file=path.join(base,'updates/job.json'),job=readJson(file);if(!job||job.id!==jobId||job.version!==plan.version||job.state!=='preparing')throw Error('更新请求状态不匹配');
 const backup=path.join(base,'backups','codex-update-'+job.id),hold=path.join(base,'updates/maintenance.json');let held=false,applied=false;const originals=new Map();
 const update=(state,percent,extra={})=>{const current=readJson(file);if(current?.id!==job.id)throw Error('更新请求已被替换');saveJson(file,{...current,...extra,state,percent,updatedAt:Date.now()});};
 const cancelled=()=>fs.existsSync(path.join(base,'updates',job.id+'.cancel'));
 try{
  const binary=await install(base,plan);if(cancelled()){update('cancelled',0);return;}
  await probe(binary,base,job);if(cancelled()){update('cancelled',0);return;}
  const changes=patchesFor(base,plan);changes.set(path.join(base,'runtime/codex-path'),Buffer.from(binary+'\n'));
  update('waiting',30);let clear=0;
  // Waiting is durable and expires after a day. Never interrupt an active turn,
  // child tool, approval or continuing goal to make an update finish sooner.
  for(let i=0;i<8640;i++){
   if(cancelled()){update('cancelled',0);return;}
   const state=await snapshot();update('waiting',30,{busy:state.busy});clear=state.busy.length?0:clear+1;
   if(clear>=2)break;if(i===8639)throw Error('等待任务结束超过一天，请确认任务状态后重试');await delay(10000);
  }
  if(fs.existsSync(hold))throw Error('已有维护操作，请稍后重试');saveJson(hold,{owner:job.id,reason:'user-requested-codex-update'});held=true;
  const before=await snapshot();if(before.busy.length)throw Error('有新任务开始，更新已停止，当前版本保持不变');if(cancelled()){update('cancelled',0);return;}
  fs.mkdirSync(backup,{recursive:true,mode:0o700});for(const target of changes.keys()){const relative=path.relative(base,target);if(relative.startsWith('..')||path.isAbsolute(relative))throw Error('更新路径校验失败');const raw=fs.readFileSync(target);originals.set(target,raw);const saved=path.join(backup,'files',relative);fs.mkdirSync(path.dirname(saved),{recursive:true,mode:0o700});fs.writeFileSync(saved,raw,{mode:0o600});}
  const configuration=Object.fromEntries(['config.json','ui-token'].map(n=>[n,digest(path.join(base,'data',n))]));saveJson(path.join(backup,'snapshot.json'),{native:before.native,configuration,previous:job.previous,target:job.version});
  update('backing-up',45);await (backupDatabases?backupDatabases():backupNativeDatabases(base,backup));const latest=await snapshot();if(latest.busy.length||!sameThreads(before,latest))throw Error('会话状态发生变化，当前版本保持不变');
  update('switching',65);applied=true;for(const[target,data]of changes){fs.writeFileSync(target+'.update-next',data,{mode:0o600});fs.renameSync(target+'.update-next',target);}await restart();update('verifying',85);
  const after=await snapshot();if(!sameThreads(before,after)||Object.entries(configuration).some(([n,h])=>digest(path.join(base,'data',n))!==h)||runtimePin(base)!==job.version)throw Error('升级后的会话与配置核对未通过');
  // Read-only discovery starts an idle native host and verifies the actual
  // app-server handshake; it sends no prompt and starts no model task.
  if(install===installRuntime){await appJson(base,'/bots/default/skills');const native=await appJson(base,'/bots/default/native');if(native.version!==job.version)throw Error('线上执行引擎版本验证未通过');}
  update('complete',100,{busy:[],error:null,backup});
 }catch(error){
  console.error(error.stack||String(error));if(applied){update('rolling-back',90);try{const restoreFiles=()=>{for(const[target,data]of originals){fs.writeFileSync(target+'.rollback-next',data,{mode:0o600});fs.renameSync(target+'.rollback-next',target);}};if(install===installRuntime)await rollbackProduction(base,backup,restoreFiles);else{restoreFiles();await restart();}update('rolled-back',0,{error:'新版验证未通过，已恢复原版本',busy:[]});}catch(e){console.error(e.stack||String(e));update('failed',0,{error:'自动恢复未获确认，请查看更新日志',busy:[]});}}
  else update('failed',0,{error:error.message?.slice(0,300)||'更新准备失败，当前版本保持不变',busy:[]});
 }finally{if(held&&readJson(hold)?.owner===job.id)fs.unlinkSync(hold);}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),base=args[args.indexOf('--base')+1],jobId=args[args.indexOf('--job')+1];const plan=readJson(path.join(here,'codex-releases/0.169.1.json'));
 if(!base||!jobId||!path.isAbsolute(base))throw Error('更新启动参数无效');await performUpdate({base,jobId,plan});
}
