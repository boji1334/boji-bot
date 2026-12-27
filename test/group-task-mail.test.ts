import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { Store } from '../src/store/db.js';
import { TaskService, type TaskNotification } from '../src/tasks/service.js';
import { GroupWeb } from '../src/web/group-service.js';
import { LiveTurns } from '../src/web/live.js';
import type { App } from '../src/app.js';

let root: string, db: Store, tasks: TaskService, web: GroupWeb, group: string, sessionId: string, taskId: string;
const steer = vi.fn(async (_bot: string, _session: string, _id: string, _text: string) => false);
const prompts: { id: string; sessionId: string; text: string }[] = [];
const peers: { bot: string; text: string; reply: (text: string) => void }[] = [];
const waitFor = (condition: () => boolean) => vi.waitFor(() => expect(condition()).toBe(true), { interval: 5, timeout: 3000 });

function boot(progressPollMs = 60_000, maxBackground = 4) {
  db = new Store(join(root, 'db.sqlite'));
  tasks = new TaskService({
    store: db, defaultModel: () => 'fixture', progressPollMs, maxBackground,
    host: {
      available: true, workspace: () => root, settings: id => db.getBot(id)!.settings,
      memoryPrefix: () => '', quiet: async () => ({ quiet: true }),
      async prompt(_, options) {
        const id = `prompt-${prompts.length}`;
        prompts.push({ id, sessionId: options.sessionId, text: options.text });
        return id;
      },
      async stop() {}, async cancel() {}, steer,
    },
  });
  const live = new LiveTurns(db);
  web = new GroupWeb({
    app: { store: db, tasks, config: { llm: { defaultModel: 'fixture' } } } as unknown as App,
    live, publicMessage: m => m, publicApproval: a => a, stopConversation: id => live.stop(id) > 0,
    async runLive(turn, event) {
      const text = event.parts[0];
      if (text.type !== 'text') throw Error('missing group input');
      const result = await new Promise<string>(reply => peers.push({ bot: turn.botId, text: text.text, reply }));
      db.addMessage(turn.conversationId, 'assistant', result);
      live.end(turn, 'done', {});
    },
  });
  web.groups.recover();
  tasks.start();
}
function shutdown() {
  web.groups.suspend();
  tasks.stop();
  db.close();
}
function event(type: string, data: object) {
  tasks.onEvent('A', sessionId, { method: 'session.event', params: { sessionId, event: { type, data, time: Date.now() } } } as TaskNotification);
}
async function begin(index: number) {
  await waitFor(() => prompts.length === index + 1);
  const { id, text } = prompts[index];
  expect(prompts[index].sessionId).toBe(sessionId);
  tasks.onEvent('A', sessionId, { method: 'session.status', params: { sessionId, status: 'running' } });
  event('turn/start', { turn: index + 1 });
  event('user/message', { id, role: 'user', content: [{ type: 'text', text }] });
  const roomTurn = Number(text.match(/原群后台协作\] 本轮 room_turn=(\d+)/)?.[1]);
  expect(roomTurn).toBeGreaterThan(0);
  return roomTurn;
}
async function end(state: 'progress' | 'done' | 'failed' = 'progress', fields: Record<string, unknown> = {}) {
  expect(tasks.report({ botId: 'A', sessionId, state, summary: state, message: state, ...fields }).error).toBeUndefined();
  event('turn/end', { turn: prompts.length, reason: { kind: 'done' } });
  tasks.onEvent('A', sessionId, { method: 'session.status', params: { sessionId, status: 'idle' } });
  await new Promise(resolve => setImmediate(resolve));
}
function assign(turn: number, to = 'B', assignment = 'check-1', botId = 'A') {
  return tasks.chatTool({ sessionId, botId, op: 'group_send', args: {
    to, type: 'question', message: '核对现有作业', room_turn: turn, assignment_id: assignment,
  } });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'boji-group-mail-'));
  prompts.length = peers.length = 0;
  steer.mockClear();
  boot();
  for (const id of ['A', 'B', 'C', 'outside']) db.createBot({ id, name: id });
  group = db.createGroup('group', ['A', 'B', 'C']).id;
  const conv = db.ensureConversation('A', 'web', 'group:' + group, 'group', 'group');
  db.addMessage(conv.peerId, 'user', '请协同核对');
  const task = tasks.create({ botId: 'A', conversationId: conv.id, title: '验收', brief: '查收回执' }).task!;
  expect(task.permission).toBe('workspace');
  sessionId = task.sessionId;
  taskId = task.id;
});
afterEach(() => { shutdown(); rmSync(root, { recursive: true, force: true }); });

