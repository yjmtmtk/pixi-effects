#!/usr/bin/env node
/**
 * pixi-effects sounds — the recorded instruments of `music` (the `pixi-effects-sounds` package: General MIDI instruments and drum kits).
 *
 *   npx pixi-effects sounds list [word]                    the recordings by family, with the size of each file (a word filters them)
 *   npx pixi-effects sounds fetch <page.html> [--out dir]  saves the recordings the page's music uses next to it (./sounds/), for a page that works offline
 *   npx pixi-effects sounds fetch <name> … [--out dir]     the same for recordings named on the command line
 *
 * Both read pixi-effects-sounds from jsDelivr, or from --from (a folder or URL holding catalog.json, gm/, kits/). After a fetch the page passes
 * init({ sounds: './sounds/' }). A page is loaded in the headless Chrome that `check` uses; its requests for recordings are answered from the
 * source, so it works whatever its own `sounds` says (even a folder that is not there yet).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readArgs, helpText, nearest, missing, exitWith, UsageError } from './args.mjs';
import { findChrome, findRoot, serve, launchChrome, sleep } from './check.mjs';

/** The version of `pixi-effects-sounds` this package reads (the library's SOUNDS_VERSION; a test keeps them equal). */
export const SOUNDS_VERSION = '1.0.0';
export const DEFAULT_SOUNDS = `https://cdn.jsdelivr.net/npm/pixi-effects-sounds@${SOUNDS_VERSION}/`;
const FAMILIES = ['keyboard', 'guitar', 'bass', 'strings', 'brass', 'wind', 'other'];

export const SPEC = {
  name: 'sounds', usage: 'list [word] | fetch <page.html | name …> [options]',
  about: 'the recorded instruments of music: list them with their sizes, or save the ones a page uses next to it (then init({ sounds: \'./sounds/\' }))',
  options: [
    { flag: '--out', short: '-o', value: 'DIR', help: 'fetch: the folder to write (default: sounds/ beside the page, or ./sounds/)' },
    { flag: '--from', value: 'SOURCE', help: `a folder or URL holding catalog.json, gm/ and kits/ (default ${DEFAULT_SOUNDS})` },
    { flag: '--timeout', value: 'S', help: 'fetch <page.html>: seconds to wait for the page (default 90)' },
  ],
};

const isUrl = (s) => /^https?:\/\//i.test(s);
const join = (base, rel) => (isUrl(base) ? new URL(rel, base.endsWith('/') ? base : `${base}/`).href : path.join(base, rel));

