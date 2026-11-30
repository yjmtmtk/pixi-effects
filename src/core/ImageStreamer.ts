// One per movie: keeps only the photos near the playhead in memory, under a budget in bytes.
// Each asset has one stable texture that shows a transparent placeholder while its photo is not resident,
// so a layer keeps its texture (and its size) across a release and a reload. What is drawn never changes:
// prepare(t) resolves only when every photo on screen at t is resident.

import { BufferImageSource, ImageSource, Rectangle, Sprite, Texture, getResolutionOfUrl, loadImageBitmap, type Renderer, type TextureSource } from 'pixi.js';
import { cappedSize, photoBytes, MB } from './imageBudget';
import type { ImagePlan, PinReason } from './imagePlan';
import { quietUnbind } from './quietUnbind';

/** What the streamer asks of the GPU side; units pass fakes. */
export interface TextureOps<T, S> {
  /** A texture `w`×`h` (frame and orig) over `placeholder`, kept for the asset's life. */
  makeTexture(w: number, h: number, placeholder: S): T;
  /** Shows `src` through `tex`, keeping its frame. */
  setSource(tex: T, src: S): void;
  /** Fetches and decodes a photo: a URL, or a Blob the photo came as. */
  load(src: string | Blob): Promise<S>;
  /** The size `load` would give, without keeping the picture. */
  measure(src: string | Blob): Promise<{ width: number; height: number }>;
  /** Puts a source on the GPU now, so the upload does not land on a playback frame, and lets go of its decoded picture (drawn from the GPU copy from then on). */
  upload(src: S): void;
  /** The photo's own size of a source `load` made (a capped decode is smaller in pixels than the photo); a fake may leave it out (the source's size). */
  sizeOf?(src: S): { width: number; height: number };
  /** What a photo of `w` x `h` holds once decoded (`imageMaxSize` makes it smaller); a fake may leave it out (4 bytes a pixel). */
  decodedBytes?(w: number, h: number): number;
  /** Tells `streamer.gpuLost()` when the GPU loses its textures, until the returned function is called (a fake may leave it out). */
  track?(streamer: { gpuLost(): void }): () => void;
  destroySource(src: S): void;
  /** Destroys a texture `makeTexture` made, not its source. */
  destroyTexture(tex: T): void;
  /** A 1×1 transparent source, owned by the streamer. */
  placeholder(): S;
}

/** Capped decodes at once on the page (`imageMaxSize`): each is a moment of the full photo in memory; the loader leaves room for them. */
export const CAPPED_AT_ONCE = 2;

/** Runs at most `n` of the given tasks at once, the others in the order they came. */
function limitTo(n: number): <R>(task: () => Promise<R>) => Promise<R> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <R>(task: () => Promise<R>): Promise<R> => {
    if (running >= n) await new Promise<void>(go => waiting.push(go));
    running++;
    try { return await task(); } finally { running--; waiting.shift()?.(); }
  };
}

const cappedDecodes = limitTo(CAPPED_AT_ONCE);

/** A photo's bytes: a Blob as it is, a URL fetched (a failed answer says so, as PixiJS's `loadImageBitmap` does: not "could not be decoded"). */
async function blobOf(src: string | Blob): Promise<Blob> {
  if (typeof src !== 'string') return src;
  const res = await fetch(src);
  if (!res.ok) throw new Error(`[loadImageBitmap] Failed to fetch ${src}: ${res.status} ${res.statusText}`);
  return res.blob();
}

/**
 * `full` made `w` x `h`: `createImageBitmap` with its resize options, or, where the browser ignores them (the bitmap comes back at its
 * size), drawn into a canvas that size with high-quality smoothing.
 */