it('dispatches after foreground idle, resumes the same task on a late reply and deduplicates retries across restarts', async () => {
  const turn = await begin(0);
  expect(web.groups.isRunning(group)).toBe(false);
  expect(tasks.nativeSessionConfig({ botId: 'A', sessionId }).deny).not.toContain('group_send');
  expect((await assign(turn)).text).toContain('Queued');
  expect((await assign(turn)).text).toContain('pending');
  expect((await assign(turn, 'B', 'second')).error).toBeTruthy();
  expect(tasks.report({ botId: 'A', sessionId, state: 'done' }).error).toContain('pending');
  await end();
  expect(peers.map(p => p.bot)).toEqual(['B']);
  expect(peers[0].text).toContain('核对现有作业');
  peers[0].reply('训练已完成 378 步');
  const next = await begin(1);
  expect(prompts[1].text).toContain('训练已完成 378 步');
  expect(db.listInputs(taskId).filter(i => i.kind === 'note')).toMatchObject([{ fromPerson: false }]);
  expect((await assign(turn)).error).toBeTruthy();
  expect((await assign(next)).text).toContain('closed');
  await end();
  shutdown();
  boot();
  const restored = await begin(2);
  expect((await assign(restored)).text).toContain('closed');
  expect(peers.map(p => p.bot)).toEqual(['B']);
  expect(db.listGroupMessages(group).filter(m => m.role === 'user')).toHaveLength(1);
  await end('done');
  expect(db.latestRun(taskId)?.outcome).toBe('done');
});

it('collects early and concurrent replies once without starting another foreground coordinator', async () => {
  const turn = await begin(0);
  await Promise.all([assign(turn), assign(turn, 'C')]);
  await waitFor(() => peers.length === 2);
  peers[1].reply('C receipt');
  peers[0].reply('B receipt');
  await waitFor(() => !web.groups.isRunning(group));
  expect(prompts).toHaveLength(1);
  expect(tasks.report({ botId: 'A', sessionId, state: 'done' }).error).toContain('pending');
  await end();
  await begin(1);
  for (const id of ['B', 'C']) expect(prompts[1].text.split(`${id} receipt`)).toHaveLength(2);
  await end('done');
  expect(prompts).toHaveLength(2);
  expect(peers.map(p => p.bot)).toEqual(['B', 'C']);
});

it('rejects other senders, private tasks, missing stage IDs, nonmembers and stale calls', async () => {
  const turn = await begin(0);
  for (const to of ['A', 'outside']) expect((await assign(turn, to)).error).toBeTruthy();
  expect((await assign(turn, 'B', 'stage', 'C')).error).toBeTruthy();
  expect((await assign(turn, 'B', '')).error).toBeTruthy();
  const dm = db.ensureConversation('A', 'web', 'console');
  const personal = tasks.create({ botId: 'A', conversationId: dm.id, title: 'DM', brief: 'DM' }).task!;
  expect(tasks.nativeSessionConfig({ botId: 'A', sessionId: personal.sessionId }).deny).toContain('group_send');
  db.updateGroup(group, { members: ['A', 'C'] });
  expect((await assign(turn)).error).toBeTruthy();
  db.updateGroup(group, { members: ['B', 'C'] });
  expect((await assign(turn, 'C')).error).toBeTruthy();
  expect(tasks.nativeSessionConfig({ botId: 'A', sessionId }).deny).toContain('group_send');
  await tasks.stopTask(taskId, 'owner');
  expect((await assign(turn, 'C')).error).toBeTruthy();
  expect(peers).toHaveLength(0);
});

