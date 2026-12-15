/**
 * A pixi-effects page, read for Node. A browser takes the page's import map and fetches the CDN URLs in it; Node cannot import those, so
 * every name the map lists is pointed at the package of that name installed beside pixi-effects (the same copy the library itself and the
 * native shim import: one pixi.js, not two). `pixi-effects/controller` (the player bar: buttons, a DOM) becomes a stub that does nothing.
 * The rewritten module script is written beside the page, so its relative imports and asset paths resolve as they do in the browser.
 */
import fs from 'node:fs';
import path from 'node:path';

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
const packageOf = (spec) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');

/**
 * Point the import specifiers of `code` that the import map names at `resolve(spec)` (null: not installed, listed in `missing`).
 * Static `import … from 'x'`, `import 'x'`, `export … from 'x'` and `import('x')` are found by reading the code token by token, so a name
 * inside a string or a comment is left alone.
 */
export function rewriteSpecifiers(code, map, resolve) {
  const keys = Object.keys(map);
  const mapped = (spec) => keys.some((k) => spec === k || (k.endsWith('/') && spec.startsWith(k)));
  const missing = [];
  let out = '';
  let i = 0;
  const prev = [];                                    // the last significant tokens of the code
  const stack = [];                                   // template literals open around the code: the brace depth where each `${` started
  let depth = 0;
  const push = (t) => { prev.push(t); if (prev.length > 3) prev.shift(); };
  const readString = (q) => {                         // from the quote at i to its closing quote; returns the text inside
    let j = i + 1, s = '';
    while (j < code.length && code[j] !== q) { if (code[j] === '\\') { s += code[j] + code[j + 1]; j += 2; } else s += code[j++]; }
    return { s, end: j + 1 };
  };
  const readTemplate = (from) => {                    // a template literal's text from `from` to its end or to a `${`
    let j = from;
    while (j < code.length) {
      if (code[j] === '\\') { j += 2; continue; }
      if (code[j] === '`') return { end: j + 1, open: false };
      if (code[j] === '$' && code[j + 1] === '{') return { end: j + 2, open: true };
      j++;
    }
    return { end: j, open: false };
  };
  while (i < code.length) {
    const c = code[i];
    if (c === '/' && code[i + 1] === '/') { const e = code.indexOf('\n', i); const end = e < 0 ? code.length : e; out += code.slice(i, end); i = end; continue; }
    if (c === '/' && code[i + 1] === '*') { const e = code.indexOf('*/', i + 2); const end = e < 0 ? code.length : e + 2; out += code.slice(i, end); i = end; continue; }
    if (c === '"' || c === "'") {
      const { s, end } = readString(c);
      const isSpec = prev[prev.length - 1] === 'from' || prev[prev.length - 1] === 'import' || (prev[prev.length - 1] === '(' && prev[prev.length - 2] === 'import');
      if (isSpec && mapped(s)) {
        const target = s === 'pixi-effects/controller' ? CONTROLLER_STUB : resolve(s);
        if (target === null) { const p = packageOf(s); if (!missing.includes(p)) missing.push(p); out += code.slice(i, end); }
        else out += c + target + c;
      } else out += code.slice(i, end);
      push('"');
      i = end;
      continue;
    }
    if (c === '`') { const t = readTemplate(i + 1); out += code.slice(i, t.end); if (t.open) { stack.push(depth); depth++; } i = t.end; push('`'); continue; }
    if (c === '{') { depth++; out += c; i++; push(c); continue; }
    if (c === '}') {
      depth--;
      if (stack.length && stack[stack.length - 1] === depth) { stack.pop(); const t = readTemplate(i + 1); out += code.slice(i, t.end); if (t.open) { stack.push(depth); depth++; } i = t.end; push('`'); continue; }
      out += c; i++; push(c); continue;
    }
    if (/[A-Za-z_$]/.test(c)) { let j = i; while (j < code.length && /[\w$]/.test(code[j])) j++; push(code.slice(i, j)); out += code.slice(i, j); i = j; continue; }
    if (/\s/.test(c)) { out += c; i++; continue; }
    push(c); out += c; i++;
  }
  return { code: out, missing };
}

/** Write a rewritten module script beside the page (hidden, named for this process) and return its path; the caller removes it. */
export function writeEntry(pageFile, code, index) {
  const file = path.join(path.dirname(pageFile), `.${path.basename(pageFile)}.native-${process.pid}-${index}.mjs`);
  fs.writeFileSync(file, code);
  return file;
}
