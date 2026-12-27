import {previewZipDirectory, readPreviewBytes} from "./file-preview.js";

const MAX_XML = 8 * 1024 * 1024;
const MAX_METADATA = 2 * 1024 * 1024;
const MAX_ROWS = 10000;
const MAX_COLUMNS = 64;
const MAX_CELL_CHARS = 4096;
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const STRICT_REL_NS = "http://purl.oclc.org/ooxml/officeDocument/relationships";
const invalid = () => new Error("PREVIEW_FORMAT");
const tooLarge = () => new Error("PREVIEW_SHEET_SIZE");

const crcTable = Uint32Array.from({length: 256}, (_, index) => {
  for (let i = 0; i < 8; i++) index = index & 1 ? (index >>> 1) ^ 0xedb88320 : index >>> 1;
  return index;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function xmlReader(bytes, remaining = Infinity) {
  const decoder = new TextDecoder();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const {entries, directoryStart, truncated} = previewZipDirectory(bytes, 1024);
  if (truncated) throw tooLarge();
  const members = new Map(entries.map(entry => [entry.name, entry]));
  if (members.size !== entries.length) throw invalid();
  return async (name, root, limit, signal) => {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const entry = members.get(name);
    if (!entry || entry.flags & 1 || ![0, 8].includes(entry.method)) throw invalid();
    if (entry.size > limit || entry.size > remaining) throw tooLarge();
    remaining -= entry.size;
    const offset = entry.offset;
    if (offset + 30 > directoryStart || view.getUint32(offset, true) !== 0x04034b50 ||
        view.getUint16(offset + 6, true) !== entry.flags || view.getUint16(offset + 8, true) !== entry.method) throw invalid();
    const nameLength = view.getUint16(offset + 26, true);
    const start = offset + 30 + nameLength + view.getUint16(offset + 28, true);
    if (start + entry.packed > directoryStart || decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength)) !== name) throw invalid();
    let data = bytes.subarray(start, start + entry.packed);
    if (entry.method === 8) {
      // Bound actual streamed expansion, not just the size claimed by ZIP metadata.
      try {
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        data = await readPreviewBytes(new Response(stream), signal, entry.size);
      } catch (error) {
        if (error.name === "AbortError") throw error;
        throw invalid();
      }
    }
    if (data.length !== entry.size || crc32(data) !== entry.crc) throw invalid();
    const encoding = data[0] === 255 && data[1] === 254 ? "utf-16le" : data[0] === 254 && data[1] === 255 ? "utf-16be" : "utf-8";
    const text = new TextDecoder(encoding).decode(data);
    // No DTDs/entities or foreign documents; all displayed content remains text.
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw invalid();
    const element = new DOMParser().parseFromString(text, "application/xml").documentElement;
    if (element?.localName !== root) throw invalid();
    return element;
  };
}

function children(element, name) {
  return Array.from(element?.children || []).filter(e => e.localName === name);
}
const first = (element, name) => children(element, name)[0];

