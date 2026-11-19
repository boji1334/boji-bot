import {afterEach,describe,it,expect,vi} from 'vitest';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
// @ts-expect-error Native connector module.
import {watchConnectorTick} from '../connector/watchdog.mjs';
import {connectorBundle} from '../src/workspaces/bundle.js';
const roots:string[]=[];afterEach(()=>{for(const r of roots.splice(0))fs.rmSync(r,{recursive:true,force:true});});
function setup(){const state=fs.mkdtempSync(path.join(os.tmpdir(),'boji-watchdog-'));roots.push(state);fs.writeFileSync(path.join(state,'connection.json'),'{}');return {state,launch:vi.fn(async()=>{}),probe:vi.fn(async()=>false),processAlive:()=>false};}
describe('connector watchdog',()=>{
 it('ships the supervisor required by the Windows login launcher',()=>{expect(connectorBundle(process.cwd()).includes(Buffer.from('watchdog.mjs'))).toBe(true);});
 it('starts the installed connector when the login supervisor first starts',async()=>{const o=setup();expect(await watchConnectorTick({...o,initial:true})).toBe('restarted');expect(o.launch).toHaveBeenCalledTimes(1);});
 it('leaves an explicit stop stopped',async()=>{const o=setup();expect(await watchConnectorTick(o)).toBe('manually-stopped');expect(o.launch).not.toHaveBeenCalled();});
 it('restarts a crashed process but never creates a duplicate running connector',async()=>{const o=setup();fs.writeFileSync(path.join(o.state,'running.json'),JSON.stringify({pid:1234}));expect(await watchConnectorTick(o)).toBe('restarted');o.launch.mockClear();expect(await watchConnectorTick({...o,processAlive:()=>true})).toBe('reconnecting');expect(o.launch).not.toHaveBeenCalled();});
 it('lets the live connector handle its own disconnected transport',async()=>{const o=setup();fs.writeFileSync(path.join(o.state,'running.json'),JSON.stringify({pid:1234}));expect(await watchConnectorTick({...o,probe:async()=>true})).toBe('running');expect(o.launch).not.toHaveBeenCalled();});
 it('accepts an explicit start request after a manual stop',async()=>{const o=setup();fs.writeFileSync(path.join(o.state,'watchdog-start'),'start');expect(await watchConnectorTick(o)).toBe('restarted');expect(fs.existsSync(path.join(o.state,'watchdog-start'))).toBe(false);});
});