async function smaller(full: ImageBitmap, w: number, h: number): Promise<ImageBitmap> {
  const resized = await createImageBitmap(full, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
  if (resized.width === w && resized.height === h) return resized;
  resized.close();
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(full, 0, 0, w, h);
  return createImageBitmap(canvas);
}

/** A cached native bind group of PixiJS 8.23 (WebGPU): what `getBindGroup` stamps with `renderer.gc.now` at every render call that uses it. */
interface BindGroupEntry { _gcLastUsed: number; unload(): void }

/**
 * Takes out of PixiJS's cache of native bind groups (WebGPU, `renderer.bindGroup._hash`) every entry no render call used since `before`,
 * unloading it as PixiJS's GC would later; a draw that needs one makes it again. An entry of another shape (an older PixiJS kept the
 * native group itself there) and a renderer without the cache (WebGL) are left alone.
 */
export function dropIdleBindGroups(renderer: Renderer, before: number): void {
  const hash = (renderer as unknown as { bindGroup?: { _hash?: Record<string, unknown> | null } }).bindGroup?._hash;
  if (!hash) return;
  for (const slot in hash) {
    const e = hash[slot] as Partial<BindGroupEntry> | null | undefined;
    if (!e || typeof e.unload !== 'function' || typeof e._gcLastUsed !== 'number' || e._gcLastUsed >= before) continue;
    e.unload();
    delete hash[slot];
  }
}

/**
 * WebGPU: PixiJS caches each native bind group (the textures and samplers a draw binds) and keeps it until its GC finds it unused for 60 s
 * (checked every 30 s). A bind group holds the textures it was made over, and WebKit on iOS keeps a destroyed texture's memory while one
 * does: photos streamed every half second piled up behind them (an iPhone 15 Plus reloaded the tab after 25 to 90 photos at any
 * imageMemory, and played 200 with the GC run every second). So once a photo is released, `sweep()` drops the cached bind groups the frame
 * on screen did not use: at the end of the task (several releases, one pass), and again after the next frame (a photo destroyed while
 * the frame on screen still showed it, as a rebuild's swap does). The frame on screen began at its first render call (a matte, a 3D layer
 * or a scene drawn to a texture before the canvas); a render that is not a frame (a pick readback, a thumbnail's copy) does not move it.
 */
export function bindGroupSweeper(renderer: Renderer): { sweep(): void } {
  const r = renderer as unknown as {
    gc?: { now?: number };
    view?: { renderTarget?: unknown };
    runners?: { prerender?: { add(o: object): void }; postrender?: { add(o: object): void } };
  };
  let frameStart = -Infinity;            // where the frame on screen began
  let begun: number | null = null;       // the first render call since that frame
  let screen = false, again = false, queued = false;
  r.runners?.prerender?.add({
    prerender: (o?: { target?: unknown }) => {
      const now = r.gc?.now;
      if (typeof now !== 'number') return;
      if (begun === null) begun = now;
      screen = o?.target !== undefined && o.target === r.view?.renderTarget;
    },
  });
  r.runners?.postrender?.add({
    postrender: () => {
      if (!screen) return;
      screen = false;
      frameStart = begun ?? frameStart;
      begun = null;
      if (again) { again = false; dropIdleBindGroups(renderer, frameStart); }
    },
  });
  return {
    sweep() {
      again = true;
      if (queued) return;
      queued = true;
      queueMicrotask(() => { queued = false; dropIdleBindGroups(renderer, frameStart); });
    },
  };
}

/** The ops over PixiJS: the loader mirrors `loadTextures` (Assets), the upload is the renderer's own. */
export function pixiTextureOps(renderer: Renderer, afterGpuLost: () => void = () => {}, maxSize: number | null = null): TextureOps<Texture, TextureSource> {
  // the GPU lost its textures (a WebGL context given back, a new WebGPU device: PixiJS's systems dropped their copies first, as they were
  // added before this): every streamer made with these ops lets its photos go (the movie's, and one a rebuild is filling), then the movie
  // draws again
  const streamers = new Set<{ gpuLost(): void }>();
  const uploaded = new WeakSet<TextureSource>();
  const bindGroups = bindGroupSweeper(renderer);
  renderer.runners.contextChange.add({ contextChange: () => { for (const s of streamers) s.gpuLost(); afterGpuLost(); } });
  const decode = (src: string | Blob): Promise<ImageBitmap> => (typeof src === 'string' ? loadImageBitmap(src) : createImageBitmap(src));
  // imageMaxSize: the photo decoded at its own size (its orientation applied), then made smaller; two at a time on the page (every
  // movie's together: a player and an export), as each is a moment of the full photo in memory
  const capped = cappedDecodes;
  const ownSizes = new WeakMap<TextureSource, { width: number; height: number }>();
  const decodeOwn = (src: string | Blob): Promise<{ bitmap: ImageBitmap; width: number; height: number }> => capped(async () => {
    const full = await createImageBitmap(await blobOf(src));
    const own = { width: full.width, height: full.height };
    const to = cappedSize(own.width, own.height, maxSize);
    if (to.width === own.width && to.height === own.height) return { bitmap: full, ...own };
    try { return { bitmap: await smaller(full, to.width, to.height), ...own }; } finally { full.close(); }
  });
  const resolution = (src: string | Blob): number => (typeof src === 'string' ? getResolutionOfUrl(src) : 1);
  return {
    // dynamic: a sprite that shows it listens to its updates, so a photo swapped in (or out) is drawn by the next render
    makeTexture: (w, h, placeholder) => new Texture({ source: placeholder, frame: new Rectangle(0, 0, w, h), orig: new Rectangle(0, 0, w, h), dynamic: true }),
    setSource(tex, src) {
      tex.source = src;
      tex.update();   // the frame stays w×h (it was given, so update() keeps it); the UVs follow the new source's size
    },
    async load(src) {
      let resource: ImageBitmap, scale = 1, own: { width: number; height: number } | null = null;
      if (maxSize === null) resource = await decode(src);
      else {
        const d = await decodeOwn(src);
        resource = d.bitmap;
        // by the long side: the short one was rounded to whole pixels
        scale = Math.max(d.bitmap.width, d.bitmap.height) / Math.max(d.width, d.height);
        own = { width: d.width / resolution(src), height: d.height / resolution(src) };
      }
      // under a cap the source is about the photo's own size in points (its resolution is decoded / own); the photo's exact size is
      // kept beside it (`sizeOf`), and every box is made from that, as without a cap
      const source = new ImageSource({ resource, alphaMode: 'premultiply-alpha-on-upload', resolution: resolution(src) * scale });
      if (own) ownSizes.set(source, own);
      if (typeof src === 'string') source.label = src;   // as Assets labels it
      // PixiJS's destroy() only lets go of the bitmap, whose pixels then wait for the garbage collector beside the GPU copy (on a phone, in
      // the same memory): closed as the source is destroyed, wherever that is (a release, a rebuild letting it go, Assets.unload). The
      // bitmap was decoded here, never by the page or another library (a photo held whole in Assets keeps it while it is there: page
      // code and another renderer upload from it; `upload` closes it once the photo streams).
      if (typeof ImageBitmap !== 'undefined' && resource instanceof ImageBitmap) source.once('destroy', () => resource.close());
      return source;
    },
    async measure(src) {
      const bitmap = maxSize === null ? await decode(src) : await capped(async () => createImageBitmap(await blobOf(src)));
      const r = resolution(src);
      const size = { width: bitmap.width / r, height: bitmap.height / r };
      bitmap.close();
      return size;
    },
    // WebGPU makes the GPU texture and copies the picture; WebGL binds it once, which uploads it. Both copy at the call, so the bitmap is
    // closed right after: PixiJS would keep it beside the GPU copy, twice the photo in memory (an iPhone reloaded the tab for it). Only
    // this movie's renderer draws a streamed photo, and nothing uploads it again: PixiJS's texture GC (on for an ImageSource: unused for
    // 60 s, its GPU copy goes and the next draw uploads the bitmap again) is turned off for it, as the streamer decides when it goes; the
    // GPU losing its textures makes the streamer load it again (`track`, `gpuLost`); pick { alpha } reads it from the GPU.
    upload: src => {
      src.autoGarbageCollect = false;
      renderer.texture.initSource(src);
      uploaded.add(src);
      if (typeof ImageBitmap !== 'undefined' && src.resource instanceof ImageBitmap) src.resource.close();
    },
    // a released photo is off screen, but the bind group of its last draw still holds it: the next draw makes a new one, so PixiJS need not
    // warn. Then the native bind groups the frame on screen did not use go (`bindGroupSweeper`)
    destroySource: src => {
      const loud = quietUnbind();
      try { src.destroy(); } finally { loud(); }
      if (uploaded.has(src)) bindGroups.sweep();   // one never on the GPU is in no bind group
    },
    destroyTexture: tex => { tex.destroy(false); },
    track: s => { streamers.add(s); return () => { streamers.delete(s); }; },
    sizeOf: src => ownSizes.get(src) ?? { width: src.width, height: src.height },
    decodedBytes: (w, h) => { const d = cappedSize(w, h, maxSize); return photoBytes(d.width, d.height); },
    placeholder: () => new BufferImageSource({ resource: new Uint8Array(4), width: 1, height: 1, label: 'pixi-effects image placeholder' }),
  };
}

/**
 * How opaque a pixel of a source is, 0..1, read from its GPU copy: `pick({ alpha })` of a streamed photo, whose decoded picture is closed.
 * `x`, `y` are pixels of the picture. The one pixel is drawn into a 1 x 1 texture and read back (both backends read at once).
 */
export function gpuAlphaReader(renderer: Renderer): (source: { resolution?: number }, x: number, y: number) => number | null {
  return (src, x, y) => {
    const source = src as TextureSource;
    if (source.destroyed) return null;
    const r = source.resolution || 1;
    const px = Math.min(Math.max(Math.floor(x), 0), source.pixelWidth - 1), py = Math.min(Math.max(Math.floor(y), 0), source.pixelHeight - 1);
    const texture = new Texture({ source, frame: new Rectangle(px / r, py / r, 1 / r, 1 / r) });
    const sprite = new Sprite(texture);
    try {
      const { pixels } = renderer.extract.pixels({ target: sprite, resolution: r, antialias: false });
      return pixels[3]! / 255;
    } catch { return null; } finally {
      sprite.destroy();
      texture.destroy(false);
    }
  };
}

interface Entry<T, S> {
  name: string;
  /** Where the photo loads from again: a URL, or the Blob (a File) it was given as. */
  url: string | Blob;
  width: number;
  height: number;
  /** What it holds once resident (its decoded pixels: smaller than its own size under `imageMaxSize`). */
  bytes: number;
  /** What a load of it holds while in flight: the photo at its own size (a capped decode is made from a full one). */
  loadBytes: number;
  texture: T | null;
  source: S | null;
  loading: Promise<void> | null;
  /**
   * The error a load that a prepare waited for ended with: a playback prepare gives it again without a fetch (a playing movie says it
   * once); any other prepare, and the next `setPlan`, try again.
   */
  failed: Error | null;
  /** A load nobody waited for (ahead) failed: no further ahead load is tried until a prepare needs the photo (which tries again). */
  aheadFailed: boolean;
  /** When it was last needed (or started ahead): a counter, not movie time, so scrubbing back does not reorder it. */
  lastUsed: number;
}

export interface ImageStreamerStats {
  budgetMB: number;
  totalBytes: number;
  residentBytes: number;
  /** Images the movie holds whole outside the streamer (pictures that are not photos): counted against the budget. */
  reservedBytes: number;
  residentCount: number;
  peakBytes: number;
  /** The movie time of the `prepare` during which the peak was reached; `null` when it was reached before any. */
  peakAt: number | null;
  /**
   * The most the plan needs loaded at one moment: the photos on screen together, the kept-loaded ones and the reserve. It is the least
   * `imageMemory` that holds every frame; read from the plan, not from what was loaded (init fills the budget whatever the frames need).
   */
  neededPeakBytes: number;
  /** The first movie time at which `neededPeakBytes` is needed; `null` when no photo has a time on screen (only kept-loaded ones). */
  neededPeakAt: number | null;
  /** Assets that load near their turn (all but the pinned ones). */
  streamed: number;
  pinned: Array<{ name: string; reason: PinReason }>;
  /** Loads started since the streamer was made. */
  loads: number;
}

const GB = 1024 * MB;

/** A size the way the warnings write it: MB below a gigabyte (two figures below 10 MB), GB with one decimal from there. */
function formatBytes(bytes: number): string {
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  const mb = bytes / MB;
  return `${mb < 10 ? Number(mb.toPrecision(2)) : Math.round(mb)} MB`;
}

/** The source as a sentence names it: a data URL by its type only (its payload would fill the sentence), a Blob by its type, a File by its name. */
function shortUrl(url: string | Blob): string {
  if (typeof url !== 'string') return typeof File !== 'undefined' && url instanceof File ? `the file ${url.name}` : `a Blob of type ${url.type || 'unknown'}`;
  return url.startsWith('data:') ? `${url.slice(0, url.indexOf(',') + 1)}…` : url;
}

function sameNames(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const name of a) if (!b.has(name)) return false;
  return true;
}

