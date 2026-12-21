// @vitest-environment node
// Where a page's module imports go in Node: every module of the page (inline, by src, imported by another) is resolved the way Chrome
// resolves it through the page's import map and its address, http://pixi-effects.local/<path under the root>. A CDN line becomes the
// package of that name installed beside pixi-effects; a line or a path on the page's own origin is the file under the root (the library's
// own files and anything in a node_modules folder by their file: URL, so there is one pixi.js and one pixi-effects).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { makeResolver, makeLoader, ORIGIN, MEDIABUNNY_STAND_IN, initialize, resolve: hookResolve } = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/hooks.mjs')).href);
const { openRemotePage } = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/remote.mjs')).href);
const { serveFolder } = await import('./support/serveFolder');
const { CONTROLLER_STUB } = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/page.mjs')).href);

let root: string;
const installed = (spec: string) => (['pixi.js', 'pixi-effects', '@pixi/3d', 'pixi-effects/3d'].includes(spec) ? `file:///installed/${spec}/index.js` : null);
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'native-hooks-')));
  mkdirSync(join(root, 'site/js'), { recursive: true });
  mkdirSync(join(root, 'node_modules/@pixi/3d/dist'), { recursive: true });
  mkdirSync(join(root, 'lib/dist'), { recursive: true });
  writeFileSync(join(root, 'site/js/main.js'), "export const a = 1;");
  writeFileSync(join(root, 'site/helpers.js'), "export const color = 'red';");
  writeFileSync(join(root, 'site/data.json'), '{"n":1}');
  writeFileSync(join(root, 'node_modules/@pixi/3d/dist/pixijs-3d.mjs'), 'export {}');
  writeFileSync(join(root, 'lib/dist/index.js'), 'export {}');
  writeFileSync(join(root, 'secret.js'), 'export {}');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const page = `${'http://pixi-effects.local'}/site/index.html?q=1`;
const resolver = (importMap: Record<string, string> = {}) => makeResolver({ root: join(root), pageUrl: page, importMap, resolve: installed, libDir: join(root, 'lib') });

