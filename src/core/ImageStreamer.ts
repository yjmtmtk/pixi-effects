// One per movie: keeps only the photos near the playhead in memory, under a budget in bytes.
// Each asset has one stable texture that shows a transparent placeholder while its photo is not resident,
// so a layer keeps its texture (and its size) across a release and a reload. What is drawn never changes:
// prepare(t) resolves only when every photo on screen at t is resident.

import { BufferImageSource, ImageSource, Rectangle, Texture, getResolutionOfUrl, loadImageBitmap, type Renderer, type TextureSource } from 'pixi.js';
import { photoBytes, MB } from './imageBudget';
import type { ImagePlan, PinReason } from './imagePlan';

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
  /** Puts a source on the GPU now, so the upload does not land on a playback frame. */
  upload(src: S): void;
  destroySource(src: S): void;
  /** A 1×1 transparent source, owned by the streamer. */
  placeholder(): S;
}

/** The ops over PixiJS: the loader mirrors `loadTextures` (Assets), the upload is the renderer's own. */
export function pixiTextureOps(renderer: Renderer): TextureOps<Texture, TextureSource> {
  const decode = (src: string | Blob): Promise<ImageBitmap> => (typeof src === 'string' ? loadImageBitmap(src) : createImageBitmap(src));
  const resolution = (src: string | Blob): number => (typeof src === 'string' ? getResolutionOfUrl(src) : 1);
  return {
    makeTexture: (w, h, placeholder) => new Texture({ source: placeholder, frame: new Rectangle(0, 0, w, h), orig: new Rectangle(0, 0, w, h) }),
    setSource(tex, src) {
      tex.source = src;
      tex.update();   // the frame stays w×h (it was given, so update() keeps it); the UVs follow the new source's size
    },
    async load(src) {
      const resource = await decode(src);
      const source = new ImageSource({ resource, alphaMode: 'premultiply-alpha-on-upload', resolution: resolution(src) });
      if (typeof src === 'string') source.label = src;   // as Assets labels it
      return source;
    },
    async measure(src) {
      const bitmap = await decode(src);
      const r = resolution(src);
      const size = { width: bitmap.width / r, height: bitmap.height / r };
      bitmap.close();
      return size;
    },
    // WebGPU makes the GPU texture and copies the picture; WebGL binds it once, which uploads it
    upload: src => { renderer.texture.initSource(src); },
    destroySource: src => { src.destroy(); },
    placeholder: () => new BufferImageSource({ resource: new Uint8Array(4), width: 1, height: 1, label: 'pixi-effects image placeholder' }),
  };
}

interface Entry<T, S> {
  name: string;
  url: string;
  width: number;
  height: number;
  bytes: number;
  texture: T | null;
  source: S | null;
  loading: Promise<void> | null;
  /** A `texture()` or a `pin()` asked for it. */
  taken: boolean;
  /** When it was last needed (or started ahead): a counter, not movie time, so scrubbing back does not reorder it. */
  lastUsed: number;
}

export interface ImageStreamerStats {
  budgetMB: number;
  totalBytes: number;
  residentBytes: number;
  residentCount: number;
  peakBytes: number;
  /** The movie time of the `prepare` during which the peak was reached; `null` when it was reached before any. */
  peakAt: number | null;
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

/** A data URL is named by its type only; its payload would fill the sentence. */
function shortUrl(url: string): string {
  return url.startsWith('data:') ? `${url.slice(0, url.indexOf(',') + 1)}…` : url;
}

export class ImageStreamer<T = Texture, S = TextureSource> {
  private readonly entries = new Map<string, Entry<T, S>>();
  private readonly ownPins = new Map<string, PinReason>();
  private planPins = new Map<string, PinReason>();
  private plan: ImagePlan | null = null;
  private readonly placeholderSource: S;
  private readonly lead: number;
  private readonly warn: (s: string) => void;
  private readonly budgetMB: number;
  /** Assets needed (or protected) by a `prepare` that has not resolved yet: never evicted. */
  private readonly busy = new Map<string, number>();
  private residentBytes = 0;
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
  }

  /** `loaded` is a source the init pass already decoded: it is resident from now on. A name added again replaces the old asset. */
  add(name: string, url: string, size: { width: number; height: number }, loaded?: S): void {
    this.drop(name);
    const e: Entry<T, S> = { name, url, width: size.width, height: size.height, bytes: photoBytes(size.width, size.height), texture: null, source: null, loading: null, taken: false, lastUsed: 0 };
    this.entries.set(name, e);
    if (loaded !== undefined) {
      this.ops.upload(loaded);
      this.makeResident(e, loaded);
    }
  }

