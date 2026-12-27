import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error Native browser module.
import { followChatEvents } from '../ui/lib/chat-stream.js';

afterEach(() => vi.useRealTimers());
function fixture({ turnId = 'original', idleMs = 45_000 }: { turnId?: string; idleMs?: number } = {}) {
  const ac = new AbortController(), win = new EventTarget(), doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const connections: any[] = [], events: any[] = [];
  const start = vi.fn((signal: AbortSignal) => ({ signal, method: 'POST' }));
  const resume = vi.fn((id: string, signal: AbortSignal) => ({ signal, id, method: 'GET' }));
  const read = vi.fn(async (request: any, handlers: any, progress: any) => {
    events.push({ request, handlers, progress });
    await new Promise<void>(resolve => {
      request.signal.addEventListener('abort', () => resolve(), { once: true });
      if (request.signal.aborted) resolve();
    });
  });
  const handlers = { connection: (s: any) => connections.push(s), done: vi.fn(), error: vi.fn(), snapshot: vi.fn() };
  const run = (waitForWake = false) => followChatEvents({ start, resume, read, handlers, signal: ac.signal, turnId, idleMs, window: win, document: doc, waitForWake });
  return { ac, win, doc, start, resume, read, events, connections, handlers, run };
}
describe('recovering live chat without replaying work', () => {
  it('reconnects a stream with no bytes, even if the socket stays open', async () => {
    vi.useFakeTimers(); const f = fixture(), result = f.run();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(f.connections.at(-1)).toMatchObject({ state: 'retrying', reason: 'timeout', attempt: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.start).toHaveBeenCalledTimes(1); expect(f.resume).toHaveBeenCalledWith('original', expect.any(AbortSignal));
    f.events.at(-1).handlers.done({ ended: true }); await result;
    expect(vi.getTimerCount()).toBe(0);
  });
  it('heartbeat bytes keep long thinking and compaction alive without cancelling work', async () => {
    vi.useFakeTimers(); const f = fixture(), result = f.run();
    for (let i = 0; i < 20; i++) { await vi.advanceTimersByTimeAsync(15_000); f.events[0].progress(); }
    expect(f.start).toHaveBeenCalledTimes(1); expect(f.resume).not.toHaveBeenCalled();
    expect(f.events[0].request.signal.aborted).toBe(false);
    f.events[0].handlers.done({}); await result; expect(vi.getTimerCount()).toBe(0);
  });
  it('uses the acknowledged server turn after a POST disconnect, once only', async () => {
    vi.useFakeTimers(); const f = fixture({ turnId: '' });
    f.read.mockImplementationOnce(async (req, h) => { h.input({ id: 'accepted' }); throw new TypeError('offline'); });
    const result = f.run(); await vi.advanceTimersByTimeAsync(1000);
    expect(f.resume.mock.calls[0][0]).toBe('accepted'); expect(f.start).toHaveBeenCalledTimes(1);
    f.events[0].handlers.done({}); await result;
  });
  it('leaves unknown delivery for inspection instead of replaying the prompt', async () => {
    vi.useFakeTimers(); const f = fixture({ turnId: '' }); f.read.mockRejectedValueOnce(new TypeError('offline before acknowledgement'));
    await expect(f.run()).rejects.toMatchObject({ name: 'ChatDeliveryUnknownError', message: 'offline before acknowledgement' });
    expect(f.resume).not.toHaveBeenCalled(); expect(f.start).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
  });
  it('does not interrupt a POST awaiting acknowledgement when tab or network state changes', async () => {
    vi.useFakeTimers(); const f = fixture({ turnId: '' }), result = f.run();
    f.win.dispatchEvent(new Event('online')); f.doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(100); expect(f.events[0].request.signal.aborted).toBe(false); expect(f.resume).not.toHaveBeenCalled();
    f.events[0].handlers.input({ id: 'accepted' }); f.events[0].handlers.done({}); await result; expect(f.start).toHaveBeenCalledTimes(1);
  });
  it('treats EOF without a terminal event as a disconnect', async () => {
    vi.useFakeTimers(); const f = fixture(); f.read.mockResolvedValueOnce(undefined);
    const result = f.run(); await vi.advanceTimersByTimeAsync(1000);
    expect(f.resume).toHaveBeenCalledTimes(1); f.events[0].handlers.done({}); await result;
  });
  it('stops automatic retries at five and resumes the same turn when the page returns', async () => {
    vi.useFakeTimers(); const f = fixture(); f.read.mockRejectedValue(new TypeError('offline'));
    const result = f.run(true); await vi.advanceTimersByTimeAsync(60_001);
    expect(f.connections.filter(s => s.state === 'retrying').map(s => s.attempt)).toEqual([1,2,3,4,5]);
    expect(f.connections.at(-1)).toMatchObject({ state: 'disconnected' });
    expect(f.resume).toHaveBeenCalledTimes(5);
    f.read.mockImplementationOnce(async (_req, h) => h.done({}));
    f.win.dispatchEvent(new Event('online')); await result;
    expect(f.resume).toHaveBeenCalledTimes(6);
    expect(f.start).toHaveBeenCalledTimes(1); f.ac.abort(); await result; expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['online', 'visibilitychange'])('resynchronizes immediately on %s, and removes listeners after exit', async event => {
    vi.useFakeTimers(); const f = fixture(), result = f.run();
    (event === 'online' ? f.win : f.doc).dispatchEvent(new Event(event));
    await vi.advanceTimersByTimeAsync(0); expect(f.resume).toHaveBeenCalledTimes(1);
    expect(f.connections).toEqual([]);
    f.events.at(-1).handlers.done({}); await result;
    f.win.dispatchEvent(new Event('online')); f.doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0); expect(f.resume).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
  });
  it('aborts reconnect backoff on navigation with no terminal or failure notification', async () => {
    vi.useFakeTimers(); const f = fixture(); f.read.mockRejectedValueOnce(new TypeError('offline'));
    const result = f.run(); await vi.advanceTimersByTimeAsync(1); f.ac.abort(); await result;
    expect(f.resume).not.toHaveBeenCalled(); expect(f.handlers.error).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
  it('preserves terminal execution failures without retrying an agent operation', async () => {
    vi.useFakeTimers(); const f = fixture(), result = f.run(); f.events[0].handlers.error({ message: 'real execution failure' }); await result;
    expect(f.handlers.error).toHaveBeenCalledOnce(); expect(f.resume).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
  it('surfaces expired authentication without a reconnect loop', async () => {
    vi.useFakeTimers(); const f = fixture(); f.read.mockRejectedValue(Object.assign(new Error('login required'), { status: 401 }));
    await expect(f.run()).rejects.toThrow('login required'); expect(f.resume).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
  it('restores the original snapshot and lets an ended-while-offline turn reload history', async () => {
    vi.useFakeTimers(); const f = fixture(); f.read.mockRejectedValueOnce(new TypeError('offline'));
    const result = f.run(); await vi.advanceTimersByTimeAsync(1000);
    f.events[0].handlers.snapshot({ id: 'original', steps: [{ id: 'old', status: 'ok' }] });
    f.events[0].handlers.done({ ended: true }); await result;
    expect(f.handlers.snapshot).toHaveBeenCalledWith(expect.objectContaining({ id: 'original' }));
    expect(f.handlers.done).toHaveBeenCalledWith({ ended: true }); expect(f.connections.at(-1).state).toBe('connected');
  });
});
