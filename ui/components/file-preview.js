import {useEffect, useLayoutEffect, useRef, useState} from "preact/hooks";
import {html, Icon} from "./ui.js";
import {Markdown} from "./markdown.js";
import {ATTACHMENT_LIMITS} from "../lib/attachments.js";
import {fileUrl} from "./files.js";
import {previewKind, previewTable, previewZip, readPreview, readPreviewBytes} from "../lib/file-preview.js";
import {fmtSize} from "../lib/format.js";
import {t} from "../lib/i18n.js";

function PreviewTable({rows}) {
  const [header, ...body] = rows;
  return html`<div class="file-data-scroll" tabindex="0" aria-label=${t("custom.filePreview.preview")}>
    <table><thead><tr>${header.map(cell => html`<th scope="col">${cell}</th>`)}</tr></thead>
    <tbody>${body.map(row => html`<tr>${row.map(cell => html`<td>${cell}</td>`)}</tr>`)}</tbody></table>
  </div>`;
}

const WORKBOOK_PAGE_ROWS = 80;

function WorkbookPreview({workbook, labels}) {
  const [selected, setSelected] = useState(0), [page, setPage] = useState(0), [loaded, setLoaded] = useState(null);
  const grid = useRef(null);
  useEffect(() => {
    if (!workbook.sheets.length) return;
    const ac = new AbortController();
    workbook.readSheet(selected, ac.signal).then(
      data => { if (!ac.signal.aborted) setLoaded({selected, data}); },
      error => { if (!ac.signal.aborted) setLoaded({selected, error: error.message}); },
    );
    return () => ac.abort();
  }, [workbook, selected]);
  useLayoutEffect(() => { if (grid.current) grid.current.scrollTop = 0; }, [page]);
  const current = loaded?.selected === selected ? loaded : null;
  const data = current?.data;
  if (!workbook.sheets.length) return html`<p class="muted">${t("custom.filePreview.empty")}</p>`;
  const start = page * WORKBOOK_PAGE_ROWS + 1;
  const end = data ? Math.min(data.rowCount, start + WORKBOOK_PAGE_ROWS - 1) : 0;
  return html`<div class="file-workbook">
    <div class="file-workbook-tools">
      <label>
        <span>${t("custom.filePreview.sheet")}</span>
        <select class="field" value=${String(selected)} onChange=${event => {
          setLoaded(null); setPage(0); setSelected(Number(event.currentTarget.value));
        }}>
          ${workbook.sheets.map((name, index) => html`<option key=${index} value=${String(index)}>${name}</option>`)}
        </select>
      </label>
      ${data?.rowCount > WORKBOOK_PAGE_ROWS && html`<div class="file-workbook-pager">
        <button type="button" class="btn" aria-label=${t("custom.filePreview.previousPage")} disabled=${page === 0} onClick=${() => setPage(n => n - 1)}>‹</button>
        <span class="num" aria-live="polite">${start}–${end} / ${data.rowCount}</span>
        <button type="button" class="btn" aria-label=${t("custom.filePreview.nextPage")} disabled=${end === data.rowCount} onClick=${() => setPage(n => n + 1)}>›</button>
      </div>`}
    </div>
    ${current?.error ? html`<p class="file-preview-error" role="alert">${t(current.error === "PREVIEW_SHEET_SIZE" ? "custom.filePreview.sheetTooLarge" : "custom.filePreview.unsupported")}</p>`
      : !data ? html`<p class="muted" role="status">${t("common.loading")}</p>`
      : !data.rowCount ? html`<p class="muted">${t("custom.filePreview.empty")}</p>`
      : html`<div key=${selected} ref=${grid} class="file-data-scroll file-workbook-grid" tabindex="0" aria-label=${workbook.sheets[selected]}>
          <table><thead><tr><th></th>${Array.from({length: data.columns}, (_, col) => html`<th scope="col">${labels(col)}</th>`)}</tr></thead>
            <tbody>${Array.from({length: end - start + 1}, (_, i) => {
              const row = start + i, cells = data.rows.get(row);
              return html`<tr key=${row}><th scope="row">${row}</th>${Array.from({length: data.columns}, (_, col) => html`<td>${cells?.[col] ?? ""}</td>`)}</tr>`;
            })}</tbody></table>
        </div>`}
    ${data && html`<div class="file-workbook-note muted">${t("custom.filePreview.sheetReadOnly")}
      ${data.truncated && html`<span>${t("custom.filePreview.truncated")}</span>`}</div>`}
  </div>`;
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function imagePosition(view, zoom, x, y) {
  // A smaller image stays wholly inside the frame. A larger image can pan to either edge.
  const spaceX = view.width - view.imageWidth * zoom;
  const spaceY = view.height - view.imageHeight * zoom;
  return {...view, zoom,
    x: clamp(x, Math.min(0, spaceX), Math.max(0, spaceX)),
    y: clamp(y, Math.min(0, spaceY), Math.max(0, spaceY))};
}

function ImagePreview({url, name, onError}) {
  const frame = useRef(null), image = useRef(null), pointer = useRef(null);
  const [view, setView] = useState(null), [dragging, setDragging] = useState(false);
  const measure = () => {
    const {clientWidth: width, clientHeight: height} = frame.current;
    const {naturalWidth, naturalHeight} = image.current;
    if (!width || !height || !naturalWidth || !naturalHeight) return;
    const fit = Math.min(1, width / naturalWidth, height / naturalHeight);
    const imageWidth = naturalWidth * fit, imageHeight = naturalHeight * fit;
    const fitted = {width, height, imageWidth, imageHeight, zoom: 1, x: (width - imageWidth) / 2, y: 0};
    setView(previous => {
      if (!previous) return fitted;
      const ratio = imageWidth / previous.imageWidth;
      return imagePosition(fitted, previous.zoom, width / 2 + (previous.x - previous.width / 2) * ratio,
        height / 2 + (previous.y - previous.height / 2) * ratio);
    });
  };
  useLayoutEffect(() => {
    const el = frame.current;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    const wheel = event => {
      if (!image.current.naturalWidth) return;
      event.preventDefault();
      const bounds = el.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1;
      const factor = Math.exp(-event.deltaY * unit * 0.002);
      const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
      setView(current => {
        if (!current) return current;
        const zoom = clamp(current.zoom * factor, 1, 8);
        if (zoom === current.zoom) return current;
        if (zoom === 1) return imagePosition(current, zoom, (current.width - current.imageWidth) / 2, 0);
        const ratio = zoom / current.zoom;
        return imagePosition(current, zoom, x + (current.x - x) * ratio, y + (current.y - y) * ratio);
      });
    };
    el.addEventListener("wheel", wheel, {passive: false});
    return () => {
      observer.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, []);

  const start = event => {
    if (event.button !== 0 || pointer.current) return;
    event.preventDefault();
    frame.current.setPointerCapture(event.pointerId);
    pointer.current = {id: event.pointerId, x: event.clientX, y: event.clientY};
    setDragging(true);
  };
  const move = event => {
    const drag = pointer.current;
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    setView(current => imagePosition(current, current.zoom, current.x + dx, current.y + dy));
  };
  const finish = event => {
    if (pointer.current?.id !== event.pointerId) return;
    pointer.current = null;
    setDragging(false);
  };
  return html`<div class="file-preview-image-viewport" ref=${frame} data-dragging=${dragging ? "true" : undefined}
    onPointerMove=${move} onPointerUp=${finish} onPointerCancel=${finish} onLostPointerCapture=${finish}>
    <img class="file-preview-image" ref=${image} src=${url} alt=${name} draggable="false"
      hidden=${!view} style=${view && {width: `${view.imageWidth}px`, height: `${view.imageHeight}px`, transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`}}
      onLoad=${measure} onError=${onError} onPointerDown=${start} />
  </div>`;
}

function PreviewContents({kind, content, file, url, onImageError}) {
  const empty = () => html`<p class="muted">${t("custom.filePreview.empty")}</p>`;
  if (kind === "details") return html`<div class="file-preview-details">
    ${file.size != null && html`<p>${fmtSize(file.size)}</p>`}
    <p>${t("custom.filePreview.unsupported")}</p>
  </div>`;
  if (kind === "image") return html`<${ImagePreview} url=${url} name=${file.name} onError=${onImageError} />`;
  if (kind === "pdf") return html`<iframe class="file-preview-pdf" title=${file.name} src=${content} />`;
  if (kind === "markdown") return content.trim() ? html`<${Markdown} text=${content} />` : empty();
  if (kind === "text") return content.trim() ? html`<pre class="file-preview-text">${content}</pre>` : empty();
  if (kind === "docx" || kind === "pptx") return html`<div class="office-text-preview">
    <p class="muted">${t("custom.filePreview.officeText")}</p>
    ${content.sections.map((text,i) => html`<section key=${i}>${kind === "pptx" && html`<h3>${t("custom.filePreview.slide", {n:i+1})}</h3>`}
      ${text ? html`<pre class="file-preview-text">${text}</pre>` : empty()}</section>`)}
    ${content.truncated && html`<p class="muted">${t("custom.filePreview.truncated")}</p>`}
  </div>`;
  if (kind === "xlsx") return html`<${WorkbookPreview} workbook=${content.workbook} labels=${content.labels} />`;
  const list = kind === "zip" ? content.entries : content.rows;
  if (!list.length) return empty();
  return html`${kind === "zip"
    ? html`<ul class="file-archive-list" aria-label=${t("custom.filePreview.archive")}>${list.map(name => html`<li>${name}</li>`)}</ul>`
    : html`<${PreviewTable} rows=${list} />`}
    ${content.truncated && html`<p class="muted">${t("custom.filePreview.truncated")}</p>`}
  `;
}

export function FilePreview({selection, onClose}) {
  const {file, conv, opener, localFile} = selection;
  const head = useRef(null);
  const [content, setContent] = useState(null), [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  // Keep preview ownership separate from the removable draft thumbnail's object URL.
  const remoteUrl = localFile ? null : fileUrl(conv, file.path);
  const [localUrl, setLocalUrl] = useState(null);
  useLayoutEffect(() => {
    if (!localFile) return;
    // Generic local downloads must not become executable same-origin documents.
    const owned = URL.createObjectURL(localFile.slice(0, localFile.size, file.image ? localFile.type : "application/octet-stream"));
    setLocalUrl(owned);
    return () => URL.revokeObjectURL(owned);
  }, [localFile]);
  const url = localFile ? localUrl : remoteUrl;
  const format = previewKind(file);
  const kind = format === "pdf" && navigator.pdfViewerEnabled !== true ? "details" : format;
  const needsRead = kind !== "details" && kind !== "image";
  useEffect(() => {
    head.current?.focus();
    const close = event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    const removed = e => { if (e.detail === selection.draftId) onClose(); };
    if (localFile) window.addEventListener("amb-draft-removed", removed);
    window.addEventListener("keydown", close);
    return () => {
      if (localFile) window.removeEventListener("amb-draft-removed", removed);
      window.removeEventListener("keydown", close);
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  useEffect(() => {
    if (!needsRead) return;
    let alive = true, objectUrl;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      if (alive) setError(t("custom.requestTimeout"));
      ac.abort();
    }, 25000);
    async function load() {
      setContent(null);
      setError("");
      // A local PDF only needs a header check; its bytes already exist on this device.
      if (localFile && kind === "pdf") {
        if (await localFile.slice(0, 5).text() !== "%PDF-") throw new Error("PREVIEW_FORMAT");
        if (alive && !ac.signal.aborted) {
          objectUrl = URL.createObjectURL(localFile.slice(0, localFile.size, "application/pdf"));
          setContent(objectUrl);
        }
        return;
      }
      const response = localFile
        ? new Response(localFile, {headers: {"content-length": String(localFile.size)}})
        : await fetch(remoteUrl, {signal: ac.signal, credentials: "same-origin"});
      let value;
      if (["zip", "pdf", "xlsx", "docx", "pptx"].includes(kind)) {
        const bytes = await readPreviewBytes(response, ac.signal, localFile ? ATTACHMENT_LIMITS.fileBytes : undefined);
        if (!alive || ac.signal.aborted) return;
        if (kind === "zip") value = previewZip(bytes);
        else if (kind === "docx" || kind === "pptx") {
          const {readOfficeText} = await import("../lib/spreadsheet-preview.js");
          value = await readOfficeText(bytes, kind, ac.signal);
        } else if (kind === "xlsx") {
          const {openWorkbook, spreadsheetColumn} = await import("../lib/spreadsheet-preview.js");
          value = {workbook: await openWorkbook(bytes, ac.signal), labels: spreadsheetColumn};
        } else {
          if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") throw new Error("PREVIEW_FORMAT");
          value = objectUrl = URL.createObjectURL(new Blob([bytes], {type: "application/pdf"}));
        }
      } else {
        const text = await readPreview(response, ac.signal);
        value = kind === "csv" || kind === "tsv" ? previewTable(text, kind === "csv" ? "," : "\t") : text;
      }
      if (alive && !ac.signal.aborted) setContent(value);
    }
    load().catch(err => {
      if (!alive || err.name === "AbortError") return;
      setError(err.message === "PREVIEW_SIZE" ? t("custom.filePreview.tooLarge")
        : err.message === "PREVIEW_SHEET_SIZE" ? t(kind === "xlsx" ? "custom.filePreview.sheetTooLarge" : "custom.filePreview.officeLimit")
        : err.message === "PREVIEW_FORMAT" ? t("custom.filePreview.unsupported") : err.message);
    }).finally(() => clearTimeout(timer));
    return () => {
      alive = false;
      clearTimeout(timer);
      ac.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [remoteUrl, localFile, kind, needsRead, attempt]);

  const loading = !error && ((needsRead && content === null) || (kind === "image" && !url));
  return html`<aside class="panel file-preview" role="region" aria-label=${t("custom.filePreview.title")}>
    <header class="file-preview-head">
      <${Icon} name="file" />
      <div class="grow"><div>${t("custom.filePreview.title")}</div><h2 title=${file.name}>${file.name}</h2></div>
      <a class="icon-btn" href=${url} download=${file.name} title=${t("custom.filePreview.download")} aria-label=${t("custom.filePreview.download")}><${Icon} name="download" /></a>
      <button ref=${head} type="button" class="icon-btn" aria-label=${t("common.close")} onClick=${onClose}><${Icon} name="close" /></button>
    </header>
    <div class=${`file-preview-body${kind === "image" && !error ? " image-preview-body" : kind === "xlsx" ? " workbook-preview-body" : ""}`} aria-busy=${loading}>
      ${error ? html`<div class="file-preview-error" role="alert"><p>${error}</p>
        ${needsRead && html`<button type="button" class="btn" onClick=${() => setAttempt(n => n + 1)}>${t("common.retry")}</button>`}</div>`
        : loading ? html`<p class="muted" role="status">${t("common.loading")}</p>`
        : html`<${PreviewContents} kind=${kind} content=${content} file=${file} url=${url}
          onImageError=${() => setError(t("custom.filePreview.unsupported"))} />`}
    </div>
  </aside>`;
}
