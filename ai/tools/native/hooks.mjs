/**
 * Where the page's module imports go in Node: a module loader hook that does what Chrome does with the page's import map and its address.
 * Every module of the page (an inline module script, one given by `src`, one imported by another) has an address on the page's origin,
 * `http://pixi-effects.local/<path under the root>`, so relative and root-relative imports, a query, and `new URL('a.png', import.meta.url)`
 * mean what they mean in the browser. A bare name goes through the import map: a line pointing at a CDN becomes the package of that name
 * installed beside pixi-effects (the copy the library and the shim use: one pixi.js); a line pointing at the page's own files is that file.
 * Files of an installed package (anything in a node_modules folder, pixi-effects' own dist/) are given by their file: URL, so Node
 * resolves their relative imports. Their bare imports are Node's too (the package Node finds from there: the same one a CDN line of the
 * page becomes), except a name the page maps to a file of its own, which is that one copy, as in the browser (the library's dist/3d.js
 * importing '@pixi/3d'). What any other module imports (the tool's own files) is Node's. `pixi-effects/controller` (the player bar) is a
 * stub.
 * `mediabunny`, from any importer (the library's own `import('mediabunny')` for a video layer), is the native stand-in (mediabunny.mjs),
 * and so is a URL of the mediabunny package (`useMediabunny('https://cdn.jsdelivr.net/npm/mediabunny@1/+esm')`).
 * A CDN line is found by Node's own resolver from pixi-effects' folder, as the hook's next step: it works in this thread and in the
 * loader's (where a module has no `import.meta.resolve`).
 *
 * `installHooks` registers it in this thread (`module.registerHooks`, Node 22.15+), or off-thread (`module.register`) on an older Node.
 * The same `resolve` / `load` serve both: they never await, and hand Node's own `next…` result back as it comes.
 */
import fs from 'node:fs';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONTROLLER_STUB, ORIGIN, packageOf } from './page.mjs';
import { installLine } from './deps.mjs';
import { ensureFileSync, decodedPath } from './remote.mjs';

export { ORIGIN };

/** pixi-effects' own folder: this file is ai/tools/native/hooks.mjs inside it. */
const LIB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** What `mediabunny` is under --native: frames and sound of a video by ffmpeg. */
export const MEDIABUNNY_STAND_IN = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'mediabunny.mjs')).href;

/** Where a CDN line's package is looked for: from pixi-effects' folder, as the library's own imports find it. */
const LIB_PARENT = pathToFileURL(path.join(LIB_DIR, 'package.json')).href;

/** A URL of the mediabunny package on a CDN or in a node_modules folder (jsDelivr /npm/mediabunny@…, esm.sh, unpkg, skypack). */
const MEDIABUNNY_URL = /^https?:\/\/[^/]+\/(?:npm\/|(?:.*\/)?node_modules\/|(?:v\d+\/)?)?mediabunny(?:@[^/]*)?(?:\/|$|\?)/;

/** Whether `p` is `dir` or inside it (a sibling whose name starts the same is not). */
export function inside(dir, p) {
  const r = path.relative(dir, p);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
}

const isBare = (s) => !/^(\.{0,2}\/|[a-zA-Z][a-zA-Z\d+.-]*:)/.test(s);
const onPage = (url) => typeof url === 'string' && url.startsWith(`${ORIGIN}/`);

/** The file under `root` that an address on the page origin names (its query and hash left out); a path out of the root is refused. */
function fileAt(root, url) {
  const p = decodedPath(new URL(url).pathname);
  if (p === null) throw new Error(`the page's module ${new URL(url).pathname} was not found (its address has a malformed escape)`);
  const file = path.join(root, p);
  if (!inside(root, file)) throw new Error(`the page's module ${new URL(url).pathname} is outside the root (${root}): give --root`);
  return file;
}

