// The memory budget for photos (movie.init({ imageMemory })) and what kind of file an asset is.
// Pure: no pixi.js here, so a unit test and the checker can import it.

export type DeviceClass = 'desktop' | 'mobile';

type NavigatorLike = Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> & { userAgentData?: { mobile?: boolean } };

/** The sound files the library names in its sentences. */
export const AUDIO_FORMATS = 'mp3, wav, ogg, m4a, flac or opus';

export const MB = 1024 * 1024;

/** Megabytes of decoded photos kept at once when `imageMemory` is not written. */
export const DEFAULT_IMAGE_MEMORY: Record<DeviceClass, number> = { desktop: 1024, mobile: 384 };

/** A phone or a tablet, from what the browser says about itself (an iPad asking for the desktop site shows as a touch Mac). */
export function deviceClass(nav: NavigatorLike | undefined = (globalThis as { navigator?: NavigatorLike }).navigator): DeviceClass {
  if (!nav) return 'desktop';
  if (nav.userAgentData?.mobile === true) return 'mobile';
  if (/iPhone|iPad|iPod|Android/.test(nav.userAgent ?? '')) return 'mobile';
  if (nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1) return 'mobile';
  return 'desktop';
}

/** The budget in megabytes and where it came from. Anything written other than a number above 0 stops the movie. */
export function resolveImageMemory(option: unknown, nav?: NavigatorLike): { mb: number; from: 'written' | DeviceClass } {
  if (option === undefined) {
    const from = deviceClass(nav);
    return { mb: DEFAULT_IMAGE_MEMORY[from], from };
  }
  if (typeof option !== 'number' || !Number.isFinite(option) || option <= 0) {
    throw new Error(`pixi-effects: movie.init(): imageMemory is megabytes, a number above 0 (imageMemory: 512), got ${JSON.stringify(option)}`);
  }
  return { mb: option, from: 'written' };
}

/** `movie.init({ imageMaxSize })`: the most pixels on a photo's long side, or null (full size). Anything else than a whole number of 16 or more stops the movie. */
export function resolveImageMaxSize(option: unknown): number | null {
  if (option === undefined) return null;
  if (typeof option !== 'number' || !Number.isInteger(option) || option < 16) {
    throw new Error(`pixi-effects: movie.init(): imageMaxSize is the most pixels on a photo's long side, a whole number of 16 or more (imageMaxSize: 2048), got ${JSON.stringify(option)}`);
  }
  return option;
}

/** The size a photo of `w` x `h` is decoded at under a cap: its long side at `max`, the aspect kept, in whole pixels (at least 1); unchanged at or under it. */
export function cappedSize(w: number, h: number, max: number | null): { width: number; height: number } {
  if (max === null || Math.max(w, h) <= max) return { width: w, height: h };
  const k = max / Math.max(w, h);
  return w >= h ? { width: max, height: Math.max(1, Math.round(h * k)) } : { width: Math.max(1, Math.round(w * k)), height: max };
}

/** `photo` is a raster picture the budget counts (the browser decodes it; an animated gif shows its first frame); `image` is svg or ktx2. */
export type AssetKind = 'photo' | 'image' | 'sound' | 'video';

const PHOTO_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'bmp', 'heic', 'heif', 'jxl']);
const IMAGE_EXT = new Set(['svg', 'ktx2']);
/** The sound file extensions: the one list (AssetLoader builds its file test from it). */
export const SOUND_EXTENSIONS: readonly string[] = ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus'];
const SOUND_EXT = new Set(SOUND_EXTENSIONS);
const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'mkv']);

/** The kind a MIME type says; `null` when it says none we know. */
export function kindFromMime(mime: string): AssetKind | null {
  const m = mime.split(';')[0].trim().toLowerCase();   // parameters (`; charset=binary`) are not part of the type
  // every raster type is a photo (heic, heif, jxl, tiff …: a browser that cannot decode one stops init with the photo's sentence)
  if (m.startsWith('image/')) return m === 'image/svg+xml' || m === 'image/ktx2' ? 'image' : 'photo';
  if (m.startsWith('audio/') || m === 'application/ogg') return 'sound';
  if (m.startsWith('video/')) return 'video';
  return null;
}

/** The kind a name or URL says: the MIME of a data URL, else the extension (a query or a hash after it is allowed). A `blob:` URL or an unknown extension is `null`. */
export function kindFromName(src: string): AssetKind | null {
  if (src.startsWith('data:')) return kindFromMime(/^data:([^;,]*)/.exec(src)?.[1] ?? '');
  if (src.startsWith('blob:')) return null;
  const ext = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(src)?.[1].toLowerCase();
  if (!ext) return null;
  if (PHOTO_EXT.has(ext)) return 'photo';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (SOUND_EXT.has(ext)) return 'sound';
  if (VIDEO_EXT.has(ext)) return 'video';
  return null;
}

/** The sentence an asset of a kind the library cannot use stops init with; `src`, when it is a URL, is named too (a data URL by its type only). */
export function unknownKindMessage(name: string, mime: string, src?: string): string {
  const file = src === undefined ? '' : ` (${src.startsWith('data:') ? `${src.slice(0, src.indexOf(',') + 1)}…` : src})`;
  return `pixi-effects: asset "${name}"${file}: could not tell what kind of file it is (MIME "${mime}"); use a picture (png, jpg, webp, avif, gif, bmp, svg, ktx2), a sound (${AUDIO_FORMATS}) or a video (mp4, webm, mov, mkv)`;
}

/** What a decoded photo holds in memory: 4 bytes a pixel. */
export const photoBytes = (w: number, h: number): number => w * h * 4;

/**
 * How many times a picture held whole (in Assets) counts against the budget: PixiJS keeps its decoded picture beside the GPU copy, since
 * page code, another movie's renderer and a WebGL context given back upload it from there (WebKit measured 2 to 3 times the pixels). A
 * streamed photo's decoded picture is closed as soon as it is on the GPU: it counts once.
 */
export const WHOLE_COPIES = 2;

/** Whether photos of `totalBytes` decoded load whole under a budget of `budgetBytes`: while their copies fit. */
export const fitsWhole = (totalBytes: number, budgetBytes: number): boolean => totalBytes * WHOLE_COPIES <= budgetBytes;

/**
 * The bytes on the GPU of a texture source held whole: a compressed one (KTX2, Basis: PixiJS keeps its data as its resource, one array per
 * mip level) is the size of that data; any other is its pixels × 4.
 */
export function textureBytes(source: { pixelWidth?: number; pixelHeight?: number; uploadMethodId?: string; resource?: unknown }): number {
  if (source.uploadMethodId === 'compressed' && Array.isArray(source.resource)) {
    return (source.resource as Array<{ byteLength?: number } | null>).reduce((sum, level) => sum + (level?.byteLength ?? 0), 0);
  }
  return photoBytes(source.pixelWidth ?? 0, source.pixelHeight ?? 0);
}
