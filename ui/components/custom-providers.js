// Saved services. Keys stay in the host and never enter browser storage or model IDs.
import { useEffect, useState } from "preact/hooks";
import { html, Sheet, Spinner, MenuButton } from "./ui.js";
import { CustomModelSelect } from "./custom-model-select.js";
import { confirmSheet } from "../lib/store.js";
import { api } from "../lib/api.js";
import { t } from "../lib/i18n.js";
import { setCustomSources } from "../lib/models.js";
const splitIds = (value) => [...new Set(value.split(/[\n,\uFF0C]/).map((v) => v.trim()).filter(Boolean))];
const modelIds = (...lists) => [...new Set(lists.flat())];
// Match the host's common image-name hints without removing any catalog entries.
const imageIds = (models) => models.filter((id) => /(?:^|\/)(?:gpt-image(?:[-.]|$)|dall-e(?:[-.]|$))/i.test(id));

export function CustomProviderForm({ provider, onSaved }) {
  const [name, setName] = useState(provider?.name || "");
  const [url, setUrl] = useState(provider?.baseUrl || "");
  const [key, setKey] = useState("");
  const [protocol, setProtocol] = useState(provider?.api || "openai");
  const [manual, setManual] = useState((provider?.manualModels || []).join("\n"));
  const [catalog, setCatalog] = useState(() => modelIds(provider?.catalogModels || [], provider?.models || [], provider?.imageModels || []));
  const [selected, setSelected] = useState(() => modelIds(provider?.models || [], provider?.imageModels || []));
  const [imageHints, setImageHints] = useState(() => modelIds(provider?.catalogImageModels || [], provider?.imageModels || [], imageIds(provider?.catalogModels || [])));
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const allModels = modelIds(catalog, splitIds(manual));
  const images = new Set(modelIds(imageHints, imageIds(allModels)));
  const input = () => ({ ...(provider ? { id: provider.id } : {}), name, baseUrl: url, ...(key.trim() ? { apiKey: key.trim() } : {}), api: protocol, manualModels: splitIds(manual) });
  const resetCatalog = () => { setCatalog([]); setSelected([]); setImageHints([]); setError(""); };
  const discover = async () => {
    if (busy) return;
    setBusy("discover"); setError("");
    try {
      const data = await api("/custom-providers/discover", { method: "POST", body: input() });
      setCatalog(data.models);
      setImageHints(data.imageModels || []);
      setSelected((current) => current.filter((model) => data.models.includes(model)));
      if (data.baseUrl) setUrl(data.baseUrl);
    } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };
  const save = async (event) => {
    event.preventDefault(); if (busy || !selected.length) return;
    setBusy("save"); setError("");
    try {
      const body = { ...input(), selectedModels: selected, imageModels: selected.filter((model) => images.has(model)) };
      const data = await api(provider ? "/custom-providers/" + provider.id : "/custom-providers", { method: provider ? "PUT" : "POST", body });
      setKey(""); setCustomSources(data.providers); await onSaved(data);
    } catch (e) { setError(e.message); }
    finally { setBusy(""); }
  };
  return html`<form class="login-manual official-form custom-provider-form" onSubmit=${save}>
    <label class="hint">${t("custom.name")}<input class="field" required maxlength="80" value=${name} onInput=${(e) => setName(e.target.value)} disabled=${!!busy} /></label>
    <label class="hint">${t("custom.url")}<input class="field mono" type="url" required placeholder="https://api.example.com/v1" value=${url} onInput=${(e) => { setUrl(e.target.value); resetCatalog(); }} disabled=${!!busy} /></label>
    <p class="hint">${t("custom.urlHint")}</p>
    <label class="hint">API Key<input class="field mono" type="password" autocomplete="off" spellcheck="false" required=${!provider} placeholder=${provider ? t("custom.keepKey", { tail: provider.keyTail }) : "sk-…"} value=${key} onInput=${(e) => { setKey(e.target.value); resetCatalog(); }} disabled=${!!busy} /></label>
    <${MenuButton} label=${t("custom.protocol")} value=${protocol} options=${[["openai", "Chat Completions"], ["openai-response", "Responses"]]} onChange=${setProtocol} />
    <button type="button" class="btn" disabled=${!!busy || !url.trim() || (!key.trim() && !provider)} onClick=${discover}>${busy === "discover" ? html`<${Spinner} />` : ""}${t("custom.discover")}</button>
    ${allModels.length ? html`
      <p class="hint" role="status">${t("custom.found", { count: allModels.length })}</p>
      <${CustomModelSelect} label=${t("custom.enabledModels")} options=${allModels} value=${selected} onChange=${setSelected} disabled=${!!busy} imageHints=${[...images]} />
      <p class="hint">${t("custom.modelsHint")}</p>
    ` : html`<p class="hint">${t("custom.readFirst")}</p>`}
    <details class="custom-provider-manual"><summary>${t("custom.manualEntry")}</summary>
      <label class="hint">${t("custom.manual")}<textarea class="field mono" rows="2" value=${manual} onInput=${(e) => setManual(e.target.value)} disabled=${!!busy}></textarea></label>
    </details>
    ${error && html`<div class="err-text" role="alert">${error}</div>`}
    <button type="submit" class="btn primary lg block" disabled=${!!busy || !selected.length}>${busy === "save" ? html`<${Spinner} />` : ""}${t("custom.save")}</button>
    <p class="hint">${t("custom.keyHint")}</p>
  </form>`;
}

