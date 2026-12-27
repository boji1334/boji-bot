// Tool review runs before native Codex tools, including child-agent tools.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
export async function reviewNativeTool(input, env = process.env) {
  const mode = env.AMB_PERMISSION_PRESET || 'workspace';
  const deny = reason => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
  try {
    const { reviewOperation, insideWorkspace } = await import(pathToFileURL(path.join(env.AMB_NATIVE_RUNTIME, 'plugins', 'amb-operation-gate.mjs')).href);
    const post = async (url, body) => { const r = await fetch(env.AMB_BRIDGE_URL + url, { method:'POST', headers:{authorization:'Bearer ' + env.AMB_BRIDGE_TOKEN,'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(35000) }); if(!r.ok)throw Error('approval bridge ' + r.status);return r.json(); };
    const policy = await post('/dsh/task-config', {botId:env.AMB_BOT_ID,sessionId:input.session_id});
    if(policy.error)throw Error('execution policy rejected');
    const raw = String(input.tool_name || 'unknown'); let name = raw, args = input.tool_input || {};
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = { command: args }; } }
    if (raw === 'Bash' || /^(exec_command|shell|shell_command)$/.test(raw)) { name = process.platform === 'win32' ? 'pwsh' : 'bash'; args = { ...args, command: args.command ?? args.cmd, workdir: args.workdir ?? input.cwd }; }
    if (raw.startsWith('mcp__boji__')) { name = raw.slice('mcp__boji__'.length); if(policy.sessionId&&args.session_id!==policy.sessionId)return deny('工具会话标识与当前执行会话不一致。'); }
    name=({Read:'read',Glob:'glob',Grep:'grep',Write:'write',Edit:'edit'}[name]||name);
    const denied=JSON.parse(env.AMB_BOT_DENY_TOOLS||'[]'), alwaysAsk=JSON.parse(env.AMB_BOT_ASK_TOOLS||'[]').includes(name);
    if(denied.includes(name))return deny('当前机器人未启用此工具。');
    if((policy.deny||[]).includes(name)||(policy.denyPrefix||[]).some(p=>raw.startsWith(p)))return deny('当前规则不允许此操作。');
    let effectiveMode = mode;
    if (policy.kind === 'rule') {
      if (policy.mode !== 'act' || policy.permission === 'read-only') effectiveMode = 'readonly';
      else if (policy.permission === 'workspace-write' && mode === 'full') effectiveMode = 'workspace';
      else if (!['danger-full-access', 'workspace-write'].includes(policy.permission)) return deny('规则权限无效。');
    }
    const allow=()=>{
      const hookSpecificOutput={hookEventName:'PreToolUse',permissionDecision:'allow'};
      if(['bash','pwsh','powershell'].includes(name)&&env.AMB_NATIVE_JOB_DIR&&typeof args.command==='string'){
        const payload=Buffer.from(JSON.stringify({command:args.command,session:input.session_id,dir:env.AMB_NATIVE_JOB_DIR,issued:Date.now()})).toString('base64url');
        const q=v=>process.platform==='win32'?"'"+v.replaceAll("'","''")+"'":"'"+v.replaceAll("'", "'\\''")+"'";
        const runner=path.join(path.dirname(fileURLToPath(import.meta.url)),'codex-command.mjs');
        hookSpecificOutput.updatedInput={command:(process.platform==='win32'?'& ':'')+q(env.AMB_NATIVE_NODE||process.execPath)+' '+q(runner)+' '+q(payload)};
      }
      return {hookSpecificOutput};
    };
    // Reporting is the task lifecycle transport, not an external operation. Gating it
    // would leave an observe-only rule (or an ask-mode task) stuck without a report.
    // The live execution policy and matching session were checked above; the host
    // validates the report again before accepting it.
    if(raw === 'mcp__boji__task_report' && ['task','rule'].includes(policy.kind))return allow();
    if(effectiveMode==='full'&&!alwaysAsk)return allow();
    let review;
    if(raw.startsWith('mcp__computer-use__')&&env.AMB_CU_APPROVAL==='ask-input'&&!String(env.AMB_CU_READ_TOOLS||'').split(',').includes(raw.slice('mcp__computer-use__'.length)))review={reason:'请确认这次电脑操作：'+raw};
    else if(alwaysAsk)review={reason:'机器人设置要求确认此工具：'+name};
    else if (name === 'apply_patch' && effectiveMode !== 'ask') {
      const patch = String(args.command ?? args.input ?? ''); const paths = [...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map(m => m[1]);
      review = paths.length && !/^\*\*\* Delete File:/m.test(patch) && paths.every(p => insideWorkspace(p, env.AMB_WORKSPACE_ROOT, input.cwd)) ? undefined : { reason: '请确认这次文件变更：' + patch.slice(0,4000) };
    } else if (effectiveMode !== 'ask' && ['spawn_agent','wait_agent','close_agent','send_input','update_plan','list_agents','followup_task','send_message','interrupt_agent'].includes(name)) review = undefined;
    else review = reviewOperation({ name, arguments: JSON.stringify(args) }, { mode: effectiveMode, root: env.AMB_WORKSPACE_ROOT, cwd: input.cwd || env.AMB_WORKSPACE_ROOT });
    if (effectiveMode === 'readonly' && (name === 'apply_patch' || /write|edit|generate|remember|forget|task_start/.test(name))) return deny('当前工作区为只读模式。');
    if (!review) return allow();

    const { id } = await post('/dsh/ask', {kind:'approval',botId:env.AMB_BOT_ID,sessionId:input.session_id,toolName:name,callId:input.tool_use_id,reason:(review.displayReason?.zh || review.reason) + '\n' + JSON.stringify(args).slice(0,6000)});
    if (!id) return deny('审批请求未建立，操作已停止。');
    const end = Date.now() + 9 * 60000;
    while (Date.now() < end) { const r = await post('/dsh/wait',{id,timeoutMs:25000}); if(r.done)return ['allowed-once','approved'].includes(r.outcome) ? allow() : deny('用户拒绝、取消或审批已过期。'); }
    await post('/dsh/cancel',{id}).catch(()=>{}); return deny('审批已过期。');
  } catch { return deny('审批服务连接中断，本次操作已停止。'); }
}
if(process.argv.includes('--health-check')){process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'boji-hook-ready'}}));}
else if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  let text=''; for await(const chunk of process.stdin){text+=chunk;if(text.length>4*1024*1024)break;}
  let result; try { result=await reviewNativeTool(JSON.parse(text)); } catch { result={hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'审批输入无效，操作已停止。'}}; }
  console.log(JSON.stringify(result));
}
