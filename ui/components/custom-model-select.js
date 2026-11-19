// Complete, searchable custom-service inventory. Checking one or several models uses the same control.
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { html, Icon, Popover } from "./ui.js";
import { t } from "../lib/i18n.js";

export function CustomModelSelect({ label, options, value, onChange, disabled, emptyLabel, imageHints = [] }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const anchor = useRef(null);
  const list = useRef(null);
  const id = useId();
  const selected = new Set(value);
  const images = new Set(imageHints);
  const filtered = options.filter((model) => model.toLowerCase().includes(query.trim().toLowerCase()));
  const cursor = Math.min(active, Math.max(0, filtered.length - 1));
  const toggle = (model) => onChange(selected.has(model) ? value.filter((item) => item !== model) : [...value, model]);
  const close = () => setOpen(false);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => { list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" }); }, [cursor, query]);
  const keydown = (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive(filtered.length ? (cursor + (event.key === "ArrowDown" ? 1 : -1) + filtered.length) % filtered.length : 0);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (filtered[cursor]) toggle(filtered[cursor]);
    }
  };
  const summary = value.length === 1 ? value[0] : value.length ? t("custom.selectedCount", { count: value.length }) : emptyLabel || t("custom.chooseModels");
  return html`<div class="custom-model-select">
    <span class="hint" id=${id + "-label"}>${label}</span>
    <button type="button" class="pick custom-model-trigger" ref=${anchor} disabled=${disabled || !options.length}
      aria-label=${label} aria-haspopup="listbox" aria-expanded=${open} title=${summary}
      onClick=${() => { setOpen(!open); setQuery(""); setActive(0); }}>
      <span class="v">${summary}</span><span class="custom-model-count">${value.length}/${options.length}</span><${Icon} name="chevDown" />
    </button>
    ${open && html`<${Popover} anchor=${anchor.current} onClose=${close} label=${label} class="custom-model-pop"
      width=${Math.min(440, Math.max(280, anchor.current?.getBoundingClientRect().width || 360), window.innerWidth - 32)} maxHeight=${360} align="left">
      <div class="search"><${Icon} name="search" size="sm" /><input data-autofocus type="search" role="combobox"
        aria-label=${t("custom.searchModels")} placeholder=${t("custom.searchModels")} autocomplete="off" spellcheck="false"
        aria-controls=${id + "-list"} aria-expanded="true" aria-autocomplete="list"
        aria-activedescendant=${filtered.length ? id + "-option-" + cursor : undefined}
        value=${query} onInput=${(e) => { setQuery(e.target.value); setActive(0); }} onKeyDown=${keydown} /></div>
      <div class="custom-model-tools"><span role="status">${t("custom.selectedOf", { selected: value.length, total: options.length })}</span>
        <button type="button" class="text" disabled=${!filtered.length || filtered.every((model) => selected.has(model))}
          onClick=${() => onChange([...new Set([...value, ...filtered])])}>${query.trim() ? t("custom.selectMatches") : t("custom.selectAll")}</button>
        <button type="button" class="text" disabled=${!value.length} onClick=${() => onChange([])}>${t("custom.clearSelection")}</button></div>
      <ul role="listbox" id=${id + "-list"} aria-labelledby=${id + "-label"} aria-multiselectable="true" ref=${list}>
        ${filtered.map((model, index) => html`<li key=${model} id=${id + "-option-" + index} role="option" aria-label=${model}
          aria-selected=${selected.has(model)} data-active=${index === cursor} class=${`${index === cursor ? "sel" : ""} ${selected.has(model) ? "cur" : ""}`}
          onPointerMove=${() => setActive(index)} onMouseDown=${(e) => e.preventDefault()} onClick=${() => toggle(model)}>
          <span class="custom-model-check" aria-hidden="true">${selected.has(model) && html`<${Icon} name="check" size="sm" />`}</span>
          <span class="v" title=${model}>${model}</span>${images.has(model) && html`<span class="n">${t("custom.imageBadge")}</span>`}
        </li>`)}
      </ul>
      ${!filtered.length && html`<p class="empty">${t("custom.noModelsMatch")}</p>`}
      <div class="foot"><button type="button" onClick=${close}>${t("custom.selectionDone")}</button></div>
    <//>`}
  </div>`;
}
