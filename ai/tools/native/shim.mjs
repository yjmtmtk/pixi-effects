/**
 * The browser a pixi-effects page needs, in Node: Dawn (the `webgpu` package) as `navigator.gpu`, the napi canvas for 2D drawing, images
 * and fonts, our own Web Audio (`audio.mjs`), and a `fetch` that reads the page's files. Started from the 2026-12-01 spike (pixi-server's
 * `container/shim.mjs`): a canvas whose 'webgpu' context renders into a texture we can read back, `copyExternalImageToTexture` for napi
 * images, and PixiJS's DOMAdapter pointed at all of it.
 *
 * The page is given an address of its own, `http://pixi-effects.local/<its path under the root>`, as Chrome's render serves it from a
 * root folder: a relative URL, a root-relative one (`/img/a.png`) and `location` mean what they mean there. A URL on that origin is read
 * from the root folder on disk; any other `http(s):`, `data:` or `blob:` URL is fetched as Node fetches it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveObjectURL } from 'node:buffer';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NodeAudioBuffer, NodeAudioContext, NodeOfflineAudioContext } from './audio.mjs';

import { ORIGIN } from './page.mjs';
import { inside, isLibraryFile } from './hooks.mjs';
import { ensureFile, decodedPath } from './remote.mjs';
export { ORIGIN };
let installed = null;

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.avif': 'image/avif',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.opus': 'audio/ogg', '.aac': 'audio/aac',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.json': 'application/json', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.ktx2': 'image/ktx2', '.sf3': 'application/octet-stream', '.html': 'text/html', '.txt': 'text/plain' };

const notFound = () => new Response('not found', { status: 404, statusText: 'Not Found' });
const fromDisk = (file) => {
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return notFound();
  return new Response(fs.readFileSync(file), { status: 200, headers: { 'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream' } });
};

/**
 * The RGBA bytes of the w × h region at the top left of a canvas, premultiplied or straight as the texture wants them. A premultiplied
 * texture takes the canvas's own pixels, which Skia keeps premultiplied (as Chrome uploads a canvas): no loop, no round trip through
 * straight values. That is only when they are 4 bytes a pixel, row after row, and the canvas is as big as the region; otherwise (and for
 * a straight texture) getImageData's straight pixels, premultiplied here when the texture wants it.
 */
export function canvasPixels(canvas, w, h, premultiplied) {
  if (premultiplied && typeof canvas.data === 'function' && canvas.width >= w && canvas.height >= h) {
    const raw = canvas.data(), stride = canvas.width * 4;
    if (raw && raw.length === stride * canvas.height) {
      if (canvas.width === w) return new Uint8Array(raw.buffer, raw.byteOffset, w * h * 4);
      const data = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) data.set(raw.subarray(y * stride, y * stride + w * 4), y * w * 4);
      return data;
    }
  }
  const straight = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  if (!premultiplied) return straight;
  const data = new Uint8Array(straight.length);
  for (let i = 0; i < straight.length; i += 4) {
    const a = straight[i + 3];
    data[i] = Math.round(straight[i] * a / 255); data[i + 1] = Math.round(straight[i + 1] * a / 255); data[i + 2] = Math.round(straight[i + 2] * a / 255); data[i + 3] = a;
  }
  return data;
}

/** RGBA bytes as BGRA (a new array): a word at a time on a little-endian machine (every one Node runs on here), a byte at a time otherwise. */
const LITTLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
export function swapRedBlue(src) {
  const n = src.length >> 2;
  if (LITTLE && src.byteOffset % 4 === 0) {
    const from = new Uint32Array(src.buffer, src.byteOffset, n), to = new Uint32Array(n);
    for (let i = 0; i < n; i++) { const v = from[i]; to[i] = (v & 0xff00ff00) | ((v >>> 16) & 0xff) | ((v & 0xff) << 16); }
    return new Uint8Array(to.buffer);
  }
  const out = new Uint8Array(src);
  for (let i = 0; i < out.length; i += 4) { const r = out[i]; out[i] = out[i + 2]; out[i + 2] = r; }
  return out;
}

