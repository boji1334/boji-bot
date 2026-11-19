import {html,Icon} from '../components/ui.js';
import {t} from '../lib/i18n.js';
import {GpuDashboard} from '../components/gpu-dashboard.js';
import {RuntimeUpdate} from '../components/runtime-update.js';
export function TerminalScreen(){
 return html`<section class="compute-screen" aria-label=${t('custom.terminal.title')}><header class="compute-head"><div class="compute-title"><${Icon} name="code" size="md"/><h1>${t('custom.terminal.title')}</h1><span>gzsia</span></div><span class="compute-format">GPU / MEM / PROCESSES</span><${RuntimeUpdate}/></header><${GpuDashboard}/></section>`;
}
