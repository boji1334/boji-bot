import {html,Icon} from '../components/ui.js';
import {t} from '../lib/i18n.js';
import {GpuDashboard} from '../components/gpu-dashboard.js';
import {RuntimeUpdate} from '../components/runtime-update.js';
export function TerminalScreen({bots}){
 return html`<section class="compute-screen" aria-label=${t('custom.terminal.title')}><header class="compute-head"><div class="compute-title"><${Icon} name="code" size="md"/><h1>${t('custom.terminal.title')}</h1></div><${RuntimeUpdate}/></header><${GpuDashboard} bots=${bots}/></section>`;
}
