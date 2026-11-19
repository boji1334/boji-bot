import { useEffect, useRef, useState } from "preact/hooks";
import { html, Sheet, Notice, Spinner, CopyButton, Portal } from "./ui.js";
import { api } from "../lib/api.js";
import { t, fmtNum } from "../lib/i18n.js";
import { commandChoices } from "../lib/composer-commands.js";
const label = k => t(`custom.native.${k}`);
const num = v => v == null ? "—" : fmtNum(v);
const statusText = v => typeof v === "string" ? v : v?.type || v?.status || "—";
export function NativeControls({botId,scopeKey,busy,kind,onClose,onStatus,onSend}) {
  const [data,setData]=useState(null),[error,setError]=useState("");
  const epoch=useRef(0),reading=useRef(null),alive=useRef(true),mutating=useRef(false);
  const base=`/bots/${encodeURIComponent(botId)}/native`;
  const load=async()=>{
    reading.current?.abort();const ac=new AbortController();reading.current=ac;const e=++epoch.current;
    try{const value=await api(base,{signal:ac.signal});if(alive.current&&e===epoch.current){setData(value);setError("");onStatus(value);}}
    catch(err){if(alive.current&&e===epoch.current&&err.name!=="AbortError")setError(err.message);}
  };
  useEffect(()=>{alive.current=true;setData(null);setError("");void load();return()=>{alive.current=false;epoch.current++;reading.current?.abort();};},[botId,scopeKey]);
  useEffect(()=>{if(!busy)void load();},[busy]);
  useEffect(()=>{if(kind)void load();},[kind]);
  const act=async body=>{
    if(mutating.current||!data)throw Error(label("wait"));
    mutating.current=true;reading.current?.abort();const e=++epoch.current;
    try{const value=await api(base,{method:"POST",body:{...body,signature:data.signature},timeoutMs:120000});
      if(!alive.current||e!==epoch.current)throw Error(label("scopeChanged"));
      if(body.action==="mode"){const next={...data,...value};setData(next);onStatus(next);}setError("");return value;
    }catch(err){if(alive.current&&e===epoch.current)setError(err.message);throw err;}
    finally{mutating.current=false;}
  };
  if(!kind)return null;
  return html`<${Portal}><${NativeSheet} key=${`${kind}:${data?.signature||"loading"}`} kind=${kind} data=${data} error=${error} busy=${busy} onRefresh=${load} onAction=${act} onClose=${onClose} onSend=${onSend}/><//>`;
}
function NativeSheet({kind,data,error,busy,onRefresh,onAction,onClose,onSend}) {
  const [working,setWorking]=useState(false),[servers,setServers]=useState(null),[cursor,setCursor]=useState(null),[mcpError,setMcpError]=useState("");
  const [target,setTarget]=useState("changes"),[arg,setArg]=useState("");
  const lock=useRef(false),alive=useRef(true);
  useEffect(()=>()=>{alive.current=false;},[]);
  const act=async fn=>{if(lock.current)return;lock.current=true;setWorking(true);try{await fn();}catch{}finally{lock.current=false;if(alive.current)setWorking(false);}};
  const mcp=async append=>{
    try{const result=await onAction({action:"mcp",...(append&&cursor?{cursor}:{})});if(alive.current){setServers(old=>append?[...(old||[]),...result.data]:result.data);setCursor(result.nextCursor);setMcpError("");}}
    catch(e){if(alive.current)setMcpError(e.message);}
  };
  useEffect(()=>{if(kind==="mcp"&&data?.supported)void act(()=>mcp(false));},[kind,data?.signature]);
  const send=command=>{onClose();onSend(command);};
  const nativeOnly=["plan","code","mcp","compact","review"].includes(kind);
  const usage=data?.tokenUsage, last=usage?.last,total=usage?.total;
  const rows=kind==="usage"?[
    [label("inputTokens"),num(total?.inputTokens)],[label("outputTokens"),num(total?.outputTokens)],
    [label("cachedTokens"),num(total?.cachedInputTokens)],[label("reasoningTokens"),num(total?.reasoningOutputTokens)],
    [label("totalTokens"),num(total?.totalTokens)],[label("contextTokens"),num(last?.totalTokens)],
    [label("contextWindow"),num(usage?.modelContextWindow)],
  ]:[
    [label("engine"),data?.engine==="codex"?`Codex app-server${data.version?" · "+data.version:""}`:data?.engine||"—"],
    [label("threadId"),data?.threadId||label("noSession")],[label("sessionId"),data?.sessionId||"—"],
    [label("selectedModel"),data?.selectedModel||"—"],[label("appliedModel"),data?.model||"—"],
    [label("reasoning"),data?.selectedEffort||"auto"],[label("appliedEffort"),data?.effort||"auto"],
    [label("mode"),label(data?.mode==="plan"?"planMode":"codeMode")],[label("turns"),num(data?.turns)],
    [label("contextTokens"),num(last?.totalTokens)],[label("contextWindow"),num(usage?.modelContextWindow)],
    [label("connection"),label(data?.loaded?"loaded":"cached")],
  ];
  return html`<${Sheet} title=${t(`custom.native.commands.${kind}`)} onClose=${()=>!lock.current&&onClose()} closable=${!working} sticky=${working}>
    <div class="native-panel" aria-busy=${working}>
      ${error&&html`<${Notice} tone="red">${error}<//>`}
      ${!data?html`<p role="status"><${Spinner}/> ${label("loading")}</p>`:html`
        <p class="native-scope">${data.workspace.deviceName} · ${data.workspace.name}<br/><code>${data.workspace.root}</code></p>
        ${nativeOnly&&!data.supported?html`<${Notice}>${label("unsupported")}<//>`:html`
          ${["status","usage"].includes(kind)&&html`<dl class="native-stats">${rows.map(([k,v])=>html`<div><dt>${k}</dt><dd>${v}${k===label("threadId")&&data.threadId&&html`<${CopyButton} text=${data.threadId}/>`}</dd></div>`)}</dl><p class="muted">${label(kind==="usage"?"usageHint":"statusHint")}</p>`}
          ${["plan","code"].includes(kind)&&html`<p>${label("planHint")}</p><p><strong>${label("mode")}: </strong>${label(data.mode==="plan"?"planMode":"codeMode")}</p><div class="native-actions"><button type="button" class="btn ${kind==="plan"?"primary":""}" disabled=${working||busy||data.mode==="plan"} onClick=${()=>act(()=>onAction({action:"mode",mode:"plan"}))}>${label("enterPlan")}</button><button type="button" class="btn ${kind==="code"?"primary":""}" disabled=${working||busy||data.mode!=="plan"} onClick=${()=>act(()=>onAction({action:"mode",mode:"default"}))}>${label("enterCode")}</button></div><p class="muted">${label("planNext")}</p>`}
          ${kind==="mcp"&&html`<p>${label("mcpHint")}</p>${mcpError&&html`<${Notice} tone="red">${mcpError}<//>`}${servers?.map(v=>html`<article class="native-server"><strong>${v.name}</strong><span>${label("auth")}: ${v.authStatus} · ${label("connection")}: ${statusText(v.runtimeStatus)}</span><small>${label("tools")} ${v.tools} · ${label("resources")} ${v.resources} · ${label("templates")} ${v.resourceTemplates}</small>${v.toolsError&&html`<p role="alert">${label("mcpToolsError")}</p>`}</article>`)}${servers?.length===0&&html`<p>${label("mcpEmpty")}</p>`}<div class="native-actions"><button type="button" class="btn" disabled=${working} onClick=${()=>act(()=>mcp(false))}>${label("refresh")}</button>${cursor&&html`<button type="button" class="btn" disabled=${working} onClick=${()=>act(()=>mcp(true))}>${label("more")}</button>`}</div>`}
          ${kind==="compact"&&html`<p>${label("compactHint")}</p><${Notice}>${label("modelCost")}<//><button type="button" class="btn primary" disabled=${working||busy||!data.threadId||data.goal?.status==="active"} onClick=${()=>send("/compact")}>${label("compactStart")}</button>`}
          ${kind==="review"&&html`<p>${label("reviewHint")}</p><form onSubmit=${e=>{e.preventDefault();send(target==="changes"?"/review":`/review ${target} ${arg.trim()}`);}}><label>${label("reviewTarget")}<select class="field" value=${target} onChange=${e=>{setTarget(e.target.value);setArg("");}}>${["changes","branch","commit","custom"].map(v=>html`<option value=${v}>${label("target"+v[0].toUpperCase()+v.slice(1))}</option>`)}</select></label>${target!=="changes"&&html`<label>${label("reviewArg")}<input class="field" required maxLength="10000" value=${arg} onInput=${e=>setArg(e.target.value)}/></label>`}<p class="muted">${label("modelCost")}</p><button type="submit" class="btn primary" disabled=${working||busy||(target!=="changes"&&!arg.trim())||data.goal?.status==="active"}>${label("reviewStart")}</button></form>`}
          ${kind==="help"&&html`<dl class="native-stats">${commandChoices(t).map(([cmd,desc])=>html`<div><dt><code>${cmd}</code></dt><dd>${desc}</dd></div>`)}</dl><p class="muted">${label("helpHint")}</p>`}
        `}
      `}
      ${working&&html`<p role="status"><${Spinner}/> ${label("loading")}</p>`}
      ${kind!=="mcp"&&html`<button type="button" class="btn" disabled=${working} onClick=${onRefresh}>${label("refresh")}</button>`}
    </div>
  <//>`;
}
