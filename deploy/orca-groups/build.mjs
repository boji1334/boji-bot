// Build the upstream room implementation from a single verified GitHub release.
// No upstream package scripts or desktop binaries run on the Bot host.
import { buildGroupView, isGroupRenderer } from './web.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { extract } from 'tar';

const here = path.dirname(fileURLToPath(import.meta.url));
const upstream = 'stablyai/orca';
const api = 'https://api.github.com/repos/' + upstream;
const desktop = /\/(?:bot-chat-session|bot-chat-reads|bot-group-remote|bot-group-turn-rows|bot-item-dispatch-facts|agent-session-attachment-store-registry|bot-run-message-body|bot-group-dead-mail-turns|bot-group-frozen-turn-items|bot-mail-chat|bot-group-membership-revocation|bot-home-workspace|bot-home-permission-sync|send-agent-turn|bot-preamble|bot-turn-source)$/;
const entry = [
  "export { OrchestrationDb } from './src/main/runtime/orchestration/db/orchestration-db'",
  "export { evaluateDagConvergence } from './src/main/runtime/orchestration/coordinator/coordinator-dag-convergence'",
  "export { Coordinator } from './src/main/runtime/orchestration/coordinator/coordinator'",
  "export { reconcileLifecycleMessage } from './src/main/runtime/orchestration/workers/lifecycle/lifecycle-reconciliation'",
  "export { botGroupAudience, botGroupDraftAudience } from './src/shared/bots/bot-group-mentions'",
  "export { botGroupContext, fitBotGroupContext } from './src/shared/bots/bot-group'",
  "export { sendBotGroupMessage } from './src/main/bots/bot-group-delivery'",
  "export { botGroupTurnBody } from './src/main/bots/bot-group-turn-body'",
  "export { handOffGroupMentions, blankMarkdownCode, noteGroupTurnMailed } from './src/main/bots/bot-group-mention-handoffs'",
  "export { narrowGroupMailBatch, reserveGroupMailTurn } from './src/main/bots/bot-group-peer-requests'",
  "export { saveGroupPeerAnswer } from './src/main/bots/bot-group-peer-answer'",
].join(';\n');