it('drops a queued assignment when its owner stops while that peer is busy', async () => {
  const turn = await begin(0);
  await web.groups.post(group, '@B first');
  await waitFor(() => peers.length === 1);
  expect((await assign(turn)).text).toContain('Queued');
  expect(web.groups.queued(group)).toEqual(['B']);
  await tasks.stopTask(taskId, 'owner');
  peers[0].reply('first finished');
  await waitFor(() => !web.groups.isRunning(group));
  expect(peers).toHaveLength(1);
  expect(prompts).toHaveLength(1);
  expect(db.latestRun(taskId)?.outcome).toBe('stopped');
});

it('returns interrupted work to the owner for verification on restart without replaying it', async () => {
  const turn = await begin(0);
  await assign(turn);
  await waitFor(() => peers.length === 1);
  await end();
  shutdown();
  boot();
  const restored = await begin(1);
  expect(prompts[1].text).toContain('没有取得答复');
  expect((await assign(restored)).text).toContain('closed');
  expect(peers).toHaveLength(1);
});

function objective(watch = '') {
  return { source: db.latestGroupUserMessageId(group), objective: '两个数据集均通过再结束，只用开发集', watch };
}

it('reopens a completed coordinator once, persists the goal across restart and reviews negative batches automatically', async () => {
  await begin(0);
  await end('done');
  const source = db.addMessage('group:' + group, 'user', '没达标就继续优化');
  const goal = objective();
  expect(goal.source).toBe(source);
  expect(tasks.trackGroupGoal(taskId, goal).error).toBeUndefined();
  expect(tasks.trackGroupGoal(taskId, goal).text).toContain('already');
  expect(tasks.groupBackground.binding(taskId)?.source_id).toBe(source);
  await begin(1);
  expect(prompts[1].text).toContain('没达标就继续优化');
  await end('done', { summary: '15 组已封存，联合目标未通过' });
  expect(db.latestRun(taskId)?.report?.state).toBe('progress');
  expect(db.getTask(taskId)?.endedAt).toBe(0);
  shutdown();
  boot(35);
  await begin(2);
  expect(prompts[2].text).toContain('15 组已封存');
  expect(prompts[2].text).toContain(goal.objective);
  await end('failed', { handoff: 'continue', verification: '定位精度下降', next_action: '验证新的定位对照' });
  const turn = await begin(3);
  expect(prompts[3].text).toContain('验证新的定位对照');
  expect((await assign(turn, 'B', 'next-stage')).text).toContain('Queued');
  await end('done', { handoff: 'complete', verification: '仍有回执在途' });
  expect(db.latestRun(taskId)?.report?.state).toBe('progress');
  await waitFor(() => peers.length === 1);
  peers[0].reply('复验通过');
  await begin(4);
  await end('done', { handoff: 'complete', verification: '两个数据集均通过，见复验记录' });
  expect(db.latestRun(taskId)?.outcome).toBe('done');
  expect(tasks.groupBackground.goal(taskId)).toBeUndefined();
  expect(db.listTasks({ botId: 'A' })).toHaveLength(1);
  expect(peers).toHaveLength(1);
});

