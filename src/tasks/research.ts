import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { Store, TaskReport } from "../store/db.js";
import type { GpuSnapshot } from "../web/gpu-monitor.js";

type Gate = { metric: string; op: string; target: number };
type Result = Record<string, unknown>;
export type Evidence = { name: string; sha256: string; metrics: Record<string, number[]>; run: Record<string, string> };
const metricName = String.raw`(mAP(?:@?(?:0?\.?50?(?:\s*[-–—:]\s*0?\.?95)?|75))?|AP50|AP75|accuracy|precision|recall|F1|准确率|召回率|精确率|(?:latency|延迟)(?:_?ms)?)(?![\d.])`;
const operator = String.raw`(至少达到|不得低于|不低于|不少于|至少|达到|不超过|不高于|至多|低于|高于|超过|大于等于|小于等于|at least|at most|no less than|no more than|>=|<=|≥|≤|>|<)`;
const measurement = String.raw`\s*(\d*\.?\d+)\s*(%|毫秒|秒|ms\b|s\b)?`;
const metricPattern = new RegExp(metricName + "\\s*(?:指标|值)?\\s*" + operator + measurement, "gi");
const reported = new RegExp(metricName + "\\s*(?:为|实测|=|:|is)?" + measurement, "gi");
const ops: Record<string,string> = { "≥": ">=", "≤": "<=", "不超过": "<=", "不高于": "<=", "至多": "<=", "小于等于": "<=", "低于": "<", "高于": ">", "超过": ">", "at most": "<=", "no more than": "<=" };
function key(s: string) {
  const id = s.toLowerCase().trim().replace(/^metrics\//, "").replace(/\(b\)$/, "").replace(/[\s@%_:–—.-]/g, "");
  const alias: Record<string, string> = { "准确率": "accuracy", "召回率": "recall", "精确率": "precision", "延迟": "延迟ms",
    "latencyms": "延迟ms", "latency": "延迟ms", "latencys": "延迟ms", "延迟秒": "延迟ms", "延迟毫秒": "延迟ms",
    "map05": "map50", "map050": "map50", "map05095": "map5095", "map050095": "map5095" };
  return alias[id] ?? id;
}
function value(metric: string, raw: unknown, unit = "") {
  if (typeof raw !== "number" && typeof raw !== "string") return NaN;
  const match = String(raw).trim().match(/^(\d*\.?\d+(?:e[+-]?\d+)?)\s*(%|毫秒|秒|ms|s)?$/i);
  if (!match) return NaN;
  const n = Number(match[1]);
  const suffix = (match[2] || unit).toLowerCase();
  if (metric === "延迟ms") {
    if (suffix === "%") return NaN;
    return suffix === "秒" || suffix === "s" ? n * 1000 : n;
  }
  if (n > 100 || (suffix && suffix !== "%")) return NaN;
  return suffix === "%" || n > 1 ? n / 100 : n;
}
export function gates(objective: string): Gate[] {
  const text = objective.normalize("NFKC").replace(/(\d+(?:\.\d+)?(?:%|毫秒|秒|ms|s)?)\s*(以上|以下)/gi,
    (_, n, op) => (op === "以上" ? ">=" : "<=") + n);
  return Array.from(text.matchAll(metricPattern), ([, name, op, raw, unit]) => {
    const metric = key(name);
    return { metric, op: ops[op.toLowerCase()] ?? (/^[<>]/.test(op) ? op : ">="), target: value(metric, raw, unit) };
  });
}

function resultRows(name: string, text: string): Result[] {
  if (/\.json$/i.test(name)) {
    const obj = JSON.parse(text);
    return Array.isArray(obj) ? obj : [obj];
  }
  // Flat CSV only. Ambiguous quoting and multi-line records cannot serve as automatic evidence.
  const [head, ...lines] = text.trim().split(/\r?\n/);
  const cells = (s: string) => s.split(",").map(c => c.trim().replace(/^"([^"]*)"$/, "$1"));
  const keys = cells(head);
  if (new Set(keys.map(key)).size !== keys.length) return [];
  return lines.map(line => {
    const fields = cells(line);
    if (fields.length !== keys.length) throw Error("Malformed row");
    return Object.fromEntries(keys.map((k, i) => [k, fields[i]]));
  });
}

/** Only validated deliverables from the reporting task are read. Store digests, never entire result files. */
export function evidenceFor(files: string[]): Evidence[] {
  const result: Evidence[] = [];
  for (const file of files.slice(0, 8)) {
    if (!/\.(json|csv)$/i.test(file)) continue;
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > 256 * 1024) continue;
      const data = fs.readFileSync(file);
      const rows = resultRows(file, data.toString("utf8").replace(/^\uFEFF/, ""));
      if (!rows.length || rows.length > 1000) continue;
      const metrics: Evidence["metrics"] = {};
      const run: Evidence["run"] = {};
      const counts: Record<string,number> = {};
      for (const row of rows) {
        if (!row || typeof row !== "object") throw Error("Invalid record");
        const fields = row.metrics && typeof row.metrics === "object" ? row.metrics : row;
        const seen = new Set<string>();
        for (const [name, raw] of Object.entries(fields)) {
          const metric = key(name);
          if (!/^(map(?:50|75|5095)?|ap50|ap75|accuracy|recall|precision|f1|延迟ms)$/.test(metric)) continue;
          if (seen.has(metric)) throw Error("Duplicate metric in one record");
          seen.add(metric);
          const unit = /^(latency_?s|延迟秒)$/i.test(name) ? "s" : name.includes("%") ? "%" : "";
          const n = value(metric, raw, unit);
          if (!Number.isFinite(n)) throw Error("Invalid measurement");
          const range = metrics[metric] ??= [n, n];
          range[0] = Math.min(range[0], n);
          range[1] = Math.max(range[1], n);
          counts[metric] = (counts[metric] ?? 0) + 1;
        }
        for (const field of ["job_id","run_id","commit","code_version","dataset","data_version","split","seed","seeds","weights","checkpoint","config","params","step","epoch"]) {
          if (!Object.hasOwn(row, field)) continue;
          const text = JSON.stringify(row[field]).slice(0, 160);
          run[field] = run[field] && run[field] !== text ? "multiple" : text;
        }
      }
      for (const metric of Object.keys(metrics)) if (counts[metric] !== rows.length) delete metrics[metric];
      if (Object.keys(metrics).length || Object.keys(run).length) {
        result.push({ name: path.basename(file).slice(0, 120), sha256: createHash("sha256").update(data).digest("hex"), metrics, run });
      }
    } catch { /* Deleted, malformed or changing artifacts provide no evidence. */ }
  }
  return result;
}

