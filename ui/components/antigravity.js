import { useEffect, useState } from "preact/hooks";
import { html, Spinner } from "./ui.js";
import { api } from "../lib/api.js";
import { confirmSheet, saved } from "../lib/store.js";
import { t } from "../lib/i18n.js";

function statusLabel(status) {
  if (!status?.available) return t("settings.antigravity.unavailable");
  return status.signedIn ? t("settings.antigravity.signedIn") : t("settings.antigravity.signedOut");
}

export function AntigravityPane({ onChanged }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [testResult, setTestResult] = useState("");

  const load = async () => {
    try {
      setError("");
      setData(await api("/antigravity"));
    } catch (e) {
      setError(e.message);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const changed = async (next) => {
    setData(next);
    setTestResult("");
    await onChanged?.();
    saved();
  };

  const refresh = async () => {
    if (busy) return;
    setBusy("refresh");
    setError("");
    try {
      await changed(await api("/antigravity/refresh", { method: "POST", body: {} }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };

  const login = async () => {
    if (busy) return;
    setBusy("login");
    setError("");
    try {
      const next = await api("/antigravity/login", { method: "POST", body: {} });
      setData({ status: next, models: data?.models || [] });
      if (next.loginUrl) window.open(next.loginUrl, "_blank", "noopener,noreferrer");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };

  const completeLogin = async (event) => {
    event.preventDefault();
    if (busy || !code.trim()) return;
    setBusy("complete");
    setError("");
    try {
      const status = await api("/antigravity/login/complete", {
        method: "POST",
        body: { code: code.trim() },
        timeoutMs: 6 * 60 * 1000,
      });
      setCode("");
      await changed({ status, models: [] });
      setBusy("");
      await refresh();
    } catch (e) {
      setError(e.message);
      setBusy("");
    }
  };

  const test = async () => {
    if (busy) return;
    setBusy("test");
    setError("");
    setTestResult("");
    try {
      const result = await api("/antigravity/test", { method: "POST", body: {} });
      setData({ status: result.status, models: data?.models || [] });
      setTestResult(result.text || "AGY_OK");
      saved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };

  const logout = async () => {
    if (busy || !(await confirmSheet({
      title: t("settings.antigravity.logoutTitle"),
      body: t("settings.antigravity.logoutBody"),
      confirmLabel: t("settings.antigravity.logout"),
      danger: true,
    }))) return;
    setBusy("logout");
    setError("");
    try {
      await changed({ status: await api("/antigravity/logout", { method: "POST", body: {} }), models: [] });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };

  const status = data?.status;
  const models = data?.models || [];
  return html`<section class="antigravity-pane" aria-labelledby="antigravity-title">
    <div class="set-part" id="antigravity-title">${t("settings.antigravity.title")}</div>
    <p class="set-note">${t("settings.antigravity.intro")}</p>
    ${error && html`<p class="err-text" role="alert">${error}</p>`}
    <div class="antigravity-card">
      <div class="antigravity-card-head">
        <div>
          <div class="name">${t("settings.antigravity.provider")}</div>
          <div class="sub">${statusLabel(status)}${status?.account ? ` · ${status.account}` : ""}</div>
        </div>
        <span class=${`badge ${status?.signedIn ? "ok" : status?.available ? "off" : "err"}`}>${statusLabel(status)}</span>
      </div>
      ${status?.version && html`<div class="antigravity-meta">${t("settings.antigravity.version", { version: status.version })}${status.executable ? ` · ${status.executable}` : ""}</div>`}
      <div class="antigravity-actions">
        ${status?.signedIn && html`<button type="button" class="btn" disabled=${!!busy} onClick=${test}>${busy === "test" ? html`<${Spinner} />` : ""}${t("settings.antigravity.test")}</button>`}
        <button type="button" class="btn" disabled=${!!busy || !status?.available} onClick=${refresh}>${busy === "refresh" ? html`<${Spinner} />` : ""}${t("settings.antigravity.refresh")}</button>
        ${status?.signedIn
          ? html`<button type="button" class="text danger" disabled=${!!busy} onClick=${logout}>${t("settings.antigravity.logout")}</button>`
          : html`<button type="button" class="btn primary" disabled=${!!busy || !status?.available} onClick=${login}>${busy === "login" ? html`<${Spinner} />` : ""}${t("settings.antigravity.login")}</button>`}
      </div>
      ${testResult && html`<div class="antigravity-test" role="status"><span class="dot ok"></span>${t("settings.antigravity.testPassed")}<code>${testResult}</code></div>`}
    </div>
    ${status?.loginPending && html`<form class="antigravity-login" onSubmit=${completeLogin}>
      <div class="name">${t("settings.antigravity.completeTitle")}</div>
      <p class="hint">${t("settings.antigravity.completeHint")}</p>
      ${status.loginUrl && html`<a class="text" href=${status.loginUrl} target="_blank" rel="noopener noreferrer">${t("settings.antigravity.openLogin")}</a>`}
      <input class="field mono" autocomplete="off" spellcheck="false" placeholder=${t("settings.antigravity.codePlaceholder")} value=${code} onInput=${(event) => setCode(event.target.value)} disabled=${!!busy} />
      <button type="submit" class="btn primary" disabled=${!!busy || !code.trim()}>${busy === "complete" ? html`<${Spinner} />` : ""}${t("settings.antigravity.complete")}</button>
    </form>`}
    ${status?.available && html`<div class="antigravity-models">
      <div class="antigravity-models-head"><span class="name">${t("settings.antigravity.models")}</span><span class="sub">${t("settings.antigravity.modelCount", { count: models.length })}</span></div>
      ${models.length ? html`<div class="antigravity-model-list">${models.map((model) => html`<code key=${model}>${model}</code>`)}</div>` : html`<p class="hint">${t("settings.antigravity.noModels")}</p>`}
    </div>`}
  </section>`;
}
