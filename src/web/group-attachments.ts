import fs from "node:fs";
import path from "node:path";
import type { Part } from "../core/types.js";
import { safeFileName } from "../core/runtime.js";
import { sniffImageMime } from "../channels/weixin/api.js";
import { resolveFile } from "./files.js";
import { UPLOAD_LIMITS, UploadError } from "./uploads.js";

function directory(dataDir: string, groupId: string): string {
  return path.join(fs.realpathSync(dataDir), "group-attachments", groupId);
}

export function storeGroupAttachments(dataDir: string, groupId: string, parts: Part[]): string[] {
  const workspace = directory(dataDir, groupId);
  fs.mkdirSync(workspace, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(workspace) !== workspace) throw new UploadError(409, "群聊附件目录已改变");
  const files: string[] = [];
  try {
    for (const part of parts) {
      if ((part.type !== "file" && part.type !== "image") || !part.data) continue;
      const folder = fs.mkdtempSync(path.join(workspace, "file-"));
      const file = path.join(folder, safeFileName(part.name ?? "file"));
      files.push(file);
      fs.writeFileSync(file, part.data, { flag: "wx", mode: 0o600 });
    }
    return files;
  } catch {
    removeGroupAttachments(files);
    throw new UploadError(500, "群聊附件保存失败，消息尚未发送");
  }
}

export function removeGroupAttachments(files: string[]): void {
  for (const file of files) {
    try { fs.unlinkSync(file); } catch { /* A partial write may not have created the file. */ }
    try { fs.rmdirSync(path.dirname(file)); } catch { /* The directory may still be in use. */ }
  }
}

export function resolveGroupAttachment(dataDir: string, groupId: string, file: string) {
  const workspace = directory(dataDir, groupId);
  if (!file.startsWith(workspace + path.sep) || !fs.existsSync(workspace)) return;
  if (fs.realpathSync(workspace) !== workspace) return;
  const resolved = resolveFile(file, { workspace, dataDir, delivered: [] });
  if (resolved?.path.startsWith(workspace + path.sep)) return resolved;
}

/** The same bounded input parts as direct chat, built only when a member runs. */
export function readGroupAttachments(dataDir: string, groupId: string, files: string[]): Part[] {
  const parts: Part[] = [];
  let bytes = 0, images = 0, omitted = 0;
  for (const file of [...files].reverse()) {
    const name = path.basename(file);
    if (parts.length >= UPLOAD_LIMITS.files) { omitted++; continue; }
    try {
      const resolved = resolveGroupAttachment(dataDir, groupId, file);
      if (!resolved) throw new Error("Attachment unavailable");
      if (resolved.size > UPLOAD_LIMITS.fileBytes || bytes + resolved.size > UPLOAD_LIMITS.messageBytes) { omitted++; continue; }
      const data = fs.readFileSync(resolved.path);
      const mime = sniffImageMime(data.subarray(0, 32));
      if (mime && images >= UPLOAD_LIMITS.images) { omitted++; continue; }
      bytes += data.length;
      if (mime) images++;
      parts.push({ type: mime ? "image" : "file", data, name, mime: mime ?? "application/octet-stream" });
    } catch {
      parts.push({ type: "file", name, error: "群聊附件已不可用" });
    }
  }
  parts.reverse();
  if (omitted) parts.push({ type: "text", text: `本轮优先携带最新附件，另有 ${omitted} 个较早附件超出单轮上限。` });
  return parts;
}