it('delivers the watched executor receipt once to its coordinator and never restarts the executor', async () => {
  await begin(0);
  await end('done');
  const conv = db.ensureConversation('B', 'web', 'group:' + group, 'group', 'group');
  const worker = tasks.create({ botId: 'B', conversationId: conv.id, title: '执行批次', brief: '核对现有作业' }).task!;
  await waitFor(() => prompts.length === 2);
  const p = prompts[1];
  const notify = (type: string, data: object) => tasks.onEvent('B', worker.sessionId, { method: 'session.event',
    params: { sessionId: worker.sessionId, event: { type, data, time: Date.now() } } } as TaskNotification);
  const status = (status: string) => tasks.onEvent('B', worker.sessionId, { method: 'session.status', params: { sessionId: worker.sessionId, status } } as TaskNotification);
  status('running');
  notify('turn/start', { turn: 1 });
  notify('user/message', { id: p.id, role: 'user', content: [{ type: 'text', text: p.text }] });
  expect(tasks.trackGroupGoal(taskId, objective(worker.id)).error).toBeUndefined();
  await begin(2);
  expect(prompts[2].text).toContain(worker.id);
  await end('done', { handoff: 'complete', verification: '在途时误报完成' });
  expect(db.latestRun(taskId)?.report?.state).toBe('progress');
  tasks.report({ botId: 'B', sessionId: worker.sessionId, state: 'done', summary: '未达到门槛' });
  notify('turn/end', { turn: 1, reason: { kind: 'done' } });
  status('idle');
  await begin(3);
  expect(prompts[3].text).toContain('未达到门槛');
  expect(db.listInputs(taskId).filter(i => i.text.includes('[执行器回执'))).toMatchObject([{ fromPerson: false }]);
  await end('failed', { handoff: 'pause', verification: '剩余步骤需要另行授权' });
  shutdown();
  boot();
  expect(db.listRuns({ taskId: worker.id })).toHaveLength(1);
  expect(db.latestRun(taskId)?.outcome).toBe('failed');
  expect(prompts).toHaveLength(4);
});

it('binds a goal only from a human group turn, rejects duplicate owners and honors stop', async () => {
  await begin(0);
  await end('done');
  const conv = db.getTask(taskId)!.conversationId;
  db.setAgentSession(conv, 'A', 'chat-A');
  const request = { botId: 'A', sessionId: 'chat-A', op: 'message', args: { task: taskId, text: '继续', continuous_goal: '达标才结束' } };
  expect((await tasks.chatTool(request)).error).toContain('direct user');
  await web.groups.post(group, '@A 达标才结束');
  await waitFor(() => peers.length === 1);
  expect((await tasks.chatTool(request)).error).toBeUndefined();
  await begin(1);
  expect(prompts[1].text).toContain('\n继续\n');
  expect((await tasks.chatTool({ ...request, op: 'list' })).text).toContain('达标才结束');
  expect((await tasks.chatTool({ ...request, op: 'start', args: { title: '重复任务', brief: '重新派发', continuous_goal: '达标才结束' } })).error).toContain('already');
  expect(tasks.trackGroupGoal(taskId, objective(taskId)).error).toContain('watch_task');
  const wrong = db.addMessage('group:other', 'user', '达标才结束');
  expect(tasks.trackGroupGoal(taskId, { ...objective(), source: wrong }).error).toContain('direct user');
  await tasks.stopTask(taskId, 'owner');
  expect(tasks.groupBackground.goal(taskId)).toBeUndefined();
  expect((await tasks.chatTool(request)).error).toContain('stopped');
  peers[0].reply('已停止');
  await waitFor(() => !web.groups.isRunning(group));
});

