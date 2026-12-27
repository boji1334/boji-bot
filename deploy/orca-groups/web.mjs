import path from 'node:path';
import fs from 'node:fs';
import { build } from 'esbuild';

// A narrow desktop-to-web boundary. New renderer imports have to be supported
// explicitly before a release can replace the running UI and dispatcher.
const bots = 'src/renderer/src/components/bots/';
const components = ['BotGroupReplyPicker', 'BotGroupPeerRequestLine', 'BotGroupMemberRow', 'BotGroupFaceCluster', 'BotPickList'];
const files = new Set(components.map(name => bots + name + '.tsx'));
const locales = new Map(['zh', 'en', 'ja', 'ko', 'ru'].map(lang => [
  lang === 'zh' ? 'zh-CN' : lang, 'src/renderer/src/i18n/locales/' + lang + '.json',
]));
for (const file of locales.values()) files.add(file);
export function isGroupRenderer(name) { return files.has(name); }

const bindings = new Map([
  ['react', 'useState useRef useEffect useId'],
  ['lucide-react', 'Check ChevronDown Search Users'],
  ['@/components/ui/button', 'Button'],
  ['@/components/ui/input', 'Input'],
  ['@/components/ui/popover', 'Popover PopoverContent PopoverTrigger'],
  ['@/i18n/i18n', 'translate'],
  ['@/i18n/use-translate', 'useTranslate'],
  ['@/i18n/use-ui-language-revision', 'useUiLanguageRevision'],
  ['@/lib/bot-group-rpc', 'callBotGroupRpc'],
  ['@/lib/bot-hosts', 'botRefKey'],
  ['@/lib/class-names', 'cn'],
  ['@/hooks/theme/usePrefersReducedMotion', 'readPrefersReducedMotion usePrefersReducedMotion'],
  ['@/runtime/hosts/display/execution-host-label', 'getTranslatedExecutionHostLabel'],
  ['./use-bot-host-label', 'useBotHostLabel'],
  ['./BotAvatar', 'BotAvatar BotAvatarTile'],
  ['./bot-presentation', 'botErrorText'],
  ['sonner', 'toast'],
]);

// The browser gets its own ESM entry. The same verified release contains it
// and the server engine, so a rollback swaps both at once.
export async function buildGroupView(dir, read, addresses) {
  const messages = {};
  for (const [language, name] of locales) {
    const groups = JSON.parse(read(name)).bots?.groups;
    if (!groups?.whoAnswers || !groups?.onlyWhenMentioned) throw Error('Orca group labels missing: ' + name);
    messages[language] = groups;
  }
  const dropdown = read(bots + 'BotGroupReplyPicker.tsx').includes('@/components/ui/dropdown-menu');
  const exports = components.slice(dropdown ? 1 : 0, -1).map(name =>
    "export { " + name + " } from './" + bots + name + "'");
  if (dropdown) {
    // Newer pickers take the computed audience label from the composer.
    exports.push(`
      import { BotGroupReplyPicker as Picker } from './${bots}BotGroupReplyPicker'
      import { botGroupDraftAudience, formatBotGroupAudience } from './src/shared/bots/bot-group-mentions'
      export function BotGroupReplyPicker(props) {
        const { group, bots, draft } = props
        const audience = draft === null ? 'invalid' : botGroupDraftAudience(draft, group, bots)
        return Picker({ ...props, label: formatBotGroupAudience(audience, group, bots, host.translate) })
      }`);
  }
  exports.push("export { BotPickFilter, BotPickRows, FILTER_FROM, filterByName } from './" + bots + "BotPickList'");
  exports.push("export { botGroupSingleRecipient, botGroupDraftAudience, formatBotGroupAudience } from './src/shared/bots/bot-group-mentions'");
  const segments = fs.existsSync(path.join(dir, 'src/shared/bots/bot-group-mention-segments.ts'))
    ? 'bot-group-mention-segments' : 'bot-group-mentions';
  exports.push("export { botGroupMentionSegments } from './src/shared/bots/" + segments + "'");
  exports.push("export { botGroupPeerLine } from './src/shared/bots/bot-group-peer-line'");
  const result = await build({
    absWorkingDir: dir, stdin: { contents: addresses + '\n' + exports.join(';\n'), resolveDir: dir, loader: 'ts' },
    bundle: true, write: false, format: 'iife', globalName: 'groupView', platform: 'browser', target: 'es2022',
    jsxFactory: 'host.h', minify: true, logLevel: 'silent',
    banner: { js: 'export const messages = ' + JSON.stringify(messages) + ';\nexport function bindGroupView(host) {' }, footer: { js: 'return groupView; }' },
    plugins: [{ name: 'orca-group-view', setup(b) {
      b.onResolve({ filter: /.*/ }, args => {
        if (args.path === '@/components/ui/dropdown-menu' || args.path === '@/components/ui/LoadingSpinner')
          return { path: 'reply-menu', namespace: 'local' };
        if (bindings.has(args.path)) return { path: args.path, namespace: 'host' };
        if (!args.path.startsWith('.')) throw Error('New Orca view dependency: ' + args.path);
        const base = path.resolve(args.resolveDir, args.path);
        const relative = path.relative(dir, base).split(path.sep).join('/');
        if (files.has(relative + '.tsx')) return { path: base + '.tsx' };
        if (relative.startsWith('src/shared/')) return { path: base + '.ts' };
        throw Error('New Orca view module: ' + relative);
      });
      b.onLoad({ filter: /^reply-menu$/, namespace: 'local' }, () => ({
        contents: fs.readFileSync(new URL('./reply-menu.jsx', import.meta.url), 'utf8'), loader: 'jsx',
      }));
      b.onLoad({ filter: /.*/, namespace: 'host' }, args => ({
        contents: bindings.get(args.path).split(' ').map(name => 'export const ' + name + ' = host.' + name).join(';')
          + (args.path === 'lucide-react' ? ';export const AtSign = () => host.h("span", {"aria-hidden":true}, "@")' : '')
          // v1.4.309 used this name for the same picker error callback.
          + (args.path === './bot-presentation' ? ';export { botErrorText as botFailureMessage }' : ''),
      }));
      b.onLoad({ filter: /\.tsx?$/ }, args => ({
        contents: read(path.relative(dir, args.path).split(path.sep).join('/')),
        loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts',
      }));
    }}],
  });
  if (result.warnings.length) throw Error(result.warnings.map(w => w.text).join(' / '));
  return result.outputFiles[0].text;
}
