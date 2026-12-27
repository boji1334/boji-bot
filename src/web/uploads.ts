import type { IncomingMessage } from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import type { Part } from "../core/types.js";
import { safeFileName } from "../core/runtime.js";
import { sniffImageMime } from "../channels/weixin/api.js";

export const UPLOAD_LIMITS = { fileBytes: 10 * 1024 * 1024, messageBytes: 20 * 1024 * 1024, files: 8, images: 4 } as const;
export const UPLOAD_CHUNK_BYTES = 256 * 1024;
const decompressChunk = promisify(gunzip);
const PART_TTL = 15 * 60 * 1000;
const TTL = 24 * 60 * 60 * 1000;
const OWN_FILE = /^[a-f0-9]{48}\.(?:upload|part)$/;
type Entry = { botId: string; signature: string; name: string; mime: string; size: number; createdAt: number; sessionKey?: string };
type Receipt = { id: string; name: string; size: number; image: boolean };
type ChunkSession = { id: string; key: string; botId: string; signature: string; name: string; total: number; chunkBytes: number; offset: number; touched: number; hashes: string[]; mime?: string; result?: Receipt; cancelled?: boolean };
export class UploadError extends Error { constructor(readonly status: number, message: string) { super(message); } }

/** Only this application's unsent uploads. Never traverses workspaces, sessions or generic caches. */
export class WebUploads {
  readonly root: string;
  private entries = new Map<string, Entry>();
  private sessions = new Map<string, ChunkSession>();
  private active = new Set<string>();
  private uploading = 0;
  private sweeping?: Promise<{ files: number; bytes: number }>;
  private timer: ReturnType<typeof setInterval>;
  private closed = false;
  private readonly now: () => number;
  constructor(dataDir: string, private options: { now?: () => number; ttlMs?: number; maxBytes?: number; intervalMs?: number; idleMs?: number; maxRequestMs?: number; onCleanup?: (result: { files: number; bytes: number }) => void } = {}) {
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
      const ttl = this.options.ttlMs ?? TTL, partTtl = Math.min(PART_TTL, ttl);
      const pending = new Set<string>();
      for (const [key, session] of this.sessions) {
        if (session.result) continue;
        if (!this.active.has(session.id) && this.now() - session.touched >= partTtl) this.sessions.delete(key);
        else pending.add(session.id);
      }
      for (const e of await fsp.readdir(this.root, { withFileTypes: true })) {
        const id = e.name.split(".")[0];
        if (!OWN_FILE.test(e.name) || this.active.has(id) || pending.has(id)) continue;
        const dest = path.join(this.root, e.name), st = await fsp.lstat(dest).catch(() => undefined);
        if (!st?.isFile() || st.isSymbolicLink() || this.now() - st.mtimeMs < (e.name.endsWith(".part") ? partTtl : ttl)) continue;
        await fsp.unlink(dest); files++; bytes += st.size;
        this.forget(id);
      }
      if (files) this.options.onCleanup?.({ files, bytes });
      return { files, bytes };
    })();
    try { return await this.sweeping; } finally { this.sweeping = undefined; }
  }
  private forget(id: string) {
    const key = this.entries.get(id)?.sessionKey;
    if (key && this.sessions.get(key)?.id === id) this.sessions.delete(key);
    this.entries.delete(id);
  }
  private async checkCapacity() {
    await this.cleanup();
    let bytes = 0, count = 0, pending = 0;
    for (const e of await fsp.readdir(this.root, { withFileTypes: true })) {
      if (!OWN_FILE.test(e.name)) continue;
      const st = await fsp.lstat(path.join(this.root, e.name)).catch(() => undefined);
      if (st?.isFile() && !st.isSymbolicLink()) { bytes += st.size; count++; }
    }
    // Keep space for committed prefixes between requests, not just active sockets.
    for (const s of this.sessions.values()) if (!s.result && !this.active.has(s.id)) { bytes += s.total - s.offset; pending++; }
    if (this.entries.size + pending + this.uploading > 256 || count + this.uploading > 256 || bytes + this.uploading * UPLOAD_LIMITS.fileBytes > (this.options.maxBytes ?? 200 * 1024 * 1024))
      throw new UploadError(507, "临时附件空间已满，请稍后再试");
  }
  private async *body(req: IncomingMessage, limit: number, tick: () => void) {
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += data.length;
      if (size > limit) throw new UploadError(413, "附件数据超过大小限制");
      if (data.length) { tick(); yield data; }
    }
  }
  async receive(req: IncomingMessage, botId: string, signature: string) {
    if (this.closed) throw new UploadError(503, "附件服务正在关闭");
    if (this.uploading >= 4) { req.resume(); throw new UploadError(429, "上传较多，请稍后重试"); }
    this.uploading++;
    const expire = () => req.destroy(new Error("Attachment upload timeout"));
    const idle = setTimeout(expire, this.options.idleMs ?? 90_000).unref();
    const hard = setTimeout(expire, this.options.maxRequestMs ?? 240_000).unref();
    try {
      const declared = Number(req.headers["content-length"]);
      if (declared > UPLOAD_LIMITS.fileBytes) throw new UploadError(413, "单个附件上限为 10 MB");
      let name: string;
      try { name = safeFileName(decodeURIComponent(String(req.headers["x-upload-name"] ?? "file"))); }
      catch { throw new UploadError(400, "附件名称格式错误"); }
      const tick = () => { idle.refresh(); };
      if (req.headers["x-upload-session"] !== undefined || req.headers["content-range"] !== undefined || req.headers["x-upload-cancel"] !== undefined)
        return await this.receiveChunk(req, botId, signature, name, tick);
      return await this.receiveSingle(req, botId, signature, name, tick);
    } catch (e) { if (!req.destroyed && !req.readableEnded) req.resume(); throw e; }
    finally { clearTimeout(idle); clearTimeout(hard); this.uploading--; }
  }
  private async receiveSingle(req: IncomingMessage, botId: string, signature: string, name: string, tick: () => void) {
    const id = crypto.randomBytes(24).toString("hex");
    this.active.add(id);
    let handle: fsp.FileHandle | undefined;
    try {
      await this.checkCapacity();
      handle = await fsp.open(this.file(id, "part"), "wx", 0o600);
      let size = 0, head = Buffer.alloc(0);
      for await (const data of this.body(req, UPLOAD_LIMITS.fileBytes, tick)) {
        size += data.length;
        if (head.length < 32) head = Buffer.concat([head, data.subarray(0, 32 - head.length)]);
        await handle.writeFile(data);
      }
      if (!size) throw new UploadError(400, "附件内容为空");
      const mime = sniffImageMime(head) ?? "application/octet-stream";
      await handle.close(); handle = undefined;
      await fsp.rename(this.file(id, "part"), this.file(id));
      this.entries.set(id, { botId, signature, name, mime, size, createdAt: this.now() });
      return { id, name, size, image: mime.startsWith("image/") };
    } finally {
      await handle?.close().catch(() => {});
      await fsp.unlink(this.file(id, "part")).catch(() => {});
      this.active.delete(id);
    }
  }
  private async receiveChunk(req: IncomingMessage, botId: string, signature: string, name: string, tick: () => void) {
    const key = req.headers["x-upload-session"];
    if (typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) throw new UploadError(400, "附件分段标识无效");
    let s = this.sessions.get(key);
    if (s && (s.botId !== botId || s.signature !== signature || s.name !== name)) throw new UploadError(409, "附件与当前会话不匹配");
    if (req.headers["x-upload-cancel"] === "1") {
      if (req.headers["content-range"] || req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) !== 0) throw new UploadError(400, "取消请求格式错误");
      if (s && !s.result) {
        s.cancelled = true;
        if (!this.active.has(s.id)) { this.sessions.delete(key); await fsp.unlink(this.file(s.id, "part")).catch(() => {}); }
      }
      return { cancelled: true };
    }
    const range = /^bytes (\d{1,8})-(\d{1,8})\/(\d{1,8})$/.exec(String(req.headers["content-range"]));
    if (!range) throw new UploadError(400, "附件分段范围无效");
    const [, start, end, total] = range.map(Number), length = end - start + 1;
    if (total > UPLOAD_LIMITS.fileBytes) throw new UploadError(413, "单个附件上限为 10 MB");
    const chunkBytes = Number(req.headers["x-upload-chunk-bytes"] ?? UPLOAD_CHUNK_BYTES);
    if (chunkBytes !== UPLOAD_CHUNK_BYTES && chunkBytes !== 1024 * 1024) throw new UploadError(400, "附件分段大小无效");
    const encoding = req.headers["x-upload-encoding"];
    if (encoding !== undefined && encoding !== "gzip") throw new UploadError(415, "未知的附件传输编码");
    const wireLength = Number(req.headers["content-length"]);
    if (length <= 0 || start % chunkBytes || end !== Math.min(start + chunkBytes, total) - 1 || (Number.isFinite(wireLength) && (encoding ? wireLength <= 0 || wireLength > length : wireLength !== length)))
      throw new UploadError(400, "附件分段长度不匹配");
    if (!s) {
      if (start !== 0) throw new UploadError(409, "分段上传已过期，请重新发送");
      s = { key, id: crypto.randomBytes(24).toString("hex"), botId, signature, name, total, chunkBytes, offset: 0, hashes: [], touched: this.now() };
      this.sessions.set(key, s);
    }
    if (s.total !== total || s.chunkBytes !== chunkBytes || start > s.offset || s.cancelled) throw new UploadError(409, "分段上传与已确认的进度不符");
    if (this.active.has(s.id)) throw new UploadError(503, "正在确认上一段，请稍后重试");
    this.active.add(s.id);
    const part = this.file(s.id, "part");
    try {
      if (!s.offset) await this.checkCapacity();
      // Buffer only one bounded piece: a broken request never mutates an acknowledged prefix.
      const pieces: Buffer[] = [];
      for await (const bytes of this.body(req, length, tick)) pieces.push(bytes);
      let data: Buffer = Buffer.concat(pieces);
      if (encoding === "gzip") {
        try { data = await decompressChunk(data, { maxOutputLength: length }); }
        catch { throw new UploadError(400, "附件压缩分段无效"); }
      }
      if (data.length !== length) throw new UploadError(400, "附件分段接收不完整");
      if (s.cancelled) throw new UploadError(409, "上传已取消");
      const digest = crypto.createHash("sha256").update(data).digest("hex");
      if (start < s.offset) {
        if (s.hashes[start / chunkBytes] !== digest) throw new UploadError(409, "重复分段内容不匹配");
      } else {
        const handle = await fsp.open(part, start ? fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW ?? 0) : "wx", 0o600);
        try {
          if ((await handle.stat()).size !== start) throw new UploadError(409, "附件暂存长度异常");
          await handle.writeFile(data);
        } catch (e) { s.cancelled = true; throw e; } finally { await handle.close(); }
        if (!start) s.mime = sniffImageMime(data.subarray(0, 32)) ?? "application/octet-stream";
        if (end + 1 === total) {
          try { await fsp.rename(part, this.file(s.id)); } catch (e) { s.cancelled = true; throw e; }
          const mime = s.mime!;
          this.entries.set(s.id, { botId, signature, name, mime, size: total, createdAt: this.now(), sessionKey: key });
          s.result = { id: s.id, name, size: total, image: mime.startsWith("image/") };
        }
        s.offset += length; s.hashes.push(digest);
      }
      if (s.cancelled) throw new UploadError(409, "上传已取消");
      s.touched = this.now();
      return { offset: s.offset, complete: !!s.result, ...s.result };
    } finally {
      if (!s.offset || s.cancelled) {
        this.sessions.delete(key);
        await fsp.unlink(part).catch(() => {});
        if (s.cancelled && s.result) { this.forget(s.id); await fsp.unlink(this.file(s.id)).catch(() => {}); }
      }
      this.active.delete(s.id);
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
    const release = async () => { for (const id of ids) { this.forget(id); await fsp.unlink(this.file(id)).catch(() => {}); this.active.delete(id); } };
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
  close() { this.closed = true; clearInterval(this.timer); this.entries.clear(); this.sessions.clear(); }
}
