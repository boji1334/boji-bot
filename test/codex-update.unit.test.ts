import{describe,it,expect,vi,afterEach}from'vitest';import fs from'node:fs';import os from'node:os';import path from'node:path';import http from'node:http';
// @ts-expect-error Native Node deployment module, shared with the entry process.
import{CodexUpdateControl,readJson,saveJson,runtimePin,newer,hostsWithChildWork}from'../deploy/codex-update-control.mjs';
// @ts-expect-error Native Node deployment module.
import{performUpdate,patchesFor,probeRuntime,probeThreadRoundTrip}from'../deploy/codex-updater-worker.mjs';
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error Native Node deployment module.
import { blockingRuns, performMacUpdate } from '../deploy/mac-update-worker.mjs';
// @ts-expect-error Native Node deployment module.
import * as orcaSync from '../deploy/orca-groups/sync.mjs';
import { createHash } from 'node:crypto';
// @ts-expect-error Native Node deployment module.
import { MacUpdateControl } from '../deploy/mac-update-control.mjs';
// @ts-expect-error Native Node deployment module.
import { probeCatalog, webFingerprint } from '../deploy/orca-groups/adapt.mjs';
const plan=JSON.parse(fs.readFileSync('deploy/codex-releases/0.169.0.json','utf8')),roots:string[]=[],servers:http.Server[]=[];
afterEach(async()=>{await Promise.all(servers.splice(0).map(s=>new Promise<void>(r=>s.close(()=>r()))));for(const root of roots.splice(0)){expect(path.dirname(root)).toBe(os.tmpdir());expect(path.basename(root).startsWith('boji-updater-')).toBe(true);fs.rmSync(root,{recursive:true,force:true});}});
function fixture(){const base=fs.mkdtempSync(path.join(os.tmpdir(),'boji-updater-'));roots.push(base);for(const area of['app','source']){const c=path.join(base,area,'connector');fs.mkdirSync(path.join(c,'codex'),{recursive:true});fs.writeFileSync(path.join(c,'codex-install.mjs'),"export const CODEX_VERSION='0.167.0';\n");fs.writeFileSync(path.join(c,'codex/package.json'),'{"original":true}');fs.writeFileSync(path.join(c,'codex/package-lock.json'),'{"originalLock":true}');const service=path.join(base,area,area==='app'?'dist/src/workspaces/service.js':'src/workspaces/service.ts');fs.mkdirSync(path.dirname(service),{recursive:true});fs.writeFileSync(service,"if(info.capabilities?.nativeCodex!=='0.167.0')throw Error('unsupported');");}fs.mkdirSync(path.join(base,'runtime'),{recursive:true});fs.writeFileSync(path.join(base,'runtime/codex-path'),'OLD-BINARY\n');fs.mkdirSync(path.join(base,'data'),{recursive:true});fs.writeFileSync(path.join(base,'data/ui-token'),'fixture-secret');fs.writeFileSync(path.join(base,'data/config.json'),'{"preserve":true}');fs.writeFileSync(path.join(base,'data/history-sentinel'),'original history');return base;}
const snapshot=()=>({busy:[] as string[],native:{default:{threadId:'original-native',sessionId:'original-alias',signature:'original-workspace'}}});
async function server(control:any){const s=http.createServer((q,r)=>void control.handle(q,r));servers.push(s);await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));return'http://127.0.0.1:'+(s.address()as any).port+'/amb/api/runtime-update';}
const request=(url:string,body?:any,extra:any={})=>fetch(url,{method:body?'POST':'GET',headers:{'x-amb-token':'fixture-secret',...(body?{'content-type':'application/json',origin:'https://bot.example'}:{}),...extra},body:body?JSON.stringify(body):undefined});
describe('Mac web integration', () => {
  it('restores both the group engine and web entry after an automatic web update fails verification', async () => {
    const base = fixture();
    const jobFile = path.join(base, 'updates/job.json');
    const pin = path.join(base, 'runtime/codex-versions/0.180.0/package/vendor/x86_64-apple-darwin/bin/codex');
    fs.writeFileSync(path.join(base, 'runtime/codex-path'), pin);
    const db = new DatabaseSync(path.join(base, 'data/anymodel.db'));
    db.exec('CREATE TABLE messages(id TEXT)');
    db.close();
    const oldTag = 'v1.4.320', nextTag = 'v1.4.321';
    const changes = [
      ['app/vendor/orca-groups/release.json', JSON.stringify({tag:oldTag, commit:'a'.repeat(40)})],
      ['app/vendor/orca-groups/engine.cjs', 'engine ' + oldTag],
      ['source/ui/lib/orca-catalog.js', 'catalog ' + oldTag],
      ['app/dist/src/web/orca-release.js', 'export const ORCA_REFERENCE_TAG = "' + oldTag + '";'],
      ['app/ui/index.html', '<html>' + oldTag + '</html>'],
    ].map(([file, original]) => {
      const target = path.join(base, file);
      fs.mkdirSync(path.dirname(target), { recursive:true });
      fs.writeFileSync(target, original);
      const old = createHash('sha256').update(original).digest('hex');
      return { file, target, old, original, bytes:Buffer.from(original.replace(oldTag, nextTag)) };
    });
    fs.mkdirSync(path.join(base, 'source/scripts'));
    fs.writeFileSync(path.join(base, 'source/scripts/build-web.mjs'), '');
    const web = { before:webFingerprint(base), catalogUrl:'/amb/static/built/catalog.js' };
    Object.assign(changes.at(-1)!, { web });
    const build = vi.spyOn(orcaSync, 'prepareGroupEngine').mockResolvedValue(changes);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const restart = vi.fn();
    const verify = vi.fn(async (_base:string, _version:string, tag:string) => {
      if (tag === nextTag) {
        for (const change of changes) expect(fs.readFileSync(change.target)).toEqual(change.bytes);
        throw Error('catalog verification failed');
      }
      for (const change of changes) expect(fs.readFileSync(change.target, 'utf8')).toBe(change.original);
    });
    try {
      saveJson(jobFile, { id:'auto-web', state:'preparing', version:['0.180.0', nextTag, nextTag].join('+') });
      await performMacUpdate(base, 'auto-web', {
        busy:async () => [], appJson:async () => ({pid:1}), restart, verify,
      });
      expect(build).toHaveBeenCalledWith(base, nextTag, expect.any(Function), oldTag);
      expect(verify).toHaveBeenNthCalledWith(1, base, '0.180.0', nextTag, nextTag, web);
      expect(verify).toHaveBeenNthCalledWith(2, base, '0.180.0', oldTag, oldTag);
      expect(restart).toHaveBeenCalledTimes(2);
      expect(readJson(jobFile)).toMatchObject({state:'rolled-back', error:expect.stringContaining('catalog verification failed')});
      expect(fs.existsSync(path.join(base, 'updates/maintenance.json'))).toBe(false);
    } finally {
      build.mockRestore();
      log.mockRestore();
    }
  });
  it('catches up a lagging web integration and follows new stable group releases without a package', () => {
    const base = fixture();
    const control = new MacUpdateControl({base, origin:'https://bot.example'});
    const pin = path.join(base,'runtime/codex-versions/0.180.0/package/vendor/x86_64-apple-darwin/bin/codex');
    fs.writeFileSync(path.join(base,'runtime/codex-path'),pin);
    const file = path.join(base,'app/dist/src/web/orca-release.js');
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'export const ORCA_REFERENCE_TAG = "v1.4.304";');
    saveJson(path.join(base,'app/vendor/orca-groups/release.json'),{tag:'v1.4.320',commit:'a'.repeat(40)});
    expect(control.selection()).toMatchObject({target:'0.180.0+v1.4.320+v1.4.320',canInstall:true});
    fs.writeFileSync(file,'export const ORCA_REFERENCE_TAG = "v1.4.320";');
    control.release.orcaLatest='v1.4.319';
    expect(control.selection().canInstall).toBe(false);
    control.release.orcaLatest='v1.4.321';
    expect(control.selection().target).toBe('0.180.0+v1.4.321+v1.4.321');
  });
  it('probes the shipped catalog and detects changes to local UI inputs during the idle wait', async () => {
    const base = fixture();
    const reference = fs.readFileSync('src/web/orca-release.ts','utf8').match(/ORCA_REFERENCE_TAG = "([^"]+)"/)![1];
    const file = path.join(base,'source/ui/catalog.mjs');
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.copyFileSync('ui/lib/orca-catalog.js',file);
    fs.mkdirSync(path.join(base,'source/scripts'));
    fs.copyFileSync('scripts/build-web.mjs',path.join(base,'source/scripts/build-web.mjs'));
    await probeCatalog(file,reference);
    await expect(probeCatalog(file,'v0.0.0')).rejects.toThrow();
    const before = webFingerprint(base);
    fs.writeFileSync(path.join(base,'source/ui/office.js'),'changed');
    expect(webFingerprint(base)).not.toBe(before);
  });
});
describe('explicit Codex update admission',()=>{
 it('treats native background descendants as busy while allowing resident RPC helpers',()=>{const hosts={bot:{pid:10}},resident=[{pid:11,parent:10,command:'/runtime/codex-code-mode-host'},{pid:12,parent:10,command:'node /app/connector/codex-mcp.mjs'}];expect(hostsWithChildWork(hosts,resident)).toEqual([]);expect(hostsWithChildWork(hosts,[...resident,{pid:13,parent:11,command:'python train.py'}])).toEqual(['bot']);});
 it('compares only stable numeric versions',()=>{expect(newer('0.169.0','0.167.0')).toBe(true);expect(newer('0.169.0','0.170.0')).toBe(false);expect(newer('0.169.0-beta','0.167.0')).toBe(false);});
 it('reading and checking versions never starts an update',async()=>{const base=fixture(),start=vi.fn(),control=new CodexUpdateControl({base,origin:'https://bot.example',plan,fetchLatest:async()=>plan.version,startWorker:start});const url=await server(control);await request(url);await control.check();const status=await(await request(url,{action:'check'})).json();expect(status).toMatchObject({current:'0.167.0',latest:'0.169.0',available:true,canInstall:true});expect(start).not.toHaveBeenCalled();expect(fs.existsSync(path.join(base,'updates/job.json'))).toBe(false);});
 it('requires authentication, exact origin, confirmation and a vetted version',async()=>{const base=fixture(),start=vi.fn(),control=new CodexUpdateControl({base,origin:'https://bot.example',plan,fetchLatest:async()=>plan.version,startWorker:start});const url=await server(control);expect((await fetch(url)).status).toBe(401);await control.check();const body={action:'install',version:plan.version,confirmation:control.nonce};expect((await request(url,body,{origin:'https://evil.example'})).status).toBe(403);expect((await request(url,{...body,confirmation:'wrong'})).status).toBe(400);expect((await request(url,{...body,version:'../../target'})).status).toBe(400);expect(start).not.toHaveBeenCalled();});
 it('accepts one confirmed update, rejects duplicates and records cancellation separately',async()=>{const base=fixture(),start=vi.fn(()=>123),control=new CodexUpdateControl({base,origin:'https://bot.example',plan,fetchLatest:async()=>plan.version,startWorker:start});const url=await server(control);await control.check();const body={action:'install',version:plan.version,confirmation:control.nonce};expect((await request(url,body)).status).toBe(202);expect((await request(url,body)).status).toBe(409);expect(start).toHaveBeenCalledTimes(1);expect((await request(url,{action:'cancel'})).status).toBe(202);expect(control.status().job.cancelRequested).toBe(true);expect(runtimePin(base)).toBe('0.167.0');});
 it('keeps an unvetted newer release visible without enabling installation',async()=>{const base=fixture(),start=vi.fn(),control=new CodexUpdateControl({base,origin:'https://bot.example',plan,fetchLatest:async()=>'0.170.0',startWorker:start});await control.check();expect(control.status()).toMatchObject({latest:'0.170.0',available:true,canInstall:false});expect(start).not.toHaveBeenCalled();});
 it('retains cached release information on network failure',async()=>{const base=fixture(),control=new CodexUpdateControl({base,origin:'https://bot.example',plan,fetchLatest:async()=>{throw Error('offline');}});control.release={latest:'0.169.0',checkedAt:1};await control.check();expect(control.status()).toMatchObject({latest:'0.169.0',checkError:'offline'});});
});
function job(base:string){const v={id:'fixture-job',version:plan.version,previous:'0.167.0',state:'preparing',percent:2};saveJson(path.join(base,'updates/job.json'),v);return v;}
const injected=(base:string)=>({base,jobId:job(base).id,plan,install:vi.fn(async()=>path.join(base,'runtime/new-codex')),probe:vi.fn(async()=>{}),snapshot:vi.fn(async()=>snapshot()),restart:vi.fn(async()=>{}),backupDatabases:vi.fn(async()=>{}),delay:vi.fn(async()=>{})});
describe('staged Codex runtime transaction',()=>{
 it('preserves native identity, configuration, history and the paired connector',async()=>{const base=fixture(),o=injected(base);await performUpdate(o);expect(readJson(path.join(base,'updates/job.json')).state).toBe('complete');expect(runtimePin(base)).toBe(plan.version);expect(o.restart).toHaveBeenCalledTimes(1);expect(fs.readFileSync(path.join(base,'data/history-sentinel'),'utf8')).toBe('original history');expect(readJson(path.join(base,'data/config.json'))).toEqual({preserve:true});expect(fs.readFileSync(path.join(base,'app/dist/src/workspaces/service.js'),'utf8')).toContain("['0.167.0','0.169.0']");expect(fs.existsSync(path.join(base,'updates/maintenance.json'))).toBe(false);});
 it('waits for busy work and can cancel without switching or restarting',async()=>{const base=fixture(),o=injected(base);o.snapshot.mockImplementation(async()=>({...snapshot(),busy:['working bot']}));o.delay.mockImplementation(async()=>{fs.writeFileSync(path.join(base,'updates/fixture-job.cancel'),'');});await performUpdate(o);expect(readJson(path.join(base,'updates/job.json')).state).toBe('cancelled');expect(runtimePin(base)).toBe('0.167.0');expect(o.restart).not.toHaveBeenCalled();});
 it('leaves the running version intact if binary or protocol probing fails',async()=>{const base=fixture(),o=injected(base);o.probe.mockRejectedValue(Error('incompatible protocol'));await performUpdate(o);expect(readJson(path.join(base,'updates/job.json')).state).toBe('failed');expect(runtimePin(base)).toBe('0.167.0');expect(o.restart).not.toHaveBeenCalled();});
 it('rechecks active turns immediately before any file mutation',async()=>{const base=fixture(),o=injected(base);o.snapshot.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(snapshot()).mockResolvedValue({...snapshot(),busy:['new turn']});await performUpdate(o);expect(readJson(path.join(base,'updates/job.json')).state).toBe('failed');expect(runtimePin(base)).toBe('0.167.0');expect(o.restart).not.toHaveBeenCalled();});
 it('restores all original runtime files after failed startup verification',async()=>{const base=fixture(),o=injected(base);o.restart.mockRejectedValueOnce(Error('new startup failed')).mockResolvedValue(undefined);await performUpdate(o);expect(readJson(path.join(base,'updates/job.json')).state).toBe('rolled-back');expect(runtimePin(base)).toBe('0.167.0');expect(o.restart).toHaveBeenCalledTimes(2);expect(fs.readFileSync(path.join(base,'runtime/codex-path'),'utf8')).toBe('OLD-BINARY\n');expect(readJson(path.join(base,'app/connector/codex/package.json'))).toEqual({original:true});expect(fs.existsSync(path.join(base,'updates/maintenance.json'))).toBe(false);});
 it('rolls back if a native thread or workspace identity changes',async()=>{const base=fixture(),o=injected(base);o.snapshot.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(snapshot()).mockResolvedValue({...snapshot(),native:{default:{threadId:'wrong',sessionId:'original-alias',signature:'original-workspace'}}});await performUpdate(o);expect(readJson(path.join(base,'updates/job.json')).state).toBe('rolled-back');expect(runtimePin(base)).toBe('0.167.0');});
});


