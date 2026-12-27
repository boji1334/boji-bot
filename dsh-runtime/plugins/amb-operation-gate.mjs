// Bot operation review. This is conservative accident prevention, not a shell security proof.
// The DSH sandbox, tool capability guards and account permissions remain independently enforced.
import fs from 'node:fs'
import path from 'node:path'
import { recursiveDelete } from './amb-delete-gate.mjs'

export const name = 'amb-operation-gate'
const PRESETS = Symbol.for('amb.session.presets')
const FILE_TOOLS = new Set(['read', 'write', 'edit', 'glob', 'grep', 'list_files', 'working_directory'])
const LOCAL_TOOLS = new Set(['recall', 'remember', 'forget', 'task_list', 'connected_accounts'])
const READ_REMOTE = new Set(['web_search', 'web_fetch', 'notion_search', 'notion_read_page', 'notion_query_database', 'feishu_list_chats', 'feishu_read_chat', 'feishu_search_messages'])
const READ_COMMANDS = new Set(['pwd', 'ls', 'cat', 'head', 'tail', 'wc', 'stat', 'grep', 'rg', 'echo', 'printf', 'get-location', 'get-childitem', 'get-content', 'test-path', 'resolve-path', 'select-object', 'select-string', 'measure-object', 'write-output'])
const PATH_KEYS = ['file_path', 'path', 'paths', 'cd', 'workdir', 'cwd', 'directory']
const ask = (reason, zh) => ({ kind: 'ask', reason, displayReason: { en: reason, zh } })

/** Resolve through the nearest existing ancestor so a new file below a symlink is checked too. */
export function canonical(file) {
  let current = path.resolve(file)
  const tail = []
  for (;;) {
    try { return path.join(fs.realpathSync(current), ...tail.reverse()) } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error?.code)) throw error
      const parent = path.dirname(current)
      if (parent === current) throw error
      tail.push(path.basename(current))
      current = parent
    }
  }
}
export function insideWorkspace(file, root, cwd = root) {
  if (typeof file !== 'string' || !file.trim() || file.includes('\0')) return false
  try {
    const relative = path.relative(canonical(root), canonical(path.resolve(cwd, file)))
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
  } catch { return false }
}
function argsOf(value) {
  try {
    const args = typeof value === 'string' ? JSON.parse(value) : value
    return args && typeof args === 'object' && !Array.isArray(args) ? args : undefined
  } catch { return undefined }
}
function outsideArgument(args, root, cwd) {
  for (const key of PATH_KEYS) {
    if (args[key] === undefined) continue
    const values = Array.isArray(args[key]) ? args[key] : [args[key]]
    for (const value of values) if (!insideWorkspace(value, root, cwd)) return true
  }
  return false
}