/**
 * `resolve(specifier, parentURL)` → the URL the module has; `{ installed: name }` for a CDN line (the package of that name, which the hook
 * finds with Node's resolver); or null to let Node resolve it (an import that is not the page's own).
 * `importMap`: the page's `imports`; `pageUrl`: its address; `libDir`: pixi-effects' folder; `resolve`: how a CDN line's package is found
 * (a URL, or null when it is not installed; by default the `{ installed }` the hook resolves).
 */
/** A file of the library (its dist/) or of an installed package (in a node_modules folder): what a file: URL may name. */
export const isLibraryFile = (file, libDir = LIB_DIR) => inside(path.join(libDir, 'dist'), file) || file.split(path.sep).includes('node_modules');

export function makeResolver({ root, pageUrl, importMap = {}, resolve: resolvePackage = (name) => ({ installed: name }), libDir = LIB_DIR, siteOrigin = null }) {
  const keys = Object.keys(importMap);
  // a URL page's real address for a file of its own site (`siteOrigin`): the page origin's, as a relative address is
  const own = (u) => (siteOrigin && u.origin === siteOrigin ? new URL(u.pathname + u.search + u.hash, `${ORIGIN}/`) : u);
  const lookup = (spec) => {
    if (importMap[spec] !== undefined) return importMap[spec];
    const prefix = keys.filter((k) => k.endsWith('/') && spec.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    return prefix ? importMap[prefix] + spec.slice(prefix.length) : null;
  };
  const library = (file) => isLibraryFile(file, libDir);
  // the page's own modules run in Node but get only what a browser gives a page: no node: module, no file: URL (a page given by its URL is
  // someone's code; a page on disk is held to the same, as a browser holds it)
  const browserOnly = (target, parentURL) => {
    if (target.protocol === 'data:') return target.href;
    throw new Error(`the page's module ${new URL(parentURL).pathname} imports ${target.href}, which a browser cannot load: a page has only what a browser gives it`);
  };
  const fileOfUrl = (url) => { try { return url?.startsWith('file:') ? fileURLToPath(url) : null; } catch { return null; } };
  /** An address on the page origin: the library's and the packages' files by their real file: URL, the page's own by its address. */
  const pageAddress = (url) => {
    const file = fileAt(root, url);
    if (library(file) && fs.existsSync(file)) return pathToFileURL(fs.realpathSync(file)).href;
    return url;
  };
  return function resolve(specifier, parentURL) {
    if (specifier === 'mediabunny' || MEDIABUNNY_URL.test(specifier)) return MEDIABUNNY_STAND_IN;
    if (onPage(specifier)) return pageAddress(specifier);
    if (specifier === 'pixi-effects/controller') return CONTROLLER_STUB;
    if (!onPage(parentURL)) {
      // a module that is not the page's: only the library's and its packages' bare imports of a name the page maps to its own file
      const parentFile = fileOfUrl(parentURL);
      if (!parentFile || !library(parentFile) || !isBare(specifier)) return null;
      const value = lookup(specifier);
      if (value === null) return null;
      const target = new URL(value, pageUrl);
      return target.origin === ORIGIN ? pageAddress(target.href) : null;
    }
    if (isBare(specifier)) {
      const value = lookup(specifier);
      if (value === null) {
        throw new Error(`the page's module ${new URL(parentURL).pathname} imports "${specifier}", which the page's import map has no line for (a browser stops there too): add a line for "${specifier}" to the import map`);
      }
      const target = own(new URL(value, pageUrl));
      if (target.origin === ORIGIN) return pageAddress(target.href);
      if (target.protocol !== 'http:' && target.protocol !== 'https:') return browserOnly(target, parentURL);
      const installed = resolvePackage(specifier);
      if (!installed) throw new Error(installLine([packageOf(specifier)]));
      return installed;
    }
    const target = own(new URL(specifier, parentURL));
    if (target.origin === ORIGIN) return pageAddress(target.href);
    if (target.protocol === 'http:' || target.protocol === 'https:') {
      throw new Error(`native rendering cannot load the module ${target.href} from the network: list it in the page's import map under its package name and install that package (npm i -D <name>), or render without --native`);
    }
    return browserOnly(target, parentURL);
  };
}

/**
 * `load(url)` → `{ format, source }` for a module of the page (inline code from `inline`, a file under `root`), or null for Node.
 * `remote` (a page given by its URL: `{ base, root }`, see remote.mjs): a module not in the mirror yet is downloaded from the site first,
 * within `timeoutMs` (a number, or a function that says the time left).
 */
export function makeLoader({ root, inline = new Map(), remote = null, timeoutMs = 60000 }) {
  return function load(url) {
    if (!onPage(url)) return null;
    if (inline.has(url)) return { format: 'module', source: inline.get(url) };
    let file;
    if (remote) {
      // the module and its query asked of the site (a query is a module of its own there too), within the time left and at most a minute
      const { pathname, search } = new URL(url);
      const got = ensureFileSync(remote, pathname + search, { timeoutMs: Math.min(60000, typeof timeoutMs === 'function' ? timeoutMs() : timeoutMs) });
      const at = `${remote.base.replace(/\/+$/, '')}/${pathname.replace(/^\/+/, '')}${search}`;
      if (got.status === 'timed out') throw new Error(`timed out: the page's module ${pathname} did not come from ${at}`);
      if (!got.ok) throw new Error(`the page's module ${decodedPath(pathname) ?? pathname} was not found (${typeof got.status === 'number' ? `${at} answered ${got.status}` : `${at} could not be loaded: ${got.status}`})`);
      file = got.file;
    } else file = fileAt(root, url);
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) throw new Error(`the page's module ${new URL(url).pathname} was not found (looked for ${file})`);
    return { format: file.endsWith('.json') ? 'json' : 'module', source: fs.readFileSync(file, 'utf8') };
  };
}