it('carries updated resource limits to the original worker on resume and blocks closure on an unresolved failure', async () => {
  await begin(0);
  await end('done');
  const conv = db.ensureConversation('B', 'web', 'group:' + group, 'group', 'group');
  const worker = tasks.create({ botId: 'B', conversationId: conv.id, title: '原执行器', brief: '已有作业只接续' }).task!;
  await waitFor(() => prompts.length === 2);
  expect(tasks.trackGroupGoal(taskId, objective(worker.id)).error).toBeUndefined();
  await begin(2);
  await end();
  const source = db.addMessage('group:' + group, 'user', '周末多方案并行');
  const next = { source, objective: '开发集达标才结束，周末四卡多方案并行，空卡补位', watch: worker.id };
  expect(tasks.trackGroupGoal(taskId, next).error).toBeUndefined();
  await begin(3);
  expect(prompts[3].text).toContain(next.objective);
  await end();
  shutdown();
  boot();
  await waitFor(() => prompts.length === 6);
  const resumed = prompts.slice(4).find(p => p.sessionId === worker.sessionId)!;
  expect(resumed.text).toContain(next.objective);
  expect(resumed.text).not.toContain('你是总目标协调者');
  expect(db.listTasks({ botId: 'B' })).toHaveLength(1);
  const workerRun = db.latestRun(worker.id)!;
  db.updateRun(workerRun.id, { state: 'ended', outcome: 'failed' });
  expect(tasks.report({ botId: 'A', sessionId, state: 'done', summary: '误报', handoff: 'complete', verification: '仅有中间结果' }).error).toBeUndefined();
  expect(db.latestRun(taskId)?.report?.state).toBe('progress');
});

it('bounds malformed reviews and surfaces a visible failure instead of a false success', async () => {
  await begin(0);
  await end('done');
  tasks.trackGroupGoal(taskId, objective());
  for (let i = 1; i <= 3; i++) {
    await begin(i);
    await end('done', { handoff: 'complete' });
    if (i < 3) {
      expect(db.latestRun(taskId)?.report?.state).toBe('progress');
      shutdown();
      boot();
    }
  }
  expect(db.latestRun(taskId)?.outcome).toBe('failed');
  expect(db.latestRun(taskId)?.report?.message).toContain('缺少有效的总目标验收依据');
});

it('sends a changed goal into the existing worker turn and exposes its coordinator to the group relay', async () => {
  await begin(0);
  await end('done');
  const conv = db.ensureConversation('B', 'web', 'group:' + group, 'group', 'group');
  db.setAgentSession(conv.id, 'B', 'chat-B');
  const worker = tasks.create({ botId: 'B', conversationId: conv.id, title: '执行实验', brief: '复用队列' }).task!;
  await waitFor(() => prompts.length === 2);
  const target = { botId: 'B', sessionId: 'chat-B' };
  const running = () => tasks.onEvent('B', worker.sessionId, { method: 'session.status', params: { sessionId: worker.sessionId, status: 'running' } });
  const initial = objective(worker.id);
  expect(tasks.trackGroupGoal(taskId, initial).error).toBeUndefined();
  expect(steer).not.toHaveBeenCalled();
  running();
  expect(steer).toHaveBeenCalledTimes(1);
  expect(steer.mock.calls[0][3]).toContain(initial.objective);
  await begin(2);
  const next = { ...initial, objective: '周末四卡并行，工作日白天两卡' };
  steer.mockResolvedValueOnce(true);
  expect(tasks.trackGroupGoal(taskId, next).error).toBeUndefined();
  expect(tasks.trackGroupGoal(taskId, next).text).toContain('already');
  running();
  expect(steer).toHaveBeenCalledTimes(2);
  expect(steer.mock.calls[1]).toEqual(['B', worker.sessionId, expect.any(String), expect.stringContaining(next.objective)]);
  const list = (await tasks.chatTool({ ...target, op: 'list' })).text;
  expect(list).toContain(taskId);
  expect(list).toContain(next.objective);
  const attempt = await tasks.chatTool({ ...target, op: 'message', args: { task: worker.id, continuous_goal: '误登记', text: '接续' } });
  expect(attempt.error).toContain('已关联持续目标');
  expect(tasks.groupBackground.goal(worker.id)).toBeUndefined();
  expect(db.listRuns({ taskId: worker.id })).toHaveLength(1);
  expect(db.listInputs(worker.id)).toHaveLength(1);
  const details = () => tasks.groupWork(group, true).items!;
  expect(details().find(item => item.id === taskId)?.goal).toMatchObject({ objective: next.objective, worker: worker.id });
  expect(tasks.groupWork("another", true).items).toEqual([]);
  db.updateGroup(group, { members: ['A'] });
  expect(details().find(item => item.id === taskId)?.goal?.worker).toBe("");
  expect(details().some(item => item.id === worker.id)).toBe(false);
  await tasks.stopTask(taskId, 'owner');
  expect((await tasks.chatTool({ ...target, op: 'list' })).text).not.toContain(next.objective);
});

