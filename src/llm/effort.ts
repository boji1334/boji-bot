import type { ReasoningEffort } from "../config.js";

/** Wire levels for a single model call. Ultra is a client orchestration mode, not a sixth API level.
 * This app currently runs its Ultra selection at Max; the picker explicitly discloses that it does
 * not enable Codex-style multi-agent orchestration. Keep both agent and plain-chat paths identical.
 */
export class UnsupportedReasoningEffort extends Error {}

export function wireReasoningEffort(effort: ReasoningEffort, offered?: { model: string; levels?: readonly string[] }): "low" | "medium" | "high" | "xhigh" | "max" | undefined {
  const wire = effort === "auto" ? undefined : effort === "ultra" ? "max" : effort;
  if (wire && offered?.levels && !offered.levels.includes(wire)) {
    throw new UnsupportedReasoningEffort(`Model "${offered.model}" does not offer reasoning effort "${effort}". Available levels: ${offered.levels.join(", ") || "none"}`);
  }
  return wire;
}
