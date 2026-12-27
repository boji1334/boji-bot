import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = file => fs.existsSync(file) ? digest(fs.readFileSync(file)) : null;
const catalogFile = 'source/ui/lib/orca-catalog.js';
const webScripts = ['build-web.mjs', 'prepare-sensevoice.mjs'];

// The idle wait can outlast a separate UI deployment. Guard all inputs, even
// source edits which haven't been published to app/ui yet.
export function webFingerprint(base) {
  const root = path.join(base, 'source/ui');
  const fingerprint = createHash('sha256');
  for (const name of fs.readdirSync(root, { recursive: true }).sort()) {
    const file = path.join(root, name);
    if (fs.statSync(file).isFile()) fingerprint.update(name).update('\0').update(hash(file));
  }
  for (const file of webScripts) fingerprint.update(file).update(hash(path.join(base, 'source/scripts', file)) || '');
  return fingerprint.digest('hex');
}

export async function probeCatalog(file, tag) {
  const catalog = await import(pathToFileURL(file).href);
  assert.equal(catalog.catalogVersion, tag);
  const tiers = [{ value: 'priority', label: 'Fast' }];
  const speed = catalog.serviceTierOption(tiers, true);
  assert.equal(speed.kind.defaultValue, 'priority');
  assert.deepEqual(speed.kind.choices.filter(catalog.isFastServiceTier), tiers);
  const choose = modelTiers => catalog.effectiveServiceTier({
    tier: 'priority', modelTiers, listedTiers: ['priority'], reported: false,
  });
  assert.equal(choose([]), 'default');
  assert.equal(choose(['priority']), 'priority');
  assert.deepEqual(catalog.structuredModelEfforts({ efforts: ['high', 'max'], chatEfforts: ['ultra'] }),
    ['high', 'max', 'ultra']);
}

// Build Boji's complete UI with the verified upstream catalog. Only the generated
// module, reference and content-addressed output participate in the transaction.
export async function adaptWeb(base, out, tag, from, run) {
  const catalog = path.join(out, 'catalog.mjs');
  await probeCatalog(catalog, tag);
  const oldEntry = hash(path.join(base, 'app/ui/index.html'));
  const before = webFingerprint(base);
  const project = path.join(out, 'web');
  const source = path.join(base, 'source');
  fs.mkdirSync(path.join(project, 'scripts'), { recursive: true });
  fs.cpSync(path.join(source, 'ui'), path.join(project, 'ui'), { recursive: true });
  fs.copyFileSync(catalog, path.join(project, 'ui/lib/orca-catalog.js'));
  for (const file of webScripts) fs.copyFileSync(path.join(source, 'scripts', file), path.join(project, 'scripts', file));
  const script = path.join(project, 'scripts/build-web.mjs');
  // esbuild resolves from the isolated builder. Browser imports resolve against
  // the same Preact, HTM and Three versions as the installed application.
  fs.symlinkSync(path.join(base, 'app/node_modules'), path.join(project, 'node_modules'), 'dir');
  await run([script], 180_000);
  const bundle = path.join(project, 'build/web-ui');
  const read = name => fs.readFileSync(path.join(bundle, name));
  const html = read('index.html').toString();
  const urls = JSON.parse(read('asset-manifest.json'));
  assert.equal(hash(path.join(base, 'app/ui/index.html')), oldEntry, '网页在构建时发生变化');
  assert.equal(webFingerprint(base), before, '网页源码在构建时发生变化');
  const changes = [];
  const add = (file, bytes) => {
    const target = path.join(base, file);
    const old = hash(target);
    if (old !== digest(bytes)) changes.push({ file, target, bytes, old });
  };
  add(catalogFile, fs.readFileSync(catalog));
  for (const file of ['source/src/web/orca-release.ts', 'app/dist/src/web/orca-release.js']) {
    const text = fs.readFileSync(path.join(base, file), 'utf8');
    const next = text.replace(/(ORCA_REFERENCE_TAG\s*=\s*["'])(v\d+\.\d+\.\d+)(["'])/, (_, prefix, current, suffix) => {
      assert.equal(current, from, '网页基线不匹配');
      return prefix + tag + suffix;
    });
    assert.notEqual(next, text);
    add(file, Buffer.from(next));
  }
  let catalogUrl;
  for (const url of urls) {
    assert.match(url, /^\/amb\/static\/(built|voice)\/[\w./-]+$/);
    assert(!url.includes('..'));
    const name = url.slice('/amb/static/'.length);
    const bytes = read(name);
    if (name.endsWith('.js') && bytes.includes('"' + tag + '"') && bytes.includes('data-orca-catalog')) catalogUrl = url;
    const file = 'app/ui/' + name;
    if (!name.startsWith('built/')) {
      assert.equal(hash(path.join(base, file)), digest(bytes), '固定网页资源已变化 ' + name);
      continue;
    }
    add(file, bytes);
  }
  assert(catalogUrl, '新版模型适配未链接到网页');
  for (const pattern of [/src="(\/amb\/static\/built\/app-\w+\.js)"/, /href="(\/amb\/static\/built\/styles-\w+\.css)"/])
    assert(urls.includes(html.match(pattern)?.[1]), '网页入口资源缺失');
  add('app/ui/asset-manifest.json', read('asset-manifest.json'));
  add('app/ui/index.html', read('index.html'));
  assert.equal(changes.at(-1)?.file, 'app/ui/index.html', '网页入口没有更新');
  changes.at(-1).web = { before, catalogUrl };
  return changes;
}