/** The sentence a photo that could not be loaded stops with: the same at init and during playback. */
export function photoLoadError(name: string, src: string | Blob, err: unknown): Error {
  const reason = err instanceof Error ? err.message : String(err);
  return new Error(`pixi-effects: image asset "${name}" (${shortUrl(src)}) could not be loaded: ${reason}`);
}

export class ImageStreamer<T = Texture, S = TextureSource> {
  private readonly entries = new Map<string, Entry<T, S>>();
  private readonly ownPins = new Map<string, PinReason>();
  /** The plan's pins, by name: an asset added after the plan is pinned from then on. */
  private planPins = new Map<string, PinReason>();
  private plan: ImagePlan | null = null;
  private readonly placeholderSource: S;
  private readonly lead: number;
  private readonly warn: (s: string) => void;
  private readonly budgetMB: number;
  /** Each running `prepare` (by its number) and what it keeps: the photos needed at its time and at `protectAt`. */
  private readonly active = new Map<number, Set<string>>();
  /**
   * The photos of a `prepare` that resolved while older ones were still running: those older ones do not release
   * them, so the frame just made ready is still there when its caller draws it.
   */
  private ready: Array<{ names: Set<string>; upTo: number }> = [];
  /** The photos of the last `prepare` that resolved (the frame on the canvas): `startAhead` does not release them. */
  private lastReady = new Set<string>();
  /**
   * The photos of the last frames shown, each set once, the newest first (three at most). An ahead load does not release those of the
   * two latest frames other than its own, so going back and forth across a boundary (a seek bar dragged to and fro, even with a playing
   * movie's frames between the seeks) loads nothing again. A load that is needed still may release them.
   */
  private shown: Array<Set<string>> = [];
  /**
   * The time of the last prepare, whether it was one of frames drawn in order (playback, an export), and whether the playhead jumped to
   * it (a seek, a snapshot, a put-back) rather than moved on.
   */
  private lastT: number | null = null;
  private lastInOrder = false;
  private jumped = false;
  /** Textures of dropped or replaced assets: a layer may still hold one, so they are destroyed with the streamer. */
  private readonly orphans: T[] = [];
  /** The assets a rebuild took off their names (`retire`): the name each had, by the key it is kept under. */
  private readonly retired = new Map<string, string>();
  private retiredCount = 0;
  private seq = 0;
  private residentBytes = 0;
  private reservedBytes = 0;
  private inflightBytes = 0;
  private peakBytes = 0;
  private peakAt: number | null = null;
  private now: number | null = null;
  private loads = 0;
  private clock = 0;
  private warned = false;
  private destroyed = false;

