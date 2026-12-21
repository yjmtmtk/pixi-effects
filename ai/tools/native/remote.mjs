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
import { inside } from './hooks.mjs';

/** Node's own fetch, taken before the shim puts the page's in its place. */
const nodeFetch = globalThis.fetch.bind(globalThis);

const HTML = new Set(['text/html', 'application/xhtml+xml']);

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
  if (type && !HTML.has(type)) throw new Error(`the page ${url} answered ${type}, not HTML: give the address of the page itself`);
  const final = new URL(res.url || url);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pe-native-url-')));
  let pathname = decodeURIComponent(final.pathname);
  if (pathname.endsWith('/')) pathname += 'index.html';
  const pagePath = path.join(root, pathname);
  const close = () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* gone */ } };
  try {
    if (!inside(root, pagePath)) throw new Error(`the page ${url} has a path that leaves its site`);
    fs.mkdirSync(path.dirname(pagePath), { recursive: true });
    fs.writeFileSync(pagePath, Buffer.from(await res.arrayBuffer()));
  } catch (e) { close(); throw e; }
  return { root, pagePath, query: final.search.replace(/^\?/, ''), remote: { base: `${final.origin}/`, root }, close };
}

/** The file in the mirror and the URL on the site for a path on the page's origin (`/dir/a.png`, as a URL's pathname), or null when the path leaves the mirror. */
function where(remote, pathname) {
  const file = path.join(remote.root, decodeURIComponent(pathname));
  if (!inside(remote.root, file)) return null;
  return { file, url: new URL(pathname.replace(/^\/+/, ''), remote.base).href };
}

/** Bytes written whole: a reader never sees half a file. */
function writeWhole(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.part-${process.pid}-${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(part, bytes);
  fs.renameSync(part, file);
}

const downloading = new Map();

/**
 * Make sure the mirror holds `pathname`: download it from the site when it is not there yet (one download for calls at the same time).
 * Returns `{ ok, status }`: `ok: false` with the site's status, or the error's message, or `'outside'` for a path that leaves the mirror.
 */
export async function ensureFile(remote, pathname, { fetch = nodeFetch, signal } = {}) {
  const w = where(remote, pathname);
  if (!w) return { ok: false, status: 'outside' };
  if (fs.existsSync(w.file)) return { ok: true, status: 200 };
  if (!downloading.has(w.file)) {
    const job = (async () => {
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            const res = await fetch(w.url, { signal });
            if (!res.ok) return { ok: false, status: res.status };
            writeWhole(w.file, Buffer.from(await res.arrayBuffer()));
            return { ok: true, status: 200 };
          } catch (e) {
            // a dropped connection (a reused keep-alive socket the server closed, a busy server) is tried once more; an abort is not
            if (attempt > 0 || e?.name === 'AbortError' || e?.name === 'TimeoutError') return { ok: false, status: String(e?.cause?.code ?? e?.message ?? e) };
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
const [url, file] = process.argv.slice(1);
let res;
try { res = await fetch(url); } catch (e) { process.stdout.write(String(e && e.cause && e.cause.code || e && e.message || e)); process.exit(3); }
if (!res.ok) { process.stdout.write(String(res.status)); process.exit(2); }
const bytes = Buffer.from(await res.arrayBuffer());
fs.mkdirSync(path.dirname(file), { recursive: true });
const part = file + '.part-' + process.pid;
fs.writeFileSync(part, bytes);
fs.renameSync(part, file);
`;

/** `ensureFile`, without waiting on the event loop: for Node's module hooks, which cannot. `timeoutMs` bounds the download. */
export function ensureFileSync(remote, pathname, { timeoutMs = 60000 } = {}) {
  const w = where(remote, pathname);
  if (!w) return { ok: false, status: 'outside' };
  if (fs.existsSync(w.file)) return { ok: true, status: 200 };
  const until = Date.now() + timeoutMs;
  for (let attempt = 0; ; attempt++) {
    try {
      execFileSync(process.execPath, ['--input-type=module', '-e', DOWNLOAD, w.url, w.file], {
        timeout: Math.max(1, Math.round(until - Date.now())), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '' },
      });
      return { ok: true, status: 200 };
    } catch (e) {
      if (e?.code === 'ETIMEDOUT' || (e?.signal && e.status === null)) return { ok: false, status: 'timed out' };
      const said = String(e?.stdout ?? '').trim();
      if (e?.status === 2 && /^\d+$/.test(said)) return { ok: false, status: Number(said) };
      // a dropped connection is tried once more, as ensureFile does, while there is time
      if (e?.status === 3 && attempt === 0 && until - Date.now() > 500) continue;
      return { ok: false, status: said || String(e?.message ?? e) };
    }
  }
}
