import { Assets, Cache, ExtensionType, Texture, extensions, getResolutionOfUrl, loadTextures, path, type TextureSource } from 'pixi.js';
import type { VideoSampleSink, InputVideoTrack } from 'mediabunny';
import { loadMediabunny } from './mediabunny';   // fetched for the first video asset, never by a movie without one
import type { AssetSpec } from '../types';
import { AUDIO_FORMATS, MB, SOUND_EXTENSIONS, WHOLE_COPIES, fitsWhole, kindFromMime, kindFromName, photoBytes, textureBytes, unknownKindMessage, type AssetKind } from './imageBudget';
import { CAPPED_AT_ONCE, ImageStreamer, photoLoadError, type TextureOps } from './ImageStreamer';
import { quietUnbind } from './quietUnbind';
import { unknownAsset, unloadedAsset, type AssetBinding, type AssetLookup } from './assetLookup';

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

/**
 * The Assets entry of a file that is not a photo. Its parser is named when the URL cannot say it: a Blob's object URL, and a raster picture
 * with a resolution in its name (`logo@2x.gif`), whose extension PixiJS's texture loader may not know (it knows jpeg, jpg, png, webp and avif).
 * Our own loaders take a file in hand as it is.
 */
export function assetsEntry(name: string, r: ResolvedSource): { alias: string; src: string; parser?: string; data?: BlobData } {
  if (!r.blob) return r.kind === 'image' && kindFromName(r.url) === 'photo' ? { alias: name, src: r.url, parser: 'texture' } : { alias: name, src: r.url };
  if (r.kind === 'sound') return { alias: name, src: r.url, parser: 'pixi-effects-audio', data: { blob: r.blob } };
  if (r.kind === 'video') return { alias: name, src: r.url, parser: 'pixi-effects-video', data: { blob: r.blob } };
  const mime = r.blob.type.split(';')[0].trim().toLowerCase();
  return { alias: name, src: r.url, parser: mime === 'image/svg+xml' ? 'svg' : mime === 'image/ktx2' ? 'ktx2' : 'texture' };
}

/** A photo of the list: its decoded size, where the streamer loads it again, and (under the budget) the texture Assets holds under its name. */
interface HeldPhoto { width: number; height: number; bytes: number; again: string | Blob; texture: Texture | null }
/**
 * An asset of the list that is not a photo: what Assets loaded (`value`), the URL it loaded it from (and its loader cache key), the object
 * URLs made for it, and whether its URL was added to the resolver as a name of its own (a rebuild loads an added asset by its URL).
 */
interface HeldOther { key: string; url: string; value: unknown; image: boolean; made: string[]; byUrl: boolean }
interface Held { src: AssetSpec['src']; photo: HeldPhoto | null; other: HeldOther | null }

/** The movie's assets: what init made of `movie.init({ assets })`, and what a rebuild with a new list goes on from. */
export interface AssetState {
  /** The photos' streamer when, all decoded, they would be over the budget; null when they all loaded (each is in Assets under its name). */
  streamer: ImageStreamer | null;
  /** The decoded size of the photos in bytes, name by name. */
  totalBytes: number;
  /** The pictures that are not photos (svg, ktx2, `@2x` names): loaded whole through Assets. */
  otherImages: string[];
  /** The object URLs made for Blob sources: the movie revokes them when it is destroyed. */
  objectUrls: string[];
  /** Every asset of the list, by name, in its order. */
  held: Map<string, Held>;
  budget: { mb: number; maxSize?: number | null };
  ops: TextureOps<Texture, TextureSource>;
  audioContext: AudioContext;
  /** While a rebuild loads a new list: the streamed photos it took off their names, by the key the tree on stage finds each under. */
  retired: Map<string, string> | null;
}

/**
 * How a tree finds the assets of a list: a streamed photo by its key in the streamer (a retired one by the key it is kept under), a photo
 * held whole and any other asset by what Assets loaded for it. A name the list does not have is looked for in Assets (the page may have
 * put it there itself), unless the list it replaced had it (`removed`).
 */
function lookupOver(list: () => Map<string, Held>, streamer: () => ImageStreamer | null, retired: () => Map<string, string> | null, removed: ReadonlySet<string>): AssetLookup {
  const fromCache = (name: string): AssetBinding | null => (Cache.has(name) ? { value: Cache.get(name) } : null);
  return {
    get(name) {
      const h = list().get(name);
      if (!h) return removed.has(name) ? null : fromCache(name);
      if (!h.photo) {
        const value = h.other!.value;
        // a picture page code unloaded (maybe loaded again by name): as for a photo below
        return value instanceof Texture && value.destroyed ? fromCache(name) : { value };
      }
      const key = retired()?.get(name);
      if (key !== undefined) return { key };
      if (streamer()?.has(name)) return { key: name };
      const texture = h.photo.texture;
      return texture && !texture.destroyed ? { value: texture } : fromCache(name);   // (page code unloaded it, maybe loaded it again by name)
    },
    names: () => [...list().keys()],
    missing: name => (list().has(name) ? unloadedAsset(name) : unknownAsset(name, [...list().keys()])),
  };
}

/** How the trees of a movie find its assets: always the movie's list as it is now. */
export function lookupOf(state: AssetState): AssetLookup {
  return lookupOver(() => state.held, () => state.streamer, () => state.retired, new Set());
}

/** The loader cache keys of the assets that are not photos which this library loaded (not the page's own): a rebuild may unload them. */
const libraryOthers = new Set<string>();

/** Loads Assets entries by `keys`, marking the loader cache keys that the load made (not found there before) as the library's. */
async function loadMarked<T>(load: () => Promise<T>, keys: string[]): Promise<T> {
  const fresh = keys.filter(key => !Assets.loader.promiseCache[key]);
  const out = await load();
  for (const key of fresh) if (Assets.loader.promiseCache[key]) libraryOthers.add(key);
  return out;
}

/**
 * Who shows what Assets holds for the movies of this page under the budget (a photo's texture, or the loader cache key of an asset that is
 * not a photo), each movie with the names it knows it by: two movies of the same assets share them ("the cache wins"), so one movie's
 * rebuild that removes an asset lets it go only when no other movie shows it.
 */
const holders = new Map<unknown, Map<AssetState, Set<string>>>();

