import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

const QUIET = 5000;
const collabKey = (id:string) => createHash('sha256').update('collaboration:'+id).digest('base64url');

export const groupPushSchema = `CREATE TABLE IF NOT EXISTS group_push (
  event TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, payload TEXT NOT NULL,
  due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(event,device));
  CREATE INDEX IF NOT EXISTS group_push_due ON group_push(due);
  CREATE TABLE IF NOT EXISTS group_quiet (
    event TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE, group_id TEXT NOT NULL, since INTEGER);
  CREATE TRIGGER IF NOT EXISTS queue_group_result AFTER INSERT ON pending
  WHEN json_extract(NEW.payload,'$.route') GLOB '/#/group/*' BEGIN
    INSERT OR IGNORE INTO group_quiet VALUES(NEW.event,substr(json_extract(NEW.payload,'$.route'),10),NEW.due);
    INSERT INTO group_push(event,device,payload,due) VALUES(NEW.event,NEW.device,NEW.payload,9007199254740991);
    DELETE FROM pending WHERE event=NEW.event AND device=NEW.device;
  END;`;

type Candidate = {event:string; group_id:string; receipt:number; since:number|null};
type Receipt = {conversation_id:string; group_source_id:number; group_collaboration_id:string; bot_id:string};

/** Group deliveries retain the original source across parallel turns, handoffs and synthesis. */
export class GroupPush {
  private turns=false;
  private jobs=false;
  private boundJobs=false;
  private cleanupAt=0;
  constructor(private readonly history:DatabaseSync,private readonly outbox:DatabaseSync) {}
  discover() {
    const exists=(name:string)=>!!this.history.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    if (!this.jobs) this.jobs=exists('group_background_jobs');
    if (!this.turns && exists('group_turn_deliveries')) {
      // Record even short turns that start and stop between timer ticks.
      this.history.exec(`CREATE TABLE IF NOT EXISTS group_push_activity(source INTEGER PRIMARY KEY, changed INTEGER NOT NULL, started_after INTEGER NOT NULL);
        CREATE TRIGGER IF NOT EXISTS group_push_turn_clock AFTER UPDATE OF state ON group_turn_deliveries WHEN OLD.state<>NEW.state BEGIN
        INSERT INTO group_push_activity VALUES(NEW.source,CAST(unixepoch('subsec')*1000 AS INTEGER),CASE WHEN NEW.state='started' THEN COALESCE((SELECT MAX(id) FROM messages),0) ELSE 0 END)
        ON CONFLICT(source) DO UPDATE SET changed=excluded.changed,started_after=MAX(started_after,excluded.started_after); END;`);
      this.history.exec(`CREATE TABLE IF NOT EXISTS group_push_wakes(conversation_id TEXT PRIMARY KEY,source INTEGER NOT NULL);
        CREATE TRIGGER IF NOT EXISTS group_push_wake_start AFTER INSERT ON kv WHEN NEW.key LIKE 'inflight:%' BEGIN
          INSERT OR REPLACE INTO group_push_wakes SELECT c.id,COALESCE(NULLIF(m.group_source_id,0),-m.id)
            FROM conversations c JOIN messages m ON m.conversation_id=c.id
            WHERE c.id=substr(NEW.key,10) AND c.kind='group' AND c.channel='web' AND m.role='assistant'
              AND NOT EXISTS(SELECT 1 FROM group_turn_deliveries d WHERE d.group_id=substr(c.peer_id,7) AND d.bot=c.bot_id AND d.state='started')
            ORDER BY m.id DESC LIMIT 1;
          INSERT INTO group_push_activity SELECT source,CAST(unixepoch('subsec')*1000 AS INTEGER),COALESCE((SELECT MAX(id) FROM messages),0)
            FROM group_push_wakes WHERE conversation_id=substr(NEW.key,10)
            ON CONFLICT(source) DO UPDATE SET changed=excluded.changed,started_after=excluded.started_after;
        END;
        CREATE TRIGGER IF NOT EXISTS group_push_wake_end AFTER DELETE ON kv WHEN OLD.key LIKE 'inflight:%' BEGIN
          UPDATE group_push_activity SET changed=CAST(unixepoch('subsec')*1000 AS INTEGER)
            WHERE source=(SELECT source FROM group_push_wakes WHERE conversation_id=substr(OLD.key,10));
          DELETE FROM group_push_wakes WHERE conversation_id=substr(OLD.key,10);
        END;`);
      this.turns=true;
    }
    if(this.jobs && this.turns && !this.boundJobs) {
      // Preserve the parent question when a task is created after a different member has received new input.
      this.history.exec(`CREATE TRIGGER IF NOT EXISTS group_push_job_source AFTER INSERT ON group_background_jobs BEGIN
        UPDATE group_background_jobs SET source_id=COALESCE((
          SELECT d.source FROM conversations c JOIN group_turn_deliveries d
            ON d.group_id=substr(c.peer_id,7) AND d.bot=c.bot_id
            WHERE c.id=NEW.conversation_id AND d.state='started' ORDER BY d.id LIMIT 1
        ),(SELECT source FROM group_push_wakes WHERE conversation_id=NEW.conversation_id AND source>0),NEW.source_id)
        WHERE job=NEW.job;
      END;`);
      this.boundJobs=true;
    }
  }
  private work(row:Candidate, msg:Receipt) {
    const db=this.history;
    const active=this.turns?db.prepare("SELECT source FROM group_turn_deliveries WHERE group_id=? AND bot=? AND state='started' ORDER BY id LIMIT 1").get(row.group_id,msg.bot_id):undefined;
    // A normal reply is linked immediately after persistence. A native wake resumes the member's last linked foreground question.
    const previous=()=>db.prepare("SELECT group_source_id AS source FROM messages WHERE conversation_id=? AND id<? AND role='assistant' AND group_source_id>0 AND group_collaboration_id='' ORDER BY id DESC LIMIT 1").get(msg.conversation_id,row.receipt);
    const wake=this.turns?db.prepare('SELECT source FROM group_push_wakes WHERE conversation_id=?').get(msg.conversation_id):undefined;
    const source=msg.group_source_id || Number(active?.source || wake?.source || previous()?.source || -row.receipt);
    if(msg.group_collaboration_id && collabKey(msg.group_collaboration_id)!==row.event)
      return {source,busy:false,obsolete:true,changed:0};
    const clock=this.turns?db.prepare("SELECT changed,started_after FROM group_push_activity WHERE source=?").get(source):undefined;
    let busy=this.turns && !!db.prepare("SELECT 1 FROM group_turn_deliveries WHERE group_id=? AND source=? AND state IN ('queued','started') LIMIT 1").get(row.group_id,source);
    if(!busy && this.jobs) {
      const bg=db.prepare("SELECT 1 FROM group_background_jobs j JOIN runs r ON r.task_id=j.job OR r.rule_id=j.job WHERE j.source_id=? AND r.state IN ('queued','running','settling') LIMIT 1").get(source);
      const scheduled=db.prepare("SELECT 1 FROM group_background_jobs j JOIN rules r ON r.id=j.job WHERE j.source_id=? AND r.mode<>'off' AND r.paused_reason='' AND r.next_run_at>0 AND json_extract(r.trigger_spec,'$.schedule.kind')='once' LIMIT 1").get(source);
      busy=!!(bg||scheduled);
    }
    if(!busy && !active && db.prepare('SELECT 1 FROM kv WHERE key=?').get('inflight:'+msg.conversation_id)){
      const last=db.prepare("SELECT group_source_id AS source FROM messages WHERE conversation_id=? AND group_source_id>0 AND role='assistant' ORDER BY id DESC LIMIT 1").get(msg.conversation_id);
      busy=Number(last?.source||-row.receipt)===source;
    }
    return {source,busy,obsolete:Number(clock?.started_after||0)>=row.receipt,changed:Number(clock?.changed||0)};
  }
  reconcile(now:number):boolean {
    const db=this.outbox;
    const rows=db.prepare('SELECT q.*,e.receipt FROM group_quiet q JOIN events e ON e.id=q.event ORDER BY e.receipt DESC').all() as unknown as Candidate[];
    if(!rows.length)return false;
    this.discover();
    const seen=new Set<string>();
    for(const row of rows){
      const msg=this.history.prepare("SELECT m.conversation_id,m.group_source_id,m.group_collaboration_id,c.bot_id FROM messages m JOIN conversations c ON c.id=m.conversation_id JOIN bot_groups g ON g.id=? WHERE m.id=? AND c.peer_id=? AND m.role='assistant' AND EXISTS(SELECT 1 FROM json_each(g.members) WHERE value=c.bot_id)").get(row.group_id,row.receipt,'group:'+row.group_id) as unknown as Receipt|undefined;
      const w=msg&&this.work(row,msg);
      const key=row.group_id+':'+w?.source;
      if(!w||w.obsolete||seen.has(key)){
        db.prepare('DELETE FROM group_push WHERE event=?').run(row.event);
        db.prepare('DELETE FROM group_quiet WHERE event=?').run(row.event);
        continue;
      }
      seen.add(key);
      if(w.busy){
        if(row.since!==null)db.prepare('UPDATE group_quiet SET since=NULL WHERE event=?').run(row.event);
        continue;
      }
      const since=Math.max(row.since??now,w.changed);
      if(now<since+QUIET){
        if(row.since!==since)db.prepare('UPDATE group_quiet SET since=? WHERE event=?').run(since,row.event);
        continue;
      }
      db.prepare("UPDATE group_push SET due=?,payload=json_set(payload,'$.messageId',?) WHERE event=?").run(now,row.receipt,row.event);
      db.prepare('DELETE FROM group_quiet WHERE event=?').run(row.event);
    }
    if(this.turns && now>=this.cleanupAt){
      this.history.prepare('DELETE FROM group_push_activity WHERE changed<?').run(now-30*86400000);
      this.cleanupAt=now+86400000;
    }
    return !!db.prepare('SELECT 1 FROM group_quiet LIMIT 1').get();
  }
}