  constructor(private readonly ops: TextureOps<T, S>, private readonly budgetBytes: number, opts: { lead?: number; warn?: (s: string) => void; budgetMB: number }) {
    this.lead = opts.lead ?? 3;
    this.warn = opts.warn ?? (s => console.warn(s));
    this.budgetMB = opts.budgetMB;
    this.placeholderSource = ops.placeholder();
    this.untrack = ops.track?.(this) ?? (() => {});
  }

  /** Stops `gpuLost` reaching this streamer (`destroy`). */
  private readonly untrack: () => void;

  /**
   * `url` is where the photo loads from each time: a URL, or a Blob / File (loaded again from that Blob). `loaded` is a source the init
   * pass already decoded: it is resident from now on. A name added again replaces the old asset.
   */
  add(name: string, url: string | Blob, size: { width: number; height: number }, loaded?: S): void {
    this.drop(name);
    const e: Entry<T, S> = { name, url, width: size.width, height: size.height, bytes: (this.ops.decodedBytes ?? photoBytes)(size.width, size.height), loadBytes: photoBytes(size.width, size.height), texture: null, source: null, loading: null, failed: null, aheadFailed: false, lastUsed: 0 };
    this.entries.set(name, e);
    if (loaded !== undefined) {
      this.ops.upload(loaded);
      this.makeResident(e, loaded);
    }
    if (this.planPins.has(name)) this.loadQuietly(e);
  }

  has(name: string): boolean { return this.entries.has(name) && !this.retired.has(name); }

  /** The names of every asset it holds (a retired one is not under a name). */
  names(): string[] { return [...this.entries.keys()].filter(key => !this.retired.has(key)); }

  /**
   * Takes the asset off its name for a rebuild that removes or replaces it, keeping its photo and its texture for the tree still on stage:
   * a tree built from now on does not find it, and the name is free for a new asset. It is kept under the key returned (the plan of the
   * tree on stage names it by that key) until `dropRetired()`, or `restoreRetired()` puts it back.
   */
  retire(name: string): string {
    const key = `${name}\u0000${++this.retiredCount}`;
    this.rename(name, key);
    this.retired.set(key, name);
    return key;
  }

  /** The rebuild failed: each retired asset is under its name again, and what was added under that name meanwhile is dropped. */
  restoreRetired(): void {
    for (const [key, name] of this.retired) {
      this.drop(name, true);
      this.retired.delete(key);
      this.rename(key, name);
    }
  }