  has(name: string): boolean { return this.entries.has(name); }

  size(name: string): { width: number; height: number } {
    const e = this.entry(name);
    return { width: e.width, height: e.height };
  }

  /** The asset's stable texture: the placeholder's while the photo is not resident. */
  texture(name: string): T {
    const e = this.entry(name);
    e.taken = true;
    if (!e.texture) {
      e.texture = this.ops.makeTexture(e.width, e.height, this.placeholderSource);
      if (e.source) this.ops.setSource(e.texture, e.source);
    }
    return e.texture;
  }

  /** Kept loaded for the streamer's life: its load starts now and every `prepare` waits for it. */
  pin(name: string, reason: PinReason): T {
    const tex = this.texture(name);
    if (!this.ownPins.has(name)) this.ownPins.set(name, reason);
    this.load(this.entry(name)).catch(() => {});   // a failure is told by the next prepare, which loads it again
    return tex;
  }

  /** Every asset kept loaded through `pin()`, with its reason (the next plan takes them as its extra pins). */
  get pins(): Map<string, PinReason> { return new Map(this.ownPins); }

  /** The plan's pinned assets are kept loaded until a later plan lets them go. */
  setPlan(plan: ImagePlan): void {
    this.plan = plan;
    this.planPins = new Map([...plan.pinned].filter(([name]) => this.entries.has(name)));
    for (const name of this.planPins.keys()) this.load(this.entry(name)).catch(() => {});
  }

  /**
   * Makes every photo on screen at `t` resident, then releases the least recently needed until the budget holds,
   * then starts the photos of the next `lead` seconds that fit. Nothing needed at `protectAt` is released.
   */
  async prepare(t: number, protectAt?: number): Promise<void> {
    if (this.destroyed) return;
    this.now = t;
    const needed = this.neededAt(t);
    const keep = new Set([...needed, ...(protectAt === undefined ? [] : this.neededAt(protectAt))]);
    for (const name of keep) this.busy.set(name, (this.busy.get(name) ?? 0) + 1);
    try {
      await Promise.all([...this.pinNames()].map(name => this.load(this.entry(name))));
      if (this.destroyed) return;
      const now = [...needed].filter(name => this.entries.has(name)).map(name => this.entry(name));   // drop() may have run meanwhile
      this.warnOverBudget(t, now);
      for (const e of now) e.lastUsed = ++this.clock;
      const ahead = this.aheadOf(t);
      const missing = now.filter(e => !e.source && !e.loading);
      this.makeRoom(missing.reduce((sum, e) => sum + e.bytes, 0), keep, ahead, true);
      await Promise.all(now.map(e => this.load(e)));
      if (this.destroyed) return;
      this.makeRoom(0, keep, ahead, true);
      for (const name of ahead) {
        const e = this.entries.get(name);
        if (!e || e.source || e.loading) continue;
        if (!this.makeRoom(e.bytes, keep, ahead, false)) continue;   // does not fit: the frame that needs it waits for it
        e.lastUsed = ++this.clock;
        this.load(e).catch(() => {});
      }
    } finally {
      for (const name of keep) {
        const n = (this.busy.get(name) ?? 1) - 1;
        if (n > 0) this.busy.set(name, n);
        else this.busy.delete(name);
      }
    }
  }

  /** Every photo on screen at `t`, and every pinned one, is resident. */
  residentAt(t: number): boolean {
    for (const name of [...this.neededAt(t), ...this.pinNames()]) if (!this.entry(name).source) return false;
    return true;
  }

  /** Starts the loads of the photos on screen at `t` without waiting for them; releases nothing. */
  startAhead(t: number): void {
    for (const name of this.neededAt(t)) {
      const e = this.entry(name);
      if (e.source || e.loading) continue;
      e.lastUsed = ++this.clock;
      this.load(e).catch(() => {});
    }
  }

  /** Assets that no `texture()` and no `pin()` asked for. */
  untaken(): string[] {
    return [...this.entries.values()].filter(e => !e.taken).map(e => e.name);
  }

  /** Destroys an asset's photo and forgets the asset. */
  drop(name: string): void {
    const e = this.entries.get(name);
    if (!e) return;
    if (e.source) this.release(e);
    this.entries.delete(name);
    this.ownPins.delete(name);
    this.planPins.delete(name);
  }

