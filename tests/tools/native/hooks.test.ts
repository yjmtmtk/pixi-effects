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

const { makeResolver, makeLoader, ORIGIN, MEDIABUNNY_STAND_IN } = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/hooks.mjs')).href);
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
  it("an installed package's bare import goes through the page's import map too, as in Chrome: one copy of a package the page maps to a file", () => {
    // the page maps @pixi/3d to a file of its own; the library's dist/3d.js imports '@pixi/3d': the same file (two copies drew no 3D)
    const r = resolver({ '@pixi/3d': '/node_modules/@pixi/3d/dist/pixijs-3d.mjs', 'pixi.js': 'https://esm.sh/pixi.js' });
    const own = pathToFileURL(realpathSync(join(root, 'node_modules/@pixi/3d/dist/pixijs-3d.mjs'))).href;
    expect(r('@pixi/3d', `${page}#pe-module-0`)).toBe(own);
    expect(r('@pixi/3d', 'file:///installed/pixi-effects/dist/3d.js')).toBe(own);
    expect(r('pixi.js', 'file:///installed/pixi-effects/index.js')).toBe('file:///installed/pixi.js/index.js');   // a CDN line: the installed package
  });
  it('finding an installed package (which resolves through Node, and so through this hook) does not come back into the map', () => {
    let r: any;
    const reentrant = (spec: string) => (r(spec, 'file:///installed/pixi-effects/ai/tools/native/page.mjs') ?? `file:///installed/${spec}/index.js`);
    r = makeResolver({ root: join(root), pageUrl: page, importMap: { 'pixi.js': 'https://esm.sh/pixi.js' }, resolve: reentrant, libDir: join(root, 'lib') });
    expect(r('pixi.js', 'file:///installed/@pixi/3d/index.mjs')).toBe('file:///installed/pixi.js/index.js');
  });
  it("what the page does not decide is left to Node: a name its map does not list, imported by a package; relative imports of a package's files; node: URLs", () => {
    const r = resolver({ 'pixi.js': 'https://esm.sh/pixi.js' });
    expect(r('earcut', 'file:///installed/pixi.js/index.js')).toBeNull();
    expect(r('./x.js', 'file:///installed/pixi-effects/index.js')).toBeNull();
    expect(r('node:fs', `${page}#pe-module-0`)).toBe('node:fs');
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
});
