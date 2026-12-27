import { createHash } from "node:crypto";

// A display hint for inherited processes, never an authorization credential.
// Keep the tag stable across renames and restarts without forwarding Bot names.
export function gpuBotTag(botId: string): string {
  return createHash("sha256").update("boji:gpu:v1:" + botId).digest("hex").slice(0, 32);
}