describe('makeResolver', () => {
  it("the page's origin is the one the shim gives the page", () => { expect(ORIGIN).toBe('http://pixi-effects.local'); });
  it('a CDN line of the import map: the installed package, subpaths by a trailing-slash line too', () => {
    const r = resolver({ 'pixi.js': 'https://esm.sh/pixi.js@8.23.0', 'pixi-effects/': 'https://cdn.jsdelivr.net/npm/pixi-effects@1.9.0/dist/' });
    expect(r('pixi.js', `${page}#pe-module-0`)).toBe('file:///installed/pixi.js/index.js');
    expect(r('pixi-effects/3d', `${page}#pe-module-0`)).toBe('file:///installed/pixi-effects/3d/index.js');
  });
  it('a line pointing at a file of the page (relative or root-relative): that file at its address on the page origin', () => {
    const r = resolver({ helpers: './helpers.js', main: '/site/js/main.js' });
    expect(r('helpers', `${page}#pe-module-0`)).toBe('http://pixi-effects.local/site/helpers.js');
    expect(r('main', `${page}#pe-module-0`)).toBe('http://pixi-effects.local/site/js/main.js');
  });
  it("a line pointing into node_modules or into pixi-effects' dist: the file's file: URL (one copy of each package)", () => {
    const r = resolver({ '@pixi/3d': '../node_modules/@pixi/3d/dist/pixijs-3d.mjs', 'pixi-effects': '../lib/dist/index.js' });
    expect(r('@pixi/3d', `${page}#pe-module-0`)).toBe(pathToFileURL(join(root, 'node_modules/@pixi/3d/dist/pixijs-3d.mjs')).href);
    expect(r('pixi-effects', `${page}#pe-module-0`)).toBe(pathToFileURL(join(root, 'lib/dist/index.js')).href);
  });
  it('relative and root-relative imports of a page module, a query kept: addresses on the page origin', () => {
    const r = resolver();
    expect(r('./js/main.js?v=2', `${page}#pe-module-0`)).toBe('http://pixi-effects.local/site/js/main.js?v=2');
    expect(r('/site/helpers.js', 'http://pixi-effects.local/site/js/main.js')).toBe('http://pixi-effects.local/site/helpers.js');
    expect(r('http://pixi-effects.local/site/js/main.js', 'file:///anything.mjs')).toBe('http://pixi-effects.local/site/js/main.js');
  });
  it('the controller is a stub wherever the page imports it from', () => {
    expect(resolver({ 'pixi-effects/controller': 'https://cdn.jsdelivr.net/npm/pixi-effects@1.9.0/dist/controller.js' })('pixi-effects/controller', 'http://pixi-effects.local/site/js/main.js')).toBe(CONTROLLER_STUB);
  });
  it("mediabunny is the native stand-in for every importer: the page's map line, the library's own import('mediabunny'), none in the map", () => {
    expect(MEDIABUNNY_STAND_IN).toBe(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/mediabunny.mjs')).href);
    const r = resolver({ mediabunny: 'https://esm.sh/mediabunny' });
    expect(r('mediabunny', 'http://pixi-effects.local/site/js/main.js')).toBe(MEDIABUNNY_STAND_IN);
    expect(r('mediabunny', 'file:///installed/pixi-effects/index.js')).toBe(MEDIABUNNY_STAND_IN);
    expect(resolver({})('mediabunny', 'file:///installed/pixi-effects/chunk.js')).toBe(MEDIABUNNY_STAND_IN);
  });
  it("the library's bare import of a name the page maps to a file of its own: that file, as in Chrome (one copy: two drew no 3D)", () => {
    const r = resolver({ '@pixi/3d': '/node_modules/@pixi/3d/dist/pixijs-3d.mjs', 'pixi.js': 'https://esm.sh/pixi.js' });
    const own = pathToFileURL(realpathSync(join(root, 'node_modules/@pixi/3d/dist/pixijs-3d.mjs'))).href;
    expect(r('@pixi/3d', `${page}#pe-module-0`)).toBe(own);
    expect(r('@pixi/3d', pathToFileURL(join(root, 'lib/dist/3d.js')).href)).toBe(own);                 // pixi-effects' own dist/
    expect(r('@pixi/3d', pathToFileURL(join(root, 'node_modules/pixi-effects/dist/3d.js')).href)).toBe(own);   // an installed copy
  });
  it("the rest of what a module that is not the page's imports is Node's: a CDN line (the package Node finds from there), the tool's own files, a package's dependencies", () => {
    const r = resolver({ '@pixi/3d': '/node_modules/@pixi/3d/dist/pixijs-3d.mjs', 'pixi.js': 'https://esm.sh/pixi.js' });
    expect(r('pixi.js', pathToFileURL(join(root, 'lib/dist/index.js')).href)).toBeNull();
    expect(r('@pixi/3d', pathToFileURL(join(root, 'lib/ai/tools/native/run.mjs')).href)).toBeNull();
    expect(r('@pixi/3d', 'file:///somewhere/else/script.mjs')).toBeNull();
    expect(r('@pixi/3d', pathToFileURL(join(root, 'node_modules/@pixi/3d/node_modules/x/index.js')).href)).toBe(pathToFileURL(realpathSync(join(root, 'node_modules/@pixi/3d/dist/pixijs-3d.mjs'))).href);
  });
  it("mediabunny loaded by URL (useMediabunny('https://…mediabunny…')): the native stand-in, from any CDN or a node_modules path", () => {
    const r = resolver();
    for (const url of ['https://cdn.jsdelivr.net/npm/mediabunny@1/+esm', 'https://cdn.jsdelivr.net/npm/mediabunny@1.61.3/dist/modules/src/index.js',
      'https://esm.sh/mediabunny@1.61.3', 'https://unpkg.com/mediabunny@1/dist/bundles/mediabunny.mjs', 'http://pixi-effects.local/node_modules/mediabunny/dist/modules/src/index.js']) {
      expect(r(url, pathToFileURL(join(root, 'lib/dist/index.js')).href), url).toBe(MEDIABUNNY_STAND_IN);
    }
    expect(() => r('https://esm.sh/not-mediabunny@1', `${page}#pe-module-0`)).toThrow(/cannot load the module/);
  });
  it("a CDN line, found by Node's own resolver from pixi-effects' folder (the hook's next step, in this thread or the loader's): no lookup of its own", async () => {
    initialize({ root, pageUrl: page, importMap: { 'pixi.js': 'https://esm.sh/pixi.js' }, inline: [] });
    const asked: any[] = [];
    const sync = hookResolve('pixi.js', { parentURL: `${page}#pe-module-0`, conditions: ['import'] }, (spec: string, ctx: any) => { asked.push([spec, ctx.parentURL]); return { url: 'file:///found/pixi.js' }; });
    expect(sync).toEqual({ url: 'file:///found/pixi.js' });
    expect(asked[0][0]).toBe('pixi.js');
    expect(asked[0][1]).toMatch(/^file:\/\/.*\/package\.json$/);
    const viaPromise = await hookResolve('pixi.js', { parentURL: `${page}#pe-module-0` }, async () => ({ url: 'file:///found/async.js' }));
    expect(viaPromise).toEqual({ url: 'file:///found/async.js' });
    const missing = () => { const e: any = new Error('Cannot find package'); e.code = 'ERR_MODULE_NOT_FOUND'; return e; };
    expect(() => hookResolve('pixi.js', { parentURL: `${page}#pe-module-0` }, () => { throw missing(); })).toThrow(/native rendering needs pixi.js installed beside pixi-effects/);
    await expect(hookResolve('pixi.js', { parentURL: `${page}#pe-module-0` }, async () => { throw missing(); })).rejects.toThrow(/native rendering needs pixi.js installed/);
  });
  it("what the page does not decide is left to Node: a name its map does not list, imported by a package; relative imports of a package's files; a package's node: imports", () => {
    const r = resolver({ 'pixi.js': 'https://esm.sh/pixi.js' });
    expect(r('earcut', pathToFileURL(join(root, 'node_modules/pixi.js/lib/index.mjs')).href)).toBeNull();
    expect(r('./x.js', 'file:///installed/pixi-effects/index.js')).toBeNull();
    expect(r('node:fs', 'file:///installed/pixi-effects/index.js')).toBeNull();
  });
  it("the page's own modules get only what a browser gives them: no node: module, no file: URL, not through the import map either", () => {
    const r = resolver({ fs: 'node:fs', secret: 'file:///etc/hosts' });
    for (const [spec, shown] of [['node:fs', 'node:fs'], ['node:child_process', 'node:child_process'], ['file:///etc/hosts', 'file:///etc/hosts'], ['fs', 'node:fs'], ['secret', 'file:///etc/hosts']]) {
      expect(() => r(spec, `${page}#pe-module-0`), spec).toThrow(`the page's module /site/index.html imports ${shown}, which a browser cannot load: a page has only what a browser gives it`);
    }
    expect(r('data:text/javascript,export default 1', `${page}#pe-module-0`)).toBe('data:text/javascript,export default 1');
  });
  it('a CDN line whose package is not installed: the install line, naming the package', () => {
    expect(() => resolver({ 'pixi-filters': 'https://esm.sh/pixi-filters@6.1.5' })('pixi-filters', `${page}#pe-module-0`))
      .toThrow('native rendering needs pixi-filters installed beside pixi-effects: npm i -D pixi-effects pixi.js webgpu @napi-rs/canvas pixi-filters');
  });
  it('a bare name the import map does not list: said, as a browser stops there too', () => {
    expect(() => resolver()('lodash', 'http://pixi-effects.local/site/js/main.js')).toThrow(`imports "lodash", which the page's import map has no line for`);
  });
  it('a module from another origin, not through the import map: what to do instead', () => {
    expect(() => resolver()('https://esm.sh/gsap', `${page}#pe-module-0`)).toThrow('native rendering cannot load the module https://esm.sh/gsap from the network: list it in the page\'s import map under its package name and install that package');
  });
  it("a URL page's real address for its own files (an import, an import-map line) is the page origin's", () => {
    const r = makeResolver({ root: join(root), pageUrl: page, importMap: { helpers: 'https://site.example/site/helpers.js' }, resolve: installed, libDir: join(root, 'lib'), siteOrigin: 'https://site.example' });
    expect(r('https://site.example/site/js/main.js?v=1', `${page}#pe-module-0`)).toBe('http://pixi-effects.local/site/js/main.js?v=1');
    expect(r('helpers', `${page}#pe-module-0`)).toBe('http://pixi-effects.local/site/helpers.js');
  });
  it('a path that leaves the root (even with an encoded slash): refused, like a sibling folder whose name starts the same', () => {
    expect(() => resolver()('/site/..%2F..%2Fsecret.js', `${page}#pe-module-0`)).toThrow(/outside the root/);
  });
});

describe('makeLoader', () => {
  const load = () => makeLoader({ root, inline: new Map([[`${page}#pe-module-0`, 'export const inline = true;']]) });
  it('an inline module script: its code', () => { expect(load()(`${page}#pe-module-0`)).toEqual({ format: 'module', source: 'export const inline = true;' }); });
  it('a file on the page origin, its query and hash left out: the file; json as json', () => {
    expect(load()('http://pixi-effects.local/site/js/main.js?v=2#x')).toEqual({ format: 'module', source: 'export const a = 1;' });
    expect(load()('http://pixi-effects.local/site/data.json')).toEqual({ format: 'json', source: '{"n":1}' });
  });
  it('a file that is not there: its address and where it was looked for', () => {
    expect(() => load()('http://pixi-effects.local/site/js/nope.js')).toThrow(/the page's module \/site\/js\/nope\.js was not found \(looked for .*nope\.js\)/);
  });
  it('anything else is left to Node', () => { expect(load()('file:///x.mjs')).toBeNull(); });
  it('a malformed escape in a module address: not found, not a URIError', () => {
    expect(() => load()('http://pixi-effects.local/site/%E0%A4%A.js')).toThrow("the page's module /site/%E0%A4%A.js was not found");
  });
});

describe('makeLoader with a remote (a page given by its URL)', () => {
  it('fetches a missing module from the real origin, and names the URL when it is missing', async () => {
    const site = mkdtempSync(join(tmpdir(), 'native-hooks-site-'));
    mkdirSync(join(site, 'p'));
    writeFileSync(join(site, 'p/index.html'), '<!DOCTYPE html>');
    writeFileSync(join(site, 'p/m.js'), 'export const m = 1;');
    const s = await serveFolder(site);
    const page = await openRemotePage(`${s.origin}/p/`);
    try {
      const load = makeLoader({ root: page.root, remote: page.remote });
      expect(load(`${ORIGIN}/p/m.js`)).toEqual({ format: 'module', source: 'export const m = 1;' });
      expect(() => load(`${ORIGIN}/x.js`)).toThrow(`the page's module /x.js was not found (${s.origin}/x.js answered 404)`);
      expect(load(`${ORIGIN}/p/m.js?v=2`), 'a query: asked of the site').toEqual({ format: 'module', source: 'export const m = 1;' });
      expect(await s.hits('/p/m.js')).toBe(2);
    } finally { page.close(); await s.close(); rmSync(site, { recursive: true, force: true }); }
  }, 30_000);                                                          // two child processes: slow on a busy machine
});
