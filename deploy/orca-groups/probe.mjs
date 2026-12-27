// This probe runs before maintenance, with the candidate engine and an isolated room.
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function probeGroups({ Store, GroupChats, orca }) {
  const store = new Store(':memory:');
  try {
    const [lead, left, right] = ['组长', '甲', '乙'].map(name => store.createBot({ name }).id);
    const group = store.createGroup('验证', [lead, left, right]).id;
    const inputs = [];
    const sent = [];
    let respond;
    const chats = new GroupChats({ store, orca, concurrency: 3, async runTurn(bot, room, text, files, source) {
      const turn = Number(/本轮 room_turn=(\d+)/.exec(text)?.[1]);
      inputs.push({ bot, room, text, files, source, turn });
      const send = (to, message, type = 'question') => {
        const result = chats.sendPeer(room, bot, { room_turn: turn, to, message, type });
        sent.push(result);
        return result;
      };
      return respond(bot, send, text);
    }});
    async function idle() {
      if (!chats.isRunning(group)) return;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { off(); reject(Error('Group probe timeout')); }, 5000);
        const off = chats.subscribe(group, event => {
          if (event !== 'idle') return;
          clearTimeout(timer);
          off();
          resolve();
        });
      });
    }
    respond = (bot, send) => {
      if (bot === left) return 'result-A';
      if (bot === right) return 'result-B';
      if (inputs.length > 1) return 'done';
      send('甲', 'check-A');
      send('乙', 'check-B');
      send('甲', 'check-A');
      return '已交给 @甲 和 @乙';
    };
    const source = await chats.post(group, '@组长 帮我核对', ['test.png']);
    await idle();
    assert.equal(sent.length, 3);
    assert(sent.every(result => result.text));
    assert.deepEqual(inputs.map(row => row.bot), [lead, left, right, lead]);
    assert(inputs.every(row => row.room === group && row.source === source && row.turn &&
      row.files.join() === 'test.png' && row.text.includes('@组长 帮我核对')));
    assert(inputs[1].text.includes('check-A') && inputs[2].text.includes('check-B'));
    assert(inputs[3].text.includes('result-A') && inputs[3].text.includes('result-B'));
    assert(chats.sendPeer(group, lead, { room_turn: inputs[0].turn, type: 'question', to: '甲', message: 'old' }).error);
    inputs.length = 0;
    respond = bot => bot === lead ? '> @乙 引文\n\n~~~\n@乙 代码\n~~~\n\n@甲 请接手 handoff-OK' : 'done';
    await chats.post(group, '@组长 测试交接');
    await idle();
    assert.deepEqual(inputs.map(row => row.bot), [lead, left]);
    assert(inputs[1].text.includes('handoff-OK'));
    inputs.length = 0;
    respond = bot => {
      if (bot === lead) chats.stop(group);
      return '@乙 停止后不接力';
    };
    await chats.post(group, '@组长 停止');
    await idle();
    assert.deepEqual(inputs.map(row => row.bot), [lead]);
    assert.equal(store.db.prepare('SELECT count(*) n FROM group_turn_asks').get().n, 0);
    const peerEvents = store.listGroupMessages(group).map(m => m.groupPeerEvent).filter(Boolean);
    assert.deepEqual(peerEvents.filter(e => e.kind === 'asked').map(e => e.to).sort(), ['乙', '甲']);
    assert(peerEvents.some(e => e.kind === 'answers' && e.reader === '组长' && e.peers.length === 2));
    respond = () => 'done';
    for (const [replyMode, expected] of [[{ kind: 'bot', botId: left }, [left]], [{ kind: 'all' }, [lead, left, right]], [{ kind: 'mentions' }, []]]) {
      store.updateGroup(group, { replyMode });
      inputs.length = 0;
      await chats.post(group, '请@乙，核对');
      await idle();
      assert.deepEqual(inputs.map(row => row.bot), [right]);
      inputs.length = 0;
      const saved = await chats.post(group, '核对');
      await idle();
      assert(saved);
      assert.deepEqual(inputs.map(row => row.bot).sort(), [...expected].sort());
    }
    return { tag: orca.tag, commit: orca.commit };
  } finally {
    store.close();
  }
}

