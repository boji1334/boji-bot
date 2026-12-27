import { t } from "../lib/i18n.js";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { api } from "../lib/api.js";
import { html } from "./ui.js";
import { Markdown } from "./markdown.js";
import { DeliveredFiles } from "./files.js";

/** Opening a receipt never changes or replays the conversation. */
export function useCompletionResult({ messageId, kind, routeId, rows, loaded, scroller, stick, canOpen }) {
  const [detail, setDetail] = useState(null);
  const jumped = useRef(0);
  const inTimeline = useRef(0);
  const [visible, setVisible] = useState(0);
  useLayoutEffect(() => {
    if (!messageId) { jumped.current = 0; inTimeline.current = 0; setVisible(0); return; }
    const container = scroller.current;
    const message = container?.querySelector(`[data-completion-message="${messageId}"]`);
    inTimeline.current = message ? messageId : 0;
    setVisible(inTimeline.current);
    if (jumped.current === messageId) return;
    const target = message || container?.querySelector(`[data-completion-detail="${messageId}"]`);
    if (!target) return;
    stick.current = false;
    target.scrollIntoView({ block: "center", behavior: "instant" });
    jumped.current = messageId;
  }, [messageId, rows, detail]);
  useEffect(() => {
    if (!messageId || !loaded || inTimeline.current === messageId) return;
    const abort = new AbortController();
    const query = new URLSearchParams({ kind, routeId, messageId });
    api(`/mobile/completion/result?${query}`, { signal: abort.signal })
      .then(value => { if (!abort.signal.aborted) setDetail({ messageId, value }); })
      .catch(() => { if (!abort.signal.aborted) setDetail({ messageId, value: null }); });
    return () => abort.abort();
  }, [messageId, kind, routeId, loaded]);
  if (!messageId || detail?.messageId !== messageId || visible === messageId) return null;
  const m = detail.value;
  return html`<aside class="msg-row assistant" data-completion-detail=${messageId}>
    <div class="msg-author">${t("chat.resultTitle")}</div>
    ${m ? html`<div class="msg"><${Markdown} text=${m.content} /></div>
      <${DeliveredFiles} files=${m.files} conv=${m.conversationId} canOpen=${canOpen} />`
      : html`<div class="muted">${t("chat.resultMissing")}</div>`}
  </aside>`;
}
