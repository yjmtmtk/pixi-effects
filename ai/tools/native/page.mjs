/**
 * A pixi-effects page, read for Node: its scripts, import map, canvases and styles, the versions it pins, and how an installed package is
 * found. Where the page's imports go is `hooks.mjs`'s business (a browser fetches the CDN URLs of the import map; Node takes the package of
 * that name installed beside pixi-effects, the copy the library and the shim use). `pixi-effects/controller` (the player bar: buttons, a
 * DOM) is a stub that does nothing.
 */

/** The address a page has when native rendering runs it: `http://pixi-effects.local/<its path under the root>`, as Chrome's render serves it. */
export const ORIGIN = 'http://pixi-effects.local';

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[2] ?? m[3] ?? m[4]) : null;
};

/** The parts of a page native rendering uses, in document order. */
export function readPage(html) {
  const out = { title: '', classicScripts: [], importMap: {}, moduleScripts: [], canvases: [], stylesheets: [], inlineStyles: [] };
  const noComments = html.replace(/<!--[\s\S]*?-->/g, '');
  const title = noComments.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (title) out.title = title[1].trim();
  for (const m of noComments.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const tag = `<script ${m[1]}>`, code = m[2];
    const type = (attr(tag, 'type') ?? '').toLowerCase();
    const src = attr(tag, 'src');
    if (/\snomodule\b/i.test(` ${m[1]}`)) continue;                                   // for browsers without modules: never run
    if (type === 'importmap') {
      try { Object.assign(out.importMap, JSON.parse(code).imports ?? {}); } catch (e) { throw new Error(`the page's import map is not JSON: ${e.message}`); }
    } else if (type === 'module') out.moduleScripts.push(src ? { src } : { code });
    else if (type === '' || type === 'text/javascript' || type === 'application/javascript') out.classicScripts.push(src ? { src } : code);
  }
  for (const m of noComments.matchAll(/<canvas\b([^>]*)>/gi)) {
    const tag = `<canvas ${m[1]}>`;
    const id = attr(tag, 'id');
    if (id) out.canvases.push({ id, width: Number(attr(tag, 'width') ?? 300), height: Number(attr(tag, 'height') ?? 150) });
  }
  for (const m of noComments.matchAll(/<link\b([^>]*)>/gi)) {
    const tag = `<link ${m[1]}>`;
    if ((attr(tag, 'rel') ?? '').toLowerCase() === 'stylesheet' && attr(tag, 'href')) out.stylesheets.push(attr(tag, 'href'));
  }
  for (const m of noComments.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) out.inlineStyles.push(m[1]);
  return out;
}

/** The versions of pixi-effects and pixi.js the page's import map pins (`…/pixi-effects@1.9.0/…`), where it pins one. */
export function pinnedVersions(importMap) {
  const out = {};
  for (const name of ['pixi-effects', 'pixi.js']) {
    const url = importMap[name];
    const m = url && url.match(new RegExp(`${name.replace('.', '\\.')}@(\\d+\\.\\d+\\.\\d+[^/?#]*)`));
    if (m) out[name] = m[1];
  }
  return out;
}

/** A module whose `Controller` takes anything and does nothing: the player bar has nothing to show in Node. */
export const CONTROLLER_STUB = 'data:text/javascript,' + encodeURIComponent(
  "export class Controller { constructor() { return new Proxy(this, { get: (t, k) => (typeof k === 'symbol' || k === 'then' ? undefined : (k in t ? t[k] : () => undefined)) }); } }",
).replace(/'/g, '%27');

/** The URL of an installed package's module, resolved as pixi-effects resolves it (from this file); null when it is not installed. */
export function resolveInstalled(spec) {
  try { return import.meta.resolve(spec); }
  catch (e) {
    if (e && (e.code === 'ERR_MODULE_NOT_FOUND' || e.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED')) return null;
    throw e;
  }
}

/** '@scope/name/sub' → '@scope/name'; 'name/sub' → 'name'. */
export const packageOf = (spec) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
