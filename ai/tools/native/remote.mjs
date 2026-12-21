/**
 * A page given by its URL (`pixi-effects render https://example.com/dir/page.html --native`): the page is written into a temporary root
 * folder, a mirror of its site, and every file the page asks for on its own origin is downloaded into the mirror the first time it is asked
 * for. The page keeps native's own address (`http://pixi-effects.local/<path>`), so everything after this file reads the mirror as it reads
 * a page's folder on disk: relative and root-relative URLs mean what they mean on the real site.
 *
 * `fetch` (the page's) waits for a download with `ensureFile`; Node's in-thread module hooks cannot wait, so the module loader downloads with
 * `ensureFileSync`, a short child Node process. The final URL of the page (after redirects) is the one its files are read from.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { inside } from './hooks.mjs';

/** Node's own fetch, taken before the shim puts the page's in its place. */
const nodeFetch = globalThis.fetch.bind(globalThis);

const HTML = new Set(['text/html', 'application/xhtml+xml']);
/** A raw-file host (raw.githubusercontent.com, jsDelivr's /gh/) answers an .html file as text/plain: taken when it begins as a page does. */
const READS_AS_HTML = /^\s*(<!doctype html|<html[\s>])/i;

/**
 * Fetch the page and make its mirror. Returns `{ root, pagePath, query, remote: { base, root }, close() }`: `pagePath` is the page's file in
 * the mirror (`index.html` for an address that ends in `/`), `query` the final address's query without `?`, `remote.base` its origin with a
 * trailing `/`. Throws a sentence when the page does not load or is not HTML.
 */
export async function openRemotePage(url, { fetch = nodeFetch, signal } = {}) {
  let res;
  try { res = await fetch(url, { signal, redirect: 'follow' }); }
  catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw e;
    throw new Error(`the page ${url} could not be loaded (${e?.cause?.code ?? e?.cause?.message ?? e?.message ?? e})`);
  }
  if (!res.ok) throw new Error(`the page ${url} could not be loaded (${res.status})`);
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const bytes = Buffer.from(await res.arrayBuffer());
  const html = HTML.has(type) || ((!type || type === 'text/plain') && READS_AS_HTML.test(bytes.subarray(0, 1024).toString('utf8')));
  if (!html) throw new Error(`the page ${url} answered ${type || 'no content type'}, not HTML: give the address of the page itself`);
  const final = new URL(res.url || url);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pe-native-url-')));
  const pagePath = mirrorFile(root, final.pathname);
  const close = () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* gone */ } };
  try {
    if (!pagePath) throw new Error(`the page ${url} has a path that leaves its site`);
    fs.mkdirSync(path.dirname(pagePath), { recursive: true });
    fs.writeFileSync(pagePath, bytes);
  } catch (e) { close(); throw e; }
  return { root, pagePath, query: final.search.replace(/^\?/, ''), remote: { base: `${final.origin}/`, root }, close };
}

/** A URL path decoded, or null when its escapes are malformed (no file has that name). */
export function decodedPath(pathname) { try { return decodeURIComponent(pathname); } catch { return null; } }

/**
 * The mirror's file for a path on the page's origin and its query (`search`, with its `?`), or null when the path leaves the mirror or its
 * escapes are malformed. A folder is its index.html; a query gets a file of its own (a hash of it before the extension, which says the type).
 */
export function mirrorFile(root, pathname, search = '') {
  let p = decodedPath(pathname);
  if (p === null) return null;
  if (p.endsWith('/')) p += 'index.html';
  let file = path.join(root, p);
  if (search && search !== '?') {
    const ext = path.extname(file);
    file = `${file.slice(0, file.length - ext.length)}.pe-q-${createHash('sha1').update(search).digest('hex').slice(0, 12)}${ext}`;
  }
  return inside(root, file) ? file : null;
}

/** The file in the mirror and the URL on the site for an address on the page's origin (`/dir/a.png?v=2`: a URL's pathname and query). */
function where(remote, address) {
  const q = address.indexOf('?');
  const pathname = q < 0 ? address : address.slice(0, q), search = q < 0 ? '' : address.slice(q);
  const file = mirrorFile(remote.root, pathname, search);
  if (!file) return null;
  // the site's origin and the path as it is: a path whose first part looks like a scheme (/https:x/…) stays on the site
  return { file, url: `${remote.base.replace(/\/+$/, '')}/${pathname.replace(/^\/+/, '')}${search}` };
}