it('observes validation handling for a negative measurement marked complete', async () => {
  await begin(0);
  await end('done');
  const goal = { ...objective(), objective: '独立开发集 mAP 至少 35% 才完成' };
  expect(tasks.trackGroupGoal(taskId, goal).error).toBeUndefined();
  await begin(1);
  await end('done', { summary: '未达标', handoff: 'complete', verification: '开发集 mAP 31%，低于 35% 门槛' });
  expect(db.latestRun(taskId)?.report?.state).toBe('progress');
  expect(tasks.groupBackground.goal(taskId)?.objective).toBe(goal.objective);
  expect(tasks.journal.recent(taskId)[0].gap).toContain('目标');
});

it('observes a failed goal steering attempt followed by worker completion', async () => {
  await begin(0);
  await end('done');
  const conv = db.ensureConversation('B', 'web', 'group:' + group, 'group', 'group');
  const worker = tasks.create({ botId:'B', conversationId:conv.id, title:'试验', brief:'按原计划进行' }).task!;
  await waitFor(() => prompts.length === 2);
  const workerNotice = (method: string, fields: object) => tasks.onEvent('B', worker.sessionId, {method,params:{sessionId:worker.sessionId,...fields}} as TaskNotification);
  workerNotice('session.status',{status:'running'});
  workerNotice('session.event',{event:{type:'turn/start',data:{turn:1}}});
  workerNotice('session.event',{event:{type:'user/message',data:{id:prompts[1].id}}});
  steer.mockResolvedValue(false);
  const updated = { ...objective(worker.id), objective:'仅使用一张卡，停止新提交' };
  expect(tasks.trackGroupGoal(taskId,updated).error).toBeUndefined();
  await begin(2);
  workerNotice('session.status',{status:'running'});
  tasks.report({botId:'B', sessionId:worker.sessionId, state:'done', summary:'按原计划完成'});
  workerNotice('session.event',{event:{type:'turn/end',data:{turn:1,reason:{kind:'done'}}}});
  workerNotice('session.status',{status:'idle'});
  await new Promise(resolve => setImmediate(resolve));
  expect(prompts.filter(p => p.sessionId === worker.sessionId)).toHaveLength(2);
  expect(prompts.at(-1)?.text).toContain(updated.objective);
  expect(db.latestRun(worker.id)?.outcome).not.toBe('done');
  expect(tasks.groupBackground.link(worker.id)?.confirmed).toBe(0);
  workerNotice('session.event', { event: { type:'user/message', data:{id:prompts.at(-1)!.id} } });
  expect(tasks.groupBackground.link(worker.id)?.confirmed).toBe(1);
});

