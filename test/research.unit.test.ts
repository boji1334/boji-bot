import { expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evidenceFor, gates, gpuPlan, reviewGap } from "../src/tasks/research.js";
import type { GpuSnapshot } from "../src/web/gpu-monitor.js";

it("checks every row, metric and unit and rejects contradictory text or incomplete evidence", () => {
  const root = mkdtempSync(join(tmpdir(), "boji-results-"));
  try {
    const path = join(root, "measurements.csv");
    const objective = "mAP@0.5:0.95 ≥ 35%，召回率80%以上，延迟不超过 50ms";
    expect(gates(objective)).toEqual([
      { metric: "map5095", target: .35, op: ">=" },
      { metric: "recall", target: .8, op: ">=" },
      { metric: "延迟ms", target: 50, op: "<=" },
    ]);
    const header = "mAP50-95,recall,latency_ms,seed\n";
    writeFileSync(path, header + "35%,0.82,50,17\n36%,81%,52,42");
    expect(reviewGap(objective, "通过", evidenceFor([path]))).toContain("延迟");
    writeFileSync(path, header + "35%,0.82,50,17\n36%,81%,48,42");
    expect(reviewGap(objective, "通过", evidenceFor([path]))).toBe("");
    expect(reviewGap(objective, "实测 mAP50-95 31%", evidenceFor([path]))).toContain("门槛");
    writeFileSync(path, header + "35%,,50,17");
    expect(reviewGap(objective, "通过", evidenceFor([path]))).toContain("缺少");
    expect(reviewGap("verification F1 at least 90%", "OK", [])).toContain("缺少");
    expect(reviewGap("核对论文格式", "已核对", [])).toBe("");
    writeFileSync(path, "latency_s,recall\n0.051,.9");
    expect(reviewGap("延迟不超过 50 毫秒", "已通过", evidenceFor([path]))).toContain("51");
    expect(reviewGap("latency at most .06 s", "已通过", evidenceFor([path]))).toBe("");
    expect(reviewGap("延迟60毫秒以下", "实测延迟 0.07 秒", evidenceFor([path]))).toContain("门槛");
    const json = join(root, "result.json");
    writeFileSync(json, JSON.stringify([{ recall: .9, 召回率: .81 }, { seed: 42 }]));
    expect(reviewGap("召回率至少 80%", "通过", evidenceFor([json]))).toContain("缺少");
    writeFileSync(path, "x".repeat(256 * 1024 + 1));
    expect(evidenceFor([path])).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("uses Shanghai weekdays, accounts for occupied cards and splits eligible GPUs among the assigned workers", () => {
  const snapshot = { gpus: [0,1,2,3,4].map(index => ({
    index, utilization: 2, memoryTotalMiB: 24576, memoryUsedMiB: index === 4 ? 16000 : 1024,
    processes: index < 2 ? [{type:"C",ownAccount:index === 0}] : [],
  })) } as unknown as GpuSnapshot;
  const saturday = Date.parse("2026-12-18T17:00:00Z");
  const objective = "每卡不少于10G，周末四卡并行，工作日只用一张卡";
  expect(gpuPlan(objective, saturday, snapshot, ["x","y"], "x")).toContain("候选 GPU 2，");
  expect(gpuPlan(objective, saturday, snapshot, ["x","y"], "y")).toContain("候选 GPU 3，");
  expect(gpuPlan(objective, saturday - 86400000, snapshot)).toContain("候选 GPU 暂无");
  expect(gpuPlan("停止新任务，周末四卡", saturday, snapshot)).toContain("仅核查");
  expect(gpuPlan(objective, saturday)).toContain("过期");
  expect(gpuPlan("双休日算力拉满，每一个不少于10多个g", saturday, snapshot)).toContain("候选 GPU 2,3，单卡按 10 GiB");
  expect(gpuPlan("用两张卡，禁止重复训练", saturday, snapshot)).toContain("候选 GPU 2。");
  expect(gpuPlan("工作日一张卡，周末双卡", saturday, snapshot)).toContain("候选 GPU 2。");
});