// Verify the actual browser export and the native picker's update RPC before installing a release.
export async function probeRenderer(engine) {
  assert.equal(typeof engine.viewModule, 'string');
  const { bindGroupView, messages } = await import('data:text/javascript;base64,' + Buffer.from(engine.viewModule).toString('base64'));
  for (const lang of ['zh-CN', 'en', 'ja', 'ko', 'ru']) {
    assert(messages[lang]?.whoAnswers && messages[lang]?.onlyWhenMentioned && messages[lang]?.peerAsked);
  }
  const translate = (key, fallback) => messages['zh-CN'][key.split('.').at(-1)] ?? fallback;
  const updates = [];
  const view = bindGroupView({
    h(type, props, ...children) {
      if (!children.length && props?.children !== undefined) children.push(props.children);
      return { type, props: { ...props, children: children.length === 1 ? children[0] : children }, children };
    },
    Popover: 'popup', PopoverTrigger: 'trigger', PopoverContent: 'content',
    Check: 'check', Users: 'users', ChevronDown: 'chevron', BotAvatar: 'avatar',
    useState: value => [value, () => {}], useTranslate: () => translate, translate,
    useUiLanguageRevision: () => 0, Button: 'button',
    callBotGroupRpc: async (_, method, body) => { updates.push({ method, ...body }); return { group: body }; },
  });
  for (const name of ['BotGroupFaceCluster', 'BotGroupMemberRow', 'BotPickFilter', 'BotPickRows', 'botGroupMentionSegments']) {
    assert.equal(typeof view[name], 'function', name);
  }
  const bots = [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }];
  const group = { id: 'proof', revision: 7, members: bots.map(({ id }) => ({ botId: id })), replyMode: { kind: 'bot', botId: 'a' } };
  for (const [replyMode, expected] of [[group.replyMode, ['a']], [{ kind: 'all' }, ['a', 'b']], [{ kind: 'mentions' }, []]]) {
    const room = { ...group, replyMode };
    assert.deepEqual(view.botGroupDraftAudience('核对', room, bots).ids, expected);
    assert.equal(view.botGroupSingleRecipient(view.addresses('请@乙，核对', bots), room, bots), 'b');
  }
  const parts = view.botGroupMentionSegments('@甲 核对', ['甲', '乙']);
  assert.equal(parts.find(part => part.mention)?.text, '@甲');
  function options(node) {
    if (typeof node?.type === 'function') return options(node.type(node.props));
    if (node?.type === 'button' && node.props.onClick) return [node];
    return (node?.children ?? []).flat(Infinity).flatMap(options);
  }
  const modes = [group.replyMode, { kind: 'bot', botId: 'b' }, { kind: 'all' }, { kind: 'mentions' }];
  for (const [index, replyMode] of modes.entries()) {
    // The new menu puts shared modes first and skips a write for the current mode.
    const room = { ...group, replyMode: modes[(index + 1) % modes.length] };
    const tree = view.BotGroupReplyPicker({ group: room, bots, draft: '@甲 核对', onChange() {} });
    const choices = options(tree);
    assert.equal(choices.length, modes.length);
    const dropdown = 'aria-pressed' in choices[0].props;
    if (dropdown) assert.equal(choices.filter(c => c.props['aria-pressed']).length, 1);
    choices[dropdown ? (index + 2) % modes.length : index].props.onClick();
    assert.deepEqual(updates[index], { method: 'bots.groups.update', groupId: 'proof', revision: 7, replyMode });
  }
  assert.equal(updates.length, modes.length);
  const line = view.BotGroupPeerRequestLine({ message: {
    author: { kind: 'owner' }, requester: { name: '甲' }, turns: [{ botName: '乙' }],
  }});
  assert.equal(line.children[0], messages['zh-CN'].peerAsked);
  return true;
}

// Exercise the candidate itself, including the host transport. An older group-only
// build can still pass room tests, so require an independent orchestration result.
export async function probeCoordinator(OrcaCoordinator, engine) {
  const job = { id: 'probe', participants: ['a', 'b', 'c'].map(botId => ({
    botId, role: 'worker', assignment: 'check ' + botId, dependsOn: botId === 'c' ? ['a', 'b'] : [],
  })) };
  const issued = [];
  const errors = [];
  const host = { dispatch: node => issued.push({ ...node, settled: false, files: [] }),
    failed: error => errors.push(error) };
  async function until(count) {
    const deadline = Date.now() + 3000;
    while (!errors.length && issued.length < count && Date.now() < deadline) await pause(10);
    assert.deepEqual(errors, []);
    assert.equal(issued.length, count);
  }
  let flow = new OrcaCoordinator(engine, job, host);
  try {
    flow.start([]);
    await until(2);
    assert.deepEqual(issued.map(s => s.botId).sort(), ['a', 'b']);
    assert.throws(() => flow.report({ ...issued[0], botId: 'c' }, true));
    issued[1].settled = true;
    issued[1].report = { summary: 'second' };
    assert.equal(flow.report(issued[1], true), false);
    assert.deepEqual(flow.pending().map(s => s.state), ['pending']);
    flow.stop();
    flow = new OrcaCoordinator(engine, job, host);
    flow.start(issued);
    assert.equal(flow.report(issued[0], true), false);
    await until(3);
    assert.equal(issued[2].botId, 'c');
    assert.equal(flow.report(issued[2], true), true);
    issued.length = 0;
    flow = new OrcaCoordinator(engine, job, host);
    flow.start([]);
    await until(2);
    assert.equal(flow.report(issued[0], false, 'failed'), false);
    assert.equal(flow.failedAndDrained(), false);
    assert.equal(flow.report(issued[1], true), false);
    assert.equal(flow.failedAndDrained(), true);
    flow.stop();
    await pause(140);
    assert.equal(issued.length, 2);
    assert.deepEqual(errors, []);
    return true;
  } finally {
    flow.stop();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , source, candidate, expected] = process.argv;
  const load = name => import(pathToFileURL(path.resolve(source, name + '.js')).href);
  const [{ Store }, { GroupChats }, { loadOrcaGroups }, { OrcaCoordinator }] = await Promise.all([
    load('store/db'), load('core/groups'), load('core/orca-group'), load('core/orca-coordinator'),
  ]);
  const orca = loadOrcaGroups(path.resolve(candidate));
  assert.equal(orca.tag, expected);
  const room = await probeGroups({ Store, GroupChats, orca });
  const orchestration = await probeCoordinator(OrcaCoordinator, orca.engine);
  const renderer = await probeRenderer(orca.engine);
  console.log(JSON.stringify({ ...room, orchestration, renderer }));
}
