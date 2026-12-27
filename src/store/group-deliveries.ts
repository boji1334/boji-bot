import type { DatabaseSync } from "node:sqlite";

export interface TaskDispatch {
  taskId: string;
  source: number;
  turn: number;
  assignment: string;
}

export interface PendingGroupTurn {
  id: number;
  bot: string;
  source: number;
  through: number;
  edited: number;
  note: string;
  relay: number;
}

/** A transient outbox. Completed rows retain the relay count only while their source has work. */
export class GroupDeliveries {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS group_turn_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, bot TEXT NOT NULL,
      source INTEGER NOT NULL, through INTEGER NOT NULL, edited INTEGER NOT NULL,
      relay INTEGER NOT NULL, state TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
      FOREIGN KEY(group_id) REFERENCES bot_groups(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS group_message_requests (
        group_id TEXT NOT NULL, request_key TEXT NOT NULL, fingerprint TEXT NOT NULL, source INTEGER NOT NULL UNIQUE,
        PRIMARY KEY(group_id,request_key), FOREIGN KEY(group_id) REFERENCES bot_groups(id) ON DELETE CASCADE,
        FOREIGN KEY(source) REFERENCES messages(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS group_turn_asks (
        turn_id INTEGER PRIMARY KEY REFERENCES group_turn_deliveries(id) ON DELETE CASCADE,
        batch INTEGER NOT NULL, requester TEXT NOT NULL, answer TEXT);
      CREATE INDEX IF NOT EXISTS group_turn_ask_batch ON group_turn_asks(batch);
      CREATE TABLE IF NOT EXISTS group_task_mail (
        batch INTEGER PRIMARY KEY, group_id TEXT NOT NULL REFERENCES bot_groups(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL, peer TEXT NOT NULL, turn INTEGER NOT NULL, assignment TEXT NOT NULL,
        UNIQUE(task_id,peer,assignment), UNIQUE(task_id,peer,turn));
      CREATE INDEX IF NOT EXISTS group_turn_queue ON group_turn_deliveries(group_id,state,id);
      CREATE INDEX IF NOT EXISTS group_turn_source ON group_turn_deliveries(group_id,source);`);
  }

  atomic<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const value = fn(); this.db.exec("COMMIT"); return value; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  receipt(group: string, key: string) {
    return this.db.prepare("SELECT source,fingerprint FROM group_message_requests WHERE group_id=? AND request_key=?")
      .get(group,key) as {source:number; fingerprint:string} | undefined;
  }

  remember(group: string, key: string, fingerprint: string, source: number): void {
    this.db.prepare("INSERT INTO group_message_requests(group_id,request_key,fingerprint,source) VALUES(?,?,?,?)")
      .run(group,key,fingerprint,source);
  }

  keys(group: string, ids: number[]): Map<number,string> {
    const rows = this.db.prepare("SELECT source,request_key FROM group_message_requests WHERE group_id=? AND source IN (SELECT value FROM json_each(?))")
      .all(group, JSON.stringify(ids));
    return new Map(rows.map(r => [Number(r.source),String(r.request_key)]));
  }

  add(group: string, bot: string, source: number, through: number, edited = 0, relay = false, note = "") {
    return Number(this.db.prepare("INSERT INTO group_turn_deliveries(group_id,bot,source,through,edited,relay,note,state) VALUES(?,?,?,?,?,?,?,'queued')")
      .run(group,bot,source,through,edited,Number(relay),note).lastInsertRowid);
  }

  ask(group: string, parent: PendingGroupTurn, bot: string, through: number, note: string) {
    const id = this.add(group, bot, parent.source, through, 0, true, note);
    this.db.prepare("INSERT INTO group_turn_asks(turn_id,batch,requester) VALUES(?,?,?)").run(id,parent.id,parent.bot);
  }

  // Each task request owns a completed parent ticket. Existing nested questions and
  // restart recovery can then settle the same batch as an ordinary group turn.
  taskParent(group: string, sender: string, peer: string, dispatch: TaskDispatch): PendingGroupTurn {
    const { taskId, source, turn, assignment } = dispatch;
    const id = this.add(group, sender, source, source);
    this.retire(id);
    this.db.prepare(`INSERT INTO group_task_mail(batch,group_id,task_id,peer,turn,assignment)
      VALUES(?,?,?,?,?,?)`).run(id, group, taskId, peer, turn, assignment);
    return { id, bot: sender, source, through: source, edited: 0, note: "", relay: 0 };
  }

  priorDispatch(dispatch: TaskDispatch, peer: string) {
    return this.db.prepare(`SELECT assignment,batch FROM group_task_mail m WHERE task_id=? AND peer=?
      AND (assignment=? OR turn=? OR EXISTS(SELECT 1 FROM group_turn_asks a WHERE a.batch=m.batch))
      ORDER BY batch DESC LIMIT 1`).get(dispatch.taskId, peer, dispatch.assignment, dispatch.turn);
  }

  taskForBatch(batch: number) {
    return this.db.prepare("SELECT task_id,assignment FROM group_task_mail WHERE batch=?").get(batch) as
      { task_id: string; assignment: string } | undefined;
  }

  pendingAssignments(taskId: string) {
    return this.db.prepare(`SELECT peer,assignment FROM group_task_mail m WHERE task_id=?
      AND EXISTS(SELECT 1 FROM group_turn_asks a WHERE a.batch=m.batch) ORDER BY batch`).all(taskId) as
      { peer: string; assignment: string }[];
  }

  taskForTurn(turnId: number): string | undefined {
    const row = this.db.prepare(`SELECT task_id FROM group_task_mail m JOIN group_turn_asks a ON m.batch=a.batch
      WHERE a.turn_id=?`).get(turnId);
    return row ? String(row.task_id) : undefined;
  }

  requester(id: number): string | undefined {
    const row = this.db.prepare("SELECT requester FROM group_turn_asks WHERE turn_id=?").get(id);
    return row ? String(row.requester) : undefined;
  }

  waitingForPeers(id: number): boolean {
    return !!this.db.prepare("SELECT 1 FROM group_turn_asks WHERE batch=? LIMIT 1").get(id);
  }

  answer(id: number, text: string) {
    this.db.prepare("UPDATE group_turn_asks SET answer=? WHERE turn_id=?").run(text,id);
  }

  /** Collect each complete batch in the same transaction that queues its requester. */
  collectAnswers(group: string, wake: (requester: string, source: number, replies: {batch:number; bot:string; answer:string | null}[]) => number | undefined) {
    // Resolve inner batches first. A nested answer can move the outer obligation to a
    // newly queued turn, so read the current state of each batch just before settling it.
    const batches = this.db.prepare(`SELECT DISTINCT a.batch FROM group_turn_asks a
      JOIN group_turn_deliveries d ON d.id=a.turn_id WHERE d.group_id=? ORDER BY a.batch DESC`).all(group);
    if (!batches.length) return;
    const read = this.db.prepare(`SELECT a.batch,a.requester,d.source,d.bot,d.state,d.id,a.answer,parent.state AS asking
      FROM group_turn_asks a JOIN group_turn_deliveries d ON d.id=a.turn_id
      LEFT JOIN group_turn_deliveries parent ON parent.id=a.batch
      WHERE d.group_id=? AND a.batch=? ORDER BY a.turn_id`);
    for (const { batch } of batches) {
      const replies = read.all(group, batch) as unknown as
        {id:number; batch:number; requester:string; source:number; bot:string; state:string; asking:string; answer:string|null}[];
      // Peer tools can send while the requester is still running. Keep its batch open
      // until it has finished sending, and wait for any nested question to settle.
      if (replies.some(r => r.asking === "started" || r.state !== "done" ||
        (this.waitingForPeers(r.id) && !this.isMuted(group,r.source,r.bot)))) continue;
      const {requester,source} = replies[0];
      if (!this.isMuted(group,source,requester)) {
        const resumed = wake(requester,source,replies);
        // When a responder asked another member, its synthesis now owes the outer answer.
        if (resumed) this.db.prepare("UPDATE group_turn_asks SET turn_id=? WHERE turn_id=?").run(resumed,batch);
      }
      this.db.prepare("DELETE FROM group_turn_asks WHERE batch=?").run(batch);
    }
  }

  wakeRequester(group: string, requester: string, source: number, through: number, note: string) {
    const row = this.db.prepare("INSERT INTO group_turn_deliveries(group_id,bot,source,through,edited,relay,note,state) VALUES(?,?,?,?,0,2,?,'queued')")
      .run(group,requester,source,through,note);
    return Number(row.lastInsertRowid);
  }

  pending(group: string, state = "queued"): PendingGroupTurn[] {
    return this.db.prepare("SELECT id,bot,source,through,edited,note,relay FROM group_turn_deliveries WHERE group_id=? AND state=? ORDER BY id")
      .all(group,state) as unknown as PendingGroupTurn[];
  }

  claim(id: number): boolean {
    return this.db.prepare("UPDATE group_turn_deliveries SET state='started' WHERE id=? AND state='queued'").run(id).changes === 1;
  }

  markSteered(id: number): void {
    this.db.prepare("UPDATE group_turn_deliveries SET state='steered' WHERE id=? AND state='started'").run(id);
  }

  steeredSources(group: string, bot: string, seen: number): Set<number> {
    this.db.prepare("DELETE FROM group_turn_deliveries WHERE group_id=? AND bot=? AND state='steered' AND source<=?").run(group,bot,seen);
    const rows = this.db.prepare("SELECT source FROM group_turn_deliveries WHERE group_id=? AND bot=? AND state='steered'").all(group,bot);
    return new Set(rows.map(row => Number(row.source)));
  }

  requeue(id: number): void {
    this.db.prepare("UPDATE group_turn_deliveries SET state='queued' WHERE id=? AND state='started'").run(id);
  }

  retire(id: number): void {
    this.db.prepare("UPDATE group_turn_deliveries SET state='done' WHERE id=?").run(id);
  }

  cancelQueued(group: string, bot?: string): void {
    const sql = "UPDATE group_turn_deliveries SET state='done' WHERE group_id=? AND state='queued'";
    if (bot) {
      this.db.prepare(`INSERT INTO group_turn_deliveries(group_id,bot,source,through,edited,relay,state)
        SELECT DISTINCT group_id,?,source,source,0,0,'muted' FROM group_turn_deliveries
        WHERE group_id=? AND state IN ('started','queued') AND source NOT IN
        (SELECT source FROM group_turn_deliveries WHERE group_id=? AND bot=? AND state='muted')`).run(bot, group,group,bot);
      this.db.prepare(sql+" AND bot=?").run(group,bot);
    }
    else {
      this.db.prepare("DELETE FROM group_turn_asks WHERE turn_id IN (SELECT id FROM group_turn_deliveries WHERE group_id=?)").run(group);
      this.db.prepare(sql).run(group);
    }
  }

  appendHandoff(id: number, through: number, note: string): void {
    this.db.prepare("UPDATE group_turn_deliveries SET through=?,note=substr(note || char(10) || ?, -16000) WHERE id=? AND state='queued'")
      .run(through,note,id);
  }

  isMuted(group: string, source: number, bot: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM group_turn_deliveries WHERE group_id=? AND source=? AND bot=? AND state='muted' LIMIT 1")
      .get(group,source,bot);
  }

  relayCount(group: string, source: number): number {
    return Number(this.db.prepare("SELECT count(*) AS n FROM group_turn_deliveries WHERE group_id=? AND source=? AND relay=1").get(group,source)?.n);
  }

  prune(group: string): void {
    this.db.prepare(`DELETE FROM group_turn_deliveries WHERE group_id=? AND state IN ('done','muted') AND source NOT IN
      (SELECT d.source FROM group_turn_asks a JOIN group_turn_deliveries d ON d.id=a.turn_id WHERE d.group_id=?)
      AND source NOT IN
      (SELECT source FROM group_turn_deliveries WHERE group_id=? AND state IN ('queued','started'))`).run(group,group,group);
  }
}