describe('Codex 0.169.1 release compatibility',()=>{
 it('uses the vetted current release by default without starting installation',async()=>{
  const base=fixture(),start=vi.fn(),control=new CodexUpdateControl({base,origin:'https://bot.example',fetchLatest:async()=>'0.169.1',startWorker:start});
  await control.check();expect(control.status()).toMatchObject({current:'0.167.0',latest:'0.169.1',target:'0.169.1',canInstall:true});expect(start).not.toHaveBeenCalled();
 });
 it('preserves paired older connectors through sequential updates and repeated application',()=>{
  const base=fixture(),current=JSON.parse(fs.readFileSync('deploy/codex-releases/0.169.1.json','utf8'));
  for(const [file,data] of patchesFor(base,plan))fs.writeFileSync(file,data);
  for(const [file,data] of patchesFor(base,current))fs.writeFileSync(file,data);
  expect(runtimePin(base)).toBe('0.169.1');
  for(const area of ['app','source']){
   const file=path.join(base,area,area==='app'?'dist/src/workspaces/service.js':'src/workspaces/service.ts');
   const code=fs.readFileSync(file,'utf8');for(const version of ['0.167.0','0.169.0','0.169.1'])expect(code).toContain(version);
   expect(code).toContain('.includes(info.capabilities?.nativeCodex)');
  }
  const repeated=patchesFor(base,current);for(const [file,data] of repeated)expect(data.equals(fs.readFileSync(file))).toBe(true);
  expect(fs.readFileSync(path.join(base,'data/history-sentinel'),'utf8')).toBe('original history');
 });
});


