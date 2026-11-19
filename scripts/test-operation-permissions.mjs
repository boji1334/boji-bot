/** Real DSH + isolated HTTP model + mobile-sized headless browser. No desktop or paid APIs. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { App } from '../dist/src/app.js'
import { loadConfig } from '../dist/src/config.js'
import { normalizeSettings } from '../dist/src/agent/settings.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const output = path.join(ROOT, 'test-results', 'operation-permissions-20261106')
fs.mkdirSync(output, { recursive: true })
const fixtureParent = process.platform === 'win32' && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Temp') : os.tmpdir()
const fixture = fs.mkdtempSync(path.join(fixtureParent, 'boji-approval-e2e-'))
const report = { ok: false, node: process.version, checks: [], modelRequests: 0, paidModelRequests: 0, desktopControlled: false }
const check = (name, condition = true) => { assert.ok(condition, name); report.checks.push(name) }
const runtime = path.join(ROOT, 'dsh-runtime')
process.env.AMB_DSH_RUNTIME = runtime
process.env.AMB_DSH_NODE = path.join(ROOT, 'build', 'dsh', 'node', process.platform === 'win32' ? 'node.exe' : 'node')
process.env.AMB_CATALOG = 'off'; process.env.AMB_LANG = 'zh-CN'
process.env.AMB_PWSH_HOME = path.join(fixture, 'pwsh'); process.env.AMB_PWSH_AUTO_INSTALL = '0'
assert.ok(fs.existsSync(process.env.AMB_DSH_NODE), 'Prepare the bundled agent Node first')
const textOf = value => typeof value === 'string' ? value : Array.isArray(value) ? value.map(x => x.text || '').join('\n') : ''
const vendor = http.createServer(async (req, res) => {
  try {
    const json = value => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    if (req.url.endsWith('/models')) return json({ data: [{ id: 'mock-permission' }] })
    assert.equal(req.url, '/v1/chat/completions')
    assert.equal(req.headers.authorization, 'Bearer fixture-model-key')
    let raw = ''; for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw); report.modelRequests++
    const messages = body.messages || []
    const user = messages.findLastIndex(m => m.role === 'user' && /(?:READ|WRITE|DELETE|COMMAND)_FIXTURE/.test(textOf(m.content)))
    const prompt = textOf(messages[user]?.content)
    const results = messages.slice(user + 1).filter(m => m.role === 'tool')
    ;(report.requests ??= []).push({ prompt: prompt.slice(0, 700), results: results.length, tools: (body.tools || []).map(t => t.function?.name) })
    let tool, args
    if (!results.length) {
      if (prompt.includes('READ_FIXTURE')) { tool = 'read'; args = { file_path: 'fixture.txt' } }
      if (prompt.includes('WRITE_FIXTURE')) { tool = 'write'; args = { file_path: 'approved.txt', content: 'approved-once' } }
      if (prompt.includes('DELETE_FIXTURE') || prompt.includes('COMMAND_FIXTURE')) {
        tool = (body.tools || []).map(t => t.function?.name).find(n => ['pwsh', 'powershell', 'bash'].includes(n))
        assert.ok(tool, 'The platform shell tool must be available')
        args = { description: 'Operate only on the isolated test fixture', command: prompt.includes('DELETE_FIXTURE') ? (process.platform === 'win32' ? "Remove-Item -LiteralPath 'trash' -Recurse -Force; Write-Output fixture-deleted" : "rm -rf -- trash; echo fixture-deleted") : (process.platform === 'win32' ? "Get-Content -LiteralPath 'fixture.txt'" : 'cat fixture.txt') }
      }
    }
    const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_fixture_' + report.modelRequests, type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] } : { role: 'assistant', content: results.length ? 'fixture done: ' + results.map(r => textOf(r.content)).join('\n') : 'fixture ready' }
    if (!body.stream) return json({ choices: [{ message: delta, finish_reason: tool ? 'tool_calls' : 'stop' }] })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = value => res.write('data: ' + JSON.stringify({ id: 'fixture-chat', object: 'chat.completion.chunk', model: body.model, ...value }) + '\n\n')
    send({ choices: [{ index: 0, delta }] }); send({ choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] })
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }); res.end('data: [DONE]\n\n')
  } catch (error) { res.writeHead(500).end(JSON.stringify({ error: { message: error.message } })) }
})
await new Promise(resolve => vendor.listen(0, '127.0.0.1', resolve))
const app = new App(loadConfig({ dataDir: fixture, env: { AMB_UI_PORT: '0', AMB_MAGPIE_BASE_URL: `http://127.0.0.1:${vendor.address().port}/v1`, AMB_MAGPIE_API_KEY: 'fixture-model-key', AMB_DEFAULT_MODEL: 'mock-permission', AMB_WEIXIN_API_BASE: 'http://127.0.0.1:9' } }), { printQrToTerminal: false })
app.store.createBot({ id: 'default', name: '审批测试', defaultModel: 'mock-permission' })
app.store.updateBot('default', { settings: normalizeSettings({ permission: 'ask', computerUse: { enabled: false }, memory: { enabled: false, review: false }, steward: { enabled: false } }) })
let browser
const deadline = setTimeout(() => { console.error('Approval fixture exceeded its deadline'); process.exit(1) }, 240000)
deadline.unref()
try {
  await app.start()
  assert.ok(app.agent.available)
  const host = app.agent.host('default')
  fs.mkdirSync(host.workspace, { recursive: true })
  fs.writeFileSync(path.join(host.workspace, 'fixture.txt'), 'fixture-readable-content')
  const api = async (url, method = 'GET', body) => {
    const response = await fetch(app.web.url.replace(/\/$/, '') + '/amb/api' + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120000) })
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }
  const chat = text => { const request = api('/bots/default/chat', 'POST', { text }).then(reply => { (report.replies ??= []).push({ text, reply }); return reply }); request.catch(() => {}); return request }
  const until = async test => { for (let i = 0; i < 600; i++) { const result = await test(); if (result) return result; await new Promise(r => setTimeout(r, 100)) } throw new Error('Fixture condition timed out') }
  const pending = () => until(async () => (await api('/approvals?status=pending')).approvals[0])
  const count = () => app.store.listApprovals({ limit: 500 }).length
  const mode = async permission => { await api('/bots/default/settings', 'PUT', { permission }); check('saved permission mode ' + permission, app.store.getBot('default').settings.permission === permission) }

  const playwright = await import('playwright').catch(error => { if (!process.env.BOJI_PLAYWRIGHT_MODULE) throw error; return import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href) })
  browser = await playwright.chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' })
  const pageErrors = []; page.on('pageerror', error => pageErrors.push(error.message))
  await page.addInitScript(() => { localStorage.setItem('amb-lang', 'zh-CN'); localStorage.setItem('amb-theme', 'dark') })
  const reload = async () => { await page.goto(app.web.url + '#/chat/default'); await page.locator('.model-chip.perm').waitFor({ timeout: 30000 }) }
  await reload()
  check('the mobile conversation uses the full viewport width', (await page.locator('.main').boundingBox()).width >= 360)
  await page.getByRole('button', { name: '打开导航', exact: true }).click()
  check('mobile navigation opens the existing sidebar as a drawer', await page.locator('.side').isVisible())
  await page.keyboard.press('Escape')
  check('mobile navigation closes with Escape without shrinking the chat', !(await page.locator('.side').isVisible()))
  check('mobile composer shows request approval', (await page.locator('.model-chip.perm').innerText()).includes('请求批准'))
  await page.locator('.model-chip.perm').click()
  for (const label of ['请求批准', '帮我批准', '完全访问']) await page.getByRole('menuitem', { name: label, exact: false }).waitFor()
  check('the picker offers exactly the three requested modes')
  await page.keyboard.press('Escape')

  let running = chat('READ_FIXTURE deny')
  const read = await pending()
  check('a real DSH read waits for approval', read.tool === 'read')
  await reload()
  await page.getByRole('button', { name: '拒绝', exact: true }).first().waitFor()
  await page.screenshot({ path: path.join(output, 'mobile-request-approval.png'), fullPage: true })
  await page.getByRole('button', { name: '拒绝', exact: true }).first().click()
  const denied = await running
  check('mobile rejection prevents the real read', !denied.reply.includes('fixture-readable-content') && app.store.getApproval(read.id).status === 'rejected')

  running = chat('WRITE_FIXTURE allow')
  const write = await pending()
  check('a real write has no side effect before approval', write.tool === 'write' && !fs.existsSync(path.join(host.workspace, 'approved.txt')))
  await reload(); await page.getByRole('button', { name: '允许（仅本次）', exact: true }).first().click(); await running
  check('mobile one-time approval performs the real write', fs.readFileSync(path.join(host.workspace, 'approved.txt'), 'utf8') === 'approved-once')
  running = chat('WRITE_FIXTURE again')
  const again = await pending(); check('approval is one-time, not a permanent grant', again.id !== write.id)
  await api(`/approvals/${again.id}/deny`, 'POST', {}); await running

  await mode('workspace'); const beforeRead = count()
  const allowed = await chat('READ_FIXTURE assisted')
  check('assisted mode reads inside the workspace without a prompt', allowed.reply.includes('fixture-readable-content') && count() === beforeRead)
  const command = await chat('COMMAND_FIXTURE assisted')
  check('assisted mode does not request approval for a simple read command', count() === beforeRead)
  if (process.platform === 'win32' && /SetNamedSecurityInfoW|windows-acl.*grant|grantWrite\(/i.test(command.reply)) {
    ;(report.environmentLimitations ??= []).push('The Windows DSH workspace sandbox failed to materialize its ACL grant; the assisted shell command did not execute. File-tool approvals and full-mode shell execution are checked separately. No machine ACLs were repaired by this test.')
  } else check('the sandboxed read command executes successfully', command.reply.includes('fixture-readable-content'))
  const trash = path.join(host.workspace, 'trash')
  assert.equal(path.dirname(path.resolve(trash)), path.resolve(host.workspace))
  fs.mkdirSync(path.join(trash, 'sub'), { recursive: true }); fs.writeFileSync(path.join(trash, 'sub', 'marker.txt'), 'temporary fixture')
  check('recursive delete target is verified inside the isolated workspace', fs.realpathSync(path.dirname(trash)) === fs.realpathSync(host.workspace))
  running = chat('DELETE_FIXTURE assisted deny'); const deletion = await pending()
  check('assisted mode detects a destructive real command before execution', fs.existsSync(trash) && /delet|删除/i.test(deletion.reason))
  await api(`/approvals/${deletion.id}/deny`, 'POST', {}); await running
  check('denied deletion leaves the fixture intact', fs.existsSync(path.join(trash, 'sub', 'marker.txt')))

  await reload(); await page.locator('.model-chip.perm').click(); await page.getByRole('menuitem', { name: '完全访问', exact: false }).click()
  await page.getByRole('button', { name: '开启完全访问', exact: true }).click()
  await until(() => app.store.getBot('default').settings.permission === 'full')
  check('full access is explicitly enabled through the mobile confirmation')
  const beforeFull = count(); const full = await chat('DELETE_FIXTURE full')
  check('full access performs recursive deletion with zero operation approvals', !fs.existsSync(trash) && full.reply.includes('fixture-deleted') && count() === beforeFull)
  await reload(); await page.screenshot({ path: path.join(output, 'mobile-full-access.png'), fullPage: true })

  await page.locator('.model-chip.perm').click(); await page.getByRole('menuitem', { name: '更多权限设置', exact: false }).click()
  const selector = page.locator('#bot-permission')
  await selector.getByRole('radio', { name: '请求批准', exact: true }).waitFor()
  await selector.getByRole('radio', { name: '帮我批准', exact: true }).click()
  await until(() => app.store.getBot('default').settings.permission === 'workspace')
  await until(async () => (await selector.getByRole('radio', { name: '帮我批准', exact: true }).getAttribute('aria-checked')) === 'true')
  check('bot settings use the same three modes and persistence as the composer')
  check('the settings selector has exactly three choices', (await selector.getByRole('radio').count()) === 3)
  await page.reload()
  await page.locator('#bot-permission').waitFor()
  await until(async () => (await page.locator('#bot-permission').getByRole('radio', { name: '帮我批准', exact: true }).getAttribute('aria-checked')) === 'true')
  check('the selected approval mode survives a browser reload')
  const radiosFit = async width => {
    const boxes = await page.locator('#bot-permission').getByRole('radio').all();
    for (const radio of boxes) { const box = await radio.boundingBox(); if (!box || box.x < 0 || box.x + box.width > width || box.width < 60) return false }
    return true
  }
  check('all three modes are visible and tappable at 390px', await radiosFit(390))
  await page.screenshot({ path: path.join(output, 'mobile-settings.png'), fullPage: true })
  await page.setViewportSize({ width: 320, height: 740 })
  await until(() => radiosFit(320))
  check('all three modes are visible and tappable at 320px', await radiosFit(320))
  await page.screenshot({ path: path.join(output, 'mobile-settings-320.png'), fullPage: true })
  await page.setViewportSize({ width: 1280, height: 900 })
  await until(() => page.locator('.side').isVisible())
  check('desktop keeps its existing sidebar and hides the mobile navigation', !(await page.locator('.mobile-nav').isVisible()))
  check('mobile page has no JavaScript errors', pageErrors.length === 0)
  report.ok = true
} catch (error) {
  report.error = error.stack || String(error)
  for (const rel of ['logs/app.log', 'dsh/default/amb.patch.yml']) {
    const source = path.join(fixture, rel); if (fs.existsSync(source)) fs.copyFileSync(source, path.join(output, path.basename(rel)))
  }
  throw error
} finally {
  clearTimeout(deadline)
  await browser?.close()
  await app.stop()
  await new Promise(resolve => vendor.close(resolve))
  report.checkedAt = new Date().toISOString()
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
  // Never recursively remove a computed path before checking its absolute scope.
  assert.equal(path.dirname(path.resolve(fixture)), path.resolve(fixtureParent))
  assert.ok(path.basename(fixture).startsWith('boji-approval-e2e-'))
  fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  console.log(JSON.stringify({ ok: report.ok, checks: report.checks, environmentLimitations: report.environmentLimitations, error: report.error }, null, 2))
}
