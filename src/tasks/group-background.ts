import type { Conversation, RuleRow, Store } from "../store/db.js";
import type { SavedCompletion } from "../notifications/web-completion.js";

export type GroupGoal = { source: number; objective: string; watch: string };

export function workerIds(watch: string): string[] {
  return watch.split(/[,，\s]+/).filter(Boolean);
}

type Owner = { id: string; botId: string; conversationId: string };

/** An explicit enrollment, not a clock cutoff: editing a restored row or restarting the service never admits it. */
export class GroupBackground {
  private depth = 0;
  constructor(private store: Store) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS group_background_jobs (
      job TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, source_id INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS group_task_goals (
        task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
        source INTEGER NOT NULL UNIQUE, objective TEXT NOT NULL, watch TEXT NOT NULL,
        missing_reviews INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS group_goal_watch ON group_task_goals(watch) WHERE watch != '';
      CREATE TABLE IF NOT EXISTS group_goal_history (
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
        source INTEGER NOT NULL, objective TEXT NOT NULL, watch TEXT NOT NULL, created_at INTEGER NOT NULL,
        PRIMARY KEY(task_id,revision));
      CREATE TABLE IF NOT EXISTS group_goal_members (
        worker TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES group_task_goals(task_id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS group_goal_owner ON group_goal_members(owner);
      INSERT OR IGNORE INTO group_goal_history
        SELECT g.task_id,1,g.source,g.objective,g.watch,t.updated_at FROM group_task_goals g JOIN tasks t ON t.id=g.task_id;
      INSERT OR IGNORE INTO group_goal_members(worker,owner,revision)
        SELECT watch,task_id,1 FROM group_task_goals WHERE watch!='' AND instr(watch,',')=0;
      CREATE TABLE IF NOT EXISTS group_background_receipts (
        event TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, message_id INTEGER NOT NULL UNIQUE, pending INTEGER NOT NULL DEFAULT 1);
      CREATE INDEX IF NOT EXISTS group_bg_receipt_conv ON group_background_receipts(conversation_id, message_id);
      CREATE INDEX IF NOT EXISTS group_bg_receipt_pending ON group_background_receipts(pending) WHERE pending=1;`);
  }
  member(conv: Conversation | undefined, botId: string): boolean {
    if (!conv || conv.kind !== 'group' || conv.channel !== 'web' || conv.botId !== botId || !conv.peerId.startsWith('group:') || conv.id !== `${botId}:web:${conv.peerId}`) return false;
    return !!this.store.getGroup(conv.peerId.slice(6))?.members.includes(botId);
  }
  enroll(job: string, conv: Conversation): void {
    const group = conv.peerId.slice(6);
    const hasQueue = this.store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='group_turn_deliveries'").get();
    const active = hasQueue && this.store.db.prepare("SELECT source FROM group_turn_deliveries WHERE group_id=? AND bot=? AND state='started' ORDER BY id LIMIT 1").get(group,conv.botId);
    this.store.db.prepare('INSERT INTO group_background_jobs VALUES(?,?,?)').run(job,conv.id,Number(active?.source || this.store.latestGroupUserMessageId(group)));
  }
  rebindSource(job: string, source: number): void {
    this.store.db.prepare('UPDATE group_background_jobs SET source_id=? WHERE job=?').run(source, job);
  }
  binding(job: string) {
    return this.store.db.prepare('SELECT conversation_id,source_id FROM group_background_jobs WHERE job=?').get(job);
  }
  // Only the current direct post can authorize a coordinator. A peer's relay is not a user request.
  directSource(conv: Conversation): number {
    if (!this.member(conv, conv.botId) || !this.store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='group_turn_deliveries'").get()) return 0;
    const ticket = this.store.db.prepare(`SELECT source FROM group_turn_deliveries
      WHERE group_id=? AND bot=? AND state='started' AND relay=0 AND note='' LIMIT 1`)
      .get(conv.peerId.slice(6), conv.botId);
    return Number(ticket?.source || 0);
  }
  validateGoal(conv: Conversation, goal: GroupGoal, taskId = ''): string | undefined {
    const original = Number.isSafeInteger(goal.source) && goal.source > 0 ? this.store.getMessage(goal.source) : undefined;
    if (!this.member(conv, conv.botId) || original?.role !== 'user' || original.conversationId !== conv.peerId || original.groupCollaborationId) {
      return 'Only a direct user request in this group can set a continuous goal.';
    }
    if (!goal.objective.trim() || goal.objective.length > 1500) return 'Specify the overall goal and acceptance criteria in 1–1500 characters.';
    const existing = this.store.db.prepare(`SELECT g.task_id FROM group_task_goals g JOIN tasks t ON t.id=g.task_id
      WHERE (g.source=? OR t.conversation_id=? OR (g.watch!='' AND g.watch=?)) AND g.task_id<>?`)
      .get(goal.source, conv.id, goal.watch, taskId);
    if (existing) return `A coordinator already exists. Check task ${existing.task_id} before assigning more work.`;
    const workers = workerIds(goal.watch);
    if ((goal.watch && !workers.length) || workers.length > 16 || new Set(workers).size !== workers.length) {
      return 'watch_task requires up to 16 distinct task IDs.';
    }
    if (taskId && this.watchers(taskId).length) return 'Use a separate coordinator and executor for this goal.';
    for (const id of workers) {
      if (id === taskId || this.goal(id) || this.watchers(id).some(owner => owner !== taskId)) {
        return 'watch_task must be a separate executor without another coordinator.';
      }
      const peer = this.store.getTask(id);
      if (!peer || peer.endReason === 'archived' || peer.endReason === 'stopped' || peer.botId === conv.botId || peer.conversationId !== `${peer.botId}:web:${conv.peerId}` || !this.allowed(peer)) {
        return 'watch_task must be another member’s existing background task in this group.';
      }
    }
  }
  bindGoal(taskId: string, goal: GroupGoal): void {
    const db = this.store.db;
    const workers = workerIds(goal.watch);
    const watch = workers.join(",");
    const revision = this.revision(taskId) + 1;
    db.prepare(`INSERT INTO group_task_goals(task_id,source,objective,watch) VALUES(?,?,?,?)
      ON CONFLICT(task_id) DO UPDATE SET source=excluded.source,objective=excluded.objective,watch=excluded.watch,missing_reviews=0`)
      .run(taskId, goal.source, goal.objective, watch);
    db.prepare("INSERT INTO group_goal_history VALUES(?,?,?,?,?,?)")
      .run(taskId, revision, goal.source, goal.objective, watch, Date.now());
    db.prepare("DELETE FROM group_goal_members WHERE owner=?").run(taskId);
    for (const id of workers) {
      db.prepare("INSERT INTO group_goal_members(worker,owner,revision) VALUES(?,?,?)").run(id, taskId, revision);
    }
  }
  revision(taskId: string): number {
    return Number(this.store.db.prepare("SELECT max(revision) n FROM group_goal_history WHERE task_id=?").get(taskId)?.n || 0);
  }
  history(taskId: string) {
    return this.store.db.prepare(`SELECT revision,source,objective,created_at AS createdAt FROM group_goal_history
      WHERE task_id=? ORDER BY revision DESC LIMIT 20`).all(taskId);
  }
  link(worker: string) {
    return this.store.db.prepare("SELECT owner,revision,confirmed FROM group_goal_members WHERE worker=?")
      .get(worker) as { owner: string; revision: number; confirmed: number } | undefined;
  }
  confirm(worker: string, owner: string, revision: number): void {
    this.store.db.prepare("UPDATE group_goal_members SET confirmed=1 WHERE worker=? AND owner=? AND revision=?")
      .run(worker, owner, revision);
  }
  goal(taskId: string) {
    return this.store.db.prepare('SELECT source,objective,watch,missing_reviews FROM group_task_goals WHERE task_id=?')
      .get(taskId) as (GroupGoal & { missing_reviews: number }) | undefined;
  }
  reviewed(taskId: string, missing: boolean): void {
    this.store.db.prepare('UPDATE group_task_goals SET missing_reviews=CASE WHEN ? THEN missing_reviews+1 ELSE 0 END WHERE task_id=?')
      .run(Number(missing), taskId);
  }
  closeGoal(taskId: string): void {
    this.store.db.prepare('DELETE FROM group_goal_members WHERE owner=?').run(taskId);
    this.store.db.prepare('DELETE FROM group_task_goals WHERE task_id=?').run(taskId);
  }
  watchers(taskId: string): string[] {
    const link = this.link(taskId);
    return link ? [link.owner] : [];
  }
  jobs(groupId: string): string[] {
    return this.store.db.prepare(`SELECT j.job FROM group_background_jobs j JOIN conversations c ON c.id=j.conversation_id
      WHERE c.channel='web' AND c.kind='group' AND c.peer_id=?`).all('group:'+groupId).map(r => String(r.job));
  }
  allowed(o: Owner | undefined): boolean {
    return !!o && this.binding(o.id)?.conversation_id === o.conversationId && this.member(this.store.getConversation(o.conversationId), o.botId);
  }
  rules(): RuleRow[] {
    return this.store.db.prepare('SELECT r.id FROM group_background_jobs j JOIN rules r ON r.id=j.job AND r.conversation_id=j.conversation_id').all()
      .map(r => this.store.getRule(String(r.id))!).filter(r => this.allowed(r));
  }
  atomic<T>(fn: () => T): T {
    // Some callers are already committing a due occurrence. Never dispatch side effects until its outer commit.
    const db=this.store.db; db.exec('SAVEPOINT group_background'); this.depth++;
    try { const result=fn(); db.exec('RELEASE group_background'); return result; }
    catch(e) { db.exec('ROLLBACK TO group_background; RELEASE group_background'); throw e; }
    finally { this.depth--; }
  }
  /** The history row, durable receipt and optional run.delivery are one commit. */
  save(o: Owner, event: string, text: string, files: string[], runId: string, note: () => void): boolean {
    return this.atomic(() => {
      const conv=this.store.getConversation(o.conversationId), binding=this.binding(o.id);
      if (!this.member(conv,o.botId) || (binding && binding.conversation_id!==o.conversationId)) return false;
      const old=this.store.db.prepare('SELECT conversation_id FROM group_background_receipts WHERE event=?').get(event);
      if (old && old.conversation_id!==o.conversationId) return false;
      if (!old) {
        const mid=this.store.addMessage(o.conversationId,'assistant',text,undefined,{files,groupSourceId:Number(binding?.source_id || 0)});
        this.store.db.prepare('INSERT INTO group_background_receipts(event,conversation_id,message_id) VALUES(?,?,?)').run(event,o.conversationId,mid);
        note();
      }
      if (runId) this.store.updateRun(runId,{delivery:event});
      return true;
    });
  }
  flush(notify?: (e: SavedCompletion) => unknown): void {
    if (this.depth || !notify) return;
    for(const r of this.store.db.prepare('SELECT event,conversation_id,message_id FROM group_background_receipts WHERE pending=1 ORDER BY message_id').all()) {
      const conv=this.store.getConversation(String(r.conversation_id));
      if(conv && this.member(conv,conv.botId)) {
        try { if(notify({id:String(r.event),conversationId:conv.id,messageId:Number(r.message_id)}) === false) continue; }
        catch { continue; } // Retry the same event key, never the external job.
      }
      this.store.db.prepare('UPDATE group_background_receipts SET pending=0 WHERE event=?').run(r.event);
    }
  }
  // A receipt may land while a different foreground turn of the same bot is streaming.
  linkForeground(conversationId: string, afterId: number, sourceId: number): void {
    this.store.db.prepare(`UPDATE messages SET group_source_id=? WHERE conversation_id=? AND role='assistant' AND group_collaboration_id='' AND id>?
      AND NOT EXISTS(SELECT 1 FROM group_background_receipts WHERE message_id=messages.id)`).run(sourceId,conversationId,afterId);
  }
  isReceipt(messageId: number): boolean { return !!this.store.db.prepare('SELECT 1 FROM group_background_receipts WHERE message_id=?').get(messageId); }
  latest(groupId: string): number {
    return Number(this.store.db.prepare(`SELECT MAX(r.message_id) AS id FROM conversations c JOIN group_background_receipts r ON r.conversation_id=c.id JOIN messages m ON m.id=r.message_id
      WHERE c.channel='web' AND c.kind='group' AND c.peer_id=? AND m.conversation_id=c.id AND m.role='assistant'`).get('group:'+groupId)?.id || 0);
  }
}
