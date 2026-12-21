// @vitest-environment node
// The browser shim, run in a child Node as the command runs it: WebGPU drawing read back, images, text, fetch, fonts, Web Audio.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { statSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(__dirname, '../../..');
const dawn = spawnSync(process.execPath, ['-e', "import('webgpu').then(async w => { const a = await w.create([]).requestAdapter(); console.log(a ? 'yes' : 'no'); process.exit(0); }).catch(() => { console.log('no'); process.exit(0); })"], { encoding: 'utf8' }).stdout.trim() === 'yes';

describe.skipIf(!dawn)('the native shim', () => {
  const run = spawnSync(process.execPath, [resolve(__dirname, 'fixtures/shim-probe.mjs')], { encoding: 'utf8', timeout: 60_000 });
  const r = (() => { try { return JSON.parse(run.stdout.trim().split('\n').pop()!); } catch { return { error: run.stderr || run.stdout }; } })();
  it('runs', () => { expect(r.error, run.stderr).toBeUndefined(); });
  it("the page's address: its path under the root, its query", () => { expect(r.location).toEqual({ href: 'http://pixi-effects.local/tests/films/x.html?a=1', search: '?a=1' }); });
  it('PixiJS draws with WebGPU on Dawn and the canvas reads back', () => {
    expect(r.init).toBe('webgpu');
    expect(r.red).toEqual([255, 0, 0, 255]);
  });
  it('an image loads through Assets and draws', () => { expect(r.sprite).toEqual([0, 255, 0, 255]); });
  it('text is rasterised', () => { expect(r.text).toBeGreaterThan(20); });
  it('a 2D canvas becomes a texture as it is: opaque, half-transparent and almost transparent pixels over black', () => {
    expect(r.canvasTexture).toEqual([[51, 102, 204, 255], [128, 0, 0, 255], [5, 5, 5, 255]]);
  });
  it('fetch: relative to the page, root-relative, a missing file, an object URL', () => {
    const size = statSync(resolve(root, 'tests/films/assets/bgm.mp3')).size;
    expect(r.fetchRelative).toEqual({ ok: true, size });
    expect(r.fetchRootRelative).toEqual({ ok: true, size });
    expect(r.fetchMissing).toEqual({ ok: false, status: 404 });
    expect(r.fetchBlob).toBe('abc');
  });
  it.skipIf(!existsSync('/System/Library/Fonts/Supplemental/Andale Mono.ttf'))('a FontFace registers its font', () => { expect(r.font).toBe(true); });
  it.skipIf(!existsSync('/System/Library/Fonts/Supplemental/Andale Mono.ttf'))("the page's CSS fonts: an inline @font-face registered, the loader stylesheet skipped, a missing stylesheet said", () => {
    expect(r.pageFonts.has).toBe(true);
    expect(r.pageFonts.warnings).toEqual(['native rendering could not fetch the stylesheet /nope.css (404): its fonts fall back to system fonts']);
  });
  it('a FontFace given a URL loads when asked, as in a browser: never asked is no error and leaves no unhandled rejection', () => {
    expect(r.fontFaceUnloaded).toEqual({ before: 'unloaded', failed: true, unhandled: 0 });
  });
  it('a file: URL (new URL(…, import.meta.url) in an installed package) is read from disk', () => { expect(r.fetchFileUrl).toBe(true); });
  it('Web Audio is the Node one', () => { expect(r.offline).toBe(48000); });
  it('installed once per process', () => { expect(r.again).toBe('native shim already installed'); });
});

