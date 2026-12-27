import { execFileSync } from "node:child_process";
import { statfsSync } from "node:fs";
import { totalmem } from "node:os";

export interface HostUsage {
  totalBytes: number;
  usedBytes: number;
}

export interface HostMemorySnapshot extends HostUsage {
  disk?: HostUsage;
  sampledAt: number;
  nextSampleAt: number;
}

function nextHalfDay(at: number): number {
  const next = new Date(at);
  next.setHours(next.getHours() < 12 ? 12 : 24, 0, 0, 0);
  return next.getTime();
}

export function validHostUsage(value: unknown): value is HostUsage {
  if (!value || typeof value !== "object") return false;
  const usage = value as Partial<HostUsage>;
  const { totalBytes, usedBytes } = usage;
  return typeof totalBytes === "number" && Number.isSafeInteger(totalBytes) && totalBytes > 0
    && typeof usedBytes === "number" && Number.isSafeInteger(usedBytes) && usedBytes >= 0 && usedBytes <= totalBytes;
}

export function validHostMemorySnapshot(value: unknown): value is HostMemorySnapshot {
  if (!validHostUsage(value)) return false;
  const snapshot = value as Partial<HostMemorySnapshot>;
  const { sampledAt, nextSampleAt } = snapshot;
  return typeof sampledAt === "number" && Number.isSafeInteger(sampledAt) && sampledAt > 0
    && typeof nextSampleAt === "number" && Number.isSafeInteger(nextSampleAt) && nextSampleAt > sampledAt
    && (!Object.prototype.hasOwnProperty.call(snapshot, "disk") || validHostUsage(snapshot.disk));
}

/** Read a lightweight RAM and startup-disk snapshot directly on macOS. */
export function collectHostMemorySnapshot(sampledAt = Date.now()): HostMemorySnapshot {
  if (process.platform !== "darwin") throw new Error("Host memory sampling requires macOS");

  const stats = execFileSync("/usr/bin/vm_stat", [], { encoding: "utf8", timeout: 3000 });
  const pageSize = Number(stats.match(/page size of (\d+) bytes/)?.[1]);
  const pages = new Map(Array.from(stats.matchAll(/^([^:\r\n]+):\s+(\d+)\.$/gm), ([, key, count]) => [key, Number(count)]));
  const anonymous = pages.get("Anonymous pages");
  const purgeable = pages.get("Pages purgeable");
  const wired = pages.get("Pages wired down");
  const compressed = pages.get("Pages occupied by compressor");
  const usedPages = anonymous === undefined || purgeable === undefined || wired === undefined || compressed === undefined
    ? NaN
    : anonymous - purgeable + wired + compressed;
  const memory = totalmem();
  if (!(pageSize > 0 && Number.isSafeInteger(usedPages) && usedPages >= 0 && Number.isSafeInteger(memory) && memory > 0)) {
    throw new Error("Incomplete macOS memory counters");
  }

  const startup = statfsSync("/");
  const diskTotal = startup.blocks * startup.bsize;
  const diskFree = startup.bfree * startup.bsize;
  if (!Number.isSafeInteger(diskTotal) || diskTotal <= 0 || !Number.isSafeInteger(diskFree) || diskFree < 0 || diskFree > diskTotal) {
    throw new Error("Invalid macOS startup disk counters");
  }

  return {
    totalBytes: memory,
    usedBytes: Math.min(memory, usedPages * pageSize),
    disk: { totalBytes: diskTotal, usedBytes: diskTotal - diskFree },
    sampledAt,
    nextSampleAt: nextHalfDay(sampledAt),
  };
}
