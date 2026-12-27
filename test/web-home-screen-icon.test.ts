import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { App } from '../src/app.js';
import { loadConfig } from '../src/config.js';

it('serves the same opaque cat to the iOS share sheet with or without a login', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boji-webclip-'));
  const app = new App(loadConfig({ dataDir: tmp, env: {
    AMB_UI_PORT: '0', AMB_UI_TOKEN: 'icon-test', AMB_AGENT: 'off', AMB_CATALOG: 'off',
    AMB_MAGPIE_BASE_URL: 'http://127.0.0.1:9/v1', AMB_MAGPIE_API_KEY: 'test', AMB_DEFAULT_MODEL: 'test',
  } }), { fileLog: false });
  try {
    await app.start();
    const origin = new URL(app.web!.url).origin;
    const get = (p: string, init?: RequestInit) => fetch(origin + p, { redirect: 'error', ...init });
    const auth = { headers: { cookie: 'amb_token=icon-test' } };
    const icon = '/amb/botapp/kit/design/boji-cat-home-180-v1.png';
    const aliases = ['/boji-cat-home-180-v1.png', '/apple-touch-icon.png', '/apple-touch-icon-precomposed.png',
      '/apple-touch-icon-180x180.png', '/apple-touch-icon-180x180-precomposed.png'];
    for (const [p, opts] of [['/', {}], ['/__amb/login', {}], ['/index.html', auth],
      ['/amb/static/web-completion/settings.html', auth]] as const) {
      const r = await get(p, opts); expect(r.status).toBe(200);
      const head = (await r.text()).split('</head>')[0];
      const tags = head.match(/<link\b[^>]*rel="apple-touch-icon"[^>]*>/gi) ?? [];
      expect(tags).toHaveLength(1); expect(tags[0]).toContain('href="' + icon + '"');
      expect(tags[0]).toContain('sizes="180x180"'); expect(head).toContain('href="/boji-manifest.json"');
    }
    const m = await (await get('/boji-manifest.json')).json();
    expect(m).toMatchObject({ id: '/', scope: '/', start_url: '/', display: 'standalone' });
    expect(m.icons.map((i: { sizes: string }) => i.sizes)).toEqual(['180x180','192x192','512x512']);
    expect(m.icons[0].src).toBe(icon);
    const expected = fs.readFileSync(new URL('../ui/design/boji-cat-home-180-v1.png', import.meta.url));
    for (const { src, sizes } of [...m.icons, ...aliases.map(src => ({ src, sizes: '180x180' }))]) {
      const h = await get(src, { method: 'HEAD' });
      expect(h.status).toBe(200); expect(h.headers.get('content-type')).toBe('image/png');
      expect((await h.arrayBuffer()).byteLength).toBe(0);
      const g = await get(src); expect(g.status).toBe(200); const b = Buffer.from(await g.arrayBuffer());
      expect(b.subarray(0,8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`).toBe(sizes);
      expect(b[25]).toBe(2); // RGB, not transparent.
      if (sizes === '180x180') expect(b.equals(expected)).toBe(true);
    }
    expect((await get(icon, { method: 'POST' })).status).toBe(401);
    expect((await get('/amb/static/web-completion/settings.html')).status).toBe(401);
    expect((await get('/apple-touch-icon-private.png')).status).toBe(401);
  } finally {
    await app.stop();
    if (path.dirname(fs.realpathSync(tmp)) === fs.realpathSync(os.tmpdir()) && path.basename(tmp).startsWith('boji-webclip-')) {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});
