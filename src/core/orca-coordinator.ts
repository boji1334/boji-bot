import { collaborationTaskId, type CollaborationPhase, type CollaborationRow, type CollaborationStep } from "../store/collaboration.js";

type Dispatch = { id: string; task_id: string; assignee_handle: string; status: string };
type Task = { id: string; status: string };
type Terminal = { handle: string; connected: boolean; writable: boolean };
type Assignment = Pick<CollaborationStep, "taskId" | "botId" | "sequence" | "round" | "phase">;
interface OrchestrationDb {
  createRun(input: { objective: string; coordinatorHandle: string; coordinatorPaneKey: null }): { id: string };
  createTask(input: { id: string; runId: string; spec: string; deps: string[] }): Task;
  listTasks(filter?: { ready: true }): Task[];
  countTasksByStatus(): { failed: number; ready: number; dispatched: number };
  getDispatchContextById(id: string): Dispatch | undefined;
  getDispatchContext(taskId: string): Dispatch | undefined;
  createDispatchContext(input: { taskId: string; assigneeHandle: string; creator: { kind: "system" }; maxDepth: number }): Dispatch;
  commitWorkerDoneMessageMutation<T>(fn: () => T): T;
  insertMessage(input: { type: "worker_done"; runId: string; senderDispatchId: string; from: string;
    to: string; subject: string; body: string; payload: string }): { id: string };
  markAsRead(ids: string[], reader: { kind: "orca" }): void;
  close(): void;
}
interface Runtime {
  listTerminals(): Promise<{ terminals: Terminal[] }>;
  deliverBotTask(handle: string, operationId: string): void;
}
interface Coordinator {
  run(): Promise<{ status: string }>;
  stop(): void;
}
export interface OrcaOrchestration {
  OrchestrationDb: new (file: string) => OrchestrationDb;
  Coordinator: new (db: OrchestrationDb, runtime: Runtime, options: {
    spec: string; coordinatorHandle: string; pollIntervalMs: number; onLog(message: string): void;
  }) => Coordinator;
  reconcileLifecycleMessage(db: OrchestrationDb, message: { id: string }): { action: string; taskId?: string };
  evaluateDagConvergence(db: OrchestrationDb, log: (text: string) => void): string;
}

/** Orca polls its entire database. Give every job a private view, rebuilt from the
 * same atomic journal as the group transcript. Rebinding a dispatch on restart
 * never submits a new Bot turn. Only a fresh native dispatch may append a step. */
export class OrcaCoordinator {
  private readonly db: OrchestrationDb;
  private readonly coordinator: Coordinator;
  private readonly runId: string;
  private readonly owner: string;
  private readonly nodes = new Map<string, Assignment>();
  private stopped = false;
  private started = false;