/**
 * A `fetch` for the page: its own origin read from `root`, a file: URL from disk, everything else handed to Node's fetch. `remote` (a page
 * given by its URL, see remote.mjs): a file of the page's origin not in the mirror yet is downloaded from the site first.
 */
export function makeFetch(root, nodeFetch = globalThis.fetch.bind(globalThis), base = () => globalThis.location?.href ?? `${ORIGIN}/`, remote = null, deadline = null) {
  return async function fetch(input, init) {
    // a render's deadline (--timeout) bounds every download of the page as well as the render: a file that never comes ends with it
    if (deadline !== null) {
      const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
      init = { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout };
    }
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let url = new URL(raw, base());
    // a URL page's real address for a file of its own site is the mirror's, as a relative address is
    if (remote && url.origin === new URL(remote.base).origin) url = new URL(url.pathname + url.search, `${ORIGIN}/`);
    if (url.origin === ORIGIN) {
      if (remote) {
        // the site's own answer, as the browser would see it: the file (its query asked of the site too), its status, or a network error
        const got = await ensureFile(remote, url.pathname + url.search, { fetch: nodeFetch, signal: init?.signal });
        if (got.ok) return fromDisk(got.file);
        if (typeof got.status === 'number') return new Response(String(got.status), { status: got.status });
        if (got.status === 'outside') return notFound();
        throw new TypeError(`Failed to fetch ${url.href}: ${got.status}`);
      }
      const p = decodedPath(url.pathname);
      if (p === null) return notFound();
      const file = path.join(root, p.endsWith('/') ? `${p}index.html` : p);
      if (!inside(root, file)) return notFound();
      return fromDisk(file);
    }
    // a file: URL is what `new URL('a.png', import.meta.url)` gives in an installed package's module: read from disk, as its server would
    if (url.protocol === 'file:') {
      // only the library's and the packages' own files (an installed package's new URL(…, import.meta.url)): the page reads its own site
      const file = fileURLToPath(url);
      if (!isLibraryFile(file)) throw new TypeError(`Failed to fetch ${url.href}: a page reads files only from its own site`);
      return fromDisk(file);
    }
    if (url.protocol === 'blob:') {
      const blob = resolveObjectURL(url.href);
      if (!blob) throw new TypeError(`Failed to fetch ${url.href}: the object URL was revoked`);
      return new Response(blob, { status: 200, headers: { 'content-type': blob.type || 'application/octet-stream' } });
    }
    return nodeFetch(url.href, init);
  };
}

/**
 * Install the globals once for this process. `pageFile`: the page; `root`: the folder its root-relative URLs are read from (Chrome's server
 * root); `query`: the page address's query; `canvases`: the page's `<canvas id width height>` elements.
 */
