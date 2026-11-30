import { describe, it, expect } from 'vitest';
import {
  deviceClass, resolveImageMemory, DEFAULT_IMAGE_MEMORY, kindFromName, kindFromMime, fitsWhole, WHOLE_COPIES,
  unknownKindMessage, photoBytes, textureBytes, MB, AUDIO_FORMATS,
} from '../../src/core/imageBudget';
import { AUDIO_FORMATS as AUDIO_FORMATS_VIA_LOADER } from '../../src/core/AssetLoader';

const desktop = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36', platform: 'MacIntel', maxTouchPoints: 0 };
const iphone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', platform: 'iPhone', maxTouchPoints: 5 };
const android = { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36', platform: 'Linux armv8l', maxTouchPoints: 5 };

describe('deviceClass', () => {
  it('a desktop Chrome is desktop', () => { expect(deviceClass(desktop)).toBe('desktop'); });
  it('an iPhone and an Android phone are mobile', () => {
    expect(deviceClass(iphone)).toBe('mobile');
    expect(deviceClass(android)).toBe('mobile');
  });
  it('userAgentData.mobile says mobile', () => {
    expect(deviceClass({ ...desktop, userAgentData: { mobile: true } })).toBe('mobile');
  });
  it('an iPad that asks for the desktop site (MacIntel with touch) is mobile; a Mac without touch is not', () => {
    expect(deviceClass({ ...desktop, maxTouchPoints: 5 })).toBe('mobile');
    expect(deviceClass({ ...desktop, maxTouchPoints: 0 })).toBe('desktop');
  });
  it('"Mobile" alone, without one of the four words, is desktop', () => {
    expect(deviceClass({ ...desktop, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Mobile Safari/537.36' })).toBe('desktop');
  });
  it('no navigator at all is desktop', () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true });
    try { expect(deviceClass()).toBe('desktop'); }
    finally { if (real) Object.defineProperty(globalThis, 'navigator', real); }
  });
});

describe('resolveImageMemory', () => {
  it('the default depends on the device', () => {
    expect(DEFAULT_IMAGE_MEMORY).toEqual({ desktop: 1024, mobile: 384 });
    expect(resolveImageMemory(undefined, iphone)).toEqual({ mb: 384, from: 'mobile' });
    expect(resolveImageMemory(undefined, desktop)).toEqual({ mb: 1024, from: 'desktop' });
  });
  it('a written number wins, however small', () => {
    expect(resolveImageMemory(512, iphone)).toEqual({ mb: 512, from: 'written' });
    expect(resolveImageMemory(0.05, desktop).mb).toBe(0.05);
  });
  it.each([0, -1, '1GB', NaN, null, Infinity])('%s throws the sentence', (bad) => {
    expect(() => resolveImageMemory(bad, desktop)).toThrow(
      `pixi-effects: movie.init(): imageMemory is megabytes, a number above 0 (imageMemory: 512), got ${JSON.stringify(bad)}`);
  });
});

describe('kindFromName', () => {
  it('pictures that a photo budget counts', () => {
    for (const s of ['a.JPG', 'p/b.webp?v=2', 'c.png#x', 'data:image/jpeg;base64,AAAA']) expect(kindFromName(s), s).toBe('photo');
  });
  it('every raster picture is a photo: gif, bmp, heic, heif, jxl, and a data URL of any raster type (spec §0, ruling R25)', () => {
    for (const s of ['a.gif', 'b.bmp', 'c.HEIC', 'd.heif?v=1', 'e.jxl', 'data:image/tiff;base64,AAAA', 'data:image/heic;base64,AAAA']) expect(kindFromName(s), s).toBe('photo');
  });
  it('other images', () => {
    for (const s of ['d.svg', 'data:image/svg+xml,<svg/>', 'e.ktx2']) expect(kindFromName(s), s).toBe('image');
  });
  it('sounds and videos', () => {
    expect(kindFromName('m.ogg')).toBe('sound');
    expect(kindFromName('v.mp4')).toBe('video');
  });
  it('a blob URL, a route without an extension and an unknown extension are not told', () => {
    for (const s of ['blob:http://x/1', '/api/photo/7', 'f.json']) expect(kindFromName(s), s).toBeNull();
  });
});

describe('kindFromMime', () => {
  it('maps the MIME to a kind', () => {
    expect(kindFromMime('image/jpeg')).toBe('photo');
    expect(kindFromMime('image/svg+xml')).toBe('image');
    expect(kindFromMime('audio/mpeg')).toBe('sound');
    expect(kindFromMime('application/ogg')).toBe('sound');
    expect(kindFromMime('video/mp4')).toBe('video');
  });
  it('any raster image MIME is a photo; only svg and ktx2 are other pictures (spec §0, ruling R25)', () => {
    for (const m of ['image/gif', 'image/bmp', 'image/heic', 'image/heif', 'image/jxl', 'image/tiff', 'image/x-icon']) expect(kindFromMime(m), m).toBe('photo');
    for (const m of ['image/svg+xml', 'image/ktx2', 'IMAGE/SVG+XML; charset=utf-8']) expect(kindFromMime(m), m).toBe('image');
  });
  it('parameters after the type are ignored, and image/jpg is a photo', () => {
    expect(kindFromMime('image/jpeg; charset=binary')).toBe('photo');
    expect(kindFromMime(' Image/PNG ;q=1')).toBe('photo');
    expect(kindFromMime('image/jpg')).toBe('photo');
  });
  it('an unknown MIME is null', () => {
    expect(kindFromMime('application/octet-stream')).toBeNull();
    expect(kindFromMime('')).toBeNull();
  });
});

describe('the sentence and the sizes', () => {
  it('unknownKindMessage names the asset and the MIME', () => {
    expect(unknownKindMessage('pic', 'text/plain')).toBe(
      `pixi-effects: asset "pic": could not tell what kind of file it is (MIME "text/plain"); use a picture (png, jpg, webp, avif, gif, bmp, svg, ktx2), a sound (${AUDIO_FORMATS}) or a video (mp4, webm, mov, mkv)`);
  });
  it('unknownKindMessage names the file too when the asset is a URL (a data URL by its type only)', () => {
    expect(unknownKindMessage('pic', 'text/plain', 'media/notes.txt')).toBe(
      `pixi-effects: asset "pic" (media/notes.txt): could not tell what kind of file it is (MIME "text/plain"); use a picture (png, jpg, webp, avif, gif, bmp, svg, ktx2), a sound (${AUDIO_FORMATS}) or a video (mp4, webm, mov, mkv)`);
    expect(unknownKindMessage('pic', 'text/plain', 'data:text/plain;base64,' + 'A'.repeat(300))).toMatch(/^pixi-effects: asset "pic" \(data:text\/plain;base64,…\): could not/);
  });
  it('AssetLoader still exports the same AUDIO_FORMATS', () => { expect(AUDIO_FORMATS_VIA_LOADER).toBe(AUDIO_FORMATS); });
  it('a photo costs 4 bytes a pixel', () => {
    expect(MB).toBe(1048576);
    expect(photoBytes(1000, 500)).toBe(2_000_000);
  });

  it('a texture held whole costs its data when it is compressed (every mip level), else 4 bytes a pixel', () => {
    expect(textureBytes({ pixelWidth: 64, pixelHeight: 32 })).toBe(64 * 32 * 4);
    expect(textureBytes({ pixelWidth: 256, pixelHeight: 256, uploadMethodId: 'compressed', resource: [new Uint8Array(32768), new Uint8Array(8192), { byteLength: 2048 }] })).toBe(32768 + 8192 + 2048);
  });
});

describe('assetsEntry: the Assets entry of a picture that is not a photo', () => {
  it('names PixiJS\'s texture parser for a raster picture with a resolution in its name (its extension may be one PixiJS does not know)', async () => {
    const { assetsEntry } = await import('../../src/core/AssetLoader');
    for (const url of ['logo@2x.gif', 'a/b@2x.bmp?v=1', 'c@3x.heic', 'd@2x.heif', 'e@2x.jxl', 'f@2x.png']) {
      expect(assetsEntry('x', { kind: 'image', url, blob: null }), url).toEqual({ alias: 'x', src: url, parser: 'texture' });
    }
    // svg and ktx2 keep the parser PixiJS picks by their extension
    for (const url of ['g.svg', 'h@2x.svg', 'i.ktx2']) expect(assetsEntry('x', { kind: 'image', url, blob: null }), url).toEqual({ alias: 'x', src: url });
  });
});

describe('fitsWhole: photos held whole keep their decoded picture beside the GPU copy, so they load whole while twice them fits', () => {
  it('counts twice', () => {
    expect(WHOLE_COPIES).toBe(2);
    expect(fitsWhole(192 * 1024 * 1024, 384 * 1024 * 1024)).toBe(true);
    expect(fitsWhole(192 * 1024 * 1024 + 1, 384 * 1024 * 1024)).toBe(false);
    expect(fitsWhole(0, 0)).toBe(true);
  });
});

describe('imageMaxSize: the most pixels on a photo\'s long side', () => {
  it('resolveImageMaxSize: left out is none; a number of 16 or more is itself; anything else stops init with a sentence', async () => {
    const { resolveImageMaxSize } = await import('../../src/core/imageBudget');
    expect(resolveImageMaxSize(undefined)).toBeNull();
    expect(resolveImageMaxSize(2048)).toBe(2048);
    expect(resolveImageMaxSize(16)).toBe(16);
    for (const bad of [15, '2048', Number.NaN, Infinity, 0, -1, 2048.5]) {
      expect(() => resolveImageMaxSize(bad), String(bad)).toThrow(/imageMaxSize is the most pixels on a photo's long side, a whole number of 16 or more \(imageMaxSize: 2048\)/);
    }
  });

  it('cappedSize: the long side at the cap, the aspect kept, whole pixels; nothing changes at or under it', async () => {
    const { cappedSize } = await import('../../src/core/imageBudget');
    expect(cappedSize(4032, 3024, 2048)).toEqual({ width: 2048, height: 1536 });
    expect(cappedSize(3024, 4032, 2048)).toEqual({ width: 1536, height: 2048 });
    expect(cappedSize(64, 32, 16)).toEqual({ width: 16, height: 8 });
    expect(cappedSize(64, 64, 128)).toEqual({ width: 64, height: 64 });
    expect(cappedSize(64, 64, null)).toEqual({ width: 64, height: 64 });
    expect(cappedSize(5000, 3, 100)).toEqual({ width: 100, height: 1 });
  });
});