describe('offline native resume probe',()=>{
 it('reports a rejected startup option immediately and removes the isolated home',async()=>{
  const base = fixture();
  const current = job(base);
  const launch = () => ({
   command: process.execPath,
   args: ['-e', 'console.error("unknown configuration field `legacy_option`"); process.exitCode = 1'],
   env: process.env,
  });
  await expect(probeRuntime(process.execPath,base,current,launch)).rejects.toThrow(/提前退出.*initialize.*legacy_option/);
  expect(fs.readdirSync(path.join(base,'updates'))).toEqual(['job.json']);
 },5000);
 it('materializes only a probe item before resuming a lazily persisted native thread',async()=>{
  const calls:any[]=[];let persisted=false;
  const call=vi.fn(async(method:string,params:any)=>{calls.push({method,params});
   if(method==='thread/start')return{thread:{id:'probe-only-thread'}};
   if(method==='thread/inject_items'){expect(params.threadId).toBe('probe-only-thread');persisted=true;return{};}
   if(method==='thread/resume'){expect(persisted).toBe(true);return{thread:{id:'probe-only-thread'}};}
   throw Error('Unexpected model or protocol request');
  });
  await probeThreadRoundTrip(call,'/isolated/probe');
  expect(calls.map(c=>c.method)).toEqual(['thread/start','thread/inject_items','thread/resume']);
  expect(calls[1].params.items).toHaveLength(1);expect(JSON.stringify(calls[1])).toContain('No model turn requested.');
 });
});

