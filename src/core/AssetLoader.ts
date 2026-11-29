import { Assets, Cache, ExtensionType, Texture, extensions, getResolutionOfUrl, loadTextures, path, type TextureSource } from 'pixi.js';
import type { VideoSampleSink, InputVideoTrack } from 'mediabunny';
import { loadMediabunny } from './mediabunny';   // fetched for the first video asset, never by a movie without one
import type { AssetSpec } from '../types';
import { AUDIO_FORMATS, MB, SOUND_EXTENSIONS, kindFromMime, kindFromName, photoBytes, unknownKindMessage, type AssetKind } from './imageBudget';
import { ImageStreamer, photoLoadError, type TextureOps } from './ImageStreamer';

export interface AudioAssetData {
  audioBuffer: AudioBuffer;
  duration: number;
}

export interface VideoAssetData {
  videoTrack: unknown;
  audioBuffer: AudioBuffer | null;
  videoDuration: number;
  audioDuration: number;
  duration: number;
  sink: VideoSampleSink;
}

/** The sound files an audio asset may be: what browsers decode with `decodeAudioData` (a query or a hash after the name is allowed). */
const AUDIO_FILE = new RegExp(`\\.(${SOUND_EXTENSIONS.join('|')})([?#].*)?$`, 'i');
export { AUDIO_FORMATS };   // lives in imageBudget.ts (pure); the old import path keeps working

/** What an Assets entry carries to our own loaders when the file is already in hand (a Blob, a fetched `blob:` URL). */
interface BlobData { blob?: Blob }

let registered = false;

