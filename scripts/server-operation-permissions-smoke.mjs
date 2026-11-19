/** Isolated deployment check: real DSH, local scripted model, no production data or paid requests. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { App } from '../dist/src/app.js';
import { loadConfig } from '../dist/src/config.js';
import { normalizeSettings } from '../dist/src/agent/settings.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'boji-operation-smoke-'));
process.env.AMB_DSH_RUNTIME = path.join(root, 'dsh-runtime');
process.env.AMB_DSH_NODE = process.execPath;
process.env.AMB_CATALOG = 'off';
process.env.AMB_LANG = 'zh-CN';
process.env.AMB_PWSH_AUTO_INSTALL = '0';
const textOf = value => typeof value === 'string' ? value : Array.isArray(value) ? value.map(p => p.text || '').join('\n') : '';
const report = { ok: false, platform: process.platform, node: process.version, checks: [], modelRequests: 0, paidModelRequests: 0, productionDataMounted: false };
const check = (label, value = true) => { assert.ok(value, label); report.checks.push(label); };
const server = http.createServer(async (req, res) => {
  try {
    const json = value => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (req.url.endsWith('/models')) return json({ data: [{ id: 'approval-fixture' }] });
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer permission-fixture-key');
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); report.modelRequests++;
    const messages = body.messages || [];
    const last = messages.findLastIndex(m => m.role === 'user' && /OP_(READ|WRITE|DELETE|COMMAND)_FIXTURE/.test(textOf(m.content)));
    const prompt = textOf(messages[last]?.content);
    const results = messages.slice(last + 1).filter(m => m.role === 'tool');
    let tool, args;
    if (!results.length) {
      if (prompt.includes('OP_READ_FIXTURE')) { tool = 'read'; args = { file_path: 'fixture.txt' }; }
      if (prompt.includes('OP_WRITE_FIXTURE')) { tool = 'write'; args = { file_path: 'approved.txt', content: 'allowed-once' }; }
      if (/OP_(DELETE|COMMAND)_FIXTURE/.test(prompt)) {
        tool = (body.tools || []).map(t => t.function?.name).find(n => ['bash', 'pwsh', 'powershell'].includes(n));
        assert.ok(tool, 'platform shell registered');
        const deleting = prompt.includes('OP_DELETE_FIXTURE');
        const command = process.platform === 'win32'
          ? deleting ? "Remove-Item -LiteralPath 'trash' -Recurse -Force; Write-Output fixture-deleted" : "Get-Content -LiteralPath 'fixture.txt'"
          : deleting ? 'rm -rf -- trash; echo fixture-deleted' : 'cat fixture.txt';
        args = { description: 'Operate on isolated fixture only', command };
      }
    }
    const delta = tool
      ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_fixture_' + report.modelRequests, type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] }
      : { role: 'assistant', content: results.length ? results.map(r => textOf(r.content)).join('\n') : 'fixture ready' };
    if (!body.stream) return json({ choices: [{ message: delta, finish_reason: tool ? 'tool_calls' : 'stop' }] });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = value => res.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: body.model, ...value }) + '\n\n');
    send({ choices: [{ index: 0, delta }] });
    send({ choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] });
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
    res.end('data: [DONE]\n\n');
  } catch (error) { res.writeHead(500).end(JSON.stringify({ error: { message: error.message } })); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const app = new App(loadConfig({ dataDir: temp, env: { AMB_UI_PORT: '0', AMB_MAGPIE_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, AMB_MAGPIE_API_KEY: 'permission-fixture-key', AMB_DEFAULT_MODEL: 'approval-fixture', AMB_WEIXIN_API_BASE: 'http://127.0.0.1:9' } }), { noWeb: true, printQrToTerminal: false });
app.store.createBot({ id: 'default', name: 'Isolated approval deployment test', defaultModel: 'approval-fixture' });
app.store.updateBot('default', { settings: normalizeSettings({ permission: 'ask', memory: { enabled: false, review: false }, steward: { enabled: false }, computerUse: { enabled: false } }) });
const deadline = setTimeout(() => { console.error('Isolated approval test deadline exceeded'); process.exit(1); }, 180000); deadline.unref();
try {
  await app.start(); check('real agent is available', app.agent.available);
  let host = app.agent.host('default'); await host.ensure('approval-fixture');
  fs.writeFileSync(path.join(host.workspace, 'fixture.txt'), 'isolated-fixture-content');
  const conv = app.store.ensureConversation('default', 'web', 'operation-smoke');
  const run = text => { const p = host.runTurn({ conversationId: conv.id, model: 'approval-fixture', text, signal: AbortSignal.timeout(45000) }); p.catch(() => {}); return p; };
  const pending = async () => { for (let i = 0; i < 350; i++) { const r = app.agent.approvals.pendingAll()[0]; if (r) return r; await new Promise(resolve => setTimeout(resolve, 100)); } throw new Error('No pending fixture approval'); };
  const count = () => app.store.listApprovals({ limit: 500 }).length;
  const mode = async permission => { await app.workspaces.update('default',app.workspaces.active('default').id,{permission}); host=app.agent.host('default'); };
  let running = run('OP_READ_FIXTURE deny'); let approval = await pending();
  check('request mode gates even a real read', approval.tool === 'read');
  app.agent.approvals.decide(approval.id, false, 'fixture');
  check('denied read returns no fixture content', !(await running).text.includes('isolated-fixture-content'));
  running = run('OP_WRITE_FIXTURE allow'); approval = await pending();
  check('pending write creates no file', !fs.existsSync(path.join(host.workspace, 'approved.txt')));
  app.agent.approvals.decide(approval.id, true, 'fixture'); await running;
  check('one-time approval performs the write', fs.readFileSync(path.join(host.workspace, 'approved.txt'), 'utf8') === 'allowed-once');
  running = run('OP_WRITE_FIXTURE again'); const next = await pending();
  check('the next write needs a new approval', next.id !== approval.id);
  app.agent.approvals.decide(next.id, false, 'fixture'); await running;
  await mode('workspace'); const before = count();
  check('assisted workspace read executes', (await run('OP_READ_FIXTURE assisted')).text.includes('isolated-fixture-content'));
  check('assisted sandbox shell read executes', (await run('OP_COMMAND_FIXTURE assisted')).text.includes('isolated-fixture-content'));
  check('routine assisted operations create no approvals', count() === before);
  const trash = path.join(host.workspace, 'trash');
  assert.equal(path.dirname(path.resolve(trash)), path.resolve(host.workspace));
  fs.mkdirSync(path.join(trash, 'sub'), { recursive: true }); fs.writeFileSync(path.join(trash, 'sub', 'keep.txt'), 'fixture');
  running = run('OP_DELETE_FIXTURE deny'); approval = await pending();
  check('assisted deletion is gated before execution', fs.existsSync(trash) && /delet|删除/i.test(approval.reason));
  app.agent.approvals.decide(approval.id, false, 'fixture'); await running;
  check('rejected deletion preserves the directory', fs.existsSync(path.join(trash, 'sub', 'keep.txt')));
  await mode('full'); const fullBefore = count();
  check('full mode executes recursive deletion', (await run('OP_DELETE_FIXTURE full')).text.includes('fixture-deleted') && !fs.existsSync(trash));
  check('full mode creates zero operation approvals', count() === fullBefore);
  const session = app.store.getConversation(conv.id)?.agentSessionId;
  await host.restart();
  check('full mode remains usable after restart', (await run('OP_READ_FIXTURE resumed')).text.includes('isolated-fixture-content'));
  report.ok = true;
} catch (error) { report.error = error.stack || String(error); process.exitCode = 1; }
finally {
  clearTimeout(deadline); await app.stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  assert.equal(path.dirname(path.resolve(temp)), path.resolve(os.tmpdir())); assert.ok(path.basename(temp).startsWith('boji-operation-smoke-'));
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  report.checkedAt = new Date().toISOString();
  console.log('OPERATION_SMOKE ' + JSON.stringify(report));
}