  /** The tree that showed the retired assets is gone: their photos and their textures are destroyed. */
  dropRetired(): void {
    for (const key of [...this.retired.keys()]) {
      this.retired.delete(key);
      this.drop(key, true);
    }
  }

  /**
   * A photo decoded elsewhere (Assets held it whole) becomes the asset's resident photo when it is not resident yet and fits the budget;
   * otherwise it is destroyed. Whether it was taken. Once taken it is the movie's alone, as any streamed photo (its decoded picture is
   * closed): a texture page code got from `Assets.get` before the photos streamed is not one to draw with another renderer any more.
   */
  adopt(name: string, src: S): boolean {
    const e = this.entries.get(name);
    if (this.destroyed || !e || e.source || e.loading || this.residentBytes + this.reservedBytes + this.inflightBytes + e.bytes > this.budgetBytes) {
      this.ops.destroySource(src);
      return false;
    }
    this.ops.upload(src);
    this.makeResident(e, src);
    return true;
  }

  size(name: string): { width: number; height: number } {
    const e = this.entry(name);
    return { width: e.width, height: e.height };
  }

  /** The asset's stable texture: the placeholder's while the photo is not resident. */
  texture(name: string): T {
    const e = this.entry(name);
    if (!e.texture) {
      e.texture = this.ops.makeTexture(e.width, e.height, this.placeholderSource);
      if (e.source) this.ops.setSource(e.texture, e.source);
    }
    return e.texture;
  }

  /** Kept loaded for the asset's life in the streamer: its load starts now and every `prepare` waits for it. */
  pin(name: string, reason: PinReason): T {
    const tex = this.texture(name);
    if (!this.ownPins.has(name)) this.ownPins.set(name, reason);
    this.loadQuietly(this.entry(name));
    return tex;
  }

  /** Every asset kept loaded through `pin()`, with its reason (the next plan takes them as its extra pins). */
  get pins(): Map<string, PinReason> { return new Map(this.ownPins); }

  /** Forgets the `pin()`s of every asset not in `names` (a rebuild's tree no longer reads them): they stream like the others again. */
  retainPins(names: Iterable<string>): void {
    const keep = new Set(names);
    for (const name of [...this.ownPins.keys()]) if (!keep.has(name)) this.ownPins.delete(name);
  }

  /** Whether `source` is the transparent picture a texture shows while its photo is not resident. */
  isPlaceholder(source: unknown): boolean { return source === this.placeholderSource; }

  /**
   * The bytes of the images the movie holds whole outside the streamer (in Assets): `imageMemory` is the ceiling of all the movie's images,
   * so they leave that much less room for the photos.
   */
  reserve(bytes: number): void { this.reservedBytes = bytes; }

  /** Waits until a photo is resident (a pin made while a frame is drawn: that frame waits for it). */
  loaded(name: string): Promise<void> { return this.load(this.entry(name)); }

  /** Every photo whose load failed is tried again when it is next needed or ahead (a looping movie's next pass). */
  retryFailed(): void {
    for (const e of this.entries.values()) { e.failed = null; e.aheadFailed = false; }
  }

  /** The plan's pinned assets are kept loaded until a later plan lets them go. A photo whose load failed is tried again. */
  setPlan(plan: ImagePlan): void {
    this.plan = plan;
    this.retryFailed();
    this.planPins = new Map(plan.pinned);
    for (const name of this.planPins.keys()) {
      const e = this.entries.get(name);
      if (e) this.loadQuietly(e);
    }
  }

  /**
   * Makes every pinned photo and every photo on screen at `t` resident, then releases the least recently needed
   * until the budget holds, then starts the photos of the next `lead` seconds that fit. Nothing needed at
   * `protectAt` is released.
   *
   * `opts.playback`: a frame of playback (a failure the prepare before met is given again, without a fetch). `opts.inOrder`: one of frames
   * drawn in order, as an export draws them (playback is too).
   *
   * The caller's part: draw the frame of a resolved prepare before it starts another prepare (or a `startAhead`),
   * or do not draw that frame at all. A prepare started later may release its photos (Movie keeps
   * "prepare, video frames, draw" in that order).
   */
  async prepare(t: number, protectAt?: number, opts: { playback?: boolean; inOrder?: boolean } = {}): Promise<void> {
    if (this.destroyed) return;
    this.now = t;
    // playback (or an export) moving forward from a frame of its own: the frames left behind are not kept for an ahead load, at any speed.
    // Any other prepare (a seek, a snapshot, a put-back) keeps the frames shown last, which a seek bar dragged to and fro comes back to.
    // (A prepare at the same moment keeps the decision of the one before: the second prepare of a seek.)
    const inOrder = opts.playback === true || opts.inOrder === true;
    if (this.lastT !== null && t !== this.lastT) this.jumped = !(inOrder && this.lastInOrder && t > this.lastT);
    this.lastT = t;
    this.lastInOrder = inOrder;
    // a photo whose load failed: a playback prepare gives the same error again, any other one loads it again
    const want = async (list: Array<Entry<T, S>>): Promise<void> => {
      for (const e of list) {
        e.aheadFailed = false;
        if (!e.failed) continue;
        if (opts.playback) throw e.failed;
        e.failed = null;
      }
      await Promise.all(list.map(e => this.load(e).catch((err: Error) => { e.failed = err; throw err; })));
    };
    const id = ++this.seq;
    const keep = new Set<string>();
    const refreshKeep = () => {
      keep.clear();
      for (const name of this.neededAt(t)) keep.add(name);
      if (protectAt !== undefined) for (const name of this.neededAt(protectAt)) keep.add(name);
    };
    refreshKeep();
    this.active.set(id, keep);
    let ok = false;
    try {
      // the pins first (decision 5), then what is on screen at t; again while a setPlan() or a pin() made during the wait asks for more
      for (;;) {
        const pins = this.live(this.pinNames()).filter(e => !e.source);
        if (pins.length > 0) {
          await want(pins);
          if (this.destroyed) return;
          refreshKeep();
          continue;
        }
        const needed = this.live(this.neededAt(t));
        this.warnOverBudget(t, needed);
        for (const e of needed) e.lastUsed = ++this.clock;
        const missing = needed.filter(e => !e.source);
        if (missing.length === 0) break;
        const room = missing.filter(e => !e.loading).reduce((sum, e) => sum + e.loadBytes, 0);
        this.makeRoom(room, keep, this.aheadOf(t), true, id);
        await want(missing);
        if (this.destroyed) return;
        refreshKeep();
      }
      const ahead = this.aheadOf(t);
      this.makeRoom(0, keep, ahead, true, id);
      const stay = new Set([...keep, ...this.recentAt(t)]);
      for (const name of ahead) {
        const e = this.entries.get(name);
        if (!e || e.source || e.loading || e.failed || e.aheadFailed) continue;   // (a photo that failed is tried again when it is needed)
        if (!this.makeRoom(e.loadBytes, stay, ahead, false, id)) continue;   // does not fit: the frame that needs it waits for it
        e.lastUsed = ++this.clock;
        this.loadQuietly(e);
      }
      ok = true;
    } finally {
      this.active.delete(id);
      this.ready = this.ready.filter(r => this.olderRunning(r.upTo));
      if (ok) {
        const now = this.neededAt(t);
        this.shown = [now, ...this.shown.filter(set => !sameNames(set, now))].slice(0, 3);
        this.lastReady = now;
        if (this.olderRunning(this.seq)) this.ready.push({ names: this.lastReady, upTo: this.seq });
      }
    }
  }