export function ensureLoadersRegistered(audioContext: AudioContext): void {
  if (registered) return;
  registered = true;

  extensions.add({
    // Above PixiJS's own video loader, which takes `.ogg` as a video (an `.ogg` sound then played nothing, with no warning).
    extension: { type: ExtensionType.LoadParser, name: 'pixi-effects-audio', priority: 1 },
    // what an Assets entry names as its `parser` when the URL has no extension (a Blob's object URL); PixiJS keys its parsers by both
    name: 'pixi-effects-audio', id: 'pixi-effects-audio',
    test: (url: string) => AUDIO_FILE.test(url),
    async load(url: string, asset?: { data?: BlobData }): Promise<AudioAssetData> {
      let buffer: ArrayBuffer;
      const blob = asset?.data?.blob;
      if (blob) buffer = await blob.arrayBuffer();
      else {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`pixi-effects: failed to load ${url}: ${res.status} ${res.statusText}`);
        buffer = await res.arrayBuffer();
      }
      let audioBuffer: AudioBuffer;
      try { audioBuffer = await audioContext.decodeAudioData(buffer); }
      catch (err) { throw new Error(`pixi-effects: ${url} could not be decoded as sound (${err instanceof Error ? err.message : String(err)}); use ${AUDIO_FORMATS}`); }
      return { audioBuffer, duration: audioBuffer.duration };
    },
  });

  extensions.add({
    extension: { type: ExtensionType.LoadParser, name: 'pixi-effects-video', priority: 1 },
    name: 'pixi-effects-video', id: 'pixi-effects-video',
    test: (url: string) => /\.(mp4|webm|mov|mkv)([?#].*)?$/i.test(url),
    async load(url: string, asset?: { data?: BlobData }): Promise<VideoAssetData> {
      const [M, blob] = await Promise.all([loadMediabunny(), asset?.data?.blob ?? fetch(url).then(r => r.blob())]);
      const { Input, BlobSource, ALL_FORMATS, Output, WavOutputFormat, BufferTarget, Conversion, VideoSampleSink } = M;
      const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
      const videoTrack = await input.getPrimaryVideoTrack();
      if (!videoTrack || !await videoTrack.canDecode()) {
        throw new Error('pixi-effects: video track cannot be decoded');
      }
      const audioTrack = await input.getPrimaryAudioTrack();
      const videoDuration = await videoTrack.computeDuration();
      const audioDuration = audioTrack ? await audioTrack.computeDuration() : 0;

      let audioBuffer: AudioBuffer | null = null;
      if (audioTrack) {
        try {
          const out = new Output({ format: new WavOutputFormat(), target: new BufferTarget() });
          const conv = await Conversion.init({ input, output: out, video: { discard: true } });
          await conv.execute();
          audioBuffer = await audioContext.decodeAudioData((out.target as InstanceType<typeof BufferTarget>).buffer as ArrayBuffer);
        } catch (e) {
          console.warn('pixi-effects: audio extraction failed:', e);
        }
      }
      return {
        videoTrack,
        audioBuffer,
        videoDuration,
        audioDuration,
        duration: Math.max(videoDuration, audioDuration),
        sink: new VideoSampleSink(videoTrack as InputVideoTrack),
      };
    },
  });
}

/**
 * What an asset is and where it loads from. `blob` is the file when it is already in hand (a Blob, or what a fetch for the MIME returned).
 * `url` is '' for a photo given as a Blob: it loads from the Blob, no URL is made for it. `kind` is null for a name whose extension (or a
 * data URL whose MIME) is none of ours (`.json`, `.txt`, a font): it loads through Assets as it always did, whatever PixiJS makes of it.
 */
export interface ResolvedSource {
  kind: AssetKind | null;
  url: string;
  blob: Blob | null;
}

/** A URL whose path ends in an extension (`a/b.json?v=2`), whatever the extension is; a host name's dots do not count. */
function hasExtension(url: string): boolean {
  let pathname: string;
  try { pathname = new URL(url, 'http://x/').pathname; } catch { pathname = url.split(/[?#]/)[0]; }
  return /\.[a-z0-9]+$/i.test(pathname.slice(pathname.lastIndexOf('/') + 1));
}

/**
 * The kind of an asset without fetching it: a Blob's type, else what its name says (a data URL's MIME, the extension). Null when only
 * its content can say: a `blob:` URL, a path with no extension at all. An object URL made for a Blob is pushed to `made`.
 * A photo whose name asks for a resolution (`@2x`) is an `image`: it loads through Assets as before, at that resolution.
 */
function resolveByName(spec: AssetSpec, made: string[]): ResolvedSource | null {
  const { name, src } = spec;
  if (typeof src !== 'string') {
    if (!(src instanceof Blob)) throw new Error(`pixi-effects: asset "${name}": src is a URL or a Blob (a File), got ${src === null ? 'null' : typeof src}`);
    const kind = kindFromMime(src.type);
    if (!kind) throw new Error(unknownKindMessage(name, src.type));
    if (kind === 'photo') return { kind, url: '', blob: src };
    const url = URL.createObjectURL(src);   // Assets loads by URL
    made.push(url);
    return { kind, url, blob: src };
  }
  const kind = kindFromName(src);
  if (kind) return { kind: photoOrImage(kind, src), url: src, blob: null };
  // an extension (or a data URL type) that is not ours: PixiJS has loaders for some (spritesheet and bitmap-font JSON, web fonts)
  if (src.startsWith('data:') || (!src.startsWith('blob:') && hasExtension(src))) return { kind: null, url: src, blob: null };
  return null;
}

function photoOrImage(kind: AssetKind, url: string): AssetKind {
  return kind === 'photo' && getResolutionOfUrl(url) !== 1 ? 'image' : kind;
}

/**
 * What an asset is (decision 1 of the image-streaming plan): a Blob by its type, a string by its name when it says, else by the MIME a fetch
 * returns (fetched once; the file is handed back as `blob` for this load). A kind the library cannot use stops with one sentence.
 * An object URL made for a Blob is pushed to `made`: its maker revokes it.
 */
export async function resolveSource(spec: AssetSpec, made: string[] = []): Promise<ResolvedSource> {
  const known = resolveByName(spec, made);
  if (known) return known;
  const { name } = spec;
  const url = spec.src as string;
  let res: Response;
  try { res = await fetch(url); }
  catch (err) { throw new Error(`pixi-effects: asset "${name}": could not fetch ${url} (${err instanceof Error ? err.message : String(err)})`); }
  if (!res.ok) throw new Error(`pixi-effects: asset "${name}": failed to load ${url}: ${res.status} ${res.statusText}`);
  const blob = await res.blob();
  const mime = res.headers.get('content-type') || blob.type;
  const kind = kindFromMime(mime);
  if (!kind) throw new Error(unknownKindMessage(name, mime, url));
  return { kind: photoOrImage(kind, url), url, blob };
}

/** The Assets entry of a file that is not a photo. Its parser is named when the URL cannot say it; our own loaders take a file in hand as it is. */
function assetsEntry(name: string, r: ResolvedSource): { alias: string; src: string; parser?: string; data?: BlobData } {
  if (!r.blob) return { alias: name, src: r.url };
  if (r.kind === 'sound') return { alias: name, src: r.url, parser: 'pixi-effects-audio', data: { blob: r.blob } };
  if (r.kind === 'video') return { alias: name, src: r.url, parser: 'pixi-effects-video', data: { blob: r.blob } };
  const mime = r.blob.type.split(';')[0].trim().toLowerCase();
  return { alias: name, src: r.url, parser: mime === 'image/svg+xml' ? 'svg' : mime === 'image/ktx2' ? 'ktx2' : 'texture' };
}

/** What init made of `movie.init({ assets })`. */
export interface LoadedAssets {
  /** The photos' streamer when, all decoded, they would be over the budget; null when they all loaded (each is in Assets under its name). */
  streamer: ImageStreamer | null;
  /** The decoded size of the photos in bytes, name by name. */
  totalBytes: number;
  /** The pictures that are not photos (svg, ktx2, `@2x` names): loaded whole through Assets. */
  otherImages: string[];
  /** The object URLs made for Blob sources: the movie revokes them when it is destroyed. */
  objectUrls: string[];
}

/**
 * Puts a decoded photo where `Assets.load` would have put it: the names in the resolver, the load in the loader's promise cache (with
 * PixiJS's texture parser, so `Assets.load(name)` gives this texture and `Assets.unload(name)` destroys it), the texture in the cache
 * under its URL and its names. As PixiJS's own texture loader does, a texture destroyed by hand leaves the caches.
 */
function cacheAsLoaded(names: string[], url: string, source: TextureSource, label: string): Texture {
  source.label = label;
  const texture = new Texture({ source, label });
  addNames(names, url);
  const key = path.toAbsolute(url);
  const loaded = { promise: Promise.resolve(texture), parser: loadTextures };
  Assets.loader.promiseCache[key] = loaded;
  Cache.set([url, ...names], texture);
  const forget = () => {
    if (Assets.loader.promiseCache[key] !== loaded) return;   // unloaded already, or loaded again since
    delete Assets.loader.promiseCache[key];
    if (Cache.has(url)) Cache.remove(url);
  };
  texture.source.once('destroy', forget);
  texture.once('destroy', forget);
  return texture;
}

/** The names not yet in the resolver for this URL go in (a name it holds for this very URL is left alone: re-adding it warns). */
function addNames(names: string[], url: string): void {
  const fresh = names.filter(name => !(Assets.resolver.hasKey(name) && Assets.resolver.resolve(name)?.src === url));
  if (fresh.length > 0) Assets.add({ alias: fresh, src: url });
}

/** The textures this page made of photos given as Blobs, with the URL Assets knows each by: a second movie of the same Blob takes it. */
const blobTextures = new WeakMap<Blob, { url: string; texture: Texture }>();

/**
 * A photo this page already loaded, as Assets would find it: a URL in the loader's promise cache (another movie, or page code, loaded it),
 * a Blob in `blobTextures`. Its texture, or null when there is none alive.
 */
async function loadedBefore(key: string | Blob): Promise<{ url: string; texture: Texture } | null> {
  if (typeof key !== 'string') {
    const known = blobTextures.get(key);
    return known && !known.texture.destroyed ? known : null;
  }
  const entry = Assets.loader.promiseCache[path.toAbsolute(key)];
  if (!entry) return null;
  const value: unknown = await entry.promise.catch(() => null);
  return value instanceof Texture && !value.destroyed ? { url: key, texture: value } : null;
}

/** Runs `fn` over `items`, `limit` at a time; after a failure no new item starts, and the first failure is thrown once all have stopped. */
async function eachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failed: { err: unknown } | null = null;
  const worker = async () => {
    while (!failed && next < items.length) {
      const item = items[next++];
      try { await fn(item); } catch (err) { failed ??= { err }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed) throw (failed as { err: unknown }).err;
}

/** Photos loaded or measured at once. */
const PHOTO_LOADS = 6;

/**
 * The photos of one movie's init at a time on a page: a second init then finds what the first cached (the same photo is not decoded
 * twice, and putting it in the cache again does not warn) or, when the first went over its budget and cached nothing, decodes its own.
 * Waiting for a whole pass, not for each photo, cannot deadlock: two inits waiting each for a photo the other is decoding would.
 */
let photoPass: Promise<void> = Promise.resolve();

async function onePhotoPassAtATime(): Promise<() => void> {
  const before = photoPass;
  let release!: () => void;
  photoPass = new Promise<void>(resolve => { release = resolve; });
  await before;
  return release;
}

interface Photo {
  name: string;
  /** Its place in `movie.init({ assets })`: the handoff follows it, not the order the loads land in. */
  index: number;
  /** Where it loads from now: the file in hand, else its URL. */
  from: string | Blob;
  /** Where the streamer loads it from again: a Blob given (or behind a `blob:` URL, which its page may revoke), else the URL (the browser cache serves it). */
  again: string | Blob;
  /** Two names of one file share one decode. */
  key: string | Blob;
  /** What its texture is labelled (as Assets labels a texture by its URL). */
  label: string;
}

/** `source` is a picture this load decoded (null when only measured); `before` is the texture the page already had of it. */
interface Decoded { source: TextureSource | null; width: number; height: number; before: { url: string; texture: Texture } | null }

/**
 * Loads `movie.init({ assets })`. Sounds, videos and pictures that are not photos go through the `'pixi-effects'` Assets bundle as before.
 * Photos are decoded by our own loader, 6 at a time, adding up their bytes (decision 2): while the total stays within `budget.mb` each one is
 * kept, and at the end every photo is put in Assets under its name (`Assets.get` gives it as before). Once the total passes the budget no
 * more are loaded: the rest are only measured, and every photo goes to a streamer; the decoded ones are resident in it, in the order of
 * the assets, while they fit the budget (the rest are dropped). A photo the page already loaded (another movie, page code) is not decoded
 * again. Ticks `onProgress` (0 to 1) once per asset.
 */
export async function loadAssets(
  assets: AssetSpec[],
  audioContext: AudioContext,
  budget: { mb: number },
  ops: TextureOps<Texture, TextureSource>,
  onProgress?: (fraction: number) => void,
): Promise<LoadedAssets> {
  ensureLoadersRegistered(audioContext);
  const made: string[] = [];
  const decoded = new Map<string | Blob, Promise<Decoded>>();
  const budgetBytes = budget.mb * MB;
  let totalBytes = 0;
  let over = false;
  let bundled: Promise<unknown> = Promise.resolve();
  let release = () => {};
  let streamer: ImageStreamer | null = null;
  let handedOver = false;
  try {
    const count = assets.length;
    let done = 0, bundleDone = 0, lateDone = 0;
    const tell = () => onProgress?.(count === 0 ? 1 : Math.min(1, (done + bundleDone + lateDone) / count));
    const photos: Photo[] = [];
    const otherImages: Array<{ name: string; index: number }> = [];
    const bundle: Array<ReturnType<typeof assetsEntry>> = [];
    const unknown: Array<{ spec: AssetSpec; index: number }> = [];
    const late: Array<ReturnType<typeof assetsEntry>> = [];
    const photo = (name: string, index: number, r: ResolvedSource, src: AssetSpec['src']): Photo => ({
      name, index, label: r.url || (typeof File !== 'undefined' && src instanceof File ? src.name : 'Blob'), from: r.blob ?? r.url,
      again: typeof src !== 'string' || src.startsWith('blob:') ? r.blob! : r.url,
      key: src,
    });
    const other = (name: string, index: number, r: ResolvedSource, into: Array<ReturnType<typeof assetsEntry>>) => {
      if (r.kind === 'image') otherImages.push({ name, index });
      into.push(assetsEntry(name, r));
    };
    assets.forEach((a, index) => {
      const r = resolveByName(a, made);
      if (!r) unknown.push({ spec: a, index });
      else if (r.kind === 'photo') photos.push(photo(a.name, index, r, a.src));
      else other(a.name, index, r, bundle);
    });
    // what the names say loads at once, beside the photos; what only a fetch can say is found among the photos' loads
    Assets.addBundle('pixi-effects', bundle);
    bundled = Assets.loadBundle('pixi-effects', p => { bundleDone = p * bundle.length; tell(); });
    bundled.catch(() => {});   // awaited below; a photo that fails first must not leave it unhandled

    const decode = (p: Photo): Promise<Decoded> => {
      let d = decoded.get(p.key);
      if (!d) {
        d = (async () => {
          const before = await loadedBefore(p.key);
          if (before) return { source: null, width: before.texture.width, height: before.texture.height, before };
          try {
            if (over) return { source: null, ...await ops.measure(p.from), before: null };
            const source = await ops.load(p.from);
            return { source, width: source.width, height: source.height, before: null };
          } catch (err) { throw photoLoadError(p.name, p.again, err); }
        })();
        decoded.set(p.key, d);
      }
      return d;
    };
    // every name counts (a file named twice is two photos in the streamer); the total decides as each one lands
    const countPhoto = async (p: Photo) => {
      const d = await decode(p);
      totalBytes += photoBytes(d.width, d.height);
      if (totalBytes > budgetBytes) over = true;
    };
    const work: Array<Photo | { spec: AssetSpec; index: number }> = [...unknown, ...photos];
    if (work.length > 0) release = await onePhotoPassAtATime();
    await eachLimited(work, PHOTO_LOADS, async item => {
      if ('spec' in item) {
        const { spec, index } = item;
        const r = await resolveSource(spec, made);
        if (r.kind !== 'photo') { other(spec.name, index, r, late); return; }
        const p = photo(spec.name, index, r, spec.src);
        photos.push(p);
        await countPhoto(p);
      } else await countPhoto(item);
      done++;
      tell();
    });
    photos.sort((a, b) => a.index - b.index);
    const others = otherImages.sort((a, b) => a.index - b.index).map(o => o.name);

    if (!over) {
      // as Assets would have it: one texture per file, under every name it has
      const files = new Map<string | Blob, Photo[]>();
      for (const p of photos) files.set(p.key, [...(files.get(p.key) ?? []), p]);
      for (const [key, named] of files) {
        const d = await decoded.get(key)!;
        const names = named.map(p => p.name);
        if (d.before) {
          // the page has it already (another movie): the same texture under these names too, as a second Assets.load would give
          addNames(names, d.before.url);
          Cache.set([d.before.url, ...names], d.before.texture);
          continue;
        }
        const url = typeof key === 'string' ? key : URL.createObjectURL(key);   // Assets knows a file by a URL
        if (typeof key !== 'string') made.push(url);
        const texture = cacheAsLoaded(names, url, d.source!, named[0].label);
        if (typeof key !== 'string') blobTextures.set(key, { url, texture });
      }
    } else {
      // the photos decoded so far stay resident, in the order of the assets, while they fit; the rest were only to be measured
      streamer = new ImageStreamer(ops, budgetBytes, { budgetMB: budget.mb });
      const given = new Set<TextureSource>();
      let resident = 0;
      let full = false;
      for (const p of photos) {
        const d = await decoded.get(p.key)!;
        let loaded: TextureSource | undefined;
        if (d.source && !given.has(d.source) && !full) {   // a file named twice: one name holds the decoded picture
          const bytes = photoBytes(d.width, d.height);
          if (resident + bytes <= budgetBytes) {
            loaded = d.source;
            given.add(d.source);
            resident += bytes;
          } else full = true;
        }
        streamer.add(p.name, p.again, { width: d.width, height: d.height }, loaded);
      }
      for (const d of decoded.values()) {
        const { source } = await d;
        if (source && !given.has(source)) source.destroy();
      }
    }
    handedOver = true;
    release();   // the photos are cached (or the streamer's): the next init's photo pass may start, and finds them

    await bundled;
    if (late.length > 0) {
      Assets.add(late);
      await Assets.load(late.map(e => e.alias), p => { lateDone = p * late.length; tell(); });
    }
    return { streamer, totalBytes, otherImages: others, objectUrls: made };
  } catch (err) {
    // the decoded photos are destroyed before they are handed over; after, a streamer destroys its own (cached ones stay, as Assets keeps
    // what a bundle loaded before one of its files failed)
    if (handedOver) streamer?.destroy();
    else for (const d of decoded.values()) d.then(x => x.source?.destroy(), () => {});
    await Promise.allSettled([bundled]);   // an object URL is revoked only once nothing loads from it
    for (const url of made) URL.revokeObjectURL(url);
    throw err;
  } finally {
    release();   // a failed pass lets the next one go too
  }
}
