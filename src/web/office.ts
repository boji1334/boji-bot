import type { Store } from "../store/db.js";
import type { WorkspaceService } from "../workspaces/service.js";
import type { AttentionItem } from "../tasks/attention.js";

export interface OfficeRuntime {
  hosts?: Record<string, { activeTurns?: number }>;
  busy: string[];
  background: Record<string, number>;
}
export type OfficeState = "idle" | "working" | "waiting" | "attention" | "offline" | "unknown";

/** Project existing runtime facts only. No model calls, filesystem mutations, SSH probes or approvals. */
export function officeSnapshot(store: Store, workspaces: WorkspaceService, runtime: OfficeRuntime, items: AttentionItem[], at = Date.now()) {
  const busy = new Set(runtime.busy);
  const byBot = new Map<string, AttentionItem[]>();
  for (const item of items) {
    const list = byBot.get(item.botId) || [];
    list.push(item);
    byBot.set(item.botId, list);
  }
  const agents = Object.fromEntries(store.listBots().map(bot => {
    const needs = byBot.get(bot.id) || [];
    const waiting = needs.filter(i => i.kind === "approval" || i.kind === "question").length;
    const activeTurns = Number(runtime.hosts?.[bot.id]?.activeTurns) || 0;
    const background = Number(runtime.background[bot.id]) || 0;
    const working = busy.has(bot.id) || activeTurns > 0 || background > 0;
    let workspace = null;
    let workspaceError = false;
    try {
      const w = workspaces.peekActive(bot.id);
      if (w) workspace = {
        id: w.id, name: w.name, root: w.root, permission: w.permission,
        device: { id: w.device.id, name: w.device.name, kind: w.device.kind, online: w.device.online, revoked: !!w.device.revoked },
      };
    } catch { workspaceError = true; }
    const offline = !!workspace && (workspace.device.revoked || workspace.device.kind === "connector" && !workspace.device.online);
    // A blocked approval is not "typing". Disconnected SSH is on-demand, not an offline PC.
    const state: OfficeState = waiting ? "waiting" : workspaceError ? "unknown" : offline ? "offline" : working ? "working" : needs.length ? "attention" : "idle";
    return [bot.id, { state, waiting, attention: needs.length, activeTurns, background, workspace }];
  }));
  return { at, agents };
}