export async function installShim({ webgpu, canvas: napi, pixi, pageFile, root, query = '', canvases = [], remote = null, deadline = null }) {
  if (installed) {
    if (installed.pageFile !== pageFile) throw new Error('native shim already installed');
    return installed.api;
  }
  const { createCanvas, Image, ImageData, Path2D, GlobalFonts, loadImage } = napi;
  const g = globalThis;
  const rel = path.relative(root, pageFile).split(path.sep).join('/');
  const href = `${ORIGIN}/${rel}${query ? `?${query.replace(/^\?/, '')}` : ''}`;

  // ── WebGPU (Dawn): a CPU-only machine has only a software adapter, handed out to forceFallbackAdapter alone
  Object.assign(g, webgpu.globals);
  const gpu = webgpu.create((process.env.DAWN_OPTS ?? '').split(';').filter(Boolean));
  const requestAdapter = gpu.requestAdapter.bind(gpu);
  // the devices made from it are kept, to be let go before the process ends (releaseGpu): lavapipe compiles pipelines on threads of its own,
  // and a process that exits while one still compiles can crash in its exit (seen on Linux: a failure said right after init, exit 139)
  const devices = new Set();
  const keepDevices = (adapter) => {
    if (adapter && !adapter.__peKept) {
      const requestDevice = adapter.requestDevice.bind(adapter);
      adapter.requestDevice = async (...a) => { const d = await requestDevice(...a); devices.add(d); return d; };
      adapter.__peKept = true;
    }
    return adapter;
  };
  gpu.requestAdapter = async (opts = {}) => keepDevices((await requestAdapter(opts)) ?? await requestAdapter({ ...opts, forceFallbackAdapter: true }));
  const adapter = await gpu.requestAdapter();
  if (!adapter) throw new Error('native rendering found no GPU adapter (Dawn): macOS draws with Metal; Linux needs Vulkan, or Mesa 25 or later (lavapipe) on a machine without a GPU; or render without --native');
  const info = adapter?.info ?? {};
  const adapterLabel = `${info.description || [info.vendor, info.architecture].filter(Boolean).join(' ') || 'unknown adapter'}${info.isFallbackAdapter ? ' (software)' : ''}`;

  // ── a canvas whose 'webgpu' context renders into a texture we can read back
  class NodeGPUCanvasContext {
    constructor(canvas) { this.canvas = canvas; this.texture = null; this.config = null; }
    configure(config) { this.config = config; this.texture?.destroy(); this.texture = null; }
    unconfigure() { this.texture?.destroy(); this.texture = null; this.config = null; }
    getConfiguration() { return this.config; }
    getCurrentTexture() {
      const { width, height } = this.canvas;
      if (!this.texture || this.texture.width !== width || this.texture.height !== height) {
        this.texture?.destroy();
        this.texture = this.config.device.createTexture({
          size: [width, height], format: this.config.format,
          usage: (this.config.usage ?? 0) | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
        });
      }
      return this.texture;
    }
  }
  const noop = () => {};
  const element = (tag = 'div') => ({
    tagName: tag.toUpperCase(), nodeName: tag.toUpperCase(), style: {}, dataset: {}, children: [], childNodes: [], parentNode: null, parentElement: null,
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, isConnected: false,
    appendChild: (c) => c, removeChild: (c) => c, remove: noop, append: noop, prepend: noop, insertBefore: (c) => c, replaceChildren: noop,
    setAttribute: noop, getAttribute: () => null, removeAttribute: noop, hasAttribute: () => false,
    addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true, contains: () => false,
    querySelector: () => null, querySelectorAll: () => [], getElementsByTagName: () => [], closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, x: 0, y: 0, width: 0, height: 0, right: 0, bottom: 0 }),
    canPlayType: () => '', load: noop, play: () => Promise.reject(new Error('native rendering plays nothing')), pause: noop,
    focus: noop, blur: noop, click: noop, animate: () => ({ cancel: noop, finished: Promise.resolve() }),
  });
  function makeCanvas(w = 300, h = 150) {
    const c = createCanvas(w, h);
    const orig = c.getContext.bind(c);
    let gpuCtx;
    c.getContext = (type, opts) => (type === 'webgpu' ? (gpuCtx ??= new NodeGPUCanvasContext(c)) : type === '2d' ? orig(type, opts) : null);
    Object.assign(c, element('canvas'), {
      getContext: c.getContext,
      getBoundingClientRect: () => ({ left: 0, top: 0, x: 0, y: 0, width: c.width, height: c.height, right: c.width, bottom: c.height }),
      toDataURL: (type = 'image/png') => `data:${type};base64,${c.toBuffer(type).toString('base64')}`,
      convertToBlob: async ({ type = 'image/png' } = {}) => new Blob([c.toBuffer(type)], { type }),
      transferControlToOffscreen: () => c,
    });
    return c;
  }

  // ── napi images into GPU textures (read the pixels, write the texture)
  const origCopy = GPUQueue.prototype.copyExternalImageToTexture;
  GPUQueue.prototype.copyExternalImageToTexture = function (src, dst, size) {
    const s = src.source;
    const isNapi = s && (typeof s.getContext === 'function' || s instanceof Image);
    if (!isNapi) return origCopy.call(this, src, dst, size);
    const w = size.width ?? size[0], h = size.height ?? size[1];
    // the region w × h at the top left of the source, as copyExternalImageToTexture copies it (PixiJS's text lives in a bigger pooled canvas)
    let canvas = typeof s.getContext === 'function' ? s : null;
    if (!canvas) { canvas = createCanvas(w, h); canvas.getContext('2d').drawImage(s, 0, 0); }
    let data = canvasPixels(canvas, w, h, !!dst.premultipliedAlpha);
    if (dst.texture.format.startsWith('bgra')) data = swapRedBlue(data);
    this.writeTexture({ texture: dst.texture, origin: dst.origin ?? [0, 0, 0] }, data, { bytesPerRow: w * 4, rowsPerImage: h }, { width: w, height: h });
  };

  // ── images: createImageBitmap answers with a napi canvas (closeable), as PixiJS and the library use bitmaps
  const toCanvas = (img, w = img.width, h = img.height) => { const c = makeCanvas(w, h); c.getContext('2d').drawImage(img, 0, 0, w, h); c.close = noop; return c; };
  g.createImageBitmap = async (src, ...rest) => {
    const opts = (typeof rest[0] === 'object' && rest[0]) || (typeof rest[4] === 'object' && rest[4]) || {};
    let img = src;
    if (src instanceof Blob) {
      try { img = await loadImage(Buffer.from(await src.arrayBuffer())); }
      catch (e) { throw new Error(`InvalidStateError: the image could not be decoded (${e.message})`); }
    } else if (src instanceof ImageData) { const c = makeCanvas(src.width, src.height); c.getContext('2d').putImageData(src, 0, 0); img = c; }
    if (typeof rest[0] === 'number') {                                   // createImageBitmap(img, sx, sy, sw, sh[, opts])
      const [sx, sy, sw, sh] = rest;
      const c = makeCanvas(opts.resizeWidth ?? sw, opts.resizeHeight ?? sh);
      c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
      c.close = noop;
      return c;
    }
    return toCanvas(img, opts.resizeWidth ?? (opts.resizeHeight ? Math.round(img.width * opts.resizeHeight / img.height) : img.width), opts.resizeHeight ?? (opts.resizeWidth ? Math.round(img.height * opts.resizeWidth / img.width) : img.height));
  };
  class NodeImage extends Image {
    constructor(w, h) { super(); if (w) this.width = w; if (h) this.height = h; this.crossOrigin = null; this.decoding = 'auto'; }
    set src(v) {
      this._src = v;
      (async () => {
        try {
          const res = await g.fetch(v);
          if (!res.ok) throw new Error(`${res.status} ${v}`);
          super.src = Buffer.from(await res.arrayBuffer());
        } catch (e) { this.onerror?.(e); }
      })();
    }
    get src() { return this._src ?? ''; }
    decode() { return new Promise((ok, bad) => { if (this.complete && this.width) ok(); else { const prev = this.onload; this.onload = () => { prev?.(); ok(); }; this.onerror = bad; } }); }
  }

  // ── fonts: FontFace loads its bytes into the napi canvas's font list
  class NodeFontFace {
    // as in a browser: a face from a URL loads when asked (load(), or the font set's load); one from bytes loads at once. `loaded` settles
    // when it has; a face never asked for never settles, and a failure nobody awaits is not an unhandled rejection.
    constructor(family, source, descriptors = {}) {
      this.family = family.replace(/^['"]|['"]$/g, ''); this._source = source; Object.assign(this, { weight: 'normal', style: 'normal', ...descriptors });
      this.status = 'unloaded';
      this.loaded = new Promise((ok, bad) => { this._settle = { ok, bad }; });
      this.loaded.catch(noop);
      if (typeof source !== 'string') this.load().catch(noop);
    }
    async load() {
      if (this._loading) return this._loading;
      this.status = 'loading';
      this._loading = (async () => {
        try {
          let bytes;
          if (typeof this._source === 'string') {
            const m = this._source.match(/url\(\s*(['"]?)(.*?)\1\s*\)/);
            const res = await g.fetch(m ? m[2] : this._source);
            if (!res.ok) throw new Error(`${res.status}`);
            bytes = Buffer.from(await res.arrayBuffer());
          } else bytes = Buffer.from(this._source instanceof ArrayBuffer ? new Uint8Array(this._source) : this._source);
          if (!GlobalFonts.register(bytes, this.family)) throw new Error('the font file could not be read');
          this.status = 'loaded';
          this._settle.ok(this);
          return this;
        } catch (e) {
          this.status = 'error';
          const err = new Error(`NetworkError: the font "${this.family}" could not be loaded (${e.message})`);
          this._settle.bad(err);
          throw err;
        }
      })();
      return this._loading;
    }
  }
  const faces = new Set();
  const fonts = {
    status: 'loaded', ready: Promise.resolve(), onloadingdone: null,
    add: (f) => { faces.add(f); f.load?.().catch(noop); return fonts; },        // a browser loads a face when text needs it: here when it is added delete: (f) => faces.delete(f), clear: () => faces.clear(), has: (f) => faces.has(f),
    forEach: (fn) => faces.forEach((f) => fn(f, f, fonts)), [Symbol.iterator]: () => faces.values(), get size() { return faces.size; },
    load: async () => { await Promise.allSettled([...faces].map((f) => f.load?.())); return [...faces].filter((f) => f.status === 'loaded'); }, check: () => true, addEventListener: noop, removeEventListener: noop,
  };

  // ── the page's elements, the document, the window
  const byId = new Map(canvases.map((c) => [c.id, makeCanvas(c.width, c.height)]));
  for (const [id, c] of byId) c.id = id;
  const body = element('body'), head = element('head'), html = element('html');
  const listeners = new Map();
  const on = (type, fn) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); };
  const off = (type, fn) => listeners.get(type)?.delete(fn);
  const dispatch = (e) => { for (const fn of listeners.get(e.type) ?? []) { try { fn(e); } catch { /* a listener's own fault */ } } return true; };
  g.window = g;
  g.self = g;
  g.devicePixelRatio = 1;
  g.innerWidth = 1400; g.innerHeight = 900;
  g.location = Object.assign(new URL(href), { assign: noop, replace: noop, reload: noop });
  g.addEventListener = on; g.removeEventListener = off; g.dispatchEvent = dispatch;
  g.document = {
    ...element('#document'), nodeType: 9, documentElement: html, body, head, title: '', readyState: 'complete', visibilityState: 'visible', hidden: false,
    baseURI: href, URL: href, location: g.location, fonts, fullscreenEnabled: false, fullscreenElement: null,
    getElementById: (id) => byId.get(id) ?? null,
    createElement: (tag) => (String(tag).toLowerCase() === 'canvas' ? makeCanvas() : String(tag).toLowerCase() === 'img' ? new NodeImage() : element(tag)),
    createElementNS: (_ns, tag) => g.document.createElement(tag),
    createTextNode: (t) => ({ textContent: t }),
    addEventListener: noop, removeEventListener: noop, hasFocus: () => false,
  };
  const navigatorLike = { userAgent: 'node (pixi-effects native)', language: 'en', languages: ['en'], gpu, hardwareConcurrency: 4, maxTouchPoints: 0, platform: process.platform };
  Object.defineProperty(g, 'navigator', { value: navigatorLike, configurable: true, writable: true });
  g.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
  g.cancelAnimationFrame = (id) => clearTimeout(id);
  g.matchMedia = () => ({ matches: false, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop });
  g.getComputedStyle = () => ({ getPropertyValue: () => '' });
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  g.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };
  for (const name of ['Node', 'Element', 'HTMLElement', 'HTMLImageElement', 'HTMLVideoElement', 'HTMLAudioElement', 'HTMLMediaElement', 'SVGElement', 'Document', 'ImageBitmap', 'VideoFrame', 'WebGLRenderingContext', 'WebGL2RenderingContext']) g[name] ??= class {};
  g.HTMLCanvasElement = createCanvas(1, 1).constructor;
  g.OffscreenCanvas = class { constructor(w, h) { return makeCanvas(w, h); } };
  g.CanvasRenderingContext2D = createCanvas(1, 1).getContext('2d').constructor;
  g.Image = NodeImage;
  g.ImageData = ImageData;
  g.Path2D = Path2D;
  g.FontFace = NodeFontFace;
  g.fetch = makeFetch(root, undefined, undefined, remote, deadline);
  g.AudioContext = NodeAudioContext; g.webkitAudioContext = NodeAudioContext;
  g.OfflineAudioContext = NodeOfflineAudioContext; g.webkitOfflineAudioContext = NodeOfflineAudioContext;
  g.AudioBuffer = NodeAudioBuffer;

  // PixiJS decodes images in a Web Worker when it can: Node has none, so it decodes with createImageBitmap on this thread
  if (pixi.loadTextures?.config) pixi.loadTextures.config.preferWorkers = false;
  pixi.DOMAdapter.set({
    createCanvas: (w, h) => makeCanvas(w, h),
    createImage: () => new NodeImage(),
    getCanvasRenderingContext2D: () => g.CanvasRenderingContext2D,
    getWebGLRenderingContext: () => g.WebGLRenderingContext,
    getNavigator: () => navigatorLike,
    getBaseUrl: () => g.location.href,
    getFontFaceSet: () => fonts,
    fetch: (url, options) => g.fetch(url, options),
    parseXML: () => { throw new Error('native rendering cannot parse XML (an SVG given as text): give the SVG as a file or a data URL'); },
  });

  /** The canvas a renderer draws into, read back as tightly packed pixels (rgba or bgra, as the texture is). */
  async function readCanvasTexture(renderer) {
    const tex = renderer.canvas.getContext('webgpu').texture;
    const device = renderer.gpu.device;
    const w = tex.width, h = tex.height, bpr = Math.ceil((w * 4) / 256) * 256;
    const buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [w, h]);
    device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange());
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) data.set(src.subarray(y * bpr, y * bpr + w * 4), y * w * 4);
    buf.unmap(); buf.destroy();
    return { data, width: w, height: h, format: tex.format.startsWith('bgra') ? 'bgra' : 'rgba' };
  }

  /** Wait for each device's submitted work, then destroy it: what native rendering does before its process ends. */
  const releaseGpu = async () => {
    for (const d of devices) {
      try { await Promise.race([d.queue.onSubmittedWorkDone(), new Promise((r) => setTimeout(r, 5000))]); } catch { /* lost already */ }
      try { d.destroy(); } catch { /* destroyed already */ }
    }
    devices.clear();
  };
  const api = { makeCanvas, adapterLabel, readCanvasTexture, GlobalFonts, releaseGpu, pageUrl: href, pageFileUrl: pathToFileURL(pageFile).href };
  installed = { pageFile, api };
  return api;
}