export function CustomProvidersPane({ onChanged, models, managed = true }) {
  const [providers, setProviders] = useState(null);
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const changed = async (data) => { setProviders(data.providers); setCustomSources(data.providers); setEditing(null); setError(""); await onChanged?.(); };
  useEffect(() => { let active = true; api("/custom-providers").then((d) => { if (active) { setProviders(d.providers); setCustomSources(d.providers); } }).catch((e) => { if (active) setError(e.message); }); return () => { active = false; }; }, [models]);
  const remove = async (provider) => {
    if (busy || !(await confirmSheet({ title: t("custom.remove"), body: t("custom.removeHint", { name: provider.name }), confirmLabel: t("custom.remove"), danger: true }))) return;
    setBusy(true);
    try { await changed(await api("/custom-providers/" + provider.id, { method: "DELETE" })); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  return html`<div class="set-part">${t("custom.title")}</div><p class="set-note">${t("custom.intro")}</p>
    ${!managed && html`<p class="err-text">${t("custom.managed")}</p>`}
    ${error && html`<p class="err-text" role="alert">${error}</p>`}
    <div class="list">
      ${(providers || []).map((p) => html`<div class="row" key=${p.id}>
        <div class="who"><div class="name">${p.name}</div><div class="sub">${p.baseUrl}<br />${t("custom.summary", { count: p.models.length + p.imageModels.length, images: p.imageModels.length, tail: p.keyTail })}</div></div>
        <div class="ctl"><button type="button" class="text" disabled=${busy} onClick=${() => setEditing(p)}>${t("custom.edit")}</button><button type="button" class="text danger" disabled=${busy} onClick=${() => remove(p)}>${t("custom.remove")}</button></div>
      </div>`)}
      <div class="row"><div class="who"><div class="name">${t("custom.add")}</div><div class="sub">${t("custom.emptyHint")}</div></div><div class="ctl"><button type="button" class="btn" disabled=${!managed || busy} onClick=${() => setEditing({})}>${t("custom.add")}</button></div></div>
    </div>
    ${editing && html`<${Sheet} title=${editing.id ? t("custom.edit") : t("custom.add")} onClose=${() => setEditing(null)}><${CustomProviderForm} key=${editing.id || "new"} provider=${editing.id ? editing : undefined} onSaved=${changed} /><//>`}
  `;
}