  /** Every photo on screen at `t`, and every pinned one, is resident. */
  residentAt(t: number): boolean {
    return this.live(new Set([...this.neededAt(t), ...this.pinNames()])).every(e => e.source !== null);
  }

  /**
   * Starts the loads of the photos on screen at `t` without waiting for them, as ahead loads: each may release the
   * least recently needed photos, never those on screen at `protectAt` (the playhead) nor the last frame made ready,
   * and is skipped when it still does not fit. `opts.playing`: the playhead moves on, so the photos within its lead are
   * not released either (a seek bar hovered while playing would evict the next photo, which playback loads again, and so
   * on); a paused movie loads them again when it plays.
   *
   * It may release photos, like a prepare: call it only once the frame of the last resolved prepare is drawn (or will not be).
   */
  startAhead(t: number, protectAt?: number, opts: { playing?: boolean } = {}): void {
    if (this.destroyed) return;
    // a pin not resident (its quiet load failed): loaded again too, as `residentAt` counts the pins (a thumbnail would stay null)
    for (const e of this.live(this.pinNames())) {
      if (e.source || e.loading) continue;
      e.failed = null;
      e.aheadFailed = false;
      this.loadQuietly(e);
    }
    const keep = new Set([...this.neededAt(t), ...(protectAt === undefined ? [] : this.neededAt(protectAt)), ...this.recentAt(t)]);
    const ahead = protectAt === undefined || !opts.playing ? [] : this.aheadOf(protectAt);
    for (const e of this.live(this.neededAt(t))) {
      if (e.source || e.loading) continue;
      if (!this.makeRoom(e.loadBytes, keep, ahead, false)) continue;
      e.lastUsed = ++this.clock;
      e.failed = null;                                             // asked for again (a thumbnail of it): tried again
      e.aheadFailed = false;
      this.loadQuietly(e);
    }
  }

  /**
   * Destroys an asset's photo and forgets the asset; a layer that still holds its texture shows the placeholder. `destroyTexture`: no
   * layer holds it any more (the tree that showed it is gone), so the texture is destroyed now rather than with the streamer.
   */
  drop(name: string, destroyTexture = false): void {
    const e = this.entries.get(name);
    if (!e) return;
    this.release(e);
    if (e.texture) {
      if (destroyTexture) this.ops.destroyTexture(e.texture);
      else this.orphans.push(e.texture);
    }
    this.entries.delete(name);
    // a pin() was for the old asset: whoever reads the new one pins it again (the next build does)
    this.ownPins.delete(name);
  }

  /** The asset under `from` goes under `to`, with its pins and its place among the photos kept for other callers. */
  private rename(from: string, to: string): void {
    const e = this.entries.get(from);
    if (!e) return;
    this.entries.delete(from);
    e.name = to;
    this.entries.set(to, e);
    for (const pins of [this.ownPins, this.planPins]) {
      const reason = pins.get(from);
      if (reason === undefined) continue;
      pins.delete(from);
      pins.set(to, reason);
    }
    const swap = (names: Set<string>) => { if (names.delete(from)) names.add(to); };
    for (const keep of this.active.values()) swap(keep);
    for (const r of this.ready) swap(r.names);
    swap(this.lastReady);
    for (const set of this.shown) swap(set);
  }

