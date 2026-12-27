const PREVIEW_LIMIT = 2 * 1024 * 1024;
const MAX_ROWS = 100;
const MAX_COLUMNS = 64;
const MAX_ENTRIES = 200;

export const isMarkdownFile = file => /\.(md|markdown|mdown)$/i.test(file.name || file.path || "");

export function previewKind(file) {
  const name = file.name || file.path || "";
  if (isMarkdownFile(file)) return "markdown";
  if (file.image || /\.(png|jpe?g|gif|webp|bmp|avif|ico)$/i.test(name)) return "image";
  if (/\.pdf$/i.test(name)) return "pdf";
  if (/\.docx$/i.test(name)) return "docx";
  if (/\.pptx$/i.test(name)) return "pptx";
  if (/\.xlsx$/i.test(name)) return "xlsx";
  if (/\.zip$/i.test(name)) return "zip";
  if (/\.csv$/i.test(name)) return "csv";
  if (/\.tsv$/i.test(name)) return "tsv";
  if (/\.(txt|log|jsonl?|ya?ml|toml|xml|svg|html?|css|js|ts|py|sh|sql|ini)$/i.test(name)) return "text";
  return "details";
}

// Restored drafts can temporarily contain metadata rather than actual bytes.
export const canPreviewDraft = item => !item?.pending && !item?.missing && item?.file instanceof Blob;
const rasterMime = /^image\/(?:png|jpe?g|gif|webp|avif|bmp|x-ms-bmp|x-icon|vnd\.microsoft\.icon|hei[cf])$/i;
export function previewDraftAttachment(item, opener) {
  if (!canPreviewDraft(item)) return;
  const localFile = item.file;
  const file = {name: localFile.name, size: localFile.size, image: rasterMime.test(localFile.type)};
  window.dispatchEvent(new CustomEvent("amb-file-preview", {detail: {file, localFile, draftId: item.id, opener}}));
}

export function previewFile(file, conv, opener) {
  window.dispatchEvent(new CustomEvent("amb-file-preview", {detail: {file, conv, opener}}));
}

export async function readPreviewBytes(response, signal, limit = PREVIEW_LIMIT) {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel().catch(() => {});
    throw new Error("PREVIEW_SIZE");
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (bytes.length > limit) throw new Error("PREVIEW_SIZE");
    return bytes;
  }
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const {done, value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error("PREVIEW_SIZE");
      if (value.length) chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readPreview(response, signal) {
  return new TextDecoder().decode(await readPreviewBytes(response, signal));
}

export function previewTable(text, separator) {
  if (!text.trim()) return {rows: [], truncated: false};
  const rows = [];
  let row = [], cell = "", quoted = false, truncated = false;
  const endCell = () => {
    if (row.length < MAX_COLUMNS) row.push(cell);
    else truncated = true;
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && (quoted || !cell)) {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && char === separator) {
      endCell();
    } else if (!quoted && (char === "\n" || char === "\r")) {
      endCell();
      rows.push(row);
      row = [];
      if (char === "\r" && text[i + 1] === "\n") i++;
      if (rows.length === MAX_ROWS) return {rows, truncated: truncated || i + 1 < text.length};
    } else {
      cell += char;
    }
  }
  if (cell || row.length || text.at(-1) === '"') {
    endCell();
    rows.push(row);
  }
  return {rows, truncated};
}

export function previewZipDirectory(bytes, maxEntries = MAX_ENTRIES) {
  const decoder = new TextDecoder();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invalid = () => new Error("PREVIEW_FORMAT");
  // The central directory also describes members that use a ZIP data descriptor.
  for (let end = bytes.length - 22; end >= Math.max(0, bytes.length - 65557); end--) {
    if (view.getUint32(end, true) !== 0x06054b50 || end + 22 + view.getUint16(end + 20, true) !== bytes.length) continue;
    const count = view.getUint16(end + 10, true);
    const start = view.getUint32(end + 16, true);
    const limit = start + view.getUint32(end + 12, true);
    if (view.getUint32(end + 4, true) !== 0 || count !== view.getUint16(end + 8, true) || limit > end) throw invalid();
    const entries = [];
    let offset = start;
    for (let i = 0; i < Math.min(maxEntries, count); i++) {
      if (offset + 46 > limit || view.getUint32(offset, true) !== 0x02014b50) throw invalid();
      const length = view.getUint16(offset + 28, true);
      const next = offset + 46 + length + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
      if (next > limit || view.getUint16(offset + 34, true) !== 0) throw invalid();
      entries.push({
        name: decoder.decode(bytes.subarray(offset + 46, offset + 46 + length)),
        flags: view.getUint16(offset + 8, true), method: view.getUint16(offset + 10, true),
        crc: view.getUint32(offset + 16, true), packed: view.getUint32(offset + 20, true),
        size: view.getUint32(offset + 24, true), offset: view.getUint32(offset + 42, true),
      });
      offset = next;
    }
    return {entries, directoryStart: start, truncated: count > entries.length};
  }
  throw invalid();
}

export function previewZip(bytes) {
  // ZIP previews only list filenames. They never open archive members.
  const {entries, truncated} = previewZipDirectory(bytes);
  return {entries: entries.map(entry => entry.name), truncated};
}
