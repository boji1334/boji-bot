import type { IncomingMessage } from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import type { Part } from "../core/types.js";
import { safeFileName } from "../core/runtime.js";
import { sniffImageMime } from "../channels/weixin/api.js";

export const UPLOAD_LIMITS = { fileBytes: 10 * 1024 * 1024, messageBytes: 20 * 1024 * 1024, files: 8, images: 4 } as const;
const TTL = 24 * 60 * 60 * 1000;
const OWN_FILE = /^[a-f0-9]{48}\.(?:upload|part)$/;
type Entry = { botId: string; signature: string; name: string; mime: string; size: number; createdAt: number };
export class UploadError extends Error { constructor(readonly status: number, message: string) { super(message); } }

/** Only this application's unsent uploads. Never traverses workspaces, sessions or generic caches. */
export class WebUploads {
  readonly root: string;
  private entries = new Map<string, Entry>();
  private active = new Set<string>();
  private uploading = 0;
  private sweeping?: Promise<{ files: number; bytes: number }>;
  private timer: ReturnType<typeof setInterval>;
  private closed = false;
  private readonly now: () => number;
  constructor(dataDir: string, private options: { now?: () => number; ttlMs?: number; maxBytes?: number; intervalMs?: number; onCleanup?: (result: { files: number; bytes: number }) => void } = {}) {
    this.now = options.now ?? Date.now;
    this.root = path.resolve(dataDir, "web-upload-cache");
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(this.root).isSymbolicLink() || !fs.lstatSync(this.root).isDirectory()) throw new Error("Upload cache must be a real directory");
    this.timer = setInterval(() => { void this.cleanup().catch(() => {}); }, options.intervalMs ?? 60 * 60 * 1000);
    this.timer.unref();
    void this.cleanup().catch(() => {});
  }
  private file(id: string, ext = "upload") { return path.join(this.root, id + "." + ext); }
  async cleanup(): Promise<{ files: number; bytes: number }> {
    if (this.closed) return { files: 0, bytes: 0 };
    if (this.sweeping) return this.sweeping;
    this.sweeping = (async () => {
      let files = 0, bytes = 0;
      for (const e of await fsp.readdir(this.root, { withFileTypes: true })) {
        if (!OWN_FILE.test(e.name) || this.active.has(e.name.split(".")[0])) continue;
        const dest = path.join(this.root, e.name), st = await fsp.lstat(dest).catch(() => undefined);
        if (!st?.isFile() || st.isSymbolicLink() || this.now() - st.mtimeMs < (this.options.ttlMs ?? TTL)) continue;
        await fsp.unlink(dest); files++; bytes += st.size;
        this.entries.delete(e.name.split(".")[0]);
      }
      if (files) this.options.onCleanup?.({ files, bytes });
      return { files, bytes };
    })();
    try { return await this.sweeping; } finally { this.sweeping = undefined; }
  }
  async receive(req: IncomingMessage, botId: string, signature: string) {
    if (this.closed) throw new UploadError(503, "附件服务正在关闭");
    if (this.uploading >= 4) { req.resume(); throw new UploadError(429, "上传较多，请稍后重试"); }
    const declared = Number(req.headers["content-length"]);
    if (declared > UPLOAD_LIMITS.fileBytes) { req.resume(); throw new UploadError(413, "单个附件上限为 10 MB"); }
    let name: string;
    try { name = safeFileName(decodeURIComponent(String(req.headers["x-upload-name"] ?? "file"))); }
    catch { req.resume(); throw new UploadError(400, "附件名称格式错误"); }
    const id = crypto.randomBytes(24).toString("hex");
    this.uploading++; this.active.add(id);
    const watchdog = setTimeout(() => req.destroy(new Error("Attachment upload timeout")), 60000);
    watchdog.unref();
    let handle: fsp.FileHandle | undefined;
    try {
      await this.cleanup();
      let bytes = 0, count = 0;
      for (const e of await fsp.readdir(this.root, { withFileTypes: true })) {
        if (!OWN_FILE.test(e.name)) continue;
        const stat = await fsp.lstat(path.join(this.root, e.name)).catch(() => undefined);
        if (stat?.isFile() && !stat.isSymbolicLink()) { bytes += stat.size; count++; }
      }
      // Reserve a full file for each concurrent uploader, not just bytes already written.
      if (this.entries.size + this.uploading > 256 || count + this.uploading > 256 || bytes + this.uploading * UPLOAD_LIMITS.fileBytes > (this.options.maxBytes ?? 200 * 1024 * 1024)) {
        req.resume(); throw new UploadError(507, "临时附件空间已满，请稍后再试");
      }
      handle = await fsp.open(this.file(id, "part"), "wx", 0o600);
      let size = 0, head = Buffer.alloc(0);
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += data.length;
        if (size > UPLOAD_LIMITS.fileBytes) { req.resume(); throw new UploadError(413, "单个附件上限为 10 MB"); }
        if (head.length < 32) head = Buffer.concat([head, data.subarray(0, 32 - head.length)]);
        await handle.writeFile(data);
      }
      if (!size) throw new UploadError(400, "附件内容为空");
      const mime = sniffImageMime(head) ?? "application/octet-stream";
      await handle.close(); handle = undefined;
      await fsp.rename(this.file(id, "part"), this.file(id));
      const entry: Entry = { botId, signature, name, mime, size, createdAt: this.now() };
      this.entries.set(id, entry);
      return { id, name, size, image: mime.startsWith("image/") };
    } finally {
      clearTimeout(watchdog);
      await handle?.close().catch(() => {});
      await fsp.unlink(this.file(id, "part")).catch(() => {});
      this.active.delete(id); this.uploading--;
    }
  }
  async take(ids: unknown, botId: string, signature: string): Promise<{ parts: Part[]; release: () => Promise<void> }> {
    if (!Array.isArray(ids) || !ids.length || ids.length > UPLOAD_LIMITS.files || new Set(ids).size !== ids.length || ids.some(id => typeof id !== "string" || !/^[a-f0-9]{48}$/.test(id))) throw new UploadError(400, "附件数量或标识错误");
    let bytes = 0, images = 0;
    const entries = ids.map(id => {
      const e = this.entries.get(id);
      if (!e || e.botId !== botId || e.signature !== signature || this.active.has(id) || this.now() - e.createdAt >= (this.options.ttlMs ?? TTL)) throw new UploadError(409, "附件已过期或工作区已切换，请重新发送");
      bytes += e.size; if (e.mime.startsWith("image/")) images++;
      return e;
    });
    if (bytes > UPLOAD_LIMITS.messageBytes || images > UPLOAD_LIMITS.images) throw new UploadError(413, "每条消息最多 20 MB、8 个附件，其中最多 4 张图片");
    ids.forEach(id => this.active.add(id));
    const release = async () => { for (const id of ids) { this.entries.delete(id); await fsp.unlink(this.file(id)).catch(() => {}); this.active.delete(id); } };
    try {
      const parts: Part[] = [];
      for (let i = 0; i < ids.length; i++) {
        const handle = await fsp.open(this.file(ids[i]), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        try {
          const st = await handle.stat();
          if (!st.isFile() || st.nlink !== 1 || st.size !== entries[i].size || st.size > UPLOAD_LIMITS.fileBytes) throw new UploadError(409, "附件校验失败，请重新发送");
          const data = await handle.readFile(), e = entries[i];
          parts.push({ type: e.mime.startsWith("image/") ? "image" : "file", data, mime: e.mime, name: e.name });
        } finally { await handle.close(); }
      }
      return { parts, release };
    } catch (e) { await release(); throw e; }
  }
  close() { this.closed = true; clearInterval(this.timer); this.entries.clear(); }
}
