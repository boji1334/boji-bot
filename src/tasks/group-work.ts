import type { RuleRow, RunRow, TaskRow } from "../store/db.js";
import { workerIds, type GroupGoal } from "./group-background.js";
import type { Stage } from "./stage.js";

type State = "working" | "waiting" | "paused" | "queued" | "external" | "scheduled" | "completed" | "stopped" | "failed";
type Status = { due?: number; queued?: boolean; verifying?: boolean; repeated?: boolean; gap?: string; resource?: string;
  revision?: number; unconfirmed?: string[]; history?: { revision: number; objective: string }[] };
type WorkItem = {
  id: string;
  botId: string;
  title: string;
  kind: "task" | "rule";
  state: State;
  updatedAt: number;
  message?: string;
  reason?: string;
  nextRunAt?: number;
  signal?: "external" | "verify" | "stalled";
  gap?: string;
  resource?: string;
  goal?: { source: number; objective: string; reviews: number; worker?: string; workers?: string[]; missing?: boolean;
    action?: string; revision?: number; unconfirmed?: string[]; history?: Status["history"] };
};

function taskState(stage: Stage, paused: boolean): State {
  if (stage.key === "stopped" || stage.key === "failed") return stage.key;
  if (stage.key === "ready") return "completed";
  if (stage.group === "needs") return "waiting";
  // Pausing holds future runs. An in-flight turn is still allowed to finish.
  if (stage.key === "working/queued") return paused ? "paused" : "queued";
  return "working";
}

function ruleState(rule: RuleRow, run: RunRow | undefined, paused: boolean, waiting: boolean): State {
  if (rule.mode === "off") return "stopped";
  if (run?.state === "running" || run?.state === "settling") return waiting ? "waiting" : "working";
  if (rule.pausedReason) return "waiting";
  if (run?.state === "queued") return paused ? "paused" : "queued";
  // A one-shot check with a final result stays in history even if its bot is paused later.
  if (rule.nextRunAt || rule.trigger.kind === "event") return paused ? "paused" : "scheduled";
  if (run?.outcome === "failed" || run?.outcome === "budget") return "failed";
  if (run?.outcome === "done" && run.report?.state !== "progress") return "completed";
  return "stopped";
}

/** One projection for the sidebar, group header and optional inspector. Never include raw prompts or activity. */
export class GroupWork {
  private tasks = { working: 0, waiting: 0, paused: 0, queued: 0, external: 0, scheduled: 0, completed: 0, stopped: 0, failed: 0 };
  private checks = { watching: 0, completed: 0, unverified: 0, reportedAt: 0 };
  private items?: WorkItem[];
  private latestResult?: { state: "completed" | "stopped" | "failed"; at: number };

  constructor(details: boolean) {
    if (details) this.items = [];
  }

  private count(state: State, at: number) {
    this.tasks[state]++;
    if (state !== "completed" && state !== "stopped" && state !== "failed") return;
    if (!this.latestResult || at > this.latestResult.at) this.latestResult = { state, at };
  }

  task(task: TaskRow, stage: Stage, paused: boolean, goal?: GroupGoal & { missing_reviews: number }, status: Status = {}) {
    const state = status.due ? (paused ? "paused" : status.queued ? "queued" : "external") : taskState(stage, paused);
    this.count(state, task.endedAt || task.updatedAt);
    if (!this.items) return;
    const report = task.report;
    this.items.push({
      id: task.id, botId: task.botId, title: task.title, kind: "task", state,
      updatedAt: task.updatedAt, message: !status.gap ? report?.message?.slice(0, 240) : undefined,
      signal: status.verifying ? "verify" : state === "external" ? (status.repeated ? "stalled" : "external") : undefined,
      nextRunAt: state === "external" ? status.due : undefined,
      gap: status.gap, resource: status.resource,
      reason: state === "waiting" ? stage.label : undefined,
      goal: goal && {
        source: goal.source, objective: goal.objective, reviews: goal.missing_reviews,
        worker: workerIds(goal.watch)[0], workers: workerIds(goal.watch),
        revision: status.revision, history: status.history, unconfirmed: status.unconfirmed,
        action: report?.state === "progress" ? report.handoff?.action : undefined,
      },
    });
  }

  rule(rule: RuleRow, runs: RunRow[], paused: boolean, waiting: boolean) {
    const [run, previous] = runs;
    const state = ruleState(rule, run, paused, waiting);
    const updatedAt = Math.max(rule.updatedAt, run?.endedAt || run?.startedAt || 0);
    this.count(state, updatedAt);
    if (rule.kind === "check" && rule.trigger.kind === "schedule" && rule.trigger.schedule.kind === "once") {
      if (rule.mode === "act" && ["working", "queued", "scheduled"].includes(state)) this.checks.watching++;
      else if (rule.mode === "act" && state === "completed" && run?.report?.state === "done") this.checks.completed++;
      else this.checks.unverified++;
      this.checks.reportedAt = Math.max(this.checks.reportedAt, run?.report?.at ?? previous?.report?.at ?? 0);
    }
    this.items?.push({
      id: rule.id, botId: rule.botId, title: rule.title, kind: "rule", state,
      updatedAt,
      message: run?.report?.message?.slice(0, 240),
      nextRunAt: state === "scheduled" && rule.nextRunAt ? rule.nextRunAt : undefined,
    });
  }

  snapshot() {
    const { tasks, checks, items, latestResult } = this;
    if (!items) return { tasks, checks, latestResult };
    // A previously linked member may have left the group or archived their task.
    const visible = new Set(items.filter(item => item.kind === "task" && item.state !== "stopped").map(item => item.id));
    for (const { goal } of items) {
      if (!goal?.workers?.length) continue;
      const valid = goal.workers.filter(id => visible.has(id));
      goal.missing = valid.length !== goal.workers.length;
      goal.workers = valid;
      goal.worker = valid[0] ?? "";
      goal.unconfirmed = goal.unconfirmed?.filter(id => visible.has(id));
    }
    return { tasks, checks, latestResult, items: items.sort((a, b) => b.updatedAt - a.updatedAt) };
  }
}
