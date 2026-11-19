import readline from "node:readline";
const send = value => console.log(JSON.stringify(value));
const sessions = new Map(), active = new Map(), ended = new Map();
let seq = 0;
function finish(threadId, status = "completed") {
  const turn = active.get(threadId);
  if (!turn) return;
  clearTimeout(turn.timer);
  active.delete(threadId);
  ended.set(threadId, { id: turn.id, status, items: [{ type: 'agentMessage', phase: 'final_answer', text: turn.text }] });
  if (turn.silent) return;
  send({ method: "item/completed", params: { threadId, item: { id: turn.id + "-command", type: "commandExecution", command: "fixture", exitCode: 0, status: "completed" } } });
  if (status === "completed") send({ method: "item/completed", params: { threadId, item: { type: "agentMessage", id: turn.id + "-message", phase: "final_answer", text: turn.text } } });
  send({ method: "turn/completed", params: { threadId, turn: { id: turn.id, status } } });
}
function begin(threadId, text, delay = 600) {
  const id = "turn-" + ++seq;
  const turn = { id, text, timer: setTimeout(() => finish(threadId), delay) };
  active.set(threadId, turn);
  send({ method: "turn/started", params: { threadId, turn: { id } } });
  send({ method: "item/started", params: { threadId, item: { type: "commandExecution", id: id + "-command", command: "fixture", status: "inProgress" } } });
  return { id, status: "inProgress" };
}
for await (const line of readline.createInterface({ input: process.stdin })) {
  const m = JSON.parse(line), p = m.params || {};
  if (m.id === undefined) continue;
  let result = {};
  if (m.method === "initialize") result = { userAgent: "codex/0.167.0", platformFamily: "test" };
  else if (m.method === "hooks/list") result = { data: [{ command: "codex-hook.mjs" }] };
  else if (m.method === "thread/start") { const id = "native-" + ++seq; sessions.set(id, p); result = { thread: { id } }; }
  else if (m.method === "thread/resume") { sessions.set(p.threadId, p); result = { thread: { id: p.threadId } }; if (p.threadId.startsWith("autonomous")) begin(p.threadId, "autonomous", 900); }
  else if (m.method === "fixture/wake") result = { turn: begin(p.threadId, "autonomous", p.delay || 900) };
  else if (m.method === "fixture/dropCompletion") active.get(p.threadId).silent = true;
  else if (m.method === "thread/read") result = { thread: { id: p.threadId, status: { type: active.has(p.threadId) ? 'active' : 'idle' } } };
  else if (m.method === "thread/turns/list") result = { data: ended.has(p.threadId) ? [ended.get(p.threadId)] : [] };
  else if (m.method === "turn/start") {
    if (active.has(p.threadId)) { send({ id: m.id, error: { code: -32600, message: "Thread already has an active turn" } }); continue; }
    result = { turn: begin(p.threadId, p.input.map(i => i.text || "").join("\n")) };
  }
  else if (m.method === "turn/steer") {
    const turn = active.get(p.threadId);
    if (!turn || turn.id !== p.expectedTurnId) { send({ id: m.id, error: { code: -32600, message: "No active turn matching expected turn" } }); continue; }
    turn.text += "\nsteered:" + p.input.map(i => i.text || "").join("\n");
    result = { turnId: turn.id };
  }
  else if (m.method === "turn/interrupt") finish(p.threadId, "interrupted");
  else if (m.method === "thread/unsubscribe") finish(p.threadId, "interrupted");
  send({ id: m.id, result });
}
