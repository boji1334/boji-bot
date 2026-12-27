import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error Browser-native module.
import { liveTurnStatus } from '../ui/lib/work-progress.js';
// @ts-expect-error Browser-native module.
import { reduceLiveReply } from '../ui/lib/live-reply.js';

const startedAt = 10_000;
const base = { startedAt, text: '', inputAcknowledged: true };
const answer = { id: 'answer', turnId: 'native-turn', phase: 'final_answer', status: 'complete', text: '这是已显示的答案。', at: 20_000, updatedAt: 21_000, version: 1 };
const model = { id: 'model', kind: 'model', title: 'fixture model', status: 'running', at: startedAt };
const tool = { id: 'tool', kind: 'tool', title: 'bash', status: 'running', at: 15_000, updatedAt: 17_000, outputPreview: 'old output\n\x1b[32mepoch 2/200\x1b[0m\n' };
const status = (patch = {}, now = 22_000, flags = {}) => liveTurnStatus({ ...base, ...patch }, flags, now);

describe('bottom turn status based on live evidence', () => {
  it('distinguishes submitting, received/waiting, and actual streamed text', () => {
    expect(status({ inputAcknowledged: false }).state).toBe('sending');
    expect(status({ activity: [model] }).state).toBe('waitingFirst');
    expect(status({ assistantMessages: [{ ...answer, status: 'streaming' }] }).state).toBe('streaming');
    expect(status({ text: 'partial', textUpdatedAt: 21_000 }).state).toBe('streaming');
  });
  it('reports a real operation and output even while a model is also open', () => {
    expect(status({ activity: [tool, model] })).toMatchObject({ state: 'operation', stepMs: 7_000, output: 'epoch 2/200' });
  });
  it('shows model reconnection until new text or actual tool work appears', () => {
    const retry = { kind: 'retry', status: 'error', title: 'Model reconnecting', at: 19_000 };
    expect(status({ activity: [model, retry] }).state).toBe('modelRetry');
    expect(status({ activity: [model, retry], assistantMessages: [answer] }).state).toBe('waitingEnd');
    expect(status({ activity: [model, retry, tool] }).state).toBe('operation');
  });
  it('shows a complete answer without interpreting an open turn as ongoing thinking', () => {
    const snapshot = reduceLiveReply(base, 'snapshot', { id: 'turn', text: '', startedAt, assistantMessages: [answer], steps: [model] });
    expect(status(snapshot).state).toBe('waitingEnd');
    expect(status(snapshot, 141_000)).toMatchObject({ state: 'endUncertain', silentFor: 120_000 });
    expect(status({ nativeReplies: [{ id: 'native', text: 'Saved answer', at: 20_000 }] }).state).toBe('waitingEnd');
  });
  it('does not reuse the old final flag after a new reply or command begins', () => {
    expect(status({ assistantMessages: [answer], activity: [{ ...tool, at: 21_500 }] }).state).toBe('operation');
    expect(status({ assistantMessages: [answer, { ...answer, id: 'next', status: 'streaming', at: 21_500, updatedAt: 21_500 }] }).state).toBe('streaming');
    expect(status({ assistantMessages: [answer], activity: [{ ...model, at: 21_500 }] }).state).toBe('waitingFirst');
  });
  it('does not confuse a live turn, last known operation, or a running step timer with new evidence', () => {
    expect(status({ activity: [{ ...tool, status: 'ok', ms: 1_000 }] }).state).toBe('waitingNext');
    expect(status({ activity: [{ ...tool, ms: 999_999 }] }, 140_000)).toMatchObject({ state: 'uncertain', silentFor: 123_000 });
    expect(status({ activity: [model] }, 140_000).state).toBe('uncertain');
    expect(status({ activity: [tool] }, 22_000, { reconnecting: true }).state).toBe('reconnecting');
    expect(status({ activity: [tool] }, 22_000, { awaitingUser: true }).state).toBe('awaitingUser');
    expect(status({ activity: [tool] }, 22_000, { stopping: true }).state).toBe('stopping');
  });
  it('keeps the last actual update time across a repeated event and a matching reconnect snapshot', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(20_000);
      const finished = reduceLiveReply(base, 'text', { text: 'final', final: true });
      vi.setSystemTime(150_000);
      const repeated = reduceLiveReply(finished, 'text', { text: 'final', final: true });
      const reattached = reduceLiveReply(repeated, 'snapshot', { startedAt, text: 'final' });
      expect(status(reattached, Date.now()).state).toBe('endUncertain');
      const newSnapshot = reduceLiveReply(repeated, 'snapshot', { startedAt, text: 'different' });
      expect(status(newSnapshot, Date.now()).state).toBe('uncertain');
    } finally { vi.useRealTimers(); }
  });
});