function hold(thing: unknown, owner: AssetState, name: string): void {
  let by = holders.get(thing);
  if (!by) holders.set(thing, by = new Map());
  let names = by.get(owner);
  if (!names) by.set(owner, names = new Set());
  names.add(name);
}

/** `owner` no longer shows `thing` under `name`. Whether any movie still shows it. */
function unhold(thing: unknown, owner: AssetState, name: string): boolean {
  const by = holders.get(thing);
  const names = by?.get(owner);
  names?.delete(name);
  if (names && names.size === 0) by!.delete(owner);
  if (by && by.size === 0) holders.delete(thing);
  return holders.has(thing);
}

/** Whether a movie other than `owner` knows `thing` by `name`. */
function namedByOthers(thing: unknown, owner: AssetState, name: string): boolean {
  for (const [by, names] of holders.get(thing) ?? []) if (by !== owner && names.has(name)) return true;
  return false;
}

/** A destroyed movie shows nothing: what it held is left as it is (Assets keeps it), and another movie's rebuild may let it go. */
export function forgetAssets(state: AssetState): void {
  for (const [thing, by] of [...holders]) {
    by.delete(state);
    if (by.size === 0) holders.delete(thing);
  }
}

/**
 * One asset of `state`'s list leaves this movie: its name leaves Assets while it still names this movie's asset and (unless `replaced`: the
 * new list has the name again) no other movie knows it by it; what it is (a photo's texture, another asset this library loaded) is let go
 * when no other movie holds it; the object URLs made for it are revoked. A streamed photo is the streamer's (it goes with it).
 */
function letGoOf(state: AssetState, name: string, h: Held, replaced = false): void {
  if (h.photo) {
    const texture = h.photo.texture;
    if (!texture) return;   // streamed: the streamer lets it go
    // only a name this library gave the photo: one the page bound itself (and loaded the photo under) stays the page's
    if (ourNames.has(name) && Cache.has(name) && Cache.get(name) === texture && (replaced || !namedByOthers(texture, state, name))) { unbindName(name); ourNames.delete(name); }
    if (!unhold(texture, state, name)) letGo(texture);
    return;
  }
  const o = h.other!;
  if (Assets.resolver.hasKey(name) && Assets.resolver.resolve(name)?.src === o.url && (replaced || !namedByOthers(o.key, state, name))) unbindName(name);
  if (!unhold(o.key, state, name) && libraryOthers.has(o.key)) {
    libraryOthers.delete(o.key);
    unloadOther(o.url);
    if (o.byUrl) Assets.resolver.removeAlias(o.url);
    const inBundle = `pixi-effects-${name}`;   // init's bundle names it so too
    if (Assets.resolver.hasKey(inBundle) && Assets.resolver.resolve(inBundle)?.src === o.url) Assets.resolver.removeAlias(inBundle);
  }
  for (const url of o.made) URL.revokeObjectURL(url);
}

/**
 * `movie.destroy({ releaseAssets: true })`: every asset of the movie's list leaves Assets and is let go unless another live movie holds it
 * (`letGoOf`); what the page loaded through Assets itself stays (this library did not load it); the object URLs made for the list are
 * revoked, so the Blobs they named can be collected. Then the movie holds nothing (`forgetAssets`). Call it before the renderer goes: a
 * texture already destroyed with it is not known as this library's any more.
 */
export function releaseAssets(state: AssetState): void {
  for (const [name, h] of state.held) safely(() => letGoOf(state, name, h));
  for (const url of state.objectUrls) URL.revokeObjectURL(url);
  state.objectUrls = [];
  forgetAssets(state);
}

/**
 * The textures this library put in Assets (a photo cached under the budget, one loaded whole over it), with the loader cache entry it made,
 * and the Blob it was given as (its URL is then an object URL: one this library made when `madeUrls` has it).
 */
const libraryTextures = new WeakMap<Texture, { key: string; url: string; entry: unknown; blob: Blob | null }>();
/** The photo names this library put in Assets' resolver (`addNames`): only those leave it with a movie. */
const ourNames = new Set<string>();
/** The object URLs this library made for photos given as Blobs, to put them in Assets by a URL. */
const madeUrls = new Set<string>();

/**
 * Takes a texture this library put in Assets out of the loader cache and the cache by its URL (as `Assets.unload` does), and out of its own
 * lists. No movie shows it any more and its names are unbound: nothing loads from an object URL made for it, so that is revoked (the Blob
 * it keeps in memory goes). Whether it was this library's and still alive.
 */
function forgetTexture(texture: Texture): boolean {
  const own = libraryTextures.get(texture);
  if (!own || texture.destroyed) return false;   // the page's own, or unloaded by page code meanwhile
  if (Assets.loader.promiseCache[own.key] === own.entry) delete Assets.loader.promiseCache[own.key];
  if (Cache.has(own.url) && Cache.get(own.url) === texture) Cache.remove(own.url);
  libraryTextures.delete(texture);
  if (own.blob) {
    if (blobTextures.get(own.blob)?.texture === texture) blobTextures.delete(own.blob);
    if (madeUrls.delete(own.url)) URL.revokeObjectURL(own.url);
  }
  return true;
}

/** Destroys a texture this library put in Assets, after `forgetTexture` (its decoded picture is closed with its source). */
function letGo(texture: Texture): void {
  if (!forgetTexture(texture)) return;
  const loud = quietUnbind();   // the tree that drew it is gone; a bind group of its last draw may still hold it
  try { texture.destroy(true); } finally { loud(); }
}

// PixiJS has no call that takes one name out of the cache (Cache.remove takes every key set with it) or puts a name back in the resolver
// as it was: the fields its own Cache.remove and Resolver.removeAlias read and write are used for that.
type CacheFields = { _cacheMap: Map<string, { keys: string[] }> };
type ResolverFields = { _assetMap: Record<string, unknown>; _resolverHash: Record<string, unknown> };

/**
 * Takes `name` out of the cache and the resolver, leaving the other keys it was set with (the URL, other names of the same file). Gives the
 * function that puts it back as it was.
 */