it('counts scheduler occupancy after four progress reports with quiet sessions', async () => {
  await begin(0);
  await end();
  for (const bot of ['B','C','D','E']) {
    if (bot==='D'||bot==='E') db.createBot({id:bot,name:bot});
    const conv = db.ensureConversation(bot,'web','peer-'+bot,'direct','dm');
    const task = tasks.create({ botId:bot, conversationId:conv.id, title:'等外部任务', brief:'等待结果' }).task!;
    if (bot==='E') {
      expect(tasks.backgroundCounts()).toMatchObject({ background:{E:1}, backgroundWaiting:{ A:1, B:1, C:1, D:1 } });
      expect(db.latestRun(task.id)?.state).toBe('running');
      break;
    }
    await waitFor(()=>prompts.some(p=>p.sessionId===task.sessionId));
    const message = prompts.find(p=>p.sessionId===task.sessionId)!;
    const notify = (method:string,fields:object)=>tasks.onEvent(bot,task.sessionId,{method,params:{sessionId:task.sessionId,...fields}} as TaskNotification);
    notify('session.status',{status:'running'});
    notify('session.event',{event:{type:'turn/start',data:{turn:1}}});
    notify('session.event',{event:{type:'user/message',data:{id:message.id}}});
    expect(tasks.report({botId:bot,sessionId:task.sessionId,state:'progress',summary:'等待外部结果'}).error).toBeUndefined();
    notify('session.event',{event:{type:'turn/end',data:{turn:1,reason:{kind:'done'}}}});
    notify('session.status',{status:'idle'});
    await new Promise(resolve => setImmediate(resolve));
  }
});

it('puts a due progress check back through the slot limit and releases it only once', async () => {
  await begin(0);
  await end();
  shutdown();
  boot(30, 1);
  await begin(1);
  const conv = db.ensureConversation('B', 'web', 'peer-B', 'direct', 'dm');
  const next = tasks.create({ botId:'B', conversationId:conv.id, title:'新任务', brief:'正常检查' }).task!;
  expect(db.latestRun(next.id)?.state).toBe('queued');
  await end();
  await waitFor(() => prompts.length === 3);
  expect(tasks.get(taskId)?.stage.signal).toBe('external');
  expect(tasks.groupWork(group).tasks).toMatchObject({ external:1, scheduled:0, working:0 });
  await new Promise(resolve => setTimeout(resolve, 55));
  expect(prompts).toHaveLength(3);
  expect(tasks.get(taskId)?.stage.signal).toBe('queued');
  expect(tasks.groupWork(group, true).items![0]).toMatchObject({state:'queued',nextRunAt:undefined});
  expect(tasks.background()).toEqual({B:1});
  await tasks.stopTask(next.id, 'test');
  await begin(3);
  expect(db.listRuns({taskId})).toHaveLength(2);
  expect(tasks.background()).toEqual({A:1});
  await end('done');
});

it('observes quiet check timeout during ordinary task settlement',async()=>{
  await begin(0);
  const quiet=vi.spyOn((tasks as any).o.host,'quiet').mockRejectedValue(new Error('fixture timeout'));
  await end('done');
  expect(quiet).toHaveBeenCalledTimes(1);
  expect(db.latestRun(taskId)?.state).toBe('settling');
  expect(tasks.groupWork(group, true).items![0].signal).toBe('verify');
  expect(tasks.get(taskId)?.stage.signal).toBe('verify');
  shutdown();
  boot();
  expect(db.latestRun(taskId)?.cause).toBe('recover');
  expect(db.getTask(taskId)?.endedAt).toBe(0);
});

it('requires a matching result artifact across restarts and keeps the negative record', async () => {
  await begin(0);
  await end('done');
  const goal = { ...objective(), objective: '开发集 mAP50–95 至少 35%，召回率 ≥ 80%' };
  expect(tasks.trackGroupGoal(taskId, goal).error).toBeUndefined();
  const result = join(root, db.getTask(taskId)!.folder, 'results.json');
  const report = { handoff: 'complete', verification: '两项已过', files: ['results.json'] };
  await begin(1);
  writeFileSync(result, JSON.stringify({ metrics: { mAP5095: 0.33, recall: 0.85 } }));
  await end('done', report);
  expect(db.latestRun(taskId)?.report?.state).toBe('progress');
  shutdown();
  boot();
  await begin(2);
  expect(prompts[2].text).toContain('0.33');
  writeFileSync(result, JSON.stringify({ metrics: { mAP5095: 0.36, recall: 0.85 }, seed: 42 }));
  await end('done', report);
  expect(db.latestRun(taskId)?.outcome).toBe('done');
  expect(tasks.groupBackground.history(taskId)).toHaveLength(1);
  const checkpoints = tasks.journal.recent(taskId);
  expect(checkpoints[0].evidence[0].run.seed).toBe('42');
  expect(checkpoints[0].evidence[0].sha256).not.toBe(checkpoints[1].evidence[0].sha256);
});

