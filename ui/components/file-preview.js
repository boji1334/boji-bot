import {useEffect, useRef, useState} from "preact/hooks";
import {html, Icon} from "./ui.js";
import {Markdown} from "./markdown.js";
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

function PreviewContents({kind, content, file, url, onImageError}) {
  const empty = () => html`<p class="muted">${t("custom.filePreview.empty")}</p>`;
  if (kind === "details") return html`<div class="file-preview-details">
    ${file.size != null && html`<p>${fmtSize(file.size)}</p>`}
    <p>${t("custom.filePreview.unsupported")}</p>
  </div>`;
  if (kind === "image") return html`<img class="file-preview-image" src=${url} alt=${file.name} onError=${onImageError} />`;
  if (kind === "pdf") return html`<iframe class="file-preview-pdf" title=${file.name} src=${content} />`;
  if (kind === "markdown") return content.trim() ? html`<${Markdown} text=${content} />` : empty();
  if (kind === "text") return content.trim() ? html`<pre class="file-preview-text">${content}</pre>` : empty();
  const list = kind === "zip" ? content.entries : content.rows;
  if (!list.length) return empty();
  return html`${kind === "zip"
    ? html`<ul class="file-archive-list" aria-label=${t("custom.filePreview.archive")}>${list.map(name => html`<li>${name}</li>`)}</ul>`
    : html`<${PreviewTable} rows=${list} />`}
    ${content.truncated && html`<p class="muted">${t("custom.filePreview.truncated")}</p>`}
  `;
}

export function FilePreview({selection, onClose}) {
  const {file, conv, opener} = selection;
  const head = useRef(null);
  const [content, setContent] = useState(null), [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  const url = fileUrl(conv, file.path);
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
    window.addEventListener("keydown", close);
    return () => {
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
      const response = await fetch(url, {signal: ac.signal, credentials: "same-origin"});
      let value;
      if (kind === "zip" || kind === "pdf") {
        const bytes = await readPreviewBytes(response, ac.signal);
        if (!alive || ac.signal.aborted) return;
        if (kind === "zip") value = previewZip(bytes);
        else {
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
        : err.message === "PREVIEW_FORMAT" ? t("custom.filePreview.unsupported") : err.message);
    }).finally(() => clearTimeout(timer));
    return () => {
      alive = false;
      clearTimeout(timer);
      ac.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, kind, needsRead, attempt]);

  const loading = needsRead && content === null && !error;
  return html`<aside class="panel file-preview" role="region" aria-label=${t("custom.filePreview.title")}>
    <header class="file-preview-head">
      <${Icon} name="file" />
      <div class="grow"><div>${t("custom.filePreview.title")}</div><h2 title=${file.name}>${file.name}</h2></div>
      <a class="icon-btn" href=${url} download=${file.name} title=${t("custom.filePreview.download")} aria-label=${t("custom.filePreview.download")}><${Icon} name="download" /></a>
      <button ref=${head} type="button" class="icon-btn" aria-label=${t("common.close")} onClick=${onClose}><${Icon} name="close" /></button>
    </header>
    <div class="file-preview-body" aria-busy=${loading}>
      ${error ? html`<div class="file-preview-error" role="alert"><p>${error}</p>
        ${needsRead && html`<button type="button" class="btn" onClick=${() => setAttempt(n => n + 1)}>${t("common.retry")}</button>`}</div>`
        : loading ? html`<p class="muted" role="status">${t("common.loading")}</p>`
        : html`<${PreviewContents} kind=${kind} content=${content} file=${file} url=${url}
          onImageError=${() => setError(t("custom.filePreview.unsupported"))} />`}
    </div>
  </aside>`;
}