describe('makeFetch', () => {
  it('an address that leaves the root through an encoded slash into a sibling folder whose name starts the same: not found', async () => {
    const { makeFetch } = await import(pathToFileURL(resolve(root, 'ai/tools/native/shim.mjs')).href);
    const base = mkdtempSync(join(tmpdir(), 'native-fetch-'));
    mkdirSync(join(base, 'b')); mkdirSync(join(base, 'bc')); writeFileSync(join(base, 'bc', 'x.txt'), 'secret'); writeFileSync(join(base, 'b', 'y.txt'), 'mine');
    try {
      const f = makeFetch(join(base, 'b'), undefined, () => 'http://pixi-effects.local/');
      expect((await f('http://pixi-effects.local/y.txt')).status).toBe(200);
      expect((await f('http://pixi-effects.local/..%2Fbc/x.txt')).status).toBe(404);
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
  it("a file: URL is read only inside the library's dist/ and a node_modules folder (a package's own files); anything else fails as a browser's fetch does", async () => {
    const { makeFetch } = await import(pathToFileURL(resolve(root, 'ai/tools/native/shim.mjs')).href);
    const f = makeFetch(root, undefined, () => 'http://pixi-effects.local/');
    expect(JSON.parse(await (await f(pathToFileURL(join(root, 'node_modules/pixi.js/package.json')).href)).text()).name).toBe('pixi.js');
    for (const u of [pathToFileURL(join(root, 'package.json')).href, 'file:///etc/hosts']) {
      await expect(f(u), u).rejects.toThrow(new TypeError(`Failed to fetch ${u}: a page reads files only from its own site`));
    }
  });
});

describe('makeFetch with a remote (a page given by its URL)', () => {
  it('reads a page-origin file from the real origin, and 404s as a browser', async () => {
    const { makeFetch } = await import(pathToFileURL(resolve(root, 'ai/tools/native/shim.mjs')).href);
    const { openRemotePage } = await import(pathToFileURL(resolve(root, 'ai/tools/native/remote.mjs')).href);
    const { serveFolder } = await import('./support/serveFolder');
    const site = mkdtempSync(join(tmpdir(), 'native-fetch-site-'));
    writeFileSync(join(site, 'index.html'), '<!DOCTYPE html>'); writeFileSync(join(site, 'data.json'), '{"n":2}');
    mkdirSync(join(site, 'sub')); writeFileSync(join(site, 'sub/index.html'), 'sub index');
    const s = await serveFolder(site, { status: { '/broken.json': 500 }, reset: ['/dropped.json'], echo: ['/echo.json'] });
    const page = await openRemotePage(`${s.origin}/`);
    try {
      const f = makeFetch(page.root, undefined, () => 'http://pixi-effects.local/index.html', page.remote);
      expect(await (await f('http://pixi-effects.local/data.json')).json()).toEqual({ n: 2 });
      expect((await f('data.json')).status).toBe(200);
      expect((await f('http://pixi-effects.local/missing.json')).status).toBe(404);
      expect((await f('http://pixi-effects.local/broken.json')).status, "the site's own status").toBe(500);
      await expect(f('http://pixi-effects.local/dropped.json'), 'a network error, as a browser says it').rejects.toThrow(/^Failed to fetch http:\/\/pixi-effects\.local\/dropped\.json/);
      expect(await (await f('echo.json?x=1')).json(), 'the query reaches the site').toEqual({ q: '?x=1' });
      expect(await (await f('echo.json?x=2')).json()).toEqual({ q: '?x=2' });
      expect(await (await f('sub/')).text(), 'a folder: its index.html').toBe('sub index');
      expect((await f('http://pixi-effects.local/%E0%A4%A')).status, 'a malformed escape').toBe(404);
      expect(await (await f(`${s.origin}/data.json`)).json(), "the page's real address for its own file: the mirror's").toEqual({ n: 2 });
    } finally { page.close(); await s.close(); rmSync(site, { recursive: true, force: true }); }
  });
});

describe('installShim with no GPU adapter', () => {
  it('stops before the page runs, saying what each system needs', () => {
    const script = `const { installShim } = await import(${JSON.stringify(pathToFileURL(resolve(root, 'ai/tools/native/shim.mjs')).href)});
try { await installShim({ webgpu: { globals: {}, create: () => ({ requestAdapter: async () => null }) }, canvas: await import('@napi-rs/canvas'), pixi: {}, pageFile: ${JSON.stringify(resolve(root, 'x.html'))}, root: ${JSON.stringify(root)} }); console.log('installed'); }
catch (e) { console.log(e.message); }
process.exit(0);`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8', timeout: 30_000 });
    expect(r.stdout.trim()).toBe('native rendering found no GPU adapter (Dawn): macOS draws with Metal; Linux needs Vulkan, or Mesa 25 or later (lavapipe) on a machine without a GPU; or render without --native');
  });
});

describe('swapRedBlue', () => {
  it('RGBA to BGRA, alpha and green kept, a word at a time or (an odd offset) a byte at a time; the input untouched', async () => {
    const { swapRedBlue } = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/shim.mjs')).href);
    const px = Uint8Array.of(1, 2, 3, 4, 250, 128, 0, 255);
    expect([...swapRedBlue(px)]).toEqual([3, 2, 1, 4, 0, 128, 250, 255]);
    expect([...px]).toEqual([1, 2, 3, 4, 250, 128, 0, 255]);
    const odd = new Uint8Array(new ArrayBuffer(9), 1, 8); odd.set(px);
    expect([...swapRedBlue(odd)]).toEqual([3, 2, 1, 4, 0, 128, 250, 255]);
  });
});

describe('canvasPixels', () => {
  const load = async () => (await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/shim.mjs')).href)).canvasPixels;
  /** A canvas whose own pixels are not 4 bytes a pixel, row after row (padded rows): only getImageData is to be trusted. */
  const odd = (width: number, height: number, straight: number[]) => ({
    width, height,
    data: () => new Uint8Array((width * 4 + 16) * height).fill(7),
    getContext: () => ({ getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => straight[i % 4]) }) }),
  });
  it("a premultiplied texture takes a napi canvas's own pixels (premultiplied, as Chrome uploads a canvas), the top-left region of a bigger one", async () => {
    const canvasPixels = await load();
    const { createCanvas } = await import('@napi-rs/canvas');
    const c = createCanvas(8, 4); const g = c.getContext('2d'); g.fillStyle = 'rgba(255, 0, 0, 0.5)'; g.fillRect(0, 0, 8, 4);
    expect([...canvasPixels(c, 8, 4, true).subarray(0, 4)]).toEqual([128, 0, 0, 128]);
    expect(canvasPixels(c, 3, 2, true).length).toBe(3 * 2 * 4);
    expect([...canvasPixels(c, 8, 4, false).subarray(0, 4)]).toEqual([255, 0, 0, 128]);
  });
  it('a canvas whose pixels are not 4 bytes a pixel, or narrower than the copy: its straight pixels, premultiplied here', async () => {
    const canvasPixels = await load();
    expect([...canvasPixels(odd(4, 2, [255, 0, 0, 128]), 4, 2, true).subarray(0, 8)]).toEqual([128, 0, 0, 128, 128, 0, 0, 128]);
    const narrow = { ...odd(2, 2, [200, 100, 50, 255]), data: () => new Uint8Array(2 * 2 * 4).fill(9) };
    expect([...canvasPixels(narrow, 4, 2, true).subarray(0, 4)]).toEqual([200, 100, 50, 255]);
  });
});