it('resumes the original coordinator once when two verified workers finish together', async () => {
  await begin(0);
  await end('done');
  const workers = ['B', 'C'].map(botId => {
    tasks.setPaused(botId, true, 'web');
    const conv = db.ensureConversation(botId, 'web', 'group:' + group, 'group', 'group');
    return tasks.create({ botId, conversationId: conv.id, title: '开发集实验 ' + botId, brief: '回报结果' }).task!;
  });
  const goal = objective(workers.map(worker => worker.id).join(','));
  expect(tasks.trackGroupGoal(taskId, goal).error).toBeUndefined();
  await begin(1);
  await end();
  for (const worker of workers) tasks.setPaused(worker.botId, false, 'web');
  await waitFor(() => prompts.length === 4);
  for (const worker of workers) {
    const { botId, sessionId } = worker;
    const prompt = prompts.find(item => item.sessionId === sessionId)!;
    expect(prompt.text).toContain(goal.objective);
    const notify = (method: string, fields: object) =>
      tasks.onEvent(botId, sessionId, { method, params: { sessionId, ...fields } } as TaskNotification);
    notify('session.status', { status: 'running' });
    notify('session.event', { event: { type: 'turn/start', data: { turn: 1 } } });
    notify('session.event', { event: { type: 'user/message', data: { id: prompt.id } } });
    expect(tasks.groupBackground.link(worker.id)?.confirmed).toBe(1);
    expect(tasks.report({ botId, sessionId, state: 'done', summary: botId + ' 验收通过' }).error).toBeUndefined();
    notify('session.event', { event: { type: 'turn/end', data: { turn: 1, reason: { kind: 'done' } } } });
    notify('session.status', { status: 'idle' });
  }
  await begin(4);
  for (const worker of workers) expect(prompts[4].text).toContain('[执行器回执 ' + worker.id);
  await end('done', { handoff: 'complete', verification: '两个开发集均已核验' });
  expect(db.latestRun(taskId)?.outcome).toBe('done');
  expect(tasks.groupBackground.goal(taskId)).toBeUndefined();
  shutdown();
  boot();
  expect(prompts).toHaveLength(5);
});

it('links multiple workers, keeps stopped work dormant and rejects stale acknowledgements', async () => {
  await begin(0);
  await end('done');
  const ids = ['B','C'].map(botId => {
    const conv = db.ensureConversation(botId,'web','group:' + group,'group','group');
    return tasks.create({botId,conversationId:conv.id,title:'训练',brief:'对照'}).task!.id;
  });
  const goal = objective(ids.join(','));
  expect(tasks.trackGroupGoal(taskId, goal).error).toBeUndefined();
  await begin(3);
  expect(tasks.trackGroupGoal(taskId, {...goal,objective:'更改为两卡'}).error).toBeUndefined();
  tasks.groupBackground.confirm(ids[1],taskId,1);
  expect(tasks.groupBackground.link(ids[1])).toMatchObject({confirmed:0,revision:2});
  expect(tasks.groupBackground.history(taskId)).toHaveLength(2);
  tasks.setPaused('A',true,'web');
  await tasks.stopTask(ids[0],'web');
  shutdown();
  boot();
  const owner = tasks.groupWork(group,true).items!.find(item => item.id === taskId)!;
  expect(owner).toMatchObject({state:'paused',goal:{workers:[ids[1]],missing:true,revision:2}});
  expect(tasks.get(taskId)?.stage.signal).toBe('paused');
  expect(db.getTask(ids[0])?.endReason).toBe('stopped');
  expect(db.listRuns({taskId:ids[0]})).toHaveLength(1);
});