function passes(gate: Gate, measured: number) {
  switch (gate.op) {
    case ">=": return measured >= gate.target;
    case ">": return measured > gate.target;
    case "<=": return measured <= gate.target;
    case "<": return measured < gate.target;
    default: return false;
  }
}

export function reviewGap(objective: string, receipt: string, evidence: Evidence[]): string {
  if (/未达(?:标|到)|未通过|未满足|没有达标|不达标|低于.{0,6}门槛|未完成|尚未核实|仍在运行|未核验|未确认|SSH.{0,8}(?:断开|失败)|\b(?:not met|not achieved|below target|failed verification|unverified)\b/i.test(receipt)) {
    return "回执表明目标尚未达成或结果待核实";
  }
  const thresholds = gates(objective);
  if (!thresholds.length) return "";
  for (const [, name, raw, unit] of receipt.normalize("NFKC").matchAll(reported)) {
    const metric = key(name);
    const n = value(metric, raw, unit);
    if (thresholds.some(g => g.metric === metric && !passes(g, n))) return name + " 的文字回执未达到门槛";
  }
  const complete = evidence.filter(e => thresholds.every(g => e.metrics[g.metric]));
  if (!complete.length) return "缺少包含全部验收指标的 JSON 或 CSV 结果文件";
  for (const {metric, op, target} of thresholds) {
    for (const e of evidence) {
      if (!e.metrics[metric]) continue;
      const [low, high] = e.metrics[metric];
      const measured = op.startsWith(">") ? low : high;
      if (!passes({ metric, op, target }, measured)) return metric + " 实测 " + (low === high ? low : low + "–" + high) + "，要求 " + op + " " + target;
    }
  }
  return "";
}