// ── the hooks Node calls (in this thread or the loader's)
let resolver = null;
let loader = null;

/** `data`: `{ root, pageUrl, importMap, inline: [[url, code], …], remote?: { base, root }, deadline?: epoch ms }`. */
export function initialize(data) {
  resolver = makeResolver({ root: data.root, pageUrl: data.pageUrl, importMap: data.importMap, siteOrigin: data.remote ? new URL(data.remote.base).origin : null });
  const deadline = data.deadline ?? null;
  loader = makeLoader({ root: data.root, inline: new Map(data.inline), remote: data.remote ?? null, timeoutMs: deadline ? () => Math.max(1000, deadline - Date.now()) : 60000 });
}

export function resolve(specifier, context, nextResolve) {
  const found = resolver?.(specifier, context.parentURL) ?? null;
  if (found === null) return nextResolve(specifier, context);
  if (typeof found === 'string') return { url: found, shortCircuit: true };
  // a CDN line: the package Node finds from pixi-effects' folder (sync in this thread, a promise in the loader's)
  const notInstalled = (e) => {
    if (e && (e.code === 'ERR_MODULE_NOT_FOUND' || e.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED')) throw new Error(installLine([packageOf(found.installed)]));
    throw e;
  };
  let r;
  try { r = nextResolve(found.installed, { ...context, parentURL: LIB_PARENT }); } catch (e) { notInstalled(e); }
  return r && typeof r.then === 'function' ? r.then((x) => x, notInstalled) : r;
}

export function load(url, context, nextLoad) {
  const r = loader?.(url) ?? null;
  return r === null ? nextLoad(url, context) : { ...r, shortCircuit: true };
}

/**
 * Register the hooks for this process. `mode`: 'auto' (in-thread where Node has `registerHooks`), or 'register' (off-thread, as on an
 * older Node; `PE_NATIVE_HOOKS=register` asks for it). Returns a function that removes them where Node can.
 */
export function installHooks(data, mode = process.env.PE_NATIVE_HOOKS === 'register' ? 'register' : 'auto') {
  if (mode === 'auto' && typeof module.registerHooks === 'function') {
    initialize(data);
    const handle = module.registerHooks({ resolve, load });
    return () => handle.deregister();
  }
  if (typeof module.register !== 'function') throw new Error(`native rendering needs Node 20.6 or later (module hooks); this is ${process.version}`);
  module.register(import.meta.url, { data });
  return () => {};
}
