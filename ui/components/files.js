import {useState} from "preact/hooks";
import {html, Icon, IconButton} from "./ui.js";
import {api} from "../lib/api.js";
import {failed} from "../lib/store.js";
import {fmtSize} from "../lib/format.js";
import {t} from "../lib/i18n.js";
import {canPreviewDraft, previewDraftAttachment, previewFile} from "../lib/file-preview.js";

const enc = encodeURIComponent;
export const fileUrl = (conv, path) => `/amb/api/conversations/${enc(conv)}/file?path=${enc(path)}`;

// Two sibling buttons: removing a draft file must never open it or submit the composer.
export function DraftAttachmentCard({item, onRemove, removeDisabled = false}) {
  const {file} = item;
  const preview = `${t("custom.filePreview.preview")} · ${file.name}`;
  return html`<div class="composer-attachment">
    <button type="button" class="attachment-open" disabled=${!canPreviewDraft(item)}
      aria-label=${preview} title=${item.missing ? t("custom.drafts.filesMissing") : item.pending ? t("custom.drafts.restoring") : preview}
      onClick=${e => previewDraftAttachment(item, e.currentTarget)}>
      ${item.url ? html`<img src=${item.url} alt="" />` : html`<${Icon} name="file" size="md" />`}
      <span class="attachment-caption"><span>${file.name}</span><small>${fmtSize(file.size)}</small></span>
      <${Icon} name="eye" size="xs" class="attachment-eye" />
    </button>
    <button type="button" class="attachment-remove" disabled=${removeDisabled} aria-label=${t("chat.attachments.remove", {name:file.name})}
      onClick=${() => { onRemove(item.id); window.dispatchEvent(new CustomEvent("amb-draft-removed", {detail: item.id})); }}>×</button>
  </div>`;
}

function FileThumbnail({name, url, onLoad, onOpen}) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return html`<button type="button" class="msg-img file-card-media" aria-label=${t("custom.filePreview.preview") + " · " + name} onClick=${onOpen}><img src=${url} alt=${name}
    loading="lazy" decoding="async" onLoad=${onLoad} onError=${() => setBroken(true)} /></button>`;
}

export function FileCard({file, conv, canOpen, onLoad, onRemove, removeDisabled}) {
  const available = !!conv && !file.gone;
  const url = available ? fileUrl(conv, file.path) : "";
  const sub = file.gone ? t("chat.file.gone") : file.size != null ? fmtSize(file.size) : "";
  const preview = t("custom.filePreview.preview"), download = t("custom.filePreview.download");
  return html`<div class=${`file-card file-previewable${available ? "" : " off"}`}>
    ${file.image && available && html`<${FileThumbnail} key=${url} name=${file.name} url=${url} onLoad=${onLoad} onOpen=${e => previewFile(file, conv, e.currentTarget)} />`}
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
      ${onRemove && html`<button type="button" class="attachment-remove" disabled=${removeDisabled}
        title=${t("chat.attachments.remove", {name:file.name})} aria-label=${t("chat.attachments.remove", {name:file.name})}
        onClick=${() => onRemove(file.path)}>×</button>`}
    </div>
  </div>`;
}

export function DeliveredFiles({files, conv, canOpen, onLoad, onRemove, removeDisabled}) {
  if (!files?.length) return null;
  return html`<div class="msg-files">
    ${files.map(file => html`<${FileCard} key=${file.path} file=${file} conv=${conv} canOpen=${canOpen} onLoad=${onLoad} onRemove=${onRemove} removeDisabled=${removeDisabled} />`)}
  </div>`;
}

export function EditMessageFiles({files, conv, edit, setEdit, disabled}) {
  return html`<${DeliveredFiles} conv=${conv} files=${files?.filter(file => !edit.removedFiles.includes(file.path))}
    removeDisabled=${disabled} onRemove=${path => setEdit(current => ({...current, removedFiles:[...current.removedFiles, path]}))} />`;
}
