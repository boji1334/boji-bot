import {html} from "./ui.js";
import {t} from "../lib/i18n.js";
export function NeedsRow({ count, on, onClick }) {
  if (!count) return null;
  return html`<button type="button" class=${`needs-row${on ? " sel" : ""}`} aria-current=${on ? "page" : undefined} onClick=${onClick}>
    <span class="mark" aria-hidden="true"><span class="dot warn"></span></span><span class="label">${t("needs.title")}</span><span class="badge count warn">${count}</span>
  </button>`;
}

