import {useEffect, useState} from "preact/hooks";
import {html} from "./ui.js";
import {getLang, t} from "../lib/i18n.js";

const HALF_DAY = 12 * 60 * 60_000;
const RETRY_DELAY = 5 * 60_000;
const GIB = 1024 ** 3;
const GB = 1000 ** 3;

function validUsage(usage) {
  return usage && Number.isSafeInteger(usage.totalBytes) && usage.totalBytes > 0
    && Number.isSafeInteger(usage.usedBytes) && usage.usedBytes >= 0 && usage.usedBytes <= usage.totalBytes;
}

export function useHostMemory(enabled) {
  const [sample, setSample] = useState(null);
  useEffect(() => {
    if (!enabled) return;
    const lifecycle = new AbortController();
    let timer;
    let hasSample = false;
    async function refresh() {
      let delay = HALF_DAY;
      try {
        const response = await fetch("/amb/static/host-memory.json", {
          cache: "no-store", signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(5000)]),
        });
        if (!response.ok) throw new Error("Host usage snapshot unavailable");
        const data = await response.json();
        if (!validUsage(data) || ![data.sampledAt, data.nextSampleAt].every(Number.isSafeInteger)
          || data.sampledAt <= 0 || data.nextSampleAt <= data.sampledAt) throw new Error("Invalid host usage snapshot");
        if (lifecycle.signal.aborted) return;
        const stale = Date.now() >= data.nextSampleAt;
        // Older collectors only provide RAM. A missing or invalid disk value must not hide it.
        setSample({...data, disk: validUsage(data.disk) ? data.disk : null, stale});
        hasSample = true;
        delay = stale ? RETRY_DELAY : Math.min(HALF_DAY, data.nextSampleAt - Date.now() + 5000);
      } catch {
        if (lifecycle.signal.aborted) return;
        if (hasSample) {
          delay = RETRY_DELAY;
          setSample(previous => previous && Date.now() >= previous.nextSampleAt ? {...previous, stale: true} : previous);
        }
      }
      timer = setTimeout(refresh, delay);
    }
    void refresh();
    return () => { lifecycle.abort(); clearTimeout(timer); };
  }, [enabled]);
  return enabled ? sample : null;
}

function HostUsageMeter({resource, usage, unitBytes, label, formatter, updated, stale}) {
  const amount = `${formatter.format(usage.usedBytes / unitBytes)} / ${formatter.format(usage.totalBytes / unitBytes)} GB`;
  const percent = Math.round(100 * usage.usedBytes / usage.totalBytes);
  return html`<div class="host-meter" data-resource=${resource} role="meter" aria-label=${label} aria-valuemin="0" aria-valuemax="100"
    aria-valuenow=${percent} aria-valuetext=${`${amount} · ${percent}% · ${updated}`} title=${`${label} · ${amount} · ${percent}% · ${updated}`}
    data-stale=${stale ? "true" : undefined}>
    <span class="host-meter-label">${label}</span>
    <span class="host-meter-usage">${amount}</span>
    <span class="host-meter-track"><span style=${{width: `${percent}%`}}></span></span>
  </div>`;
}

export function HostMemory({sample}) {
  if (!sample) return null;
  const lang = getLang();
  const formatter = new Intl.NumberFormat(lang, {maximumFractionDigits: 1});
  const when = new Date(sample.sampledAt).toLocaleString(lang, {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  const updated = t(sample.stale ? "custom.hostMemory.stale" : "custom.hostMemory.sampled", {when});
  return html`<div class="host-resources">
    <${HostUsageMeter} resource="ram" usage=${sample} unitBytes=${GIB} label=${t("custom.hostMemory.label")}
      formatter=${formatter} updated=${updated} stale=${sample.stale} />
    ${sample.disk && html`<${HostUsageMeter} resource="disk" usage=${sample.disk} unitBytes=${GB} label=${t("custom.hostMemory.disk")}
      formatter=${formatter} updated=${updated} stale=${sample.stale} />`}
  </div>`;
}
