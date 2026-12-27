import { useEffect, useRef, useState } from 'preact/hooks';
import { html, Icon } from './ui.js';
import { t } from '../lib/i18n.js';
import { failed } from '../lib/store.js';
import { requestJson } from '../lib/json-request.js';

const endpoint = '/amb/api/web-push/delivery';

export function PushSwitch() {
  const [enabled, setEnabled] = useState(null);
  const [saving, setSaving] = useState(false);
  const revision = useRef(0);
  const writing = useRef(false);
  async function read() {
    if (writing.current || document.hidden) return;
    const current = ++revision.current;
    try {
      const { response, data } = await requestJson(endpoint, {cache: 'no-store'}, {timeoutMs: 6000, retryDelays: []});
      if (current === revision.current) setEnabled(response.ok && typeof data.enabled === 'boolean' ? data.enabled : null);
    } catch {
      if (current === revision.current) setEnabled(null);
    }
  }
  useEffect(() => {
    void read();
    window.addEventListener('focus', read);
    document.addEventListener('visibilitychange', read);
    const timer = setInterval(read, 30000);
    return () => {
      revision.current++;
      clearInterval(timer);
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, []);
  async function toggle() {
    if (writing.current || enabled === null) return;
    const current = ++revision.current;
    writing.current = true;
    setSaving(true);
    try {
      const { response, data } = await requestJson(endpoint, {
        method: 'POST', headers: {'content-type': 'application/json', 'x-boji-web-push': '1'},
        body: JSON.stringify({enabled: !enabled}),
      }, {timeoutMs: 10000});
      if (!response.ok || data.enabled !== !enabled) throw new Error(data.error || t('common.error'));
      if (current === revision.current) setEnabled(data.enabled);
    } catch (error) {
      if (current === revision.current) {
        failed(error);
        writing.current = false;
        void read();
      }
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }
  if (enabled === null) return null;
  const label = t('custom.pushSwitch');
  return html`<button type="button" class="push-switch" role="switch" aria-label=${label}
    aria-checked=${enabled} disabled=${saving} title=${label} onClick=${toggle}>
    <span class="push-switch-name">${label}</span><span class="push-switch-icon"><${Icon} name="bell" /></span>
    <span class="switch sm" aria-checked=${enabled} aria-hidden="true"></span>
  </button>`;
}