function unbindName(name: string): () => void {
  const set = (Cache as unknown as CacheFields)._cacheMap.get(name);
  const value = set ? Cache.get(name) : undefined;
  if (set) {
    Cache.remove(name);
    const rest = set.keys.filter(k => k !== name);
    if (rest.length > 0) Cache.set(rest, value);
  }
  const resolver = Assets.resolver as unknown as ResolverFields;
  const asset = resolver._assetMap[name], hash = resolver._resolverHash[name];
  Assets.resolver.removeAlias(name);
  return () => {
    if (asset !== undefined) resolver._assetMap[name] = asset;
    if (hash !== undefined) resolver._resolverHash[name] = hash;
    if (set) Cache.set(set.keys, value);
  };
}

/** Puts photo names on a texture Assets holds by `url`, as init does. */
function bindPhoto(names: string[], url: string, texture: Texture): void {
  addNames(names, url);
  Cache.set([url, ...names], texture);
}

/**
 * Puts a decoded photo where `Assets.load` would have put it: the names in the resolver, the load in the loader's promise cache (with
 * PixiJS's texture parser, so `Assets.load(name)` gives this texture and `Assets.unload(name)` destroys it), the texture in the cache
 * under its URL and its names. As PixiJS's own texture loader does, a texture destroyed by hand leaves the caches.
 */
function cacheAsLoaded(names: string[], url: string, source: TextureSource, label: string, blob: Blob | null): Texture {
  source.label = label;
  const texture = new Texture({ source, label });
  const key = path.toAbsolute(url);
  const loaded = { promise: Promise.resolve(texture), parser: loadTextures };
  ourLoads.set(loaded, texture);
  libraryTextures.set(texture, { key, url, entry: loaded, blob });
  // first, so that a source destroyed after a failure below takes its entries with it
  const forget = () => {
    if (Assets.loader.promiseCache[key] !== loaded) return;   // unloaded already, or loaded again since
    delete Assets.loader.promiseCache[key];
    if (Cache.has(url) && Cache.get(url) === texture) Cache.remove(url);
  };
  texture.source.once('destroy', forget);
  texture.once('destroy', forget);
  addNames(names, url);
  Assets.loader.promiseCache[key] = loaded;
  Cache.set([url, ...names], texture);
  return texture;
}

/**
 * The names not yet in the resolver for this URL go in (a name it holds for this very URL is left alone: re-adding it warns). PixiJS's
 * texture parser is named: a Blob's object URL has no extension to pick it by, nor do PixiJS's tests know gif and bmp.
 */
function addNames(names: string[], url: string): string[] {
  const fresh = names.filter(name => !(Assets.resolver.hasKey(name) && Assets.resolver.resolve(name)?.src === url));
  if (fresh.length > 0) Assets.add({ alias: fresh, src: url, parser: 'texture' });
  for (const name of fresh) ourNames.add(name);
  return fresh;
}

/** The textures this page made of photos given as Blobs, with the URL Assets knows each by: a second movie of the same Blob takes it. */
const blobTextures = new WeakMap<Blob, { url: string; texture: Texture }>();

/** The loads `cacheAsLoaded` put in the loader's promise cache, with their texture: read without waiting. */
const ourLoads = new WeakMap<object, Texture>();
/** What a load of the page's own (page code, a bundle) turned out to be, once this file waited for it: a texture, `'other'` when it is
 *  something else (a text, a JSON), null when it failed. */
const otherLoads = new WeakMap<object, Texture | 'other' | null>();

type Found = { url: string; texture: Texture };

/**
 * A photo this page already loaded, as Assets would find it: a URL in the loader's promise cache (another movie, or page code, loaded it),
 * a Blob in `blobTextures`. Said at once (no waiting) when there is none or it is one of ours; a load of the page's own not yet looked at
 * is a promise to await before asking again. `'other'`: the page loaded this URL as something that is not a picture, which a photo must
 * not overwrite.
 */
function cachedNow(key: string | Blob): Found | null | 'other' | Promise<void> {
  if (typeof key !== 'string') {
    const known = blobTextures.get(key);
    if (!known) return null;
    // unloaded since: page code may have loaded it again by its name, from the same object URL
    return known.texture.destroyed ? cachedNow(known.url) : known;
  }
  const entry = Assets.loader.promiseCache[path.toAbsolute(key)];
  if (!entry) return null;
  const texture = ourLoads.get(entry) ?? (otherLoads.has(entry) ? otherLoads.get(entry)! : undefined);
  if (texture === undefined) return entry.promise.then(v => { otherLoads.set(entry, v instanceof Texture ? v : 'other'); }, () => { otherLoads.set(entry, null); });
  if (texture === 'other') return 'other';
  return texture && !texture.destroyed ? { url: key, texture } : null;
}

/** `cachedNow`, waiting for a load of the page's own when there is one. */
async function loadedBefore(key: string | Blob): Promise<Found | null | 'other'> {
  for (;;) {
    const found = cachedNow(key);
    if (!(found instanceof Promise)) return found;
    await found;
  }
}

