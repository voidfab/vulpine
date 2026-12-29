/// <reference types="bun" />
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fromLoopback, live2dIndex, live2dServe, servedFile } from '../src/live2d/serve';

type MockReq = {
  url?: string;
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
};

type MockRes = PassThrough & {
  statusCode: number;
  headersSent: boolean;
  setHeader: (name: string, value: string) => void;
};

type Middleware = (req: MockReq, res: MockRes, next: () => void) => void;

function middlewareFor(env: Record<string, string | undefined>): Middleware {
  let captured: Middleware | null = null;
  const plugin = live2dServe(env);
  if (typeof plugin.configureServer === 'function') {
    Reflect.apply(plugin.configureServer, plugin, [{ middlewares: { use: (fn: Middleware) => { captured = fn; } } }]);
  }
  if (!captured) throw new Error('live2dServe middleware not registered');
  return captured;
}

async function runRequest(
  mw: Middleware,
  req: MockReq,
): Promise<{ nextCalled: boolean; status: number; headers: Map<string, string>; body: string }> {
  return new Promise((resolve) => {
    const stream = new PassThrough();
    const headers = new Map<string, string>();
    const chunks: Buffer[] = [];
    const res: MockRes = Object.assign(stream, {
      statusCode: 0,
      headersSent: false,
      setHeader(name: string, value: string) {
        headers.set(name.toLowerCase(), value);
      },
    });
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => {
      resolve({ nextCalled: false, status: res.statusCode, headers, body: Buffer.concat(chunks).toString('utf8') });
    });
    mw({ socket: { remoteAddress: '127.0.0.1' }, ...req }, res, () => {
      resolve({ nextCalled: true, status: res.statusCode, headers, body: '' });
    });
  });
}