function partName(base, target) {
  if (!target || /[\\?#:\u0000-\u001f]/.test(target)) return null;
  const result = target.startsWith("/") ? [] : base.split("/").slice(0, -1);
  for (const piece of target.split("/")) {
    if (piece === "..") {
      if (!result.length) return null;
      result.pop();
    } else if (piece && piece !== ".") result.push(piece);
  }
  return result.join("/");
}

function relationships(xml, part) {
  return new Map(children(xml, "Relationship").flatMap(rel => {
    const name = rel.getAttribute("TargetMode") === "External" ? null : partName(part, rel.getAttribute("Target"));
    return name ? [[rel.getAttribute("Id"), {type: rel.getAttribute("Type")?.split("/").at(-1), name}]] : [];
  }));
}

function stringValue(element) {
  // Only t and r/t are displayed, not phonetic annotations.
  return Array.from(element?.children || [], child => child.localName === "t" ? child.textContent
    : child.localName === "r" ? first(child, "t")?.textContent || "" : "").join("");
}

function percentStyles(styles) {
  const decimals = new Map([[9, 0], [10, 2]]);
  for (const format of children(first(styles, "numFmts"), "numFmt")) {
    const match = /^0(?:\.(0{1,8}))?%$/.exec(format.getAttribute("formatCode") || "");
    if (match) decimals.set(Number(format.getAttribute("numFmtId")), match[1]?.length || 0);
  }
  return children(first(styles, "cellXfs"), "xf").map(style => decimals.get(Number(style.getAttribute("numFmtId"))));
}

function cellValue(cell, shared, percentages) {
  const type = cell.getAttribute("t");
  if (type === "inlineStr") return stringValue(first(cell, "is"));
  const raw = first(cell, "v")?.textContent || "";
  if (raw === "") {
    const formula = first(cell, "f")?.textContent;
    return formula ? `=${formula}` : "";
  }
  if (type === "s") return shared[Number(raw)] ?? "";
  if (type === "b") return raw === "1" ? "TRUE" : "FALSE";
  const digits = percentages[Number(cell.getAttribute("s") ?? 0)];
  const value = Number(raw);
  if (digits !== undefined && (!type || type === "n") && Number.isFinite(value * 100) && Math.abs(value) < 1e19) {
    return `${(value * 100).toFixed(digits)}%`;
  }
  return raw;
}

function columnIndex(address, fallback) {
  if (!address) return fallback;
  const letters = /^([A-Z]{1,3})[1-9]\d*$/i.exec(address)?.[1].toUpperCase();
  if (!letters) return -1;
  let number = 0;
  for (const letter of letters) number = number * 26 + letter.charCodeAt(0) - 64;
  return number - 1;
}

function sheetRows(sheet, shared, percentages) {
  const rows = new Map();
  let rowNumber = 0, columns = 0, rowCount = 0, truncated = false;
  for (const row of first(sheet, "sheetData")?.children || []) {
    if (row.localName !== "row") continue;
    rowNumber = Number(row.getAttribute("r") ?? rowNumber + 1);
    if (!Number.isInteger(rowNumber) || rowNumber < 1) throw invalid();
    if (rowNumber > MAX_ROWS) { truncated = true; break; }
    const cells = [];
    let column = -1;
    for (const cell of row.children) {
      if (cell.localName !== "c") continue;
      column = columnIndex(cell.getAttribute("r"), column + 1);
      if (column < 0) throw invalid();
      const value = cellValue(cell, shared, percentages);
      if (!value) continue;
      if (column >= MAX_COLUMNS) { truncated = true; continue; }
      if (value.length > MAX_CELL_CHARS) truncated = true;
      cells[column] = value.length > MAX_CELL_CHARS ? value.slice(0, MAX_CELL_CHARS) + "…" : value;
    }
    if (!cells.length) continue;
    rows.set(rowNumber, cells);
    columns = Math.max(columns, cells.length);
    rowCount = Math.max(rowCount, rowNumber);
  }
  return {rows, columns, rowCount, truncated};
}

export async function openWorkbook(bytes, signal) {
  const read = xmlReader(bytes);
  const top = relationships(await read("_rels/.rels", "Relationships", MAX_METADATA, signal), "");
  const workbook = [...top.values()].find(rel => rel.type === "officeDocument")?.name;
  if (!workbook) throw invalid();
  const slash = workbook.lastIndexOf("/") + 1;
  const [book, links] = await Promise.all([
    read(workbook, "workbook", MAX_METADATA, signal),
    read(`${workbook.slice(0, slash)}_rels/${workbook.slice(slash)}.rels`, "Relationships", MAX_METADATA, signal),
  ]);
  const targets = relationships(links, workbook);
  const sheets = children(first(book, "sheets"), "sheet").flatMap(sheet => {
    const state = sheet.getAttribute("state");
    const id = sheet.getAttributeNS(REL_NS, "id") || sheet.getAttributeNS(STRICT_REL_NS, "id");
    const target = targets.get(id);
    return (state && state !== "visible") || target?.type !== "worksheet" ? [] : [{name: sheet.getAttribute("name"), part: target.name}];
  });
  const parts = [...targets.values()];
  const stringsPart = parts.find(rel => rel.type === "sharedStrings")?.name;
  const stylesPart = parts.find(rel => rel.type === "styles")?.name;
  let shared, percentages;
  return {
    sheets: sheets.map((sheet, i) => sheet.name || `Sheet ${i + 1}`),
    async readSheet(index, signal) {
      const sheet = sheets[index];
      if (!sheet) throw invalid();
      const [xml, strings, styles] = await Promise.all([
        read(sheet.part, "worksheet", MAX_XML, signal),
        shared ?? (stringsPart ? read(stringsPart, "sst", MAX_XML, signal).then(sst => children(sst, "si").map(stringValue)) : []),
        percentages ?? (stylesPart ? read(stylesPart, "styleSheet", MAX_METADATA, signal).then(percentStyles) : []),
      ]);
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      shared = strings;
      percentages = styles;
      return sheetRows(xml, shared, percentages);
    },
  };
}

// Text only: never load embedded objects, macros, images, or external relationships.
export async function readOfficeText(bytes, kind, signal) {
  const read = xmlReader(bytes, 12 * 1024 * 1024), sections = [];
  const links = relationships(await read("_rels/.rels", "Relationships", MAX_METADATA, signal), "");
  const main = [...links.values()].find(link => link.type === "officeDocument")?.name;
  if (!main || !["docx", "pptx"].includes(kind)) throw invalid();
  let budget = 64000, truncated = false;
  function paragraphs(root) {
    const lines = [], nodes = root.ownerDocument.createTreeWalker(root, 1 /* SHOW_ELEMENT */);
    let line = "", paragraph;
    const flush = () => { if (line.trim()) lines.push(line); line = ""; };
    // One walk, including table cells; nested text boxes never duplicate their contents.
    for (let el; (el = nodes.nextNode());) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (el.localName === "p") {
        flush(); paragraph = el;
        if (lines.length >= 2000) { truncated = true; break; }
        continue;
      }
      if (!paragraph || el.namespaceURI !== paragraph.namespaceURI || !["t","tab","br","cr"].includes(el.localName) || !paragraph.contains(el)) continue;
      const text = el.localName === "t" ? el.textContent : el.localName === "tab" ? "\t" : "\n";
      if (text.length > budget) truncated = true;
      line += text.slice(0, budget); budget -= Math.min(text.length, budget);
      if (!budget) { truncated = true; break; }
    }
    flush();
    return lines.join("\n");
  }
  if (kind === "docx") {
    const body = first(await read(main, "document", MAX_XML, signal), "body");
    if (!body) throw invalid();
    sections.push(paragraphs(body));
  } else {
    const slash = main.lastIndexOf("/") + 1;
    const pres = await read(main, "presentation", MAX_METADATA, signal);
    const targets = relationships(await read(`${main.slice(0,slash)}_rels/${main.slice(slash)}.rels`, "Relationships", MAX_METADATA, signal), main);
    const slides = children(first(pres, "sldIdLst"), "sldId");
    for (const slide of slides) {
      if (!budget || sections.length >= 24) { truncated = true; break; }
      const target = targets.get(slide.getAttributeNS(REL_NS, "id") || slide.getAttributeNS(STRICT_REL_NS, "id"));
      if (target?.type !== "slide") throw invalid();
      sections.push(paragraphs(await read(target.name, "sld", MAX_METADATA, signal)));
    }
  }
  return {sections, truncated};
}

export function spreadsheetColumn(index) {
  let name = "";
  for (let number = index + 1; number; number = Math.floor((number - 1) / 26)) name = String.fromCharCode(65 + (number - 1) % 26) + name;
  return name;
}
