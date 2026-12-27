// Evidence only: elapsed time by itself never means a command or training is alive.
const QUIET_MS = 120_000;
const stepTime = step => Math.max(step.updatedAt || 0, (step.at || 0) + (step.status === 'running' ? 0 : step.ms || 0));
const messageTime = message => message.updatedAt || message.at || 0;
export function workProgress(steps = [], startedAt, now = Date.now(), evidenceAt = 0, active = steps.findLast(s => s.status === 'running')) {
  const last = steps.findLast(s => !['model', 'steer'].includes(s.kind));
  const updatedAt = Math.max(startedAt || now, evidenceAt, ...steps.map(stepTime));
  const silentFor = Math.max(0, now - updatedAt);
  const output = active?.kind === 'tool' ? String(active.outputPreview ?? active.outputTail ?? active.output ?? '').split(/[\r\n]+/).filter(Boolean).at(-1) : '';
  return { active, last, updatedAt, silentFor, stale: silentFor >= QUIET_MS,
    stepMs: Math.max(0, now - (active?.at || startedAt || now)),
    // Keep the inline summary readable. Full tool output remains expandable.
    output: output?.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').slice(0, 160) || '' };
}

// A complete assistant message is not a terminal turn. Without a fresh event
// we report uncertainty, not continued thinking or continued GPU work.
export function liveTurnStatus(item, { reconnecting = false, stopping = false, awaitingUser = false } = {}, now = Date.now()) {
  const steps = item.activity || [];
  const messages = (item.assistantMessages || []).filter(m => m.text?.trim());
  const latest = messages.reduce((last, m) => !last || messageTime(m) >= messageTime(last) ? m : last, null);
  const savedAnswerAt = Math.max(0, ...(item.nativeReplies || []).map(messageTime));
  const messagesAt = messageTime(latest || {});
  const textAt = item.textUpdatedAt || 0;
  const finalAt = Math.max(savedAnswerAt, item.textFinal && item.text ? textAt : 0,
    latest?.phase === 'final_answer' && latest.status === 'complete' ? messagesAt : 0);
  const operation = steps.findLast(s => s.status === 'running' && !['model', 'steer'].includes(s.kind));
  const model = steps.findLast(s => s.kind === 'model' && s.status === 'running');
  const progress = workProgress(steps, item.startedAt, now,
    Math.max(messagesAt, textAt, item.interimUpdatedAt || 0, savedAnswerAt, item.acceptedAt || 0), operation || model);
  const complete = (finalAt > 0 || item.textFinal && !!item.text) && finalAt >= Math.max(messagesAt, textAt, item.interimUpdatedAt || 0, model?.at || 0);
  const hasOutput = !!(item.text || item.interim?.length || messages.length || savedAnswerAt);
  let state;
  if (stopping) state = 'stopping';
  else if (reconnecting) state = 'reconnecting';
  else if (awaitingUser) state = 'awaitingUser';
  else if (operation) state = now - stepTime(operation) >= QUIET_MS ? 'uncertain' : 'operation';
  else if (progress.last?.kind === 'retry' && stepTime(progress.last) > Math.max(messagesAt, textAt, item.interimUpdatedAt || 0, model?.at || 0)) state = 'modelRetry';
  else if (complete) state = progress.stale ? 'endUncertain' : 'waitingEnd';
  else if (progress.stale) state = 'uncertain';
  else if (latest?.status === 'streaming' || item.text && !item.textFinal && textAt > messagesAt) state = 'streaming';
  else if (item.inputAcknowledged === false && !hasOutput && !steps.length) state = 'sending';
  else if (model) state = 'waitingFirst';
  else if (hasOutput || progress.last) state = 'waitingNext';
  else state = 'waitingFirst';
  return { ...progress, state, operation, model };
}