async function get(url) {
  const response = await fetch(url, { headers: { 'user-agent': 'boji-orca-groups' },
    redirect: 'error', signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw Error('Orca download HTTP ' + response.status);
  return response;
}
async function download(tag, dir) {
  const release = await (await get(api + '/releases/tags/' + tag)).json();
  assert(release.tag_name === tag && !release.draft && !release.prerelease, 'Expected a stable Orca release');
  const { sha } = await (await get(api + '/commits/' + tag)).json();
  assert.match(sha, /^[a-f0-9]{40}$/);
  const tree = await (await get(api + '/git/trees/' + sha + '?recursive=1')).json();
  assert(tree.sha === sha && !tree.truncated);
  const archive = await get('https://codeload.github.com/' + upstream + '/tar.gz/' + sha);
  const prefix = 'orca-' + sha + '/';
  await pipeline(Readable.fromWeb(archive.body), extract({ cwd: dir, strip: 1, strict: true,
    filter(name, file) {
      if (file.type !== 'File' || !name.startsWith(prefix)) return false;
      const relative = name.slice(prefix.length);
      if (isGroupRenderer(relative)) return true;
      return !relative.split('/').includes('..') && /^(LICENSE|package\.json|src\/(main|shared)\/[\w./-]+\.ts)$/.test(relative)
        && !relative.endsWith('.test.ts');
    },
  }));
  return tree;
}

function licenseText(inputs) {
  const roots = new Set();
  for (const file of inputs) {
    const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file);
    if (match) roots.add(match[1]);
  }
  const notices = [];
  for (const dir of [...roots].sort()) {
    const name = fs.readdirSync(dir).find(file => /^licen[cs]e(?:\.\w+)?$/i.test(file));
    if (name) notices.push(path.basename(dir) + '\n' + fs.readFileSync(path.join(dir, name), 'utf8'));
  }
  return notices.join('\n');
}

export async function buildEngine(tag, dir, out, tree) {
  assert.match(tag, /^v\d+\.\d+\.\d+$/);
  tree ??= await download(tag, dir);
  assert(!tree.truncated && /^[a-f0-9]{40}$/.test(tree.sha));
  const blobs = new Map(tree.tree.filter(f => f.type === 'blob').map(f => [f.path, f.sha]));
  const verified = new Set();
  function read(name) {
    const bytes = fs.readFileSync(path.join(dir, name));
    const oid = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    assert.equal(oid, blobs.get(name), 'Orca source mismatch: ' + name);
    verified.add(name);
    return bytes.toString('utf8');
  }
  assert.equal('v' + JSON.parse(read('package.json')).version, tag);
  const license = read('LICENSE');
  assert(license.startsWith('MIT License'));
  const addresses = fs.readFileSync(path.join(here, 'addresses.ts'), 'utf8');
  const view = await buildGroupView(dir, read, addresses);
  // Compile the browser catalog from the very same Git tree as the room.
  const catalog = await build({
    absWorkingDir: dir, bundle: true, write: false, platform: 'browser', format: 'esm',
    target: 'es2022', logLevel: 'silent',
    stdin: {
      resolveDir: dir, loader: 'ts',
      contents: `export { structuredModelEfforts, serviceTierOption, isFastServiceTier }
        from './src/shared/agent-session/options/model-catalog/structured-agent-session-discovered-model';
        export { effectiveServiceTier } from './src/shared/agent-session/options/reconciliation/structured-agent-session-effective-tier';
        export const catalogVersion = '${tag}';`,
    },
    banner: { js: `// Generated Orca web catalog: ${tag} ${tree.sha}\n/*\n${license.replaceAll('*/','* /')}\n*/` },
    plugins: [{ name: 'verified-web-catalog', setup(b) {
      b.onResolve({ filter: /.*/ }, args => {
        const file = path.resolve(args.resolveDir, args.path + '.ts');
        if (!args.path.startsWith('.') || !file.startsWith(path.join(dir, 'src', 'shared') + path.sep))
          throw Error('Unexpected Orca catalog dependency: ' + args.path);
        return { path: file };
      });
      b.onLoad({ filter: /\.ts$/ }, args => ({
        contents: read(path.relative(dir, args.path).split(path.sep).join('/')), loader: 'ts',
      }));
    }}],
  });
  assert.equal(catalog.warnings.length, 0);
  const moduleSource = addresses + '\n' + entry + ';\nexport const viewModule = ' + JSON.stringify(view);
  const modules = path.join(here, 'node_modules');
  const result = await build({
    absWorkingDir: here, stdin: { contents: moduleSource, resolveDir: dir, loader: 'ts' }, bundle: true, write: false,
    format: 'cjs', platform: 'node', target: 'node22', metafile: true, logLevel: 'silent',
    legalComments: 'eof', minify: true, nodePaths: [modules],
    plugins: [{ name: 'orca-server-host', setup(b) {
      b.onResolve({ filter: /^@orca\/process-host$/ }, () => ({ path: path.join(here, 'desktop.mjs') }));
      b.onResolve({ filter: desktop }, () => ({ path: path.join(here, 'desktop.mjs') }));
      b.onResolve({ filter: /.*/ }, args => {
        if (!(args.importer || '').startsWith(dir + path.sep) && args.importer !== '<stdin>') return;
        if (args.path.startsWith('.')) {
          let file = path.resolve(args.resolveDir, args.path);
          if (!file.startsWith(path.join(dir, 'src') + path.sep)) throw Error('Unexpected source path');
          if (!file.endsWith('.ts')) file += fs.existsSync(file + '.ts') ? '.ts' : '/index.ts';
          return { path: path.normalize(file) };
        }
        if (/^node:(crypto|path|fs|fs\/promises|timers\/promises|util|module|worker_threads)$/.test(args.path)) return { path: args.path, external: true };
        if (!['zod', 'unified', 'remark-parse', 'remark-gfm', 'smol-toml'].includes(args.path)) {
          throw Error('New Orca dependency: ' + args.path);
        }
        return b.resolve(args.path, { resolveDir: here, kind: args.kind }).then(result =>
          args.path === 'zod' ? { ...result, sideEffects: true } : result);
      });
      b.onLoad({ filter: /\.ts$/ }, args => ({
        contents: read(path.relative(dir, args.path).split(path.sep).join('/')), loader: 'ts',
      }));
    }}],
  });
  if (result.warnings.length) throw Error(result.warnings.map(w => w.text).join(' / '));
  const output = Object.values(result.metafile.outputs)[0];
  const notices = license + '\n' + licenseText(Object.keys(output.inputs).map(file => path.resolve(here, file).split(path.sep).join('/')));
  const header = '// Generated by deploy/orca-groups/build.mjs from ' + upstream + ' ' + tag + ' ' + tree.sha;
  const code = header + '\n' + result.outputFiles[0].text + '\n/*\n' + notices.replaceAll('*/', '* /') + '\n*/\n';
  const info = { tag, commit: tree.sha, sha256: createHash('sha256').update(code).digest('hex'),
    sources: [...verified].filter(name => isGroupRenderer(name) || name.includes('/bot-group') || name.includes('/runtime/orchestration/')).sort() };
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'catalog.mjs'), catalog.outputFiles[0].contents);
  fs.writeFileSync(path.join(out, 'engine.cjs'), code);
  fs.writeFileSync(path.join(out, 'release.json'), JSON.stringify(info, null, 2) + '\n');
  return info;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , tag, output, existing] = process.argv;
  const out = path.resolve(output);
  fs.mkdirSync(out, { recursive: true });
  const dir = existing ? path.resolve(existing) : fs.mkdtempSync(path.join(out, 'source-'));
  try {
    const tree = existing ? JSON.parse(fs.readFileSync(path.join(dir, 'tree.json'), 'utf8')) : undefined;
    const info = await buildEngine(tag, dir, out, tree);
    console.log(info.tag, info.commit, info.sha256);
  } catch (error) {
    console.error(error.errors?.slice(0, 4).map(e => e.text) ?? error.message);
    process.exitCode = 1;
  } finally {
    if (!existing) fs.rmSync(dir, { recursive: true, force: true });
  }
}
