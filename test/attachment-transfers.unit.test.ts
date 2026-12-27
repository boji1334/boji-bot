import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error This browser-native module has no TypeScript declarations.
import { beginTransfer, observeTransfer, transferProgress } from '../ui/lib/attachment-transfers.js';
const file = (name: string) => ({file: new File([name], name)});
function gate() { let resolve!: () => void; const promise = new Promise<void>(r => {resolve = r}); return {resolve, promise}; }
const tick = () => new Promise<void>(r => setTimeout(r, 0));

describe('conversation attachment transfers', () => {
  it('shares two network slots across groups and chats, and keeps the attachment order on completion', async () => {
    const a = beginTransfer('chat:one', [file('a1'),file('a2')]), b = beginTransfer('group:one',[file('b1'),file('b2')]);
    const gates = new Map<string, ReturnType<typeof gate>>(); let active = 0, peak = 0;
    const send = async (f: File) => { const g = gate(); gates.set(f.name,g); peak = Math.max(peak,++active); await g.promise; active--; return {id:f.name}; };
    const ar = a.upload(send), br = b.upload(send); await tick(); expect([...gates.keys()]).toEqual(['a1','a2']);
    gates.get('a2')!.resolve(); await tick(); expect([...gates.keys()]).toEqual(['a1','a2','b1']); gates.get('b1')!.resolve(); await tick(); gates.get('b2')!.resolve();
    expect(await br).toEqual(['b1','b2']); gates.get('a1')!.resolve(); expect(await ar).toEqual(['a1','a2']);expect(peak).toBe(2);
    expect(beginTransfer('chat:one',[file('more')])).toBeNull(); b.finish(); a.finish(); expect(transferProgress('chat:one')).toBeNull();
  });
  it('keeps a job when its last view detaches, and only notifies the new view when the original send settles', async () => {
    const key='group:nav',old=vi.fn(),fresh=vi.fn(); const detach=observeTransfer(key,old);const job=beginTransfer(key,[file('a')]);detach(); const oldCalls=old.mock.calls.length;
    await job.upload(async (f: File, _signal: AbortSignal, progress: (p: object)=>void) => { progress({loaded:f.size});return {id:'one'}; });
    expect(transferProgress(key)).toMatchObject({done:1,total:1});expect(old).toHaveBeenCalledTimes(oldCalls);const off=observeTransfer(key,fresh);job.finish(true);
    expect(fresh).toHaveBeenCalledWith(null,true);const next=beginTransfer(key,[file('new')]);job.finish();expect(transferProgress(key)).not.toBeNull();next.finish();off();
  });
  it('rejects the whole batch and aborts its sibling if one file fails', async () => {
    const g=gate(),job=beginTransfer('group:failure',[file('wait'),file('fail')]);let aborted=false;
    const result=job.upload((f: File, signal: AbortSignal) => f.name==='fail' ? g.promise.then(()=>{throw Error('invalid upload')}) : new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(signal.reason)},{once:true})));
    const rejected=expect(result).rejects.toThrow('invalid upload');await tick();g.resolve();await rejected;expect(aborted).toBe(true);job.finish();
  });
});
