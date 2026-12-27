import { useEffect, useRef, useState } from "preact/hooks";
import { html, Sheet, Notice, Spinner, Portal } from "./ui.js";
import { requestGoal } from "../lib/goal-api.js";
import { t, fmtNum } from "../lib/i18n.js";
const statusKey = status => "custom.goal.status" + status[0].toUpperCase() + status.slice(1);
export function GoalControl({ botId, scopeKey, open, draft, onOpen, onClose }) {
  const [data, setData] = useState(null), [error, setError] = useState("");
  const alive = useRef(true), busy = useRef(false), scope = useRef(0),reads=useRef(0),actionFailed=useRef(false);
  const load = async () => {
    const requestScope = scope.current,read=++reads.current;
    try { const d = await requestGoal(botId); if (alive.current && requestScope === scope.current && read===reads.current && !busy.current) { setData(d); if(!actionFailed.current)setError(""); } }
    catch (e) { if (alive.current && requestScope === scope.current&&!actionFailed.current) setError(e.message); }
  };
  useEffect(() => { alive.current = true; scope.current++;actionFailed.current=false;setError('');setData(null); load(); return () => { alive.current = false; scope.current++; }; }, [botId, scopeKey]);
  useEffect(() => {
    if (!open && data?.goal?.status !== "active" && data?.pending?.state!=='queued') return;
    if (open) load();
    const timer = setInterval(() => document.visibilityState === "visible" && !busy.current && load(), 5000);
    return () => clearInterval(timer);
  }, [open, data?.goal?.status,data?.pending?.state]);
  const change = async body => {
    if (busy.current || !data) return;
    busy.current = true;actionFailed.current=false;setError('');const requestScope=++scope.current;
    try { const d = await requestGoal(botId, { method: "PUT", body: { ...body, signature: data.signature }, timeoutMs: 120000 }); if (alive.current && requestScope === scope.current) { setData(d); setError(""); } return d; }
    catch (e) { if (alive.current && requestScope === scope.current) {actionFailed.current=true;setError(e.message);} throw e; }
    finally { busy.current = false; }
  };
  const goal = data?.goal, status = data?.recovery?.blocked ? 'blocked' : goal?.status;
  const pending=data?.pending?.state==='queued'&&status!=='active';
  if (!goal && !pending && !open) return null;
  return html`<div class="goal-control"><button type="button" class="workspace-chip goal-chip" onClick=${onOpen} title=${t("custom.goal.command")}><span aria-hidden="true">◎</span><span>${t("custom.goal.title")}${goal ? " · " + (pending?t('custom.goal.waitingResume'):t(statusKey(status))) : ""}</span></button>
    ${open && html`<${Portal}><${GoalSheet} key=${data?.signature || "loading"} data=${data} error=${error} draft=${draft} onChange=${change} onRefresh=${load} onClose=${onClose} /><//>`}</div>`;
}
function GoalSheet({ data, error, draft, onChange, onRefresh, onClose }) {
  const goal = data?.goal, status = data?.recovery?.blocked ? 'blocked' : goal?.status;
  const [objective, setObjective] = useState(draft || goal?.objective || "");
  const [budget, setBudget] = useState(goal?.tokenBudget == null ? "" : String(goal.tokenBudget));
  const [working, setWorking] = useState(false);
  const [feedback,setFeedback]=useState('');const feedbackRef=useRef(null);
  const pending=data?.pending?.state==='queued'&&status!=='active';
  useEffect(()=>{if(error||feedback||pending)feedbackRef.current?.scrollIntoView({block:'nearest'});},[error,feedback,pending]);
  const workingRef = useRef(false);
  const act = async body => { if (workingRef.current) return; workingRef.current = true; setWorking(true);setFeedback('');try { const d=await onChange(body);if(d)setFeedback(d.pending?.state==='queued'?'resumeQueued':'actionSaved'); } catch {} finally { workingRef.current = false; setWorking(false); } };
  const submit = e => { e.preventDefault(); void act({ action: "set", objective, ...(budget.trim() ? { tokenBudget: Number(budget) } : {}) }); };
  return html`<${Sheet} title=${t("custom.goal.title")} onClose=${() => !workingRef.current && onClose()} closable=${!working} sticky=${working}>
    <div class="goal-panel" aria-busy=${working}>
      <p>${t("custom.goal.intro")}</p>
      ${data?.recovery?.blocked && html`<${Notice} tone="red">${data.recovery.error}<//>`}
      ${!data ? html`<p><${Spinner} /> ${t("custom.goal.loading")}</p>` : !data.supported ? html`<${Notice}>${t("custom.goal.unsupported")}<//>` : html`
        <p class="goal-scope">${t("custom.goal.signature", { name: `${data.workspace.deviceName} · ${data.workspace.name}` })}</p>
        ${goal && html`<div class="goal-progress"><strong>${t(statusKey(status))}</strong><p>${goal.objective}</p><small>${t("custom.goal.tokens", { used: fmtNum(goal.tokensUsed), budget: goal.tokenBudget == null ? "—" : fmtNum(goal.tokenBudget) })}</small><p class="muted">${t(data.synced ? "custom.goal.synced" : "custom.goal.cached")}</p></div>`}
        <form onSubmit=${submit}>
          <label>${t("custom.goal.objective")}<textarea data-autofocus rows="4" maxLength="10000" required value=${objective} disabled=${working} onInput=${e => setObjective(e.target.value)} /></label>
          <label>${t("custom.goal.budget")}<input type="number" min="1" max="1000000000" step="1" value=${budget} disabled=${working} onInput=${e => setBudget(e.target.value)} placeholder=${t("custom.goal.optional")} /></label>
          <button type="submit" class="btn primary" disabled=${working || !objective.trim()}>${working ? t("custom.goal.loading") : t(goal ? "custom.goal.save" : "custom.goal.start")}</button>
        </form>
        ${goal && html`<div class="goal-actions"><button type="button" class="btn" disabled=${working} onClick=${() => act({ action: pending||status === "active" ? "pause" : "resume", ...(budget.trim() ? { tokenBudget: Number(budget) } : {}) })}>${t(working?'custom.goal.loading':pending?'custom.goal.cancelResume':status === "active" ? "custom.goal.pause" : "custom.goal.resume")}</button><button type="button" class="btn" disabled=${working || goal.status === "complete"} onClick=${() => act({ action: "complete" })}>${t("custom.goal.complete")}</button><button type="button" class="btn" disabled=${working} onClick=${() => act({ action: "clear" })}>${t("custom.goal.clear")}</button></div>`}
        <p class="muted">${t("custom.goal.clearHint")}</p><p class="muted">${t("custom.goal.hint")}</p>
      `}
      <div ref=${feedbackRef} class=${`goal-feedback${error||data?.pending?.state==='failed'?' error':''}`} role=${error?'alert':'status'}>
       ${error||(status!=='active'&&data?.pending?.state==='failed'?data.pending.error:'')||(pending?t('custom.goal.resumeQueued'):feedback?t(`custom.goal.${feedback==='resumeQueued'&&status==='active'?'actionSaved':feedback}`):'')}
      </div>
      <button type="button" class="btn" disabled=${working} onClick=${onRefresh}>${t("custom.goal.refresh")}</button>
    </div>
  <//>`;
}
