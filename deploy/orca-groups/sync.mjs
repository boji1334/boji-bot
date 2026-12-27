import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { adaptWeb } from './adapt.mjs';

const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Build and exercise the pinned candidate outside the running app. Return only the
// verified artifacts, in memory, so even a long wait for idle cannot change them.
export async function prepareGroupEngine(base, tag, progress, webFrom) {
  assert.match(tag, /^v\d+\.\d+\.\d+$/);
  const staging = fs.mkdtempSync(path.join(base, 'updates', 'orca-build-'));
  const out = path.join(staging, 'candidate');
  const npm = path.resolve(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js');
  const run = async (args, timeout) => exec(process.execPath, args, {
    cwd: staging, timeout, maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH },
  });
  try {
    progress(29, '准备 Orca 群聊构建环境');
    for (const file of ['package.json', 'package-lock.json', 'build.mjs', 'desktop.mjs', 'web.mjs', 'reply-menu.jsx', 'addresses.ts']) {
      fs.copyFileSync(path.join(here, file), path.join(staging, file));
    }
    await run([npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', '--fetch-retries=2'], 180_000);
    progress(32, '校验并编译 Orca 群聊源码 ' + tag);
    await run(['build.mjs', tag, out], 300_000);
    progress(35, '验证群聊界面、回复设置、协作派工和重启恢复');
    const { stdout } = await run([path.join(here, 'probe.mjs'), path.join(base, 'app/dist/src'), out, tag], 30_000);
    const verified = JSON.parse(stdout.trim().split('\n').at(-1));
    const engine = fs.readFileSync(path.join(out, 'engine.cjs'));
    const manifest = fs.readFileSync(path.join(out, 'release.json'));
    const release = JSON.parse(manifest);
    assert.equal(verified.orchestration, true);
    assert.equal(verified.renderer, true);
    assert.equal(verified.tag, tag);
    assert.equal(verified.commit, release.commit);
    assert.equal(release.tag, tag);
    assert.equal(digest(engine), release.sha256);
    const installed = JSON.parse(fs.readFileSync(path.join(base, 'app/vendor/orca-groups/release.json')));
    if (installed.tag === tag) {
      assert.equal(installed.commit, release.commit, '同名 Orca 版本的源码发生变化');
      assert.equal(installed.sha256, release.sha256, '群聊引擎与网页适配来源不一致');
    }
    const changes = [];
    for (const prefix of ['source', 'app']) {
      for (const [name, bytes] of [['engine.cjs', engine], ['release.json', manifest]]) {
        const file = prefix + '/vendor/orca-groups/' + name;
        const target = path.join(base, file);
        const old = fs.existsSync(target) ? digest(fs.readFileSync(target)) : null;
        if (old !== digest(bytes)) changes.push({ file, target, bytes, old });
      }
    }
    if (webFrom) {
      progress(37, '构建并校验 Orca 网页适配、模型档位和速度选项');
      changes.push(...await adaptWeb(base, out, tag, webFrom, run));
    }
    return changes;
  } catch (error) {
    console.error('Orca group build or probe failed:', error.stderr || error.message);
    throw Error('Orca ' + tag + ' 下载、构建或兼容性检查失败，已保留当前版本。' + error.message.slice(0,100));
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
