/** Exercises the downloaded ZIP and real npm installation without changing autostart or user credentials. */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { inspectRuntime, setupRuntime } from '../connector/install-runtime.mjs';
import { connectorBundle } from '../dist/src/workspaces/bundle.js';
const base=fs.mkdtempSync(path.resolve('build/connector-install-'));
const extracted=path.join(base,'解压 test'),state=path.join(base,'state');fs.mkdirSync(extracted);
const zip=connectorBundle(process.cwd(),{server:'https://fixture.invalid'});fs.writeFileSync(path.join(base,'connector.zip'),zip);
let offset=0,count=0;
while(zip.readUInt32LE(offset)===0x04034b50){const length=zip.readUInt32LE(offset+18),names=zip.readUInt16LE(offset+26),extra=zip.readUInt16LE(offset+28),name=zip.subarray(offset+30,offset+30+names).toString(),start=offset+30+names+extra;const file=path.join(extracted,name);assert.ok(file.startsWith(extracted+path.sep));fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,zip.subarray(start,start+length));offset=start+length;count++;}
const child=spawn(process.execPath,[path.join(extracted,'cli.mjs'),'setup','--state',state,'--lang','zh-CN'],{stdio:['ignore','pipe','pipe'],windowsHide:true});let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});
assert.equal(code,0,stderr);assert.equal(stdout,'');assert.ok(!stderr.includes('\x1b'));
const manifest=JSON.parse(fs.readFileSync(path.join(extracted,'runtime/node_modules/@deepseek-ai/dsh/package.json')));assert.equal(manifest.version,'0.2.1-rc.4');assert.ok(fs.existsSync(path.join(extracted,'runtime/node_modules/@deepseek-ai/dsh-sdk-client/package.json')));
assert.ok(!fs.existsSync(path.join(state,'connection.json'))&&!fs.existsSync(path.join(state,'start-hidden.vbs')));
assert.equal(inspectRuntime(path.join(extracted,'runtime')).ready,true);
const before=fs.readFileSync(path.join(state,'setup.log'),'utf8');
const reuseStarted=Date.now();await setupRuntime(path.join(extracted,'runtime'),state,{npmCli:path.join(base,'npm-must-not-run.mjs')});
const reuseMs=Date.now()-reuseStarted,after=fs.readFileSync(path.join(state,'setup.log'),'utf8');
assert.ok(after.slice(before.length).includes('reused without npm'));
const report={ok:true,files:count,realNpmInstall:true,repeatSetupReusedRuntime:true,reuseMs,unicodeAndSpacePaths:true,noCredentialsCreated:true,noAutostartChanged:true,runtimeVersion:manifest.version,base};fs.writeFileSync('build/connector-real-setup-report.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
