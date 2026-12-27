import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TaskReport } from "./db.js";

export type CollaborationRole = "lead" | "worker" | "wrap";
export type CollaborationPhase = "plan" | "execute" | "review" | "wrap";
export type CollaborationStatus = "active" | "completed" | "blocked" | "stopped" | "failed";
export type CollaborationRuntimeStatus =
  | "starting"
  | "recovering"
  | "dispatching"
  | "queued"
  | "waiting"
  | "running"
  | "reconciling"
  | "completed"
  | "blocked"
  | "stopped"
  | "failed";
export interface CollaborationParticipant {
  botId: string;
  role: CollaborationRole;
  assignment: string;
  binding: string;
  /** Original Bot IDs in the owner's dependency declaration, including [] for a root. */
  dependsOn?: string[];
  parallel?: boolean; // Stored on the lead for independent worker assignments.
}
export interface CollaborationRow {
  id: string;
  groupId: string;
  sourceId: number;
  requestId: string;
  participants: CollaborationParticipant[];
  status: CollaborationStatus;
  reason: string;
  updatedAt: number;
}
export interface CollaborationStep {
  taskId: string;
  collaborationId: string;
  sequence: number;
  round: number;
  phase: CollaborationPhase;
  botId: string;
  settled: boolean;
  report?: TaskReport;
  files: string[];
}

export interface CollaborationRuntime {
  collaborationId: string;
  status: CollaborationRuntimeStatus;
  currentTaskId: string;
  currentBotId: string;
  currentPhase?: CollaborationPhase;
  currentRound: number;
  heartbeatAt: number;
  restartCount: number;
  lastError: string;
  updatedAt: number;
}

export function collaborationTaskId(id: string, sequence: number): string {
  return "t_gc_" + createHash("sha256").update(`${id}:${sequence}`).digest("hex").slice(0, 24);
}