  /** What it holds now: the assets of the list (a retired one, still shown until a rebuild's swap, is only in the resident counts). */
  get stats(): ImageStreamerStats {
    let totalBytes = 0;
    let residentCount = 0;
    for (const e of this.entries.values()) {
      if (!this.retired.has(e.name)) totalBytes += e.bytes;
      if (e.source) residentCount++;
    }
    const listed = (name: string) => this.entries.has(name) && !this.retired.has(name);
    const pinned = [...[...this.ownPins].filter(([name]) => listed(name)), ...[...this.planPins].filter(([name]) => !this.ownPins.has(name) && listed(name))].map(([name, reason]) => ({ name, reason }));
    return {
      budgetMB: this.budgetMB,
      totalBytes,
      residentBytes: this.residentBytes,
      reservedBytes: this.reservedBytes,
      residentCount,
      peakBytes: this.peakBytes,
      peakAt: this.peakAt,
      ...this.neededPeak(),
      streamed: this.entries.size - this.retired.size - pinned.length,
      pinned,
      loads: this.loads,
    };
  }

  /**
   * The most needed at once over the plan: a sum of closed intervals is largest at one of their starts (the intervals there all still
   * hold it), so only the starts are looked at; the first of the largest wins.
   */
  private neededPeak(): { neededPeakBytes: number; neededPeakAt: number | null } {
    const pins = this.pinNames();
    const sum = (names: Iterable<string>) => this.live(names).reduce((total, e) => total + e.bytes, this.reservedBytes);
    let best = { neededPeakBytes: sum(pins), neededPeakAt: null as number | null };
    const starts = [...new Set([...(this.plan?.intervals.values() ?? [])].flatMap(list => list.map(([start]) => start)))].sort((a, b) => a - b);
    for (const t of starts) {
      const bytes = sum(new Set([...this.neededAt(t), ...pins]));
      if (best.neededPeakAt === null ? bytes >= best.neededPeakBytes : bytes > best.neededPeakBytes) best = { neededPeakBytes: bytes, neededPeakAt: t };
    }
    return best;
  }

  /** Destroys every texture it made, every photo and the placeholder; a load that lands later is destroyed on arrival. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.untrack();
    for (const e of this.entries.values()) {
      if (e.texture) this.ops.destroyTexture(e.texture);
      if (e.source) this.ops.destroySource(e.source);
      e.texture = null;
      e.source = null;
    }
    for (const tex of this.orphans) this.ops.destroyTexture(tex);
    this.orphans.length = 0;
    this.residentBytes = 0;
    this.ops.destroySource(this.placeholderSource);
  }

  private entry(name: string): Entry<T, S> {
    const e = this.entries.get(name);
    if (!e) throw new Error(`pixi-effects: image asset "${name}" is not in movie.init({ assets }): add { name: "${name}", src: "…" } there`);
    return e;
  }

  /** The entries of `names` this streamer still holds (a drop() may have run during a wait). */
  private live(names: Iterable<string>): Array<Entry<T, S>> {
    return [...names].flatMap(name => this.entries.get(name) ?? []);
  }

  private pinNames(): Set<string> {
    return new Set([...this.ownPins.keys(), ...[...this.planPins.keys()].filter(name => this.entries.has(name))]);
  }

  /** A `prepare` numbered `upTo` or lower is still running. */
  private olderRunning(upTo: number): boolean {
    for (const id of this.active.keys()) if (id <= upTo) return true;
    return false;
  }

  /** After a jump, the photos of the two frames shown last other than the one at `t` (those are its own); none while playback moves on. */
  private recentAt(t: number): Set<string> {
    if (!this.jumped) return new Set();
    const now = this.neededAt(t);
    return new Set(this.shown.filter(set => !sameNames(set, now)).slice(0, 2).flatMap(set => [...set]));
  }

  /** The plan's photos on screen at `t` that this streamer holds. */
  private neededAt(t: number): Set<string> {
    if (!this.plan) return new Set();
    return new Set([...this.plan.neededAt(t)].filter(name => this.entries.has(name)));
  }

  /** The photos that come on screen within the lead, soonest first. */
  private aheadOf(t: number): string[] {
    if (!this.plan) return [];
    const plan = this.plan;
    const next = new Map<string, number>();
    for (const name of plan.aheadOf(t, this.lead)) {
      if (!this.entries.has(name)) continue;
      next.set(name, Math.min(...(plan.intervals.get(name) ?? []).map(([s]) => s).filter(s => s > t)));
    }
    return [...next.keys()].sort((a, b) => next.get(a)! - next.get(b)!);
  }

  /** Whether another caller still needs `name`: a running prepare keeps it, or a prepare resolved after `id` started made it ready. */
  private held(name: string, id: number | undefined): boolean {
    for (const keep of this.active.values()) if (keep.has(name)) return true;
    if (id === undefined) return this.lastReady.has(name);
    return this.ready.some(r => r.upTo >= id && r.names.has(name));
  }

  /**
   * Releases photos until `extra` more bytes fit under the budget: the least recently needed of those neither
   * kept, ahead, pinned nor held for another caller; then, with `lastResort`, the resident ones of `ahead`
   * from the latest. `id` is the calling prepare's number (none for startAhead). Whether it now fits.
   */
  private makeRoom(extra: number, keep: Set<string>, ahead: string[], lastResort: boolean, id?: number): boolean {
    const fits = () => this.residentBytes + this.reservedBytes + this.inflightBytes + extra <= this.budgetBytes;
    if (fits()) return true;
    const pins = this.pinNames();
    const soon = new Set(ahead);
    const free = (e: Entry<T, S>) => e.source !== null && !keep.has(e.name) && !pins.has(e.name) && !this.held(e.name, id);
    const candidates = [...this.entries.values()].filter(e => free(e) && !soon.has(e.name)).sort((a, b) => a.lastUsed - b.lastUsed);
    if (lastResort) candidates.push(...this.live([...ahead].reverse()).filter(free));
    for (const e of candidates) {
      if (fits()) break;
      this.release(e);
    }
    return fits();
  }

