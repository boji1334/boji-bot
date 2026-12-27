import { useEffect, useState } from "preact/hooks";
import { api } from "../lib/api.js";
import { t } from "../lib/i18n.js";
import { confirmSheet } from "../lib/store.js";
import { html, Spinner } from "./ui.js";

const label = (key) => t(`settings.grokBuild.${key}`);
const endpoint = "/grok-build";

export function GrokBuildPane({ onChanged }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [testResult, setTestResult] = useState("");
  const pending = !!status?.loginPending;

  useEffect(() => {
    if (status && !pending) return;
    let mounted = true;
    let timer;
    const check = async () => {
      try {
        const next = await api(endpoint);
        if (!mounted) return;
        setError("");
        setStatus(next);
        if (next.loginPending) timer = setTimeout(check, 1500);
        else if (pending && next.signedIn) void onChanged?.();
      } catch (e) {
        if (!mounted) return;
        setError(e.message);
        if (pending && Date.now() < status.loginExpiresAt + 5000) timer = setTimeout(check, 3000);
      }
    };
    void check();
    return () => { mounted = false; clearTimeout(timer); };
  }, [status === null, pending]);

  const action = async (name) => {
    if (busy) return;
    setError("");
    setBusy(name);
    setTestResult("");
    try {
      const reply = await api(endpoint + "/" + name, {
        method: "POST", body: {}, timeoutMs: name === "test" ? 95_000 : 30_000,
      });
      if (name === "test") setTestResult(reply.text);
      else setStatus(reply);
      if (name === "logout" || name === "refresh") void onChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };
  const logout = async () => {
    if (await confirmSheet({ title: label("logoutTitle"), body: label("logoutBody"), confirmLabel: t("settings.antigravity.logout") })) {
      await action("logout");
    }
  };
  const state = pending ? label("pending")
    : status?.signedIn ? t("settings.antigravity.signedIn")
    : status?.available ? t("settings.antigravity.signedOut")
    : status ? label("unavailable") : t("common.loading");
  const models = status?.models || [];
  const notice = error || (status?.error && label(status.error));

  return html`<section class="antigravity-pane" aria-labelledby="grok-build-title">
    <div class="set-part" id="grok-build-title">${label("title")}</div>
    <p class="set-note">${label("intro")}</p>
    ${notice && html`<p class="err-text" role="alert">${notice}</p>`}
    <div class="antigravity-card">
      <div class="antigravity-card-head">
        <div class="name">Grok Build</div>
        <span role="status" class=${"badge " + (status?.signedIn ? "ok" : status?.available ? "off" : "err")}>${state}</span>
      </div>
      ${status?.version && html`<div class="antigravity-meta">${t("settings.antigravity.version", { version: status.version })}</div>`}
      <div class="antigravity-actions">
        ${status?.signedIn ? html`
          <button type="button" class="btn" disabled=${!!busy || !models.length} onClick=${() => action("test")}>${busy === "test" && html`<${Spinner} />`}${t("settings.antigravity.test")}</button>
          <button type="button" class="btn" disabled=${!!busy} onClick=${() => action("refresh")}>${busy === "refresh" && html`<${Spinner} />`}${t("settings.antigravity.refresh")}</button>
          <a class="text" href="https://grok.com/dashboard/usage" target="_blank" rel="noopener noreferrer">${label("usage")}</a>
          <button type="button" class="text danger" disabled=${!!busy} onClick=${logout}>${t("settings.antigravity.logout")}</button>
        ` : !pending && html`
          <button type="button" class="btn primary" disabled=${!!busy || !status?.available} onClick=${() => action("login")}>${busy === "login" && html`<${Spinner} />`}${label("login")}</button>
          ${!status?.available && notice && html`<button type="button" class="btn" disabled=${!!busy} onClick=${() => action("refresh")}>${t("common.refresh")}</button>`}
        `}
      </div>
      ${testResult && html`<div class="antigravity-test" role="status"><span class="dot ok"></span>${t("settings.antigravity.testPassed")}<code>${testResult}</code></div>`}
    </div>
    ${pending && html`<div class="antigravity-login" aria-live="polite">
      <p class="hint">${label(status.loginUrl ? "authorizeHint" : "preparing")}</p>
      ${status.loginUrl && html`<a class="btn primary" href=${status.loginUrl} target="_blank" rel="noopener noreferrer">${label("authorize")}</a>`}
      <button type="button" class="btn" disabled=${!!busy} onClick=${() => action("cancel-login")}>${t("common.cancel")}</button>
    </div>`}
    ${models.length > 0 && html`<div class="antigravity-models">
      <div class="antigravity-models-head"><span class="name">${t("settings.antigravity.models")}</span><span class="sub">${t("settings.antigravity.modelCount", { count: models.length })}</span></div>
      <div class="antigravity-model-list">${models.map((id) => html`<code key=${id}>${id.slice("grok-build/".length)}</code>`)}</div>
    </div>`}
  </section>`;
}