export class CollaborationStore {
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS group_collaborations (
        id TEXT PRIMARY KEY, group_id TEXT NOT NULL, source_id INTEGER NOT NULL UNIQUE, request_id TEXT NOT NULL,
        participants TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL,
        UNIQUE(group_id, request_id));
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_group_collaboration ON group_collaborations(group_id) WHERE status = 'active';
      CREATE TABLE IF NOT EXISTS group_collaboration_steps (
        task_id TEXT PRIMARY KEY, collaboration_id TEXT NOT NULL, sequence INTEGER NOT NULL, round INTEGER NOT NULL,
        phase TEXT NOT NULL, bot_id TEXT NOT NULL, settled INTEGER NOT NULL DEFAULT 0, report TEXT, files TEXT NOT NULL DEFAULT '[]', plan_key TEXT NOT NULL DEFAULT '',
        UNIQUE(collaboration_id, sequence));
      CREATE INDEX IF NOT EXISTS group_collaboration_plan_key ON group_collaboration_steps(collaboration_id, plan_key) WHERE plan_key <> '';
      CREATE TABLE IF NOT EXISTS group_collaboration_failures (
        task_id TEXT PRIMARY KEY, status TEXT NOT NULL, reason TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS group_collaboration_pending_step ON group_collaboration_steps(settled, collaboration_id);
      CREATE TABLE IF NOT EXISTS group_collaboration_runtime (
        collaboration_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        current_task_id TEXT NOT NULL DEFAULT '',
        current_bot_id TEXT NOT NULL DEFAULT '',
        current_phase TEXT NOT NULL DEFAULT '',
        current_round INTEGER NOT NULL DEFAULT 0,
        heartbeat_at INTEGER NOT NULL DEFAULT 0,
        restart_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS group_collaboration_latest
        ON group_collaborations(group_id, source_id DESC);
      CREATE INDEX IF NOT EXISTS group_collaboration_open_steps
        ON group_collaboration_steps(collaboration_id, sequence) WHERE settled = 0;
    `);
  }

  atomic<T>(run: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = run();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  insert(row: CollaborationRow): void {
    this.db.prepare(`INSERT INTO group_collaborations(id, group_id, source_id, request_id, participants, status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(row.id, row.groupId, row.sourceId, row.requestId, JSON.stringify(row.participants), row.status, row.updatedAt);
    this.touchRuntime(row.id, { status: "starting" });
  }

  private row(r: Record<string, unknown> | undefined): CollaborationRow | undefined {
    if (!r) return;
    return {
      id: String(r.id), groupId: String(r.group_id), sourceId: Number(r.source_id), requestId: String(r.request_id),
      participants: JSON.parse(String(r.participants)), status: r.status as CollaborationStatus, reason: String(r.reason), updatedAt: Number(r.updated_at),
    };
  }

  get(id: string): CollaborationRow | undefined {
    return this.row(this.db.prepare("SELECT * FROM group_collaborations WHERE id = ?").get(id));
  }

  byRequest(groupId: string, requestId: string): CollaborationRow | undefined {
    return this.row(this.db.prepare("SELECT * FROM group_collaborations WHERE group_id = ? AND request_id = ?").get(groupId, requestId));
  }

  activeFor(groupId: string): CollaborationRow | undefined {
    return this.row(this.db.prepare("SELECT * FROM group_collaborations WHERE group_id = ? AND status = 'active'").get(groupId));
  }

  latest(groupId: string): CollaborationRow | undefined {
    return this.row(this.db.prepare("SELECT * FROM group_collaborations WHERE group_id = ? ORDER BY source_id DESC LIMIT 1").get(groupId));
  }

  runtime(id: string): CollaborationRuntime | undefined {
    const r = this.db.prepare("SELECT * FROM group_collaboration_runtime WHERE collaboration_id = ?").get(id) as Record<string, unknown> | undefined;
    if (!r) return;
    return {
      collaborationId: String(r.collaboration_id),
      status: r.status as CollaborationRuntimeStatus,
      currentTaskId: String(r.current_task_id),
      currentBotId: String(r.current_bot_id),
      currentPhase: r.current_phase ? r.current_phase as CollaborationPhase : undefined,
      currentRound: Number(r.current_round),
      heartbeatAt: Number(r.heartbeat_at),
      restartCount: Number(r.restart_count),
      lastError: String(r.last_error),
      updatedAt: Number(r.updated_at),
    };
  }

  touchRuntime(id: string, patch: Pick<CollaborationRuntime, "status"> & {
    step?: Pick<CollaborationStep, "taskId" | "botId" | "phase" | "round">;
    lastError?: string;
  }): void {
    const previous = this.runtime(id);
    const now = Date.now();
    const { status, step, lastError = "" } = patch;
    const taskId = step?.taskId ?? previous?.currentTaskId ?? "";
    const restartCount = (previous?.restartCount ?? 0) + Number(status === "recovering");
    // A streamed response can emit many task changes per second. The timestamp
    // records coordinator activity, never a claim that a remote job is alive.
    if (previous?.status === status && previous.currentTaskId === taskId &&
        previous.lastError === lastError && previous.restartCount === restartCount &&
        now - previous.heartbeatAt < 30_000) return;
    this.db.prepare(`INSERT INTO group_collaboration_runtime
      (collaboration_id,status,current_task_id,current_bot_id,current_phase,current_round,heartbeat_at,restart_count,last_error,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(collaboration_id) DO UPDATE SET
        status=excluded.status,current_task_id=excluded.current_task_id,current_bot_id=excluded.current_bot_id,
        current_phase=excluded.current_phase,current_round=excluded.current_round,heartbeat_at=excluded.heartbeat_at,
        restart_count=excluded.restart_count,last_error=excluded.last_error,updated_at=excluded.updated_at`)
      .run(id, status, taskId, step?.botId ?? previous?.currentBotId ?? "",
        step?.phase ?? previous?.currentPhase ?? "", step?.round ?? previous?.currentRound ?? 0,
        now, restartCount, lastError, now);
  }

  pending(): CollaborationRow[] {
    return this.db.prepare(`SELECT c.* FROM group_collaborations AS c WHERE c.status = 'active' OR EXISTS (
      SELECT 1 FROM group_collaboration_steps AS s WHERE s.collaboration_id = c.id AND s.settled = 0
    )`).all().map(r => this.row(r)!);
  }

  finish(id: string, status: Exclude<CollaborationStatus, "active">, reason: string): boolean {
    const commit = () => {
      const changed = this.db.prepare("UPDATE group_collaborations SET status = ?, reason = ?, updated_at = ? WHERE id = ? AND status = 'active'")
        .run(status, reason, Date.now(), id).changes === 1;
      if (changed) this.touchRuntime(id, {
        status, lastError: status === "blocked" || status === "failed" ? reason.slice(0, 1000) : "",
      });
      return changed;
    };
    return this.db.isTransaction ? commit() : this.atomic(commit);
  }

  addStep(id: string, sequence: number, round: number, phase: CollaborationPhase, botId: string): void {
    const taskId = collaborationTaskId(id, sequence);
    this.db.prepare(`INSERT INTO group_collaboration_steps(task_id, collaboration_id, sequence, round, phase, bot_id)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run(taskId, id, sequence, round, phase, botId);
    this.db.prepare("UPDATE group_collaborations SET updated_at = ? WHERE id = ?").run(Date.now(), id);
  }

  private toStep(r: Record<string, unknown> | undefined): CollaborationStep | undefined {
    if (!r) return;
    return {
      taskId: String(r.task_id), collaborationId: String(r.collaboration_id), sequence: Number(r.sequence), round: Number(r.round),
      phase: r.phase as CollaborationPhase, botId: String(r.bot_id), settled: !!r.settled,
      report: r.report ? JSON.parse(String(r.report)) : undefined, files: JSON.parse(String(r.files)),
    };
  }

  step(taskId: string): CollaborationStep | undefined {
    return this.toStep(this.db.prepare("SELECT * FROM group_collaboration_steps WHERE task_id = ?").get(taskId));
  }

  current(id: string): CollaborationStep | undefined {
    return this.toStep(this.db.prepare("SELECT * FROM group_collaboration_steps WHERE collaboration_id = ? ORDER BY sequence DESC LIMIT 1").get(id));
  }

  steps(id: string): CollaborationStep[] {
    return this.db.prepare("SELECT * FROM group_collaboration_steps WHERE collaboration_id = ? ORDER BY sequence")
      .all(id).map(r => this.toStep(r)!);
  }

  openSteps(id: string): CollaborationStep[] {
    return this.db.prepare("SELECT * FROM group_collaboration_steps WHERE collaboration_id = ? AND settled = 0 ORDER BY sequence")
      .all(id).map(r => this.toStep(r)!);
  }

  history(id: string, afterRound: number): CollaborationStep[] {
    return this.db.prepare("SELECT * FROM group_collaboration_steps WHERE collaboration_id = ? AND round >= ? AND settled = 1 ORDER BY sequence")
      .all(id, afterRound).map(r => this.toStep(r)!);
  }

  noteFailure(taskId: string, status: "failed" | "blocked", reason: string): void {
    this.db.prepare("INSERT INTO group_collaboration_failures(task_id,status,reason) VALUES(?,?,?)")
      .run(taskId, status, reason);
  }

  failures(id: string, round: number) {
    return this.db.prepare(`SELECT s.task_id AS taskId,s.bot_id AS botId,f.reason FROM group_collaboration_steps s
      JOIN group_collaboration_failures f ON f.task_id=s.task_id WHERE s.collaboration_id=? AND s.round=? ORDER BY s.sequence`)
      .all(id,round) as unknown as { taskId: string; botId: string; reason: string }[];
  }

  activity(id: string) {
    return this.db.prepare(`SELECT s.task_id AS taskId,s.round,s.phase,s.bot_id AS botId,s.settled,
      COALESCE(f.status,NULLIF(r.outcome,''),r.state,CASE s.settled WHEN 1 THEN 'stopped' ELSE 'pending' END) AS state,
      COALESCE(f.reason,json_extract(s.report,'$.summary')) AS summary,
      json_extract(s.report,'$.handoff.verification') AS verification,r.started_at AS startedAt,r.ended_at AS endedAt
      FROM group_collaboration_steps s LEFT JOIN group_collaboration_failures f ON f.task_id=s.task_id
      LEFT JOIN runs r ON r.rowid=(SELECT rowid FROM runs WHERE task_id=s.task_id ORDER BY queued_at DESC,rowid DESC LIMIT 1)
      WHERE s.collaboration_id=? ORDER BY s.sequence`).all(id) as unknown as {
        taskId: string; round: number; phase: CollaborationPhase; botId: string; settled: number; state: string;
        summary: string | null; verification: string | null; startedAt: number | null; endedAt: number | null;
      }[];
  }

  repeatedPlan(id: string, fingerprint: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM group_collaboration_steps WHERE collaboration_id = ? AND plan_key = ? LIMIT 1")
      .get(id, fingerprint);
  }

  settle(taskId: string, report?: TaskReport, files: string[] = [], planKey = ""): boolean {
    return this.db.prepare("UPDATE group_collaboration_steps SET settled = 1, report = ?, files = ?, plan_key = ? WHERE task_id = ? AND settled = 0")
      .run(report ? JSON.stringify(report) : null, JSON.stringify(files), planKey, taskId).changes === 1;
  }
}