/** A file of the source, as bytes. */
async function read(from, rel) {
  const where = join(from, rel);
  if (!isUrl(from)) {
    if (!fs.existsSync(where)) throw new Error(`${where} is not there (--from names a folder holding catalog.json, gm/ and kits/)`);
    return fs.readFileSync(where);
  }
  let res;
  try { res = await fetch(where); } catch (e) { throw new Error(`could not download ${where} (${e.message}): check the network, or pass --from <folder>`); }
  if (!res.ok) throw new Error(`could not download ${where} (HTTP ${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

/** Where a catalogue entry may point: a file of its own folder, never a path that climbs out (the library checks the same). */
const FILE_PATTERN = /^(gm|kits)\/[a-z0-9-]+\.sf3$/;
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isEntry = (v) => isObject(v) && typeof v.file === 'string' && FILE_PATTERN.test(v.file) && typeof v.program === 'number' && typeof v.bytes === 'number';

export async function readCatalog(from) {
  let catalog = null;
  try { catalog = JSON.parse((await read(from, 'catalog.json')).toString('utf8')); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  const ok = isObject(catalog) && typeof catalog.version === 'string' && isObject(catalog.instruments) && isObject(catalog.kits)
    && Object.values(catalog.instruments).every(isEntry) && Object.values(catalog.kits).every(isEntry);
  if (!ok) throw new Error(`${join(from, 'catalog.json')} is not a pixi-effects-sounds catalogue`);
  return catalog;
}

export const size = (bytes) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The lines of `sounds list`. */
export function listLines(catalog, word = '') {
  const w = word.toLowerCase();
  const match = (name) => !w || name.includes(w);
  const lines = [];
  let instruments = 0, kits = 0, bytes = 0;
  for (const family of FAMILIES) {
    const names = Object.keys(catalog.instruments).filter((n) => (catalog.instruments[n].family ?? 'other') === family && match(n));
    if (!names.length) continue;
    lines.push(family);
    for (const n of names) { lines.push(`  ${n.padEnd(28)} ${size(catalog.instruments[n].bytes)}`); instruments++; bytes += catalog.instruments[n].bytes; }
  }
  const kitNames = Object.keys(catalog.kits).filter(match);
  if (kitNames.length) {
    lines.push('kits');
    for (const n of kitNames) { lines.push(`  ${n.padEnd(28)} ${size(catalog.kits[n].bytes)}`); kits++; bytes += catalog.kits[n].bytes; }
  }
  lines.push(`${plural(instruments + kits, 'recording')} (${plural(instruments, 'instrument')}, ${plural(kits, 'kit')}), ${(bytes / 1e6).toFixed(2)} MB · pixi-effects-sounds ${catalog.version}`);
  return { lines, count: instruments + kits };
}

/** The file of a recording by name (an instrument or a kit), or null. */
const entryOf = (catalog, name) => (Object.hasOwn(catalog.instruments, name) ? catalog.instruments[name] : Object.hasOwn(catalog.kits, name) ? catalog.kits[name] : null);

/** The recordings a page's music uses: the page is loaded and its requests for recordings are answered from `from` (and recorded). */
export async function pageRecordings(page, from, catalog, timeoutSeconds = 90) {
  const chrome = findChrome();
  if (!chrome) throw new Error('fetch <page.html> loads the page in Chrome, and none was found (set CHROME_PATH, or name the recordings: sounds fetch acoustic-grand-piano …)');
  const file = path.resolve(page);
  if (!fs.existsSync(file)) throw new Error(`${page} is not there`);
  const root = findRoot(path.dirname(file));
  const { server, port } = await serve(root);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-sounds-'));
  const names = new Set();
  let proc;
  try {
    const launched = await launchChrome(chrome, profile);
    proc = launched.proc;
    const cdp = launched.cdp;
    cdp.on(async (msg) => {
      if (msg.method !== 'Fetch.requestPaused') return;
      const { requestId, request } = msg.params;
      const m = /\/(gm|kits)\/([^/?#]+)\.sf3(?:[?#].*)?$/.exec(request.url);
      try {
        let body;
        if (/\/catalog\.json(?:[?#].*)?$/.test(request.url)) body = Buffer.from(JSON.stringify(catalog));
        else if (m && entryOf(catalog, m[2])) { names.add(m[2]); body = await read(from, entryOf(catalog, m[2]).file); }
        if (!body) { await cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 404, body: '' }); return; }
        await cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/octet-stream' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: body.toString('base64') });
      } catch { await cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 404, body: '' }).catch(() => {}); }
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*catalog.json*' }, { urlPattern: '*.sf3*' }] });
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/${path.relative(root, file).split(path.sep).map(encodeURIComponent).join('/')}` });
    let ready = false;
    for (let i = 0; i < timeoutSeconds * 5 && !ready; i++) {
      ready = await cdp.eval('window.__ready === true').catch(() => false);
      if (!ready) await sleep(200);
    }
    if (!ready) {
      const seen = names.size ? `; it asked for ${[...names].sort().join(', ')} before that, but what it uses is not all known` : '';
      throw new Error(`${page} did not become ready within ${timeoutSeconds} s${seen} (pixi-effects check ${page} says why)`);
    }
  } finally {
    try { proc?.kill(); } catch { /* gone */ }
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* held a moment longer */ }
  }
  return [...names].sort();
}

