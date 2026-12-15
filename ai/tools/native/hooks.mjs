/**
 * Where the page's module imports go in Node: a module loader hook that does what Chrome does with the page's import map and its address.
 * Every module of the page (an inline module script, one given by `src`, one imported by another) has an address on the page's origin,
 * `http://pixi-effects.local/<path under the root>`, so relative and root-relative imports, a query, and `new URL('a.png', import.meta.url)`
 * mean what they mean in the browser. A bare name goes through the import map: a line pointing at a CDN becomes the package of that name
 * installed beside pixi-effects (the copy the library and the shim use: one pixi.js); a line pointing at the page's own files is that file.
 * Files of an installed package (anything in a node_modules folder, pixi-effects' own dist/) are given by their file: URL, so Node
 * resolves their relative imports; their bare imports go through the page's import map as well, as every module's do in the browser, so a
 * package the page maps to a file of its own is that one copy (a name the map does not list is Node's to resolve). `pixi-effects/controller`
 * (the player bar) is a stub.
 * `mediabunny`, from any importer (the library's own `import('mediabunny')` for a video layer), is the native stand-in (mediabunny.mjs).
 *
 * `installHooks` registers it in this thread (`module.registerHooks`, Node 22.15+), or off-thread (`module.register`) on an older Node.
 * The same `resolve` / `load` serve both: they never await, and hand Node's own `next…` result back as it comes.
 */
import fs from 'node:fs';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONTROLLER_STUB, ORIGIN, packageOf, resolveInstalled } from './page.mjs';
import { installLine } from './deps.mjs';

export { ORIGIN };

/** pixi-effects' own folder: this file is ai/tools/native/hooks.mjs inside it. */
const LIB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** What `mediabunny` is under --native: frames and sound of a video by ffmpeg. */
export const MEDIABUNNY_STAND_IN = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'mediabunny.mjs')).href;

/** Whether `p` is `dir` or inside it (a sibling whose name starts the same is not). */
export function inside(dir, p) {
  const r = path.relative(dir, p);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
}

const isBare = (s) => !/^(\.{0,2}\/|[a-zA-Z][a-zA-Z\d+.-]*:)/.test(s);
const onPage = (url) => typeof url === 'string' && url.startsWith(`${ORIGIN}/`);

/** The file under `root` that an address on the page origin names (its query and hash left out); a path out of the root is refused. */
function fileAt(root, url) {
  const file = path.join(root, decodeURIComponent(new URL(url).pathname));
  if (!inside(root, file)) throw new Error(`the page's module ${new URL(url).pathname} is outside the root (${root}): give --root`);
  return file;
}

/**
 * `resolve(specifier, parentURL)` → the URL the module has, or null to let Node resolve it (an import that is not the page's own).
 * `importMap`: the page's `imports`; `pageUrl`: its address; `resolve`: how an installed package is found; `libDir`: pixi-effects' folder.
 */
export function makeResolver({ root, pageUrl, importMap = {}, resolve: resolvePackage = resolveInstalled, libDir = LIB_DIR }) {
  const keys = Object.keys(importMap);
  const lookup = (spec) => {
    if (importMap[spec] !== undefined) return importMap[spec];
    const prefix = keys.filter((k) => k.endsWith('/') && spec.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    return prefix ? importMap[prefix] + spec.slice(prefix.length) : null;
  };
  const library = (file) => inside(path.join(libDir, 'dist'), file) || file.split(path.sep).includes('node_modules');
  /** An address on the page origin: the library's and the packages' files by their real file: URL, the page's own by its address. */
  const pageAddress = (url) => {
    const file = fileAt(root, url);
    if (library(file) && fs.existsSync(file)) return pathToFileURL(fs.realpathSync(file)).href;
    return url;
  };
  let finding = false;     // finding an installed package resolves through Node, which comes back here: that inner call is Node's own
  const installedPackage = (spec) => { finding = true; try { return resolvePackage(spec); } finally { finding = false; } };
  return function resolve(specifier, parentURL) {
    if (finding) return null;
    if (onPage(specifier)) return pageAddress(specifier);
    if (specifier === 'mediabunny') return MEDIABUNNY_STAND_IN;
    if (specifier === 'pixi-effects/controller') return CONTROLLER_STUB;
    if (!onPage(parentURL)) {
      // an installed package's own imports: a bare name the page's map lists goes where the map says, as in the browser (the library's
      // dist/3d.js importing '@pixi/3d' gets the page's copy, not a second one); anything else is Node's to resolve
      if (!isBare(specifier) || lookup(specifier) === null) return null;
    }
    if (isBare(specifier)) {
      const value = lookup(specifier);
      if (value === null) {
        throw new Error(`the page's module ${new URL(parentURL).pathname} imports "${specifier}", which the page's import map has no line for (a browser stops there too): add a line for "${specifier}" to the import map`);
      }
      const target = new URL(value, pageUrl);
      if (target.origin === ORIGIN) return pageAddress(target.href);
      const installed = installedPackage(specifier);
      if (!installed) throw new Error(installLine([packageOf(specifier)]));
      return installed;
    }
    const target = new URL(specifier, parentURL);
    if (target.origin === ORIGIN) return pageAddress(target.href);
    if (target.protocol === 'http:' || target.protocol === 'https:') {
      throw new Error(`native rendering cannot load the module ${target.href} from the network: list it in the page's import map under its package name and install that package (npm i -D <name>), or render without --native`);
    }
    return target.href;
  };
}

/** `load(url)` → `{ format, source }` for a module of the page (inline code from `inline`, a file under `root`), or null for Node. */
export function makeLoader({ root, inline = new Map() }) {
  return function load(url) {
    if (!onPage(url)) return null;
    if (inline.has(url)) return { format: 'module', source: inline.get(url) };
    const file = fileAt(root, url);
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) throw new Error(`the page's module ${new URL(url).pathname} was not found (looked for ${file})`);
    return { format: file.endsWith('.json') ? 'json' : 'module', source: fs.readFileSync(file, 'utf8') };
  };
}

// ── the hooks Node calls (in this thread or the loader's)
let resolver = null;
let loader = null;

/** `data`: `{ root, pageUrl, importMap, inline: [[url, code], …] }`. */
export function initialize(data) {
  resolver = makeResolver({ root: data.root, pageUrl: data.pageUrl, importMap: data.importMap });
  loader = makeLoader({ root: data.root, inline: new Map(data.inline) });
}

export function resolve(specifier, context, nextResolve) {
  const url = resolver?.(specifier, context.parentURL) ?? null;
  return url === null ? nextResolve(specifier, context) : { url, shortCircuit: true };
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