/** A response's body streamed into `file`, whole or not at all: a reader never sees half a file, a big one is never held in memory. */
async function writeWhole(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.part-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    await pipeline(Readable.fromWeb(body), fs.createWriteStream(part));
    fs.renameSync(part, file);
  } catch (e) { fs.rmSync(part, { force: true }); throw e; }
}

const downloading = new Map();

/**
 * Make sure the mirror holds `address` (a path on the page's origin with its query): download it from the site when it is not there yet
 * (one download for calls at the same time). Returns `{ ok, status, file }`: `ok: false` with the site's status, or the error's message, or
 * `'outside'` for a path that leaves the mirror (or has malformed escapes).
 */
export async function ensureFile(remote, address, { fetch = nodeFetch, signal } = {}) {
  const w = where(remote, address);
  if (!w) return { ok: false, status: 'outside' };
  if (fs.existsSync(w.file)) return { ok: true, status: 200, file: w.file };
  if (!downloading.has(w.file)) {
    const job = (async () => {
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            const res = await fetch(w.url, { signal });
            if (!res.ok) return { ok: false, status: res.status, file: w.file };
            await writeWhole(w.file, res.body ?? new ReadableStream({ start: (c) => c.close() }));
            return { ok: true, status: 200, file: w.file };
          } catch (e) {
            // a dropped connection (a reused keep-alive socket the server closed, a busy server) is tried once more; an abort is not
            if (attempt > 0 || e?.name === 'AbortError' || e?.name === 'TimeoutError') return { ok: false, status: String(e?.cause?.code ?? e?.message ?? e), file: w.file };
            await new Promise((r) => setTimeout(r, 200));
          }
        }
      } finally { downloading.delete(w.file); }
    })();
    downloading.set(w.file, job);
  }
  return downloading.get(w.file);
}

/** The child process that downloads one file: exit 2 with the status for an answer that is not ok, 3 with the message for an error. */
const DOWNLOAD = `
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
const [url, file] = process.argv.slice(1);
const said = (e) => String(e && e.cause && e.cause.code || e && e.message || e);
let res;
try { res = await fetch(url); } catch (e) { process.stdout.write(said(e)); process.exit(3); }
if (!res.ok) { process.stdout.write(String(res.status)); process.exit(2); }
fs.mkdirSync(path.dirname(file), { recursive: true });
const part = file + '.part-' + process.pid;
try { if (res.body) await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part)); else fs.writeFileSync(part, ''); }
catch (e) { fs.rmSync(part, { force: true }); process.stdout.write(said(e)); process.exit(3); }
fs.renameSync(part, file);
`;

/** `ensureFile`, without waiting on the event loop: for Node's module hooks, which cannot. `timeoutMs` bounds the download. */
export function ensureFileSync(remote, address, { timeoutMs = 60000 } = {}) {
  const w = where(remote, address);
  if (!w) return { ok: false, status: 'outside' };
  if (fs.existsSync(w.file)) return { ok: true, status: 200, file: w.file };
  const until = Date.now() + timeoutMs;
  for (let attempt = 0; ; attempt++) {
    try {
      execFileSync(process.execPath, ['--input-type=module', '-e', DOWNLOAD, w.url, w.file], {
        timeout: Math.max(1, Math.round(until - Date.now())), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '' },
      });
      return { ok: true, status: 200, file: w.file };
    } catch (e) {
      if (e?.code === 'ETIMEDOUT') return { ok: false, status: 'timed out', file: w.file };
      if (e?.signal) return { ok: false, status: `stopped (${e.signal})`, file: w.file };   // the download was killed (a Ctrl-C reaches it too)
      const said = String(e?.stdout ?? '').trim();
      if (e?.status === 2 && /^\d+$/.test(said)) return { ok: false, status: Number(said), file: w.file };
      // a dropped connection is tried once more, as ensureFile does, while there is time
      if (e?.status === 3 && attempt === 0 && until - Date.now() > 500) continue;
      return { ok: false, status: said || String(e?.message ?? e), file: w.file };
    }
  }
}