  get stats(): ImageStreamerStats {
    let totalBytes = 0;
    let residentCount = 0;
    for (const e of this.entries.values()) {
      totalBytes += e.bytes;
      if (e.source) residentCount++;
    }
    const pinned = [...this.ownPins, ...[...this.planPins].filter(([name]) => !this.ownPins.has(name))].map(([name, reason]) => ({ name, reason }));
    return {
      budgetMB: this.budgetMB,
      totalBytes,
      residentBytes: this.residentBytes,
      residentCount,
      peakBytes: this.peakBytes,
      peakAt: this.peakAt,
      streamed: this.entries.size - pinned.length,
      pinned,
      loads: this.loads,
    };
  }

  /** Destroys every photo and the placeholder; a load that lands later is destroyed on arrival. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const e of this.entries.values()) {
      if (e.source) this.ops.destroySource(e.source);
      e.source = null;
    }
    this.residentBytes = 0;
    this.ops.destroySource(this.placeholderSource);
  }

  private entry(name: string): Entry<T, S> {
    const e = this.entries.get(name);
    if (!e) throw new Error(`pixi-effects: image asset "${name}" is not in movie.init({ assets }): add { name: "${name}", src: "…" } there`);
    return e;
  }

  private pinNames(): Set<string> {
    return new Set([...this.ownPins.keys(), ...this.planPins.keys()]);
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
    const next = (name: string) => Math.min(...(plan.intervals.get(name) ?? []).map(([s]) => s).filter(s => s > t));
    return [...plan.aheadOf(t, this.lead)].filter(name => this.entries.has(name)).sort((a, b) => next(a) - next(b));
  }

  /**
   * Releases photos until `extra` more bytes fit under the budget: the least recently needed of those neither
   * kept, ahead, pinned nor in use by another prepare; then, with `lastResort`, the resident ones of `ahead`
   * from the latest. Whether it now fits.
   */
  private makeRoom(extra: number, keep: Set<string>, ahead: string[], lastResort: boolean): boolean {
    const fits = () => this.residentBytes + this.inflightBytes + extra <= this.budgetBytes;
    if (fits()) return true;
    const pins = this.pinNames();
    const soon = new Set(ahead);
    const free = (e: Entry<T, S>) => e.source !== null && !keep.has(e.name) && !pins.has(e.name) && !this.busy.has(e.name);
    const candidates = [...this.entries.values()].filter(e => free(e) && !soon.has(e.name)).sort((a, b) => a.lastUsed - b.lastUsed);
    if (lastResort) candidates.push(...[...ahead].reverse().flatMap(name => this.entries.get(name) ?? []).filter(free));
    for (const e of candidates) {
      if (fits()) break;
      this.release(e);
    }
    return fits();
  }

  /** One load per asset at a time: every caller shares its promise. */
  private load(e: Entry<T, S>): Promise<void> {
    if (e.source) return Promise.resolve();
    if (e.loading) return e.loading;
    this.loads++;
    this.inflightBytes += e.bytes;
    let done = false;
    const settle = () => {
      if (done) return;
      done = true;
      this.inflightBytes -= e.bytes;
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
    const reason = err instanceof Error ? err.message : String(err);
    return new Error(`pixi-effects: image asset "${e.name}" (${shortUrl(e.url)}) could not be loaded: ${reason}`);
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

  /** Once per streamer: what is on screen at once (and pinned) is over the budget, so it is all kept loaded. */
  private warnOverBudget(t: number, needed: Array<Entry<T, S>>): void {
    if (this.warned) return;
    const all = new Set([...needed.map(e => e.name), ...this.pinNames()]);
    let bytes = 0;
    for (const name of all) bytes += this.entry(name).bytes;
    if (bytes <= this.budgetBytes) return;
    this.warned = true;
    let s = `pixi-effects: ${all.size} images are on screen at once at ${Number(t.toFixed(2))} s (${formatBytes(bytes)}), over imageMemory ${this.budgetMB} MB: they are all kept loaded`;
    const layers = [...all].map(name => this.plan?.noDuration.get(name) ?? []).filter(list => list.length > 0);
    if (layers.length > 0) {
      const names = layers.flat();
      s += ` — ${layers.length} of them last to their parent's end because their layers have no duration (${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}): ` +
        'give them a duration and they load only around their turn';
    }
    this.warn(s);
  }
}