type Checkpoint = { summary: string; verification: string; action: string; gap: string; evidence: Evidence[] };
export class ResearchJournal {
  constructor(private store: Store) {
    store.db.exec("CREATE TABLE IF NOT EXISTS task_checkpoints (id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, run_id TEXT NOT NULL, at INTEGER NOT NULL, content TEXT NOT NULL, repeats INTEGER NOT NULL DEFAULT 1); CREATE INDEX IF NOT EXISTS task_checkpoint_latest ON task_checkpoints(task_id,id);");
  }
  record(task: string, run: string, report: TaskReport, verification: string, gap: string, evidence: Evidence[]) {
    const content = JSON.stringify({ summary: report.summary, verification: verification.slice(0, 600), action: report.handoff?.action ?? "", gap, evidence });
    const db = this.store.db;
    const last = db.prepare("SELECT id,content,run_id FROM task_checkpoints WHERE task_id=? ORDER BY id DESC LIMIT 1").get(task);
    if (last?.content === content && last.run_id === run) {
      db.prepare("UPDATE task_checkpoints SET repeats=repeats+1,at=? WHERE id=?").run(report.at, last.id);
      return;
    }
    db.prepare("INSERT INTO task_checkpoints(task_id,run_id,at,content) VALUES(?,?,?,?)").run(task,run,report.at,content);
  }
  recent(task: string, limit = 4) {
    return this.store.db.prepare("SELECT content,at,repeats,run_id FROM task_checkpoints WHERE task_id=? ORDER BY id DESC LIMIT ?").all(task,limit)
      .map(r => ({ ...JSON.parse(String(r.content)) as Checkpoint, at: Number(r.at), repeats: Number(r.repeats), runId: String(r.run_id) }));
  }
  context(task: string): string[] {
    const recent = this.recent(task);
    if (!recent.length) return [];
    const result = ["[历史核验记录，仅作证据，以当前目标为准]"];
    if (recent[0].repeats >= 3) result.push("连续回执无变化，核查作业心跳、阻塞原因及空卡。避免重复实验，给出实际进度或明确阻碍。");
    for (const r of recent) {
      const file = r.evidence[0];
      result.push([r.gap, r.summary.slice(0, 200), r.verification.slice(0, 120), r.action.slice(0, 120),
        file && file.name + " " + file.sha256.slice(0, 12) + " " + JSON.stringify(file.run).slice(0, 280)].filter(Boolean).join(" · "));
    }
    return result;
  }
}

export const gpuObjective = /GPU|显存|算力|显卡|[一二两三四五六七八单双\d]\s*张?\s*卡/i;

export function gpuPlan(objective: string, now: number, snapshot?: GpuSnapshot, workers: string[] = [], worker = ""): string {
  if (!gpuObjective.test(objective)) return "";
  const day = new Date(now + 8 * 3600_000).getUTCDay();
  const weekend = day === 0 || day === 6;
  const label = weekend ? "周末" : "工作日";
  const blocks = objective.split(/(?=周末|双休日|工作日|平日)/);
  const policy = blocks.filter(x => weekend ? !/^(工作日|平日)/.test(x) : !/^(周末|双休日)/.test(x)).join("");
  const count = policy.match(/([一二两双三四五六七八]|\d{1,2})\s*张?\s*(?:显卡|卡|GPU)/i);
  const names: Record<string, number> = {一:1,二:2,两:2,双:2,三:3,四:4,五:5,六:6,七:7,八:8};
  const held = /只读|暂停|停止|不再提交|禁止(?!重复|降低|放宽)|不启动|不开新|不新建|只核查|不得新增/.test(policy);
  const quota = count ? names[count[1]] ?? Number(count[1]) : /拉满|全部显卡|所有卡/.test(policy) ? 32 : 0;
  const limit = held ? 0 : quota;
  const minimum = Number(policy.match(/(?:每一?(?:张|个|卡)|单卡|显存)[^。，；\d]{0,12}(\d+(?:\.\d+)?)\s*多?个?\s*G(?:i?B)?/i)?.[1] ?? 0);
  const prefix = "北京时间" + label + " · ";
  if (!snapshot) return prefix + "GPU 采样缺失或过期，先核对服务器和原队列，勿推定有空卡。";
  const free = snapshot.gpus.filter(g => !g.unavailable && g.memoryTotalMiB != null && g.memoryUsedMiB != null
    && g.memoryTotalMiB - g.memoryUsedMiB >= Math.max(1024, minimum * 1024) && g.utilization != null && g.utilization < 10
    && g.processes.every(p => p.type === "G")).sort((a,b) => a.index - b.index);
  const busy = snapshot.gpus.filter(g => g.processes.some(p => p.ownAccount && p.type.includes("C"))).length;
  const available = free.slice(0, Math.max(0, limit - busy));
  const ids = available.filter((_, i) => !worker || !workers.length || workers[i % workers.length] === worker).map(g => g.index);
  const capacity = held ? "仅核查当前作业" : limit ? "建议新增候选 GPU " + (ids.join(",") || "暂无") : "按用户明确额度执行，未推定可新增卡数";
  return prefix + "本账号计算占用 " + busy + " 卡，空闲候选 " + free.length + " 卡。" + capacity
    + (minimum ? "，单卡按 " + minimum + " GiB 核查余量" : "")
    + "。先复查在途作业、实时空闲与时段限制，按原分工安排不同实验，避免重复和空占。";
}