/** Only visibly simple read-only commands auto-pass. Unknown programs/scripts always ask. */
export function commandRisk(command, { root, cwd = root, shell = 'posix' }) {
  if (typeof command !== 'string' || !command.trim()) return 'unrecognized command'
  const deletion = recursiveDelete(command, { shell })
  if (deletion) return `recursive or bulk deletion (${deletion})`
  if (/\b(?:rm|srm|del|erase|unlink|rmdir|rd|remove-item|ri|shred)\b/i.test(command)) return 'file deletion'
  if (/\b(?:npm|pnpm|yarn|pip3?|uv|conda|apt(?:-get)?|dnf|yum|brew|winget|choco)\b.*\b(?:install|add|remove|uninstall|upgrade|update|sync|ci)\b/i.test(command)) return 'dependency or software installation/change'
  if (/\b(?:sudo|doas|systemctl|service|shutdown|reboot|reg(?:\.exe)?|schtasks|format|mkfs|diskpart|chmod|chown|set-executionpolicy|stop-process|restart-computer|invoke-expression)\b/i.test(command)) return 'system, privilege, process or permission change'
  if (/\bgit\s+(?:push|reset|clean|checkout|switch|restore|rebase)\b/i.test(command)) return 'remote or destructive Git operation'
  // No evaluation, redirects, compound statements, escaped commands or interpolated paths.
  if (/[;&<>`$@{}()\r\n]/.test(command) || /\\\s|\\[;&|<>]/.test(command)) return 'compound, interpolated or redirected command'
  for (const segment of command.split('|')) {
    const tokens = segment.match(/"[^"\r\n]*"|'[^'\r\n]*'|[^\s'"|]+/g) ?? []
    if (!tokens.length || tokens.join('').replace(/\s/g, '') !== segment.replace(/\s/g, '')) return 'unrecognized shell syntax'
    const words = tokens.map(t => t.replace(/^(['"])(.*)\1$/, '$2'))
    const executable = words[0].toLowerCase()
    // A custom program named "cat.exe" or ./git is not the reviewed builtin/program.
    if (/[\\/]/.test(executable) || executable.endsWith('.exe')) return 'explicit executable path'
    if (executable === 'git') {
      if (!['status', 'diff', 'log', 'show', 'ls-files', 'rev-parse'].includes(words[1])) return 'unreviewed Git command'
      if (words.some(w => /^--(?:exec|ext-diff|textconv|output|config|git-dir|work-tree)/.test(w))) return 'Git execution or output option'
    } else if (!READ_COMMANDS.has(executable)) return 'program or project script execution'
    if (words.some(w => /^--(?:pre|hostname-bin)(?:=|$)/.test(w))) return 'external command option'
    for (const word of words.slice(1)) {
      const candidate = word.startsWith('-') && word.includes('=') ? word.slice(word.indexOf('=') + 1) : word
      // Test relative paths too: an existing symlink or a ../ embedded later must not escape review.
      if (!candidate.startsWith('-') && !insideWorkspace(candidate, root, cwd)) return 'path outside the workspace'
    }
  }
  return undefined
}

/** Returns the needed review, or undefined for a routine operation. Never executes command text. */
export function reviewOperation(exec, { mode = 'workspace', root = process.cwd(), cwd = root, readTools = [] } = {}) {
  const tool = String(exec?.name ?? '')
  if (mode === 'full') return undefined
  // Asking a question is the approval transport, not a file/command action; gating it would deadlock.
  if (tool === 'ask_user_question') return undefined
  if (mode === 'ask') return ask(`Every operation requires approval: ${tool}`, `请求批准：${tool}，请同意或拒绝本次操作`)
  const args = argsOf(exec?.arguments)
  if (!args) return ask(`Unrecognized arguments for ${tool}`, `参数未识别，需要你确认：${tool}`)
  if (!insideWorkspace(cwd, root) || outsideArgument(args, root, cwd)) return ask(`Operation outside the workspace: ${tool}`, `超出当前工作区，需要你确认：${tool}`)
  if (tool === 'glob' && args.pattern !== undefined && !insideWorkspace(args.pattern, root, cwd)) return ask('Search pattern outside the workspace', '搜索路径超出当前工作区，需要你确认')
  if (FILE_TOOLS.has(tool)) return undefined
  if (LOCAL_TOOLS.has(tool) || READ_REMOTE.has(tool)) return undefined
  if (tool === 'bash' || tool === 'pwsh' || tool === 'powershell') {
    const risk = commandRisk(args.command, { root, cwd: args.workdir ? path.resolve(cwd, args.workdir) : cwd, shell: tool === 'bash' ? 'posix' : 'ps' })
    return risk ? ask(`Command review: ${risk}`, `命令有风险或尚未识别，需要你确认（${risk}）`) : undefined
  }
  if (tool.startsWith('mcp__computer-use__') && readTools.includes(tool.slice('mcp__computer-use__'.length))) return undefined
  return ask(`External, state-changing or unclassified operation: ${tool}`, `外部写入、状态变更或未知操作，需要你确认：${tool}`)
}

export function apply(ctx) {
  const mode = process.env.AMB_PERMISSION_PRESET || 'workspace'
  const root = process.env.AMB_WORKSPACE_ROOT || process.cwd()
  const readTools = String(process.env.AMB_CU_READ_TOOLS || '').split(',').filter(Boolean)
  ctx.on('tools/pre-execute', async (exec, next) => {
    // Preserve other capability denials, rule limits and approval requests. Never force-allow them.
    const downstream = await next()
    if (downstream?.kind !== 'allow') return downstream
    const session = exec?.agent?.session
    const sessionId = String(session?.id ?? exec?.agent?.id ?? '')
    const preset = globalThis[PRESETS]?.get(sessionId)
    // The host validates the active run. Gating its own receipt would make
    // read-only observations reject every result and eventually pause the rule.
    if (exec.name === 'task_report' && (/^task-/.test(sessionId) || (preset && /^rule-/.test(sessionId)))) return downstream
    const isRule = preset !== undefined || /^rule-/.test(sessionId)
    const effectiveMode = isRule && mode === 'full' && preset !== 'danger-full-access' ? 'workspace' : mode
    if (effectiveMode === 'full') return downstream
    let cwd = root
    try {
      const current = ctx.get?.('workingDirectory')?.get?.(session)
      if (typeof current === 'string' && current) cwd = current
    } catch { return ask('Working directory could not be verified', '工作目录尚未核实，需要你确认') }
    return reviewOperation(exec, { mode: effectiveMode, root, cwd, readTools }) ?? downstream
  }, { prepend: true })
}