/** Writes catalog.json and the files of `names` into `out`; the lines to print. */
export async function fetchInto(names, from, catalog, out, relativeTo) {
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'catalog.json'), JSON.stringify(catalog, null, 1));
  const lines = [];
  let bytes = 0;
  for (const name of names) {
    const e = entryOf(catalog, name);
    const data = await read(from, e.file);
    fs.mkdirSync(path.dirname(path.join(out, e.file)), { recursive: true });
    fs.writeFileSync(path.join(out, e.file), data);
    bytes += data.length;
    lines.push(`  ${e.file.padEnd(34)} ${size(data.length)}`);
  }
  let rel = path.relative(relativeTo, out).split(path.sep).join('/');
  rel = rel === '' ? '.' : rel;
  const sounds = rel.startsWith('.') || path.isAbsolute(rel) ? `${rel}/` : `./${rel}/`;
  lines.push(`${plural(names.length, 'file')}, ${(bytes / 1e6).toFixed(2)} MB in ${out}`);
  lines.push(`the page passes: init({ sounds: '${sounds}' })`);
  return lines;
}

export async function main(argv) {
  const line = readArgs(argv, SPEC);
  if (line.help) { console.log(helpText(SPEC)); return 0; }
  const opt = (flag) => line.options.filter((o) => o.flag === flag).pop()?.value;
  const [cmd, ...words] = line.positional;
  const from = opt('--from') ?? DEFAULT_SOUNDS;
  if (!cmd) throw missing(SPEC, 'list or fetch');
  if (cmd === 'list') {
    if (words.length > 1) throw new UsageError(`sounds: list takes one word to filter by (got ${words.length})`);
    const catalog = await readCatalog(from);
    const { lines, count } = listLines(catalog, words[0] ?? '');
    if (!count) {
      const all = [...Object.keys(catalog.instruments), ...Object.keys(catalog.kits)];
      console.error(`pixi-effects sounds: no recording matches "${words[0]}"${nearest(words[0], all) ? `; did you mean "${nearest(words[0], all)}"?` : ''} (pixi-effects sounds list shows them all)`);
      return 1;
    }
    console.log(lines.join('\n'));
    return 0;
  }
  if (cmd === 'fetch') {
    if (!words.length) throw missing(SPEC, 'a page (sounds fetch my-video.html) or the names of recordings (sounds fetch acoustic-grand-piano standard)');
    const catalog = await readCatalog(from);
    const page = words.length === 1 && /\.html?$/i.test(words[0]) ? words[0] : null;
    let names;
    if (page) {
      const t = Number(opt('--timeout') ?? 90);
      if (!(t > 0)) throw new UsageError('sounds: --timeout takes seconds, for example --timeout 120');
      names = await pageRecordings(page, from, catalog, t);
      if (!names.length) { console.log(`${page}: its music uses no recorded instrument, so there is nothing to fetch`); return 0; }
    } else {
      const all = [...Object.keys(catalog.instruments), ...Object.keys(catalog.kits)];
      const unknown = words.filter((w) => !entryOf(catalog, w));
      if (unknown.length) {
        for (const w of unknown) console.error(`pixi-effects sounds: no recording "${w}"${nearest(w, all) ? `; did you mean "${nearest(w, all)}"?` : ''} (pixi-effects sounds list shows them all)`);
        return 1;
      }
      names = [...new Set(words)];
    }
    const base = page ? path.dirname(path.resolve(page)) : process.cwd();
    const out = path.resolve(base, opt('--out') ?? 'sounds');
    console.log((await fetchInto(names, from, catalog, out, base)).join('\n'));
    return 0;
  }
  const guess = nearest(cmd, ['list', 'fetch']);
  throw new UsageError(`sounds: "${cmd}" is not a sounds command${guess ? `; did you mean "${guess}"?` : ''}: list or fetch`);
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(path.resolve(process.argv[1])) === realpathSync(self)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => exitWith(e, 'sounds'));
}