/** The page loaded a photo's URL through Assets as something that is not a picture: the photo would overwrite it, so init stops. */
function conflictError(p: { name: string; again: string | Blob }): Error {
  return photoLoadError(p.name, p.again, 'the page already loaded this URL through Assets as something that is not a picture; unload it first (Assets.unload) or give the asset another src');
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

interface Photo {
  name: string;
  /** Its place in the list of assets: the handoff follows it, not the order the loads land in. */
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

function photoOf(name: string, index: number, r: ResolvedSource, src: AssetSpec['src']): Photo {
  return {
    name, index, label: r.url || (typeof File !== 'undefined' && src instanceof File ? src.name : 'Blob'), from: r.blob ?? r.url,
    again: typeof src !== 'string' || src.startsWith('blob:') ? r.blob! : r.url,
    key: src,
  };
}

/**
 * Decodes each file once (two names of one file share the decode), or only measures it once `measureOnly()` says so. A photo the page
 * already loaded (another movie, page code) is not decoded again.
 */
function decoder(ops: TextureOps<Texture, TextureSource>, decoded: Map<string | Blob, Promise<Decoded>>, measureOnly: () => boolean, own = false): (p: Photo) => Promise<Decoded> {
  return (p) => {
    let d = decoded.get(p.key);
    if (!d) {
      d = (async () => {
        // a movie with imageMaxSize decodes its own photos at its cap: what Assets holds (another size) is not looked at
        const now = own ? null : cachedNow(p.key);
        const before = now instanceof Promise ? await loadedBefore(p.key) : now;
        if (before === 'other') throw conflictError(p);
        if (before) return { source: null, width: before.texture.width, height: before.texture.height, before };
        try {
          if (measureOnly()) return { source: null, ...await ops.measure(p.from), before: null };
          const source = await ops.load(p.from);
          return { source, ...(ops.sizeOf?.(source) ?? { width: source.width, height: source.height }), before: null };
        } catch (err) { throw photoLoadError(p.name, p.again, err); }
      })();
      decoded.set(p.key, d);
    }
    return d;
  };
}

/**
 * Puts one file's decoded photo where Assets would have it, under `names` (none: under its URL only), and gives the texture with the URL
 * Assets knows it by. The cache wins: a texture of this file that the page got meanwhile (another movie's init running at the same time,
 * page code) is the one these names show too, as a second Assets.load would give it; the copy decoded here goes. The last look is made with
 * no wait before the texture goes in, so two handoffs at the same moment cannot both put one in. A source put in the cache, or destroyed, is
 * added to `handed`; one decoded again here to `redecoded`.
 */
async function handOver(key: string | Blob, named: Photo[], d: Decoded, ops: TextureOps<Texture, TextureSource>, names: string[], handed: Set<TextureSource>, redecoded: TextureSource[]): Promise<Found> {
  let source = d.source;
  let before: Found | null;
  for (;;) {
    const now = cachedNow(key);
    if (now instanceof Promise) { await now; continue; }
    if (now === 'other') throw conflictError(named[0]);   // the page loaded it meanwhile
    if (now || source) { before = now; break; }
    // the page's texture this load reused at its start was unloaded since: it decodes its own after all, and looks again
    source = await ops.load(named[0].from).catch(err => { throw photoLoadError(named[0].name, named[0].again, err); });
    redecoded.push(source);
  }
  if (before) {
    if (source) { handed.add(source); source.destroy(); }
    if (names.length > 0) bindPhoto(names, before.url, before.texture);
    return before;
  }
  // Assets knows a file by a URL: a Blob's object URL stays like any src (Assets.unload then Assets.load of the name loads it again, also
  // after this movie is destroyed while another shows the photo), so destroy() does not revoke it; a rebuild that lets the photo go does
  const known = typeof key === 'string' ? key : blobTextures.get(key)?.url;
  const url = known ?? URL.createObjectURL(key as Blob);
  let texture: Texture;
  try { texture = cacheAsLoaded(names, url, source!, named[0].label, typeof key === 'string' ? null : key); }
  catch (err) {
    if (known === undefined) URL.revokeObjectURL(url);   // made just now and never cached: nothing will load from it
    throw err;
  }
  handed.add(source!);   // in the cache now: a later failure leaves it there
  if (typeof key !== 'string') {
    blobTextures.set(key, { url, texture });
    if (known === undefined) madeUrls.add(url);
  }
  return { url, texture };
}

/**
 * Puts each file of `photos` in Assets (`handOver`), one texture per file as Assets would have it, in the order of the photos: under every
 * name it has (`withNames`), or under its URL only. `onFound` is told of each as it goes in (a rebuild undoes those if a later one fails).
 */
async function handOverFiles(photos: Photo[], decoded: Map<string | Blob, Promise<Decoded>>, ops: TextureOps<Texture, TextureSource>, withNames: boolean,
  handed: Set<TextureSource>, redecoded: TextureSource[], onFound: (f: Found) => void = () => {}): Promise<Map<string | Blob, Found>> {
  const files = new Map<string | Blob, Photo[]>();
  for (const p of photos) files.set(p.key, [...(files.get(p.key) ?? []), p]);
  const found = new Map<string | Blob, Found>();
  for (const [key, named] of files) {
    const f = await handOver(key, named, await decoded.get(key)!, ops, withNames ? named.map(p => p.name) : [], handed, redecoded);
    found.set(key, f);
    onFound(f);
  }
  return found;
}

/** A photo as it goes into a new streamer: its decoded size, and the picture a load decoded (null: only measured, or kept in Assets). */
interface StreamerItem { name: string; again: string | Blob; width: number; height: number; source: TextureSource | null }

/**
 * Fills a new streamer with `items`, in their order (the order of the assets). The decoded pictures are resident while they fit the budget;
 * after the first that does not, none is (a file named twice: one name holds the picture). Every picture of `decoded` that was not given is
 * destroyed. What is given or destroyed is added to `handed`.
 */
async function fillStreamer(streamer: ImageStreamer, items: StreamerItem[], decoded: Map<string | Blob, Promise<Decoded>>, budgetBytes: number, handed: Set<TextureSource>, bytesOf: (w: number, h: number) => number = photoBytes): Promise<void> {
  const given = new Set<TextureSource>();
  let resident = 0;
  let full = false;
  for (const it of items) {
    let loaded: TextureSource | undefined;
    if (it.source && !given.has(it.source) && !full) {
      const bytes = bytesOf(it.width, it.height);
      if (resident + bytes <= budgetBytes) {
        loaded = it.source;
        given.add(it.source);
        handed.add(it.source);
        resident += bytes;
      } else full = true;
    }
    streamer.add(it.name, it.again, { width: it.width, height: it.height }, loaded);
  }
  for (const d of decoded.values()) {
    const { source } = await d;
    if (source && !given.has(source)) { handed.add(source); source.destroy(); }
  }
}

/** The bytes on the GPU of a picture loaded whole (an SVG, a KTX2, an `@2x` photo; `textureBytes`), or 0 when it is not a texture. */
export function pictureBytes(value: unknown): number {
  const source = (value as { source?: Parameters<typeof textureBytes>[0] } | null | undefined)?.source;
  return source ? textureBytes(source) : 0;
}

/** `pictureBytes` of each name in Assets' cache: the pictures held whole under those names. */
export function heldWholeBytes(names: string[]): number {
  return names.reduce((sum, name) => sum + (Assets.cache.has(name) ? pictureBytes(Assets.cache.get(name)) : 0), 0);
}

/**
 * Loads `movie.init({ assets })`. Sounds, videos and pictures that are not photos go through the `'pixi-effects'` Assets bundle as before.
 * Photos are decoded by our own loader, 6 at a time, adding up their bytes (decision 2): while twice the total stays within `budget.mb` (`fitsWhole`:
 * a photo held whole keeps its decoded picture beside the GPU copy) each one is kept, and at the end every photo is put in Assets under its name (`Assets.get` gives it as before). Once it passes the budget no
 * more are loaded: the rest are only measured, and every photo goes to a streamer; the decoded ones are resident in it, in the order of
 * the assets, while they fit the budget (the rest are dropped). A photo the page already loaded (another movie, page code) is not decoded
 * again. Ticks `onProgress` (0 to 1) once per asset.
 */
export async function loadAssets(
  assets: AssetSpec[],
  audioContext: AudioContext,
  budget: { mb: number; maxSize?: number | null },
  ops: TextureOps<Texture, TextureSource>,
  onProgress?: (fraction: number) => void,
): Promise<AssetState> {
  // with imageMaxSize the photos are the movie's own: decoded at the cap while they fit the budget (measured after), held by a streamer
  const own = budget.maxSize != null;
  const bytesOf = (w: number, h: number) => (ops.decodedBytes ?? photoBytes)(w, h);
  let full = false;   // (own) the photos decoded so far fill the budget: the rest are measured
  // (own) the largest photo at its own size seen so far: two capped decodes are in flight at once, each a moment of a full photo, and
  // what is decoded leaves room for them
  let largestFull = 0;
  const inFlight = () => CAPPED_AT_ONCE * largestFull;
  ensureLoadersRegistered(audioContext);
  const made: string[] = [];
  const madeBy = new Map<string, string[]>();
  const decoded = new Map<string | Blob, Promise<Decoded>>();
  const budgetBytes = budget.mb * MB;
  let totalBytes = 0;
  let over = false;
  let bundled: Promise<unknown> = Promise.resolve();
  let streamer: ImageStreamer | null = null;
  /** Decoded sources that now belong elsewhere (the cache, the streamer) or are destroyed already: a failure leaves them alone. */
  const handed = new Set<TextureSource>();
  /** Photos decoded again at the handoff (the page's texture this init meant to reuse was unloaded meanwhile). */
  const redecoded: TextureSource[] = [];
  try {
    const count = assets.length;
    let done = 0, bundleDone = 0, lateDone = 0;
    const tell = () => onProgress?.(count === 0 ? 1 : Math.min(1, (done + bundleDone + lateDone) / count));
    const photos: Photo[] = [];
    const otherImages: Array<{ name: string; index: number }> = [];
    const bundle: Array<ReturnType<typeof assetsEntry>> = [];
    const unknown: Array<{ spec: AssetSpec; index: number }> = [];
    const late: Array<ReturnType<typeof assetsEntry>> = [];
    const other = (name: string, index: number, r: ResolvedSource, into: Array<ReturnType<typeof assetsEntry>>) => {
      if (r.kind === 'image') otherImages.push({ name, index });
      into.push(assetsEntry(name, r));
    };
    assets.forEach((a, index) => {
      const mine: string[] = [];
      const r = resolveByName(a, mine);
      made.push(...mine);
      madeBy.set(a.name, mine);
      if (!r) unknown.push({ spec: a, index });
      else if (r.kind === 'photo') photos.push(photoOf(a.name, index, r, a.src));
      else other(a.name, index, r, bundle);
    });
    // what the names say loads at once, beside the photos; what only a fetch can say is found among the photos' loads
    Assets.addBundle('pixi-effects', bundle);
    bundled = loadMarked(() => Assets.loadBundle('pixi-effects', p => { bundleDone = p * bundle.length; tell(); }), bundle.map(e => path.toAbsolute(e.src)));
    bundled.catch(() => {});   // awaited below; a photo that fails first must not leave it unhandled

    const decode = decoder(ops, decoded, () => (own ? full : over), own);
    // every name counts (a file named twice is two photos in the streamer); the total decides as each one lands
    const countPhoto = async (p: Photo) => {
      const d = await decode(p);
      totalBytes += bytesOf(d.width, d.height);
      if (own) {
        largestFull = Math.max(largestFull, photoBytes(d.width, d.height));
        if (totalBytes + inFlight() > budgetBytes) full = true;
      } else if (!fitsWhole(totalBytes, budgetBytes)) over = true;
    };
    const work: Array<Photo | { spec: AssetSpec; index: number }> = [...unknown, ...photos];
    await eachLimited(work, own ? CAPPED_AT_ONCE : PHOTO_LOADS, async item => {
      if ('spec' in item) {
        const { spec, index } = item;
        const r = await resolveSource(spec, made);   // (a string: no object URL is made for it)
        if (r.kind !== 'photo') { other(spec.name, index, r, late); return; }
        const p = photoOf(spec.name, index, r, spec.src);
        photos.push(p);
        await countPhoto(p);
      } else await countPhoto(item);
      done++;
      tell();
    });
    photos.sort((a, b) => a.index - b.index);
    const others = otherImages.sort((a, b) => a.index - b.index).map(o => o.name);

    await bundled;
    if (late.length > 0) {
      Assets.add(late);
      await loadMarked(() => Assets.load(late.map(e => e.alias), p => { lateDone = p * late.length; tell(); }), late.map(e => path.toAbsolute(e.src)));
    }
    // imageMemory holds every picture: the ones that are not photos (held whole, twice) count in whether the photos load whole, and are
    // reserved before the decoded photos go in the streamer
    const wholeOthers = heldWholeBytes(others);
    if (own || !fitsWhole(totalBytes + wholeOthers, budgetBytes)) over = true;
    let found = new Map<string | Blob, Found>();
    if (!over) {
      // as Assets would have it: one texture per file, under every name it has
      found = await handOverFiles(photos, decoded, ops, true, handed, redecoded);
    } else {
      // the photos decoded so far stay resident, in the order of the assets, while they fit; the rest were only to be measured
      streamer = new ImageStreamer(ops, budgetBytes, { budgetMB: budget.mb });
      streamer.reserve(WHOLE_COPIES * wholeOthers);
      const items: StreamerItem[] = [];
      for (const p of photos) {
        const d = await decoded.get(p.key)!;
        items.push({ name: p.name, again: p.again, width: d.width, height: d.height, source: d.source });
      }
      await fillStreamer(streamer, items, decoded, budgetBytes - WHOLE_COPIES * wholeOthers - (own ? inFlight() : 0), handed, bytesOf);
    }
    const state: AssetState = { streamer, totalBytes, otherImages: others, objectUrls: made, held: new Map(), budget, ops, audioContext, retired: null };
    const photoBy = new Map(photos.map(p => [p.name, p]));
    const entryOf = new Map([...bundle, ...late].map(e => [e.alias, e]));
    for (const a of assets) {
      const p = photoBy.get(a.name);
      if (p) {
        const d = await decoded.get(p.key)!;
        const texture = found.get(p.key)?.texture ?? null;
        state.held.set(a.name, { src: a.src, photo: { width: d.width, height: d.height, bytes: bytesOf(d.width, d.height), again: p.again, texture }, other: null });
        if (texture) hold(texture, state, a.name);
        continue;
      }
      const e = entryOf.get(a.name)!;
      const key = path.toAbsolute(e.src);
      state.held.set(a.name, { src: a.src, photo: null, other: { key, url: e.src, value: Cache.has(a.name) ? Cache.get(a.name) : undefined, image: others.includes(a.name), made: madeBy.get(a.name) ?? [], byUrl: false } });
      hold(key, state, a.name);
    }
    return state;
  } catch (err) {
    // a decoded photo not handed over is destroyed; the streamer destroys its own; a cached one stays, as Assets keeps what a bundle
    // loaded before one of its files failed
    streamer?.destroy();
    for (const d of decoded.values()) d.then(x => { if (x.source && !handed.has(x.source)) x.source.destroy(); }, () => {});
    for (const source of redecoded) if (!handed.has(source)) source.destroy();
    await Promise.allSettled([bundled]);   // an object URL is revoked only once nothing loads from it
    for (const url of made) URL.revokeObjectURL(url);
    throw err;
  }
}

/**
 * Takes an asset that is not a photo out of Assets as `Assets.unload` does (its URL out of the cache, its loader's own unload: a texture
 * destroyed, a spritesheet's frames, a font's face). The tree that showed it is gone; a bind group of its last draw may still hold a
 * texture, so that is said nothing of until the unload has run.
 */
function unloadOther(url: string): void {
  if (Cache.has(url)) Cache.remove(url);
  const loud = quietUnbind();
  Assets.loader.unload(url).catch(() => {}).finally(loud);
}

/** Whether `name` is free in Assets (nothing in the cache or the resolver under it): a name the list takes goes in only then. */
function freeName(name: string): boolean {
  return !Cache.has(name) && !Assets.resolver.hasKey(name);
}

/** What a rebuild with a new list of assets made ready (`stageAssets`), and how it is finished or taken back. */
export interface AssetChange {
  /** The assets added (a replaced one too), in the order of the new list. */
  added: string[];
  /** The assets removed (a replaced one too), in the order of the old list. */
  removed: string[];
  /** The streamer the new tree is built with: the movie's, a new one when the photos are over the budget only with this list, or null. */
  streamer: ImageStreamer | null;
  /** The streamed photos removed or replaced: the key the movie's streamer keeps each under for the tree on stage, by its name. */
  retired: Map<string, string>;
  /** How the new tree finds its assets (the new list; after the commit, the movie's list as every tree finds it). */
  lookup: AssetLookup;
  /**
   * Once the new tree is on stage and the old one is destroyed: the state is the new list's, then what it does not have is let go. `shown`:
   * the photos a layer of the new tree shows or keeps loaded (when the photos start to stream, their pictures move into the streamer first).
   */
  commit(shown?: ReadonlySet<string>): void;
  /** The rebuild failed: every asset is as it was. */
  rollback(): void;
}

function safely(fn: () => void): void {
  try { fn(); } catch (e) { console.warn('pixi-effects: cleanup step threw, continuing:', e); }
}

/**
 * Makes a rebuild's new list of assets ready while the old tree plays on (spec §8). An asset is the same when its name and `src` are
 * (`===`; a Blob by identity); the others are added or removed (a replaced one is both). The added ones load now, under their URL only: a
 * sound, a video, a picture that is not a photo through Assets; a photo decoded under the budget, measured when it streams. The budget is
 * counted again with the new list: over it the photos stream from now on (a new streamer; the photos in Assets move into it at the
 * commit), never the other way. The new tree finds the new list through `lookup`; the tree on stage still finds the old one (a streamed
 * photo removed or replaced is kept in the streamer under another key: `onRetired` is called with them at once, so the plan of the tree on
 * stage follows), and the page's Assets names move only at the commit. Nothing the old list had is destroyed before it. Under the budget,
 * what another movie of the page shows too (the cache wins) is not let go, nor a name it knows it by; a name is taken out of Assets only
 * while it still names this movie's asset.
 */
export async function stageAssets(list: AssetSpec[], state: AssetState, onRetired: (retired: Map<string, string>) => void): Promise<AssetChange> {
  if (!Array.isArray(list)) throw new Error(`pixi-effects: movie.rebuild({ assets }) is the whole new list of assets, as in movie.init({ assets }): an array of { name, src }; got ${list === null ? 'null' : typeof list}`);
  const seen = new Set<string>();
  for (const a of list as unknown[]) {
    const name = (a as { name?: unknown } | null)?.name;
    if (typeof name !== 'string') throw new Error(`pixi-effects: movie.rebuild({ assets }): each asset is { name, src }, as in movie.init({ assets }); got ${JSON.stringify(a)}`);
    if (seen.has(name)) throw new Error(`pixi-effects: movie.rebuild({ assets }): the name "${name}" is given twice; give each asset a name of its own`);
    seen.add(name);
  }
  const byName = new Map(list.map(a => [a.name, a]));
  const same = (name: string) => { const h = state.held.get(name); return h !== undefined && byName.has(name) && byName.get(name)!.src === h.src; };
  const removed = [...state.held.keys()].filter(name => !same(name));
  const addedSpecs = list.filter(a => !same(a.name));
  const addedNames = new Set(addedSpecs.map(a => a.name));

  const ops = state.ops, budgetBytes = state.budget.mb * MB, streamer0 = state.streamer;
  /** What puts the assets back as they were, in the order it was done (undone from the last). */
  const undo: Array<() => void> = [];
  const takeBack = () => { for (const fn of undo.splice(0).reverse()) safely(fn); };
  const made: string[] = [];
  const madeBy = new Map<string, string[]>();
  undo.push(() => { for (const url of made) URL.revokeObjectURL(url); });
  const decoded = new Map<string | Blob, Promise<Decoded>>();
  const handed = new Set<TextureSource>(), redecoded: TextureSource[] = [];
  undo.push(() => {
    for (const d of decoded.values()) d.then(x => { if (x.source && !handed.has(x.source)) x.source.destroy(); }, () => {});
    for (const source of redecoded) if (!handed.has(source)) source.destroy();
  });
  let othersLoading: Promise<unknown> = Promise.resolve();
  try {
    // what each added asset is
    const photos: Photo[] = [];
    const others: Array<{ name: string; r: ResolvedSource; entry: ReturnType<typeof assetsEntry>; key: string; byUrl: boolean; value?: unknown }> = [];
    await eachLimited(addedSpecs.map((a, index) => ({ a, index })), PHOTO_LOADS, async ({ a, index }) => {
      const mine: string[] = [];
      const pending = resolveSource(a, mine);   // the object URL it makes for a Blob is made before its first wait
      made.push(...mine);
      madeBy.set(a.name, mine);
      const r = await pending;
      if (r.kind === 'photo') { photos.push(photoOf(a.name, index, r, a.src)); return; }
      const entry = assetsEntry(a.name, r);
      others.push({ name: a.name, r, entry, key: path.toAbsolute(entry.src), byUrl: false });
    });
    photos.sort((x, y) => x.index - y.index);

    // the assets that are not photos load under their URL only (the page's names move at the commit)
    for (const o of others) {
      if (Assets.resolver.hasKey(o.entry.src)) continue;
      Assets.add({ ...o.entry, alias: o.entry.src });
      o.byUrl = true;
    }
    undo.push(() => {
      for (const o of others) {
        if (holders.has(o.key)) continue;   // another asset of the page is the same file
        if (libraryOthers.has(o.key)) { libraryOthers.delete(o.key); unloadOther(o.entry.src); }
        if (o.byUrl) Assets.resolver.removeAlias(o.entry.src);
      }
    });
    othersLoading = others.length > 0 ? loadMarked(() => Assets.load(others.map(o => o.entry.src)), others.map(o => o.key)) : Promise.resolve({});
    const values = await othersLoading as Record<string, unknown>;
    for (const o of others) o.value = values[o.entry.src];

    // the photos: the budget counted again with the new list
    let totalBytes = [...state.held].filter(([name]) => same(name)).reduce((sum, [, h]) => sum + (h.photo?.bytes ?? 0), 0);
    let over = streamer0 !== null;   // streaming already: an added photo is measured, it loads at its turn
    // with imageMaxSize (the photos are the movie's own, always in its streamer): an added photo is decoded now while it fits beside what
    // is resident, so the first frame that shows it does not wait (an app adds photos this way); measured after that
    const own = state.budget.maxSize != null;
    const bytesOf = (w: number, h: number) => (ops.decodedBytes ?? photoBytes)(w, h);
    // (what is resident, held whole, and two capped decodes in flight: each a moment of a full photo)
    const free = own && streamer0 ? budgetBytes - streamer0.stats.residentBytes - streamer0.stats.reservedBytes : 0;
    let largestFull = 0, decodedBytes = 0, full = free <= 0;
    const decode = decoder(ops, decoded, () => (own ? full : over), own);
    await eachLimited(photos, own ? CAPPED_AT_ONCE : PHOTO_LOADS, async p => {
      const d = await decode(p);
      const bytes = bytesOf(d.width, d.height);
      totalBytes += bytes;
      if (own) {
        largestFull = Math.max(largestFull, photoBytes(d.width, d.height));
        if (d.source) decodedBytes += bytes;
        if (decodedBytes + CAPPED_AT_ONCE * largestFull > free) full = true;
      } else if (!fitsWhole(totalBytes, budgetBytes)) over = true;
    });
    // (own) which decoded photos stay resident: in the order of the list, while they fit (the others are let go: they load at their turn)
    const keep = new Set<string>();
    if (own) {
      let room = free - CAPPED_AT_ONCE * largestFull;
      for (const p of photos) {
        const d = await decoded.get(p.key)!;
        if (!d.source) continue;
        const bytes = bytesOf(d.width, d.height);
        if (bytes <= room) { room -= bytes; keep.add(p.name); }
      }
    }
    // the pictures of the new list that are not photos (held whole) count too, as at init
    const wholeOthers = heldWholeBytes(state.otherImages.filter(same)) + others.filter(o => o.r.kind === 'image').reduce((sum, o) => sum + pictureBytes(o.value), 0);
    if (!fitsWhole(totalBytes + wholeOthers, budgetBytes)) over = true;
    const sizes = new Map<string, Decoded>();
    for (const p of photos) sizes.set(p.name, await decoded.get(p.key)!);
    const fresh = streamer0 === null && over;
    let streamer = streamer0;
    let found = new Map<string | Blob, Found>();
    if (!over) {
      // under the budget: each added file in Assets by its URL (its names go on it at the commit)
      found = await handOverFiles(photos, decoded, ops, false, handed, redecoded, f => undo.push(() => { if (!holders.has(f.texture)) letGo(f.texture); }));
    } else if (fresh) {
      // over the budget with this list: every photo of it goes to a new streamer, in its order. The kept ones are in Assets until the
      // swap (the tree on stage shows them), so they are not resident yet: the photo on screen at the swap is loaded once more for the new
      // tree, and until the swap the movie holds it twice (the budget and the old list's photos at most, for that moment). The added ones
      // decoded so far are resident while they fit.
      const s = streamer = new ImageStreamer(ops, budgetBytes, { budgetMB: state.budget.mb });
      s.reserve(WHOLE_COPIES * wholeOthers);   // before the fill and the adoption at the commit (the movie sets it again after the swap)
      undo.push(() => s.destroy());
      const addedPhoto = new Map(photos.map(p => [p.name, p]));
      const items: StreamerItem[] = [];
      for (const a of list) {
        const kept = same(a.name) ? state.held.get(a.name)!.photo : null;
        if (kept) { items.push({ name: a.name, again: kept.again, width: kept.width, height: kept.height, source: null }); continue; }
        const p = addedPhoto.get(a.name);
        if (!p) continue;
        const d = sizes.get(p.name)!;
        items.push({ name: p.name, again: p.again, width: d.width, height: d.height, source: d.source });
      }
      await fillStreamer(s, items, decoded, budgetBytes - WHOLE_COPIES * wholeOthers, handed);
    }
    for (const f of found.values()) {
      if (f.texture.destroyed) throw new Error(`pixi-effects: movie.rebuild({ assets }): a photo's texture (${f.url.startsWith('data:') ? 'a data URL' : f.url}) was unloaded from Assets while the rebuild loaded it; call rebuild again`);
    }

    // with no wait from here to the end: a streamed photo removed or replaced leaves its name in the movie's streamer (kept for the tree on
    // stage under another key), the added ones go in under their names; what the new list holds is held from now on (another movie that
    // lets go of the same thing meanwhile leaves it)
    const retired = new Map<string, string>();
    if (streamer0) {
      for (const name of removed) if (state.held.get(name)!.photo && streamer0.has(name)) retired.set(name, streamer0.retire(name));
      if (retired.size > 0) {
        state.retired = retired;
        undo.push(() => { state.retired = null; streamer0.restoreRetired(); });
      }
      for (const p of photos) {
        const d = sizes.get(p.name)!;
        // (own) decoded during the rebuild and kept: resident from now on; one that does not fit is let go (it loads at its turn)
        const loaded = d.source && !handed.has(d.source) && keep.has(p.name) ? d.source : undefined;
        if (loaded) handed.add(loaded);
        else if (d.source && !handed.has(d.source)) { handed.add(d.source); d.source.destroy(); }
        streamer0.add(p.name, p.again, { width: d.width, height: d.height }, loaded);
        undo.push(() => streamer0.drop(p.name, true));
      }
    } else if (!over) {
      for (const p of photos) {
        const f = found.get(p.key)!;
        hold(f.texture, state, p.name);
        undo.push(() => { unhold(f.texture, state, p.name); });
      }
    }
    for (const o of others) {
      hold(o.key, state, o.name);
      undo.push(() => { unhold(o.key, state, o.name); });
    }
    if (retired.size > 0) onRetired(retired);

    // the new list, taken on at the commit
    const next = new Map<string, Held>();
    const addedPhoto = new Map(photos.map(p => [p.name, p]));
    const addedOther = new Map(others.map(o => [o.name, o]));
    for (const a of list) {
      if (same(a.name)) { next.set(a.name, state.held.get(a.name)!); continue; }
      const p = addedPhoto.get(a.name);
      if (p) {
        const d = sizes.get(a.name)!;
        next.set(a.name, { src: a.src, photo: { width: d.width, height: d.height, bytes: bytesOf(d.width, d.height), again: p.again, texture: over ? null : found.get(p.key)!.texture }, other: null });
        continue;
      }
      const o = addedOther.get(a.name)!;
      next.set(a.name, { src: a.src, photo: null, other: { key: o.key, url: o.entry.src, value: o.value, image: o.r.kind === 'image', made: madeBy.get(a.name) ?? [], byUrl: o.byUrl } });
    }
    // the new tree finds the new list until the commit, then the movie's list as every tree does (a name removed is then looked for in
    // Assets like any name the list does not have: the commit took it out unless another movie still knows the asset by it)
    let committed = false;
    const pending = lookupOver(() => next, () => streamer, () => null, new Set(removed)), live = lookupOf(state);
    const lookup: AssetLookup = { get: name => (committed ? live : pending).get(name), names: () => (committed ? live : pending).names(), missing: name => (committed ? live : pending).missing(name) };

    const commit = (shown: ReadonlySet<string> = new Set()) => {
      // the state of the new list first: a release below that throws leaves the state right
      const old = state.held;
      const goneUrls = new Set(removed.flatMap(name => old.get(name)!.other?.made ?? []));
      state.held = next;
      state.streamer = streamer;
      state.retired = null;
      state.otherImages = [...next].filter(([, h]) => h.other?.image).map(([name]) => name);
      state.objectUrls = [...state.objectUrls.filter(url => !goneUrls.has(url)), ...made];
      state.totalBytes = [...next.values()].reduce((sum, h) => sum + (h.photo?.bytes ?? 0), 0);
      committed = true;
      undo.length = 0;

      if (retired.size > 0) safely(() => streamer0!.dropRetired());
      // the old list's names leave Assets: while each still names this movie's asset, and (removed, not replaced) no other movie knows it by it
      for (const name of removed) safely(() => letGoOf(state, name, old.get(name)!, byName.has(name)));
      // the new list's names go in, where they are free (as init has them: `Assets.get(name)` gives the asset)
      for (const [name, h] of next) {
        if (!addedNames.has(name)) continue;
        safely(() => {
          if (!freeName(name)) return;
          if (h.photo?.texture && !over) bindPhoto([name], found.get(addedPhoto.get(name)!.key)!.url, h.photo.texture);
          else if (h.other) { Assets.add(addedOther.get(name)!.entry); Cache.set(name, h.other.value); }
        });
      }
      if (fresh) {
        // the kept photos leave Assets for the streamer (shown by a layer or not: a streamed photo is not in Assets): the picture already
        // decoded goes with them while it fits, when this library put it there and no other movie shows it (else the streamer loads its own).
        // Those the new tree shows go first, so a photo no layer shows does not take the room of one that would be loaded again at its turn.
        const kept = [...next].filter(([name]) => shown.has(name)).concat([...next].filter(([name]) => !shown.has(name)));
        for (const [name, h] of kept) safely(() => {
          const texture = h.photo?.texture;
          if (!texture) return;   // added: streamed already
          h.photo!.texture = null;
          if (Cache.has(name) && Cache.get(name) === texture && !namedByOthers(texture, state, name)) unbindName(name);
          if (unhold(texture, state, name)) return;
          if (forgetTexture(texture)) streamer!.adopt(name, texture.source);
        });
      }
    };

    return { added: addedSpecs.map(a => a.name), removed, streamer, retired, lookup, commit, rollback: takeBack };
  } catch (err) {
    await Promise.allSettled([othersLoading]);   // an object URL is revoked only once nothing loads from it
    takeBack();
    throw err;
  }
}