/**
 * The fonts a page names in CSS (`<link rel=stylesheet>` to a font service, an inline `<style>` with `@font-face`): each face is fetched
 * and registered. The pixi-effects loader stylesheet has none and is skipped. Returns the warnings for the ones that could not be had.
 */
export async function registerPageFonts(stylesheets, inlineStyles, { GlobalFonts }) {
  const warnings = [];
  const sheets = [];
  for (const href of stylesheets) {
    if (/pixi-effects(@[^/]+)?\/dist\/loader\.css/.test(href)) continue;
    try {
      const res = await globalThis.fetch(href);
      if (!res.ok) throw new Error(`${res.status}`);
      sheets.push({ css: await res.text(), base: new URL(href, globalThis.location.href).href });
    } catch (e) { warnings.push(`native rendering could not fetch the stylesheet ${href} (${e.message}): its fonts fall back to system fonts`); }
  }
  for (const css of inlineStyles) sheets.push({ css, base: globalThis.location.href });
  for (const { css, base } of sheets) {
    for (const block of css.matchAll(/@font-face\s*{([^}]*)}/g)) {
      const family = block[1].match(/font-family\s*:\s*(['"]?)([^;'"]+)\1/)?.[2]?.trim();
      const url = block[1].match(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/)?.[2];
      if (!family || !url) continue;
      try {
        const res = await globalThis.fetch(new URL(url, base).href);
        if (!res.ok) throw new Error(`${res.status}`);
        GlobalFonts.register(Buffer.from(await res.arrayBuffer()), family);
      } catch (e) { warnings.push(`native rendering could not fetch the font "${family}" (${e.message}): it falls back to a system font`); }
    }
  }
  return warnings;
}
