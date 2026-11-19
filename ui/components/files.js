import {useState} from "preact/hooks";
import {html, Icon, IconButton} from "./ui.js";
import {api} from "../lib/api.js";
import {failed} from "../lib/store.js";
import {fmtSize} from "../lib/format.js";
import {t} from "../lib/i18n.js";
import {previewFile} from "../lib/file-preview.js";

const enc = encodeURIComponent;
export const fileUrl = (conv, path) => `/amb/api/conversations/${enc(conv)}/file?path=${enc(path)}`;

function FileThumbnail({name, url, onLoad}) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return html`<div class="msg-img file-card-media"><img src=${url} alt=${name}
    loading="lazy" onLoad=${onLoad} onError=${() => setBroken(true)} /></div>`;
}

export function FileCard({file, conv, canOpen, onLoad}) {
  const available = !!conv && !file.gone;
  const url = available ? fileUrl(conv, file.path) : "";
  const sub = file.gone ? t("chat.file.gone") : file.size != null ? fmtSize(file.size) : "";
  const preview = t("custom.filePreview.preview"), download = t("custom.filePreview.download");
  return html`<div class=${`file-card file-previewable${available ? "" : " off"}`}>
    ${file.image && available && html`<${FileThumbnail} key=${url} name=${file.name} url=${url} onLoad=${onLoad} />`}
    <div class="file-card-info">
      <${Icon} name="file" size="md" class="fic" />
      <span class="grow"><span class="fname" title=${file.name}>${file.name}</span>
        ${sub && html`<span class="fsub num">${sub}</span>`}</span>
    </div>
    <div class="file-card-actions">
      <button type="button" class="file-action" aria-label=${preview} disabled=${!available} onClick=${e => previewFile(file, conv, e.currentTarget)}>
        <${Icon} name="eye" size="sm"/><span>${preview}</span>
      </button>
      ${available ? html`<a class="file-action" href=${url} download=${file.name}>
        <${Icon} name="download" size="sm"/><span>${download}</span></a>`
        : html`<button type="button" class="file-action" disabled><${Icon} name="download" size="sm"/><span>${download}</span></button>`}
      ${available && canOpen && html`<${IconButton} icon="folder" label=${t("chat.file.reveal")}
        onClick=${() => api(`/conversations/${enc(conv)}/file/reveal`, {method: "POST", body: {path: file.path}}).catch(failed)} />`}
    </div>
  </div>`;
}

export function DeliveredFiles({files, conv, canOpen, onLoad}) {
  if (!files?.length) return null;
  return html`<div class="msg-files">
    ${files.map(file => html`<${FileCard} key=${file.path} file=${file} conv=${conv} canOpen=${canOpen} onLoad=${onLoad} />`)}
  </div>`;
}
