import {observeTransfer, transferProgress} from "../lib/attachment-transfers.js";
import {useLayoutEffect, useRef, useEffect, useState} from "preact/hooks";
import {html} from "./ui.js";
import {fmtDur} from "../lib/format.js";
import {t} from "../lib/i18n.js";
import {connectionRetryDelays} from "../lib/json-request.js";

// Unmount removes the observer only. Switching back reconnects to the same transfer.
export function useTransferProgress(key, onBackgroundSettlement) {
  const [value, setValue] = useState(() => transferProgress(key));
  const settled = useRef(onBackgroundSettlement);
  settled.current = onBackgroundSettlement;
  useLayoutEffect(() => {
    const off = observeTransfer(key, (progress, refresh) => {
      setValue(progress);
      if (refresh) settled.current?.();
    });
    setValue(transferProgress(key));
    return off;
  }, [key]);
  return value;
}

export function UploadProgress({upload}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  const {size, loaded = 0, startedAt, lastProgressAt, confirming, retrying} = upload;
  const percent = confirming ? 100 : size ? Math.min(99, Math.floor(loaded / size * 100)) : 0;
  const elapsed = lastProgressAt - startedAt;
  const stalled = now - lastProgressAt > 30_000;
  const label = t(upload.total > 1 ? "chat.attachments.uploadBatch" : "chat.attachments.uploading", upload);
  const detail = retrying ? t("chat.attachments.uploadRetrying", {count: `${retrying}/${connectionRetryDelays.length}`})
    : confirming ? t("chat.attachments.uploadConfirming")
    : stalled ? t("chat.attachments.uploadStalled")
    : loaded > 0 && elapsed >= 1000 ? t("chat.attachments.uploadEta", {time: fmtDur((size - loaded) / loaded * elapsed)}) : "";
  return html`<div class="composer-upload">
    <div class="composer-upload-label">
      <span title=${label}>${label}</span>
      <span class="num">${retrying ? "" : `${percent}%`}</span>
      ${detail && html`<span>${detail}</span>`}
    </div>
    <progress aria-label=${label} max="100" value=${percent} />
  </div>`;
}
