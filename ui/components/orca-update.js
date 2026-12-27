import { useEffect, useState } from "preact/hooks";
import { html } from "./ui.js";
import { api } from "../lib/api.js";
import { t } from "../lib/i18n.js";

export function OrcaUpdate() {
  const [release, setRelease] = useState(null);
  useEffect(() => {
    let alive = true, next = 0;
    const read = async () => {
      if (document.hidden || Date.now() < next) return;
      next = Date.now() + 300000;
      try {
        const state = await api("/orca-release", {retryDelays: [], timeoutMs: 8000});
        if (alive && state) setRelease(state);
      } catch { /* Keep a previously confirmed notification. */ }
    };
    void read();
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => { alive = false; window.removeEventListener("focus", read); document.removeEventListener("visibilitychange", read); };
  }, []);
  if (!release?.available || !/^v\d+\.\d+\.\d+$/.test(release.latest)) return null;
  const label = "Orca " + release.latest + " · " + t("group.collaboration.newRelease");
  return html`<a class="orca-update-dot" aria-label=${label} title=${label} target="_blank" rel="noopener noreferrer"
    href=${"https://github.com/stablyai/orca/releases/tag/" + release.latest}><i aria-hidden="true"></i></a>`;
}