  constructor(private api: OrcaOrchestration, private job: CollaborationRow, private host: {
    dispatch(node: Assignment): void;
    failed(error: unknown): void;
  }) {
    this.owner = "group:" + job.id;
    this.db = new api.OrchestrationDb(":memory:");
    const spec = job.participants.map(p => p.assignment).join("\n");
    try {
      this.runId = this.db.createRun({ objective: spec, coordinatorHandle: this.owner, coordinatorPaneKey: null }).id;
      this.coordinator = new api.Coordinator(this.db, {
        // Bind the ordered census to the exact assignees of Orca's ready tasks.
        listTerminals: async () => ({ terminals: this.db.listTasks({ ready: true }).map(task => ({
          handle: this.handle(task.id), connected: true, writable: true,
        })) }),
        deliverBotTask: (handle, id) => {
          if (this.stopped) return;
          const dispatch = this.db.getDispatchContextById(id);
          if (!dispatch || dispatch.status !== "dispatched" || dispatch.assignee_handle !== handle ||
              this.handle(dispatch.task_id) !== handle) throw Error("Orca dispatch did not match the assigned Bot");
          host.dispatch(this.nodes.get(dispatch.task_id)!);
        },
      }, { spec, coordinatorHandle: this.owner, pollIntervalMs: 100, onLog: message => {
        if (!this.stopped && /^Failed to (dispatch task|create terminal)/.test(message)) host.failed(Error(message));
      } });
      if (job.participants[0].dependsOn) {
        const previous = new Map<string, string>();
        for (const p of job.participants) {
          const deps = p.dependsOn!.map(id => previous.get(id)!);
          previous.set(p.botId, this.declare(p.botId, "execute", 1, deps));
        }
      } else {
        // Old browsers and unfinished role-based requests express a dependency template.
        const lead = job.participants.find(p => p.role === "lead")!;
        this.declareRound(1, this.declare(lead.botId, "plan", 1, []));
      }
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  private declare(botId: string, phase: CollaborationPhase, round: number, deps: string[]) {
    const sequence = this.nodes.size + 1;
    const taskId = collaborationTaskId(this.job.id, sequence);
    const spec = this.job.participants.find(p => p.botId === botId)!.assignment;
    this.db.createTask({ id: taskId, runId: this.runId, spec, deps });
    this.nodes.set(taskId, { taskId, sequence, botId, phase, round });
    return taskId;
  }

  private declareRound(round: number, base: string) {
    const lead = this.job.participants.find(p => p.role === "lead")!;
    const workers: string[] = [];
    for (const member of this.job.participants.filter(p => p.role === "worker")) {
      const previous = lead.parallel ? base : workers.at(-1) ?? base;
      workers.push(this.declare(member.botId, "execute", round, [previous]));
    }
    this.declare(lead.botId, "review", round, workers);
  }

  private handle(taskId: string) {
    const node = this.nodes.get(taskId);
    if (!node) throw Error("Unbound Orca task");
    return "bot:" + node.botId;
  }

  pending() {
    return this.db.listTasks().filter(task => task.status === "ready" || task.status === "pending")
      .map(task => ({ ...this.nodes.get(task.id)!, state: task.status, settled: 0, summary: null,
        startedAt: null, endedAt: null, verification: null }));
  }

  // A failed dependency stays pending in Orca. Finish only after Orca has
  // exhausted all independent work, including branches unlocked by late reports.
  failedAndDrained(): boolean {
    const counts = this.db.countTasksByStatus();
    return counts.failed > 0 && counts.ready === 0 && counts.dispatched === 0;
  }

  start(journal: CollaborationStep[], failures = new Map<string, string>()) {
    if (this.started || this.stopped) throw Error("Orca run already started or stopped");
    for (const step of journal) {
      const node = this.nodes.get(step.taskId);
      if (!node || node.botId !== step.botId || node.phase !== step.phase || node.round !== step.round) {
        throw Error("Stored dispatch does not match the collaboration request");
      }
      this.db.createDispatchContext({ taskId: step.taskId, assigneeHandle: this.handle(step.taskId),
        creator: { kind: "system" }, maxDepth: 1 });
      if (step.settled) this.report(step, !failures.has(step.taskId), failures.get(step.taskId));
    }
    this.started = true;
    void this.coordinator.run().then(result => {
      if (!this.stopped && result.status !== "completed") this.host.failed(Error("Orca coordinator ended with unfinished work"));
    }).catch(error => {
      if (!this.stopped) this.host.failed(error);
    }).finally(() => this.db.close());
  }

  report(step: CollaborationStep, success: boolean, reason = ""): boolean {
    const dispatch = this.db.getDispatchContext(step.taskId);
    if (this.stopped || !dispatch || dispatch.status !== "dispatched" || dispatch.assignee_handle !== "bot:" + step.botId) {
      throw Error("No live Orca dispatch for the reporting Bot");
    }
    const outcome = success ? "succeeded" : "failed";
    const handoff = step.report?.handoff;
    if (success && step.phase === "review") {
      if (handoff?.kind === "continue") this.declareRound(step.round + 1, step.taskId);
      else {
        let dependency = step.taskId;
        for (const p of this.job.participants.filter(p => p.role === "wrap")) {
          dependency = this.declare(p.botId, "wrap", step.round, [dependency]);
        }
      }
    }
    this.db.commitWorkerDoneMessageMutation(() => {
      const mail = this.db.insertMessage({ type: "worker_done", runId: this.runId, from: dispatch.assignee_handle,
        to: this.owner, senderDispatchId: dispatch.id, subject: outcome, body: reason || step.report?.summary || "",
        payload: JSON.stringify({ taskId: step.taskId, dispatchId: dispatch.id, outcome, filesModified: step.files }) });
      const result = this.api.reconcileLifecycleMessage(this.db, mail);
      if (result.taskId !== step.taskId || result.action !== (success ? "completed" : "failed")) {
        throw Error("Orca rejected the worker report");
      }
      this.db.markAsRead([mail.id], { kind: "orca" });
    });
    return this.api.evaluateDagConvergence(this.db, () => {}) === "all-done";
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.started) this.coordinator.stop();
    else this.db.close();
  }
}