it('only skips unstarted queued tasks owned by an explicitly paused Bot during an update', () => {
 const db = new DatabaseSync(':memory:');
 try {
  db.exec(`
   CREATE TABLE bots(id TEXT, settings TEXT);
   CREATE TABLE tasks(id TEXT, bot_id TEXT);
   CREATE TABLE runs(id TEXT, task_id TEXT, rule_id TEXT, bot_id TEXT, state TEXT, started_at INTEGER);
   CREATE TABLE group_background_jobs(job TEXT);
   INSERT INTO bots VALUES ('p','{"paused":true}'), ('a','{"paused":false}'), ('u','{}');
   INSERT INTO tasks VALUES ('t','p'),('active','a'),('unknown','u');
   INSERT INTO group_background_jobs VALUES ('t');
   INSERT INTO runs VALUES ('waiting','t','','p','queued',0),('started','t','','p','queued',1),
    ('running','t','','p','running',1),('settling','t','','p','settling',1),
    ('other','active','','a','queued',0),('unknown','unknown','','u','queued',0),
    ('rule','','rule','p','running',1),('ended','active','','a','ended',1);
  `);
  expect(blockingRuns(db).map((row: {id: string})=>row.id).sort()).toEqual([
   'other','rule','running','settling','started','unknown',
  ]);
  db.exec("UPDATE bots SET settings = '{}' WHERE id = 'p'");
  expect(blockingRuns(db)).toContainEqual(expect.objectContaining({id:'waiting',enrolled:1}));
 } finally { db.close(); }
});