describe('live2d/serve.ts path, symlink, multi-decode, and prototype hardening', () => {
  test('rejects symlinks escaping root, symlinks to disallowed MIME extensions, and symlinks to dotfiles', () => {
    const root = mkdtempSync(join(tmpdir(), 'vigil-live2d-sym-'));
    const outside = mkdtempSync(join(tmpdir(), 'vigil-live2d-out-'));
    try {
      const okTarget = join(root, 'real.json');
      const txtTarget = join(root, 'secret.txt');
      const dotTarget = join(root, '.env.json');
      const outsideTarget = join(outside, 'leak.json');
      writeFileSync(okTarget, '{"ok":true}');
      writeFileSync(txtTarget, 'secret');
      writeFileSync(dotTarget, '{"token":"x"}');
      writeFileSync(outsideTarget, '{"outside":true}');
      symlinkSync(okTarget, join(root, 'good-link.json'));
      symlinkSync(txtTarget, join(root, 'disguised.json'));
      symlinkSync(dotTarget, join(root, 'dot-link.json'));
      symlinkSync(outsideTarget, join(root, 'escape.json'));

      expect(servedFile(root, 'good-link.json')).toContain('real.json');
      expect(servedFile(root, 'disguised.json')).toBeNull();
      expect(servedFile(root, 'dot-link.json')).toBeNull();
      expect(servedFile(root, 'escape.json')).toBeNull();
      expect(servedFile(root, '.env.json')).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test('rejects deep multi-decode traversal, overlong paths, control roots, and prototype-key extensions', () => {
    const root = mkdtempSync(join(tmpdir(), 'vigil-live2d-enc-'));
    try {
      writeFileSync(join(root, 'fox.model3.json'), '{}');
      writeFileSync(join(root, 'a.toString'), 'x');
      writeFileSync(join(root, 'a.constructor'), 'x');
      const tenTimesDot = `${'%25'.repeat(9)}2e`;
      expect(servedFile(root, `${tenTimesDot}/${tenTimesDot}/fox.model3.json`)).toBeNull();
      expect(servedFile(root, `${'%25'.repeat(12)}41.json`)).toBeNull();
      expect(servedFile(root, `${'a'.repeat(520)}.json`)).toBeNull();
      expect(servedFile(`${root}\u202e`, 'fox.model3.json')).toBeNull();
      expect(servedFile(root, 'a.toString')).toBeNull();
      expect(servedFile(root, 'a.constructor')).toBeNull();
      expect(servedFile(root, 'a.__proto__')).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('answers only a page that reached this server by a local name, and lets no other site embed the files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vigil-live2d-host-'));
    try {
      writeFileSync(join(root, 'fox.model3.json'), '{}');
      const mw = middlewareFor({ VULPINE_VIGIL_LIVE2D_DIR: root });
      const ask = (host: string) => runRequest(mw, { url: '/live2d/fox.model3.json', method: 'GET', headers: { host } });
      for (const host of ['localhost:5173', 'LOCALHOST', 'vigil.localhost:5173', '127.0.0.1:5173', '[::1]:5173']) {
        const answer = await ask(host);
        expect([host, answer.status]).toEqual([host, 200]);
        expect(answer.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      }
      for (const host of ['attacker.example:5173', 'localhost.attacker.example', '127.0.0.1.attacker.example', 'notlocalhost', '']) {
        expect([host, (await ask(host)).nextCalled]).toEqual([host, true]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('ignores inherited prototype env entries and normalizes loopback casing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vigil-live2d-proto-'));
    try {
      const core = join(root, 'core.js');
      writeFileSync(join(root, 'fox.model3.json'), '{}');
      writeFileSync(core, 'console.log(1);');
      const inheritedEnv: Record<string, string | undefined> = Object.create({
        VULPINE_VIGIL_LIVE2D_DIR: root,
        VULPINE_VIGIL_LIVE2D_CORE: core,
      });
      const mw = middlewareFor(inheritedEnv);
      expect((await runRequest(mw, { url: '/live2d/vulpine-live2d.json' })).nextCalled).toBe(true);
      expect((await runRequest(mw, { url: '/live2d-core/live2dcubismcore.min.js' })).nextCalled).toBe(true);
      expect(fromLoopback('::FFFF:127.0.0.1')).toBe(true);
      expect(fromLoopback('127.0.0.2')).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('live2dIndex matches .MODEL3.JSON case-insensitively and skips symlinks and poisoned roots', () => {
    const root = mkdtempSync(join(tmpdir(), 'vigil-live2d-idx-'));
    try {
      mkdirSync(join(root, 'exp'));
      writeFileSync(join(root, 'Fox.MODEL3.JSON'), '{}');
      writeFileSync(join(root, 'exp', 'Grin.EXP3.JSON'), '{}');
      symlinkSync(join(root, 'exp', 'Grin.EXP3.JSON'), join(root, 'exp', 'Link.exp3.json'));
      const idx = live2dIndex(root, false);
      expect(idx).toEqual({
        model: 'Fox.MODEL3.JSON',
        vtube: null,
        expressions: ['exp/Grin.EXP3.JSON'],
        motions: [],
        physics: null,
        core: null,
      });
      expect(live2dIndex(`${root}\n`, false)).toBeNull();
      expect(live2dIndex(join(root, 'Fox.MODEL3.JSON'), false)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('live2d/serve.ts HTTP methods, Range bounds, and security headers', () => {
  test('enforces GET/HEAD allowlist, nosniff headers, and valid/invalid byte ranges', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vigil-live2d-http-'));
    try {
      writeFileSync(join(root, 'fox.model3.json'), '0123456789');
      writeFileSync(join(root, 'empty.json'), '');
      const mw = middlewareFor({ VULPINE_VIGIL_LIVE2D_DIR: root });

      const full = await runRequest(mw, { url: '/live2d/fox.model3.json' });
      expect(full.status).toBe(200);
      expect(full.body).toBe('0123456789');
      expect(full.headers.get('content-length')).toBe('10');
      expect(full.headers.get('accept-ranges')).toBe('bytes');
      expect(full.headers.get('x-content-type-options')).toBe('nosniff');
      expect(full.headers.get('cache-control')).toBe('no-store');

      const headAsset = await runRequest(mw, { method: 'HEAD', url: '/live2d/fox.model3.json' });
      expect(headAsset.status).toBe(200);
      expect(headAsset.headers.get('content-length')).toBe('10');
      expect(headAsset.body).toBe('');

      const headIndex = await runRequest(mw, { method: 'HEAD', url: '/live2d/vulpine-live2d.json' });
      expect(headIndex.status).toBe(200);
      expect(Number(headIndex.headers.get('content-length'))).toBeGreaterThan(0);
      expect(headIndex.headers.get('x-content-type-options')).toBe('nosniff');
      expect(headIndex.body).toBe('');

      const post = await runRequest(mw, { method: 'POST', url: '/live2d/fox.model3.json' });
      expect(post.status).toBe(405);
      expect(post.headers.get('allow')).toBe('GET, HEAD');

      const slice = await runRequest(mw, { url: '/live2d/fox.model3.json', headers: { range: 'bytes=2-5' } });
      expect(slice.status).toBe(206);
      expect(slice.body).toBe('2345');
      expect(slice.headers.get('content-range')).toBe('bytes 2-5/10');
      expect(slice.headers.get('content-length')).toBe('4');

      const openEnd = await runRequest(mw, { url: '/live2d/fox.model3.json', headers: { range: 'bytes=7-' } });
      expect(openEnd.status).toBe(206);
      expect(openEnd.body).toBe('789');

      const suffix = await runRequest(mw, { url: '/live2d/fox.model3.json', headers: { range: 'bytes=-3' } });
      expect(suffix.status).toBe(206);
      expect(suffix.body).toBe('789');

      const clampedEnd = await runRequest(mw, { url: '/live2d/fox.model3.json', headers: { range: 'bytes=8-9999' } });
      expect(clampedEnd.status).toBe(206);
      expect(clampedEnd.body).toBe('89');
      expect(clampedEnd.headers.get('content-range')).toBe('bytes 8-9/10');

      for (const badRange of ['bytes=10-12', 'bytes=5-2', 'bytes=0-1,2-3', 'bytes=-0', 'bytes=-', 'items=0-1', 'bytes=0-1\r\n']) {
        const res = await runRequest(mw, { url: '/live2d/fox.model3.json', headers: { range: badRange } });
        expect(res.status).toBe(416);
        expect(res.headers.get('content-range')).toBe('bytes */10');
      }

      const emptyFull = await runRequest(mw, { url: '/live2d/empty.json' });
      expect(emptyFull.status).toBe(200);
      expect(emptyFull.headers.get('content-length')).toBe('0');
      expect(emptyFull.body).toBe('');

      const emptyRange = await runRequest(mw, { url: '/live2d/empty.json', headers: { range: 'bytes=0-0' } });
      expect(emptyRange.status).toBe(416);
      expect(emptyRange.headers.get('content-range')).toBe('bytes */0');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
