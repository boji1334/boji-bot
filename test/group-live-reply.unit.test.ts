import { describe, expect, it } from 'vitest';
// @ts-expect-error Browser-native modules.
import { groupAssistant, mergeGroupSnapshot, mergeGroupTurn } from '../ui/lib/group-live-reply.js';
// @ts-expect-error Browser-native modules.
import { reduceLiveReply } from '../ui/lib/live-reply.js';
// @ts-expect-error Browser-native modules.
import { liveReplyEntries } from '../ui/lib/reply-process.js';

const boot = { id: 'web-turn', botId: 'main', conversationId: 'main:web:group:test', startedAt: 100, text: '' };
const step = (id: string, at: number, title = 'bash') => ({ id, at, title, kind: 'tool', status: 'running' });
const keys = (item: unknown) => liveReplyEntries(item, { separateOperations: true }).map((row: { key: string }) => row.key);

describe('group live activity', () => {
  it('retains previously observed positions on a legacy reconnect and repeated turn frame', () => {
    const a = step('first', 110);
    const b = step('second', 130);
    let [item] = mergeGroupSnapshot([], [boot]);
    item = reduceLiveReply(item, 'activity', a);
    item = reduceLiveReply(item, 'interim', { text: 'Interim', at: 120 });
    item = reduceLiveReply(item, 'activity', b);
    const snapshot = { ...boot, interim: ['Interim'], steps: [a, { ...b, status: 'ok', updatedAt: 150, output: 'done' }] };
    let list = mergeGroupSnapshot([item], [snapshot]);
    list = mergeGroupTurn(list, { ...snapshot, turnId: boot.id });
    expect(list).toHaveLength(1);
    expect(keys(list[0])).toEqual(['operation:first', 'note:0', 'operation:second']);
    expect(list[0].activity[1]).toMatchObject({ timelineAt: 130, status: 'ok', output: 'done' });
  });

  it('matches native text resumed from a legacy snapshot with the group routing envelope', () => {
    const message = { turnId: 'native', id: 'message', at: 120, version: 1, phase: 'commentary', text: 'Plan', status: 'streaming' };
    const snapshot = { ...boot, assistantMessages: [message], steps: [step('command', 130)] };
    const [resumed] = mergeGroupSnapshot([], [snapshot]);
    const next = reduceLiveReply(resumed, 'assistant', groupAssistant({ ...message, turnId: boot.id, version: 2, text: undefined, offset: 4, delta: ' next' }));
    expect(next.assistantMessages).toMatchObject([{ id: 'message', text: 'Plan next', version: 2 }]);
    expect(keys(next)).toEqual(['assistant:120:message', 'operation:command']);
  });

  it('keeps separate same-kind tool rows at their original positions after completion', () => {
    const input = { ...boot, activity: [step('lookup-1', 125, 'web_search'), step('lookup-2', 130, 'web_search')] };
    const first = reduceLiveReply(input, 'activity', { ...input.activity[0], status: 'ok', updatedAt: 140 });
    const finished = reduceLiveReply(first, 'activity', { ...input.activity[1], status: 'error', updatedAt: 150 });
    expect(keys(input)).toEqual(keys(first));
    expect(keys(finished)).toEqual(['operation:lookup-1', 'operation:lookup-2']);
    expect(liveReplyEntries(finished, { separateOperations: true }).map((row: any) => row.group.status)).toEqual(['ok', 'error']);
  });
});
