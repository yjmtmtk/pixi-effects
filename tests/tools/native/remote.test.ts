// @vitest-environment node
// A page given by its URL: the page and the files it asks for are mirrored from its real origin into a temporary root, as it asks for
// them (fetch: async; the module loader: through a short child process, as Node's in-thread hooks cannot wait).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serveFolder, type Served } from './support/serveFolder';

const { openRemotePage, ensureFile, ensureFileSync } = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/remote.mjs')).href);

let dir: string;
let s: Served;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'native-remote-site-'));
  mkdirSync(join(dir, 'a/img'), { recursive: true });
  writeFileSync(join(dir, 'a/index.html'), '<!DOCTYPE html><title>a</title>');
  writeFileSync(join(dir, 'a/img/p.png'), Buffer.from([137, 80, 78, 71, 1, 2, 3]));
  writeFileSync(join(dir, 'a/data.json'), '{"n":1}');
  writeFileSync(join(dir, 'a/flaky.png'), Buffer.from([1, 2, 3]));
  writeFileSync(join(dir, 'a/flaky.json'), '{"f":1}');
  s = await serveFolder(dir, { redirects: { '/a': '/a/' }, hang: ['/a/hang.js'], resetOnce: ['/a/flaky.png', '/a/flaky.json'] });
});
afterAll(async () => { await s.close(); rmSync(dir, { recursive: true, force: true }); });

describe('openRemotePage', () => {
  it('follows a redirect and resolves from the final URL', async () => {
    const p = await openRemotePage(`${s.origin}/a?x=1`);
    try {
      expect(p.pagePath.endsWith(join('a', 'index.html'))).toBe(true);
      expect(readFileSync(p.pagePath, 'utf8')).toBe('<!DOCTYPE html><title>a</title>');
      expect(p.remote.base).toBe(`${s.origin}/`);
      expect(p.remote.root).toBe(p.root);
    } finally { p.close(); }
  });
  it('keeps the query of the URL it was given', async () => {
    const p = await openRemotePage(`${s.origin}/a/index.html?x=1&y=2`);
    try { expect(p.query).toBe('x=1&y=2'); } finally { p.close(); }
  });
  it('refuses a 404 and a non-HTML answer', async () => {
    await expect(openRemotePage(`${s.origin}/nope.html`)).rejects.toThrow(`the page ${s.origin}/nope.html could not be loaded (404)`);
    await expect(openRemotePage(`${s.origin}/a/data.json`)).rejects.toThrow(`the page ${s.origin}/a/data.json answered application/json, not HTML: give the address of the page itself`);
  });
  it('a site that cannot be reached is said with the reason, not "fetch failed"', async () => {
    const closed = await serveFolder(dir); const at = closed.origin; await closed.close();
    await expect(openRemotePage(`${at}/a/`)).rejects.toThrow(`the page ${at}/a/ could not be loaded (ECONNREFUSED)`);
  });
  it('close removes the mirror, and twice does not throw', async () => {
    const p = await openRemotePage(`${s.origin}/a/`);
    expect(existsSync(p.root)).toBe(true);
    p.close(); p.close();
    expect(existsSync(p.root)).toBe(false);
  });
});

describe('ensureFile', () => {
  it('downloads once for two calls at the same time, and reports a 404', async () => {
    const p = await openRemotePage(`${s.origin}/a/`);
    try {
      const before = await s.hits('/a/img/p.png');
      const [x, y] = await Promise.all([ensureFile(p.remote, '/a/img/p.png'), ensureFile(p.remote, '/a/img/p.png')]);
      expect([x, y]).toEqual([{ ok: true, status: 200 }, { ok: true, status: 200 }]);
      expect((await s.hits('/a/img/p.png')) - before).toBe(1);
      expect(readFileSync(join(p.root, 'a/img/p.png'))).toEqual(readFileSync(join(dir, 'a/img/p.png')));
      expect(await ensureFile(p.remote, '/a/nope.png')).toEqual({ ok: false, status: 404 });
      expect(await ensureFile(p.remote, '/../outside.txt')).toEqual({ ok: false, status: 'outside' });
    } finally { p.close(); }
  });
});

describe('a dropped connection', () => {
  it('is tried once more, by ensureFile and by ensureFileSync (the server dropped the first try of each)', async () => {
    const p = await openRemotePage(`${s.origin}/a/`);
    try {
      expect(await ensureFile(p.remote, '/a/flaky.png')).toEqual({ ok: true, status: 200 });
      expect(await s.hits('/a/flaky.png')).toBe(2);
      expect(ensureFileSync(p.remote, '/a/flaky.json')).toEqual({ ok: true, status: 200 });
      expect(await s.hits('/a/flaky.json')).toBe(2);
    } finally { p.close(); }
  });
});

describe('ensureFileSync', () => {
  it('downloads, and times out on a file that never comes', async () => {
    const p = await openRemotePage(`${s.origin}/a/`);
    try {
      expect(ensureFileSync(p.remote, '/a/data.json')).toEqual({ ok: true, status: 200 });
      expect(readFileSync(join(p.root, 'a/data.json'), 'utf8')).toBe('{"n":1}');
      const t0 = Date.now();
      expect(ensureFileSync(p.remote, '/a/hang.js', { timeoutMs: 500 })).toEqual({ ok: false, status: 'timed out' });
      expect(Date.now() - t0).toBeLessThan(3000);
      expect(ensureFileSync(p.remote, '/a/gone.js')).toEqual({ ok: false, status: 404 });
    } finally { p.close(); }
  });
});