  /**
   * A load nobody awaits now (ahead, a pin): its failure stops no prepare (the next one that needs the photo loads it again and tells it);
   * it only keeps further ahead loads of that photo from trying until then.
   */
  private loadQuietly(e: Entry<T, S>): void {
    this.load(e).catch(() => { e.aheadFailed = true; });
  }

  /** One load per asset at a time: every caller shares its promise. */
  private load(e: Entry<T, S>): Promise<void> {
    if (e.source) return Promise.resolve();
    if (e.loading) return e.loading;
    this.loads++;
    this.inflightBytes += e.loadBytes;
    let done = false;
    const settle = () => {
      if (done) return;
      done = true;
      this.inflightBytes -= e.loadBytes;
      e.loading = null;
    };
    e.loading = this.ops.load(e.url).then(
      src => {
        settle();
        if (this.destroyed || this.entries.get(e.name) !== e) {
          this.ops.destroySource(src);
          return;
        }
        try {
          this.ops.upload(src);
        } catch (err) {
          this.ops.destroySource(src);
          throw this.loadError(e, err);
        }
        this.makeResident(e, src);
      },
      err => {
        settle();
        throw this.loadError(e, err);
      },
    );
    return e.loading;
  }

  private loadError(e: Entry<T, S>, err: unknown): Error {
    return photoLoadError(e.name, e.url, err);
  }

  /**
   * The GPU lost every texture (a WebGL context given back, a new WebGPU device): PixiJS would upload each again from its decoded picture,
   * but a resident photo's was closed once it was on the GPU. Each is released, so the next prepare loads it again.
   */
  gpuLost(): void {
    for (const e of this.entries.values()) this.release(e);
  }

  private makeResident(e: Entry<T, S>, src: S): void {
    e.source = src;
    if (e.texture) this.ops.setSource(e.texture, src);
    this.residentBytes += e.bytes;
    if (this.residentBytes > this.peakBytes) {
      this.peakBytes = this.residentBytes;
      this.peakAt = this.now;
    }
  }

  private release(e: Entry<T, S>): void {
    const src = e.source;
    if (src === null) return;
    if (e.texture) this.ops.setSource(e.texture, this.placeholderSource);
    e.source = null;
    this.residentBytes -= e.bytes;
    this.ops.destroySource(src);
  }

  /**
   * Once per streamer: what is on screen at `t` and what is kept loaded are over the budget, so it is all kept loaded. The two are counted
   * apart: a kept-loaded photo is not on screen because of its layer's time, so the advice about a duration is for those on screen only.
   */
  private warnOverBudget(t: number, needed: Array<Entry<T, S>>): void {
    if (this.warned) return;
    const pins = this.pinNames();
    const shown = needed.filter(e => !pins.has(e.name));
    const kept = this.live(pins);
    let bytes = this.reservedBytes;
    for (const e of [...shown, ...kept]) bytes += e.bytes;
    if (bytes <= this.budgetBytes) return;
    this.warned = true;
    const enough = `set imageMemory to ${Math.ceil(bytes / MB)} MB`;
    if (this.reservedBytes > this.budgetBytes) {
      // not what is on screen: the images held whole are over the budget by themselves
      this.warn(`pixi-effects: the images kept loaded whole (pictures that are not photos) are ${formatBytes(this.reservedBytes)}, ` +
        `over imageMemory ${this.budgetMB} MB by themselves: no photo loads ahead of its turn; ${enough}`);
      return;
    }
    const photos = (n: number) => `${n} photo${n === 1 ? '' : 's'}`;
    const keptPart = kept.length > 0 ? `${kept.length === shown.length + kept.length ? photos(kept.length) : kept.length} kept loaded (${this.pinList(kept)})` : '';
    const who = shown.length === 0 ? keptPart : `${photos(shown.length)} on screen at ${Number(t.toFixed(2))} s${kept.length > 0 ? ` plus ${keptPart}` : ''}`;
    const whole = this.reservedBytes > 0 ? ` with the ${formatBytes(this.reservedBytes)} of images kept loaded whole` : '';
    let s = `pixi-effects: ${who} need${shown.length + kept.length === 1 ? 's' : ''} ${formatBytes(bytes)}${whole}, over imageMemory ${this.budgetMB} MB: they are all kept loaded`;
    const layers = shown.map(e => this.plan?.noDuration.get(e.name) ?? []).filter(list => list.length > 0);
    if (layers.length > 0) {
      const names = layers.flat();
      s += ` — ${layers.length} of them last to their parent's end because their layers have no duration (${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}): ` +
        `give them a duration and they load only around their turn, or ${enough}`;
    } else if (shown.length > 0) {
      s += `; show fewer at once or ${enough}`;
    } else {
      s += `; ${enough}`;
    }
    this.warn(s);
  }

  /** The kept-loaded photos by their reason, as a sentence lists them: `a luma map: wipe; read by scene2d: bg, sky` (three names a reason at most). */
  private pinList(kept: Array<Entry<T, S>>): string {
    const byReason = new Map<PinReason, string[]>();
    for (const e of kept) {
      const reason = this.ownPins.get(e.name) ?? this.planPins.get(e.name)!;
      byReason.set(reason, [...(byReason.get(reason) ?? []), this.retired.get(e.name) ?? e.name]);   // (a retired one by its name)
    }
    return [...byReason].map(([reason, names]) => `${reason}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}`).join('; ');
  }
}
