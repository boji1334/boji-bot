import { afterEach, beforeEach, expect, it } from 'vitest';
import { Store, groupPeer } from '../src/store/db.js';
import { GroupChats } from '../src/core/groups.js';
import { installedOrcaGroups } from '../src/core/orca-group.js';
import { TaskService, type TaskServiceOptions } from '../src/tasks/service.js';
import { until } from './helpers.js';
// @ts-expect-error The deployment probe is also executed by plain Node on the Mac.
import { probeGroups, probeCoordinator, probeRenderer } from '../deploy/orca-groups/probe.mjs';

import { OrcaCoordinator } from '../src/core/orca-coordinator.js';

it('requires a working Orca picker, group labels and peer event view on updates', async () => {
  expect(await probeRenderer(installedOrcaGroups.engine)).toBe(true);
  await expect(probeRenderer({})).rejects.toThrow();
});

it('verifies the native coordinator at the same update boundary as the group engine', async () => {
  expect(await probeCoordinator(OrcaCoordinator, installedOrcaGroups.engine)).toBe(true);
});

interface Run { bot: string; text: string; files: string[]; source: number; turn: number; finish(reply: string): void }
let store: Store, group: string, chats: GroupChats, runs: Run[];
function connect() {
  return new GroupChats({ store, runTurn: (bot, _room, text, files, source) => new Promise(resolve => {
    runs.push({ bot, text, files, source, turn: Number(/本轮 room_turn=(\d+)/.exec(text)?.[1]), finish: resolve });
  }) });
}
beforeEach(() => {
  store = new Store(':memory:');
  for (const id of ['a', 'b', 'c']) store.createBot({ id, name: id.toUpperCase() });
  group = store.createGroup('组', ['a', 'b', 'c']).id;
  runs = [];
  chats = connect();
});
afterEach(() => { chats.suspend(); store.close(); });
async function next(index: number) {
  await until(() => !!runs[index]);
  return runs[index];
}
async function idle() {
  await until(() => !chats.isRunning(group));
  expect(store.db.prepare('SELECT count(*) n FROM group_turn_asks').get()?.n).toBe(0);
}
function ask(run: Run, to: string, message: string) {
  return chats.sendPeer(group, run.bot, { room_turn: run.turn, to, message, type: 'question' });
}

it('passes the same fan-out, single synthesis, quoted mention and stop gates as an upgrade', async () => {
  expect(await probeGroups({ Store, GroupChats, orca: installedOrcaGroups })).toMatchObject({ tag: installedOrcaGroups.tag });
});

it('waits for nested answers and hands the final result back to the original requester once', async () => {
  await chats.post(group, '@A first', ['original.png']);
  (await next(0)).finish('/ask @B：查第一项');
  const middle = await next(1);
  expect(ask(middle, 'C', 'verify-2').text).toBeTruthy();
  middle.finish('delegated @C');
  const last = await next(2);
  expect(last.text).toContain('verify-2');
  last.finish('verified by C');
  const inner = await next(3);
  expect(inner.text).toContain('verified by C');
  inner.finish('B confirmed 42');
  const outer = await next(4);
  expect(outer.text).toContain('B confirmed 42');
  expect(outer.files).toEqual(['original.png']);
  outer.finish('complete');
  await idle();
  expect(runs.map(r => r.bot)).toEqual(['a', 'b', 'c', 'b', 'a']);
});

it('isolates an older handoff and its attachments from an unrelated concurrent post', async () => {
  const source = await chats.post(group, '@A one', ['one.png']);
  const lead = await next(0);
  await chats.post(group, '@C unrelated', ['unrelated.png']);
  const concurrent = await next(1);
  lead.finish('check-here @B 帮我核对' + '字'.repeat(35000));
  const peer = await next(2);
  expect(peer.source).toBe(source);
  expect(peer.text).toContain('check-here');
  expect(peer.text).not.toContain('unrelated');
  expect(peer.files).toEqual(['one.png']);
  peer.finish('ok');
  concurrent.finish('other');
  await idle();
});

it('does not mark replies read while the requester is busy on another turn', async () => {
  await chats.post(group, '@A verify');
  const first = await next(0);
  ask(first, 'B', 'review');
  const peer = await next(1);
  first.finish('sent');
  await chats.post(group, '@A unrelated');
  const busy = await next(2);
  expect(busy.bot).toBe('a');
  peer.finish('peer result');
  const events = () => store.listGroupMessages(group).map(m => m.groupPeerEvent?.kind);
  await until(() => events().includes('answersQueued'));
  expect(events()).not.toContain('answers');
  busy.finish('done');
  const resumed = await next(3);
  expect(resumed.text).toContain('peer result');
  expect(events()).toContain('answers');
  expect(events()).not.toContain('answersQueued');
  resumed.finish('summary');
  await idle();
});

it('holds the batch open during dispatch and carries highly escaped answers through the history limit', async () => {
  await chats.post(group, '@A verify');
  const lead = await next(0);
  expect(ask(lead, 'B', 'one').text).toBeTruthy();
  (await next(1)).finish('first-answer');
  await until(() => !chats.currentIds(group).includes('b'));
  expect(ask(lead, 'C', 'two').text).toBeTruthy();
  (await next(2)).finish('second-answer' + '\u0001'.repeat(7000));
  lead.finish('sent');
  const result = await next(3);
  expect(result.text).toContain('first-answer');
  expect(result.text).toContain('second-answer');
  result.finish('done');
  await idle();
  expect(runs).toHaveLength(4);
});

it('binds real chat tools to one bot, group and active ticket, including after stop', async () => {
  const tasks = new TaskService({ store } as TaskServiceOptions);
  tasks.groupSend = (id, bot, args) => chats.sendPeer(id, bot, args);
  const other = store.createGroup('other', ['a', 'b']).id;
  for (const id of [group, other]) {
    const conv = store.ensureConversation('a', 'web', groupPeer(id), '', 'group');
    store.setAgentSession(conv.id, 'a', id);
  }
  await chats.post(group, '@A test');
  const lead = await next(0);
  const send = (sessionId: string, botId = 'a', room_turn = lead.turn) => tasks.chatTool({
    botId, sessionId, op: 'group_send', args: { room_turn, type: 'handoff', to: 'B', message: 'ticket-only' },
  });
  expect((await send(other)).error).toBeTruthy();
  expect((await send(group, 'c')).error).toBeTruthy();
  expect((await send(group, 'a', lead.turn - 1)).error).toBeTruthy();
  expect((await send(group)).text).toBeTruthy();
  const peer = await next(1);
  expect(peer.text).toContain('ticket-only');
  chats.stop(group, 'a');
  expect((await send(group)).error).toBeTruthy();
  lead.finish('@C stale');
  peer.finish('ok');
  await idle();
  expect(runs).toHaveLength(2);
});

it('resumes queued peer work once after restart and retires a departed requester', async () => {
  await chats.post(group, '@A audit');
  const lead = await next(0);
  ask(lead, 'B', 'started');
  ask(lead, 'C', 'queued-only');
  await next(1);
  chats.suspend();
  lead.finish('partial');
  runs[1].finish('partial');
  chats = connect();
  chats.recover();
  const queued = await next(2);
  expect(queued.text).toContain('queued-only');
  store.updateGroup(group, { members: ['b', 'c'] });
  queued.finish('completed');
  await idle();
  expect(runs.map(r => r.bot)).toEqual(['a', 'b', 'c']);
});
