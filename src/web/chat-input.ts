import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { Part } from "../core/types.js";
import type { Message } from "../store/db.js";
import { sniffImageMime } from "../channels/weixin/api.js";
import { UPLOAD_LIMITS, UploadError } from "./uploads.js";

/** An edit may only drop references already attached to this exact message. */
export function retainedMessageFiles(original: string[] = [], removed: unknown = []): string[] | null {
  if (!Array.isArray(removed) || removed.some(path => !original.includes(path))) return null;
  return original.filter(path => !removed.includes(path));
}

/** Older console messages include generated attachment annotations in content. Strip only
 * an exact, trailing annotation for a file actually attached to this message. */
export function consoleInputText(message: Message): string {
  if (message.inputText !== undefined) return message.inputText;
  const lines = message.content.split("\n");
  for (const file of [...message.files ?? []].reverse()) {
    const relative = "inbox/" + path.basename(file);
    const line = lines.at(-1) ?? "";
    if (!line.startsWith("[") || !line.endsWith(` ${relative}]`)) break;
    lines.pop();
  }
  return lines.join("\n").trimEnd();
}

/** Reuse the original workspace files. No copying into inbox or accepting a path from PATCH. */
export async function replayConsoleParts(workspace: string, files: string[]): Promise<Part[]> {
  if (!files.length) return [];
  if (files.length > UPLOAD_LIMITS.files) throw new UploadError(413, "原消息的附件超过数量限制。");
  const parts: Part[] = [];
  let bytes = 0, images = 0;
  try {
    const root = await fsp.realpath(workspace);
    const inbox = path.join(root, "inbox");
    if ((await fsp.lstat(inbox)).isSymbolicLink() || await fsp.realpath(inbox) !== inbox) throw Error();
    for (const file of files) {
      const name = path.basename(file), real = await fsp.realpath(file);
      if (real !== path.join(inbox, name) || (await fsp.lstat(file)).isSymbolicLink()) throw Error();
      const handle = await fsp.open(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try {
        const st = await handle.stat();
        if (!st.isFile() || st.nlink !== 1) throw Error();
        bytes += st.size;
        if (st.size > UPLOAD_LIMITS.fileBytes || bytes > UPLOAD_LIMITS.messageBytes) throw new UploadError(413, "原消息的附件超过大小限制。");
        const data = Buffer.alloc(st.size);
        for (let offset = 0; offset < data.length;) {
          const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
          if (!bytesRead) throw Error();
          offset += bytesRead;
        }
        const after = await handle.stat();
        if (st.size !== after.size || st.mtimeMs !== after.mtimeMs) throw Error();
        const mime = sniffImageMime(data);
        if (mime && ++images > UPLOAD_LIMITS.images) throw new UploadError(413, "原消息的图片超过数量限制。");
        parts.push({ type: mime ? "image" : "file", name: name.replace(/^\d{8}-\d{6}-[a-f0-9]{6}-/i, ""), path: `inbox/${name}`, mime, data });
      } finally { await handle.close(); }
    }
  } catch (error) {
    if (error instanceof UploadError) throw error;
    throw new UploadError(409, "原附件不在当前工作区，或读取时发生变化。请切回原工作区，或重新上传后发送。");
  }
  return parts;
}
