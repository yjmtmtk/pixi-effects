// @vitest-environment node
// Group 16 (Native): `pixi-effects render --native` draws a page in Node (Dawn for WebGPU, the napi canvas for 2D, ffmpeg to encode) and
// writes the file Chrome's export of the same page writes, within a tolerance. The answers, written before the films were run:
//  - docs/superpowers/specs/2026-12-15-native-render-design.md: "the same page, the same frames": the frame range, the motion blur and the
//    mix are the library's own (movie._exportPlan, movie._drawExportFrame, the library's mixdown run on our OfflineAudioContext);
//    "a native render is deterministic: twice the same page gives the same frames".
//  - What may differ: the GPU path (Dawn against Chrome's Dawn: the same shaders), text (Skia in the napi canvas against Chrome's Skia,
//    other system font lookup), the encoders (x264 against WebCodecs' H.264). So a frame is compared with Chrome's with a tolerance:
//    mean ≤ 3/255 and at most 2 % of the values off by more than 40/255. The sound is the same mix encoded by another AAC encoder:
//    the loudness within 0.5 LU, the length within 60 ms of the picture.
import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { chromeFile, diff, frameAt, frameCount, framemd5, lastNative, lastNativeAll, loudness, nativeEnabled, renderNative } from './support/native';

const MEAN = 3;               // in /255: diff() returns the mean of 0–255 values
const OVER = 0.02;
/** Each film's own bound, about twice what it measured (2026-12-15): a change that moves a film this far is a regression to look at,
 *  though it stays within the general tolerance (a canvas uploaded scaled instead of cut moved native-scenes from 0.45 to 2.3). */
const OWN_MAC: Record<string, number> = { 'native-layers': 2, 'native-scenes': 1, 'native-sound': 0.5, 'native-video': 1.5 };
/** On Linux (Mesa lavapipe, Noto CJK and Liberation Sans for Arial; `node scripts/native-linux.mjs`), measured 2026-12-21 against the Mac's
 *  Chrome exports: native-layers 0.91–1.46 (text in other faces), native-scenes 0.45–0.47, native-sound 0.01–0.02, native-video 0.45–0.89. */
const OWN_LINUX: Record<string, number> = { 'native-layers': 3, 'native-scenes': 1, 'native-sound': 0.5, 'native-video': 2 };
const OWN = process.platform === 'linux' ? OWN_LINUX : OWN_MAC;
const FRAMES = [0, 45, 89];

const native = describe.skipIf(!nativeEnabled);

/** The film rendered natively and by Chrome: frame count, and the three frames compared. */
async function againstChrome(name: string): Promise<void> {
  const n = await renderNative(name);
  const timing = lastNative.trim().split('\n').pop();
  // a film warns of nothing in Chrome: natively neither (two copies of a package warned "parser id conflict" and drew no 3D)
  expect(lastNativeAll.split('\n').filter((l) => /^page: (warn|error)/.test(l)), `${name}: the page's warnings`).toEqual([]);
  const c = await chromeFile(name);
  expect(await frameCount(n), 'the native file has the 90 frames of 3 s at 30 fps').toBe(90);
  for (const f of FRAMES) {
    const d = diff(await frameAt(n, f), await frameAt(c, f));
    console.log(`[native] ${name} frame ${f}: mean ${d.mean.toFixed(3)}/255, over-40 ${(d.over * 100).toFixed(3)} % · ${timing}`);
    expect(d.mean, `${name} frame ${f}: mean difference from Chrome's export`).toBeLessThanOrEqual(Math.min(MEAN, OWN[name] ?? MEAN));
    expect(d.over, `${name} frame ${f}: share of values off by more than 40/255`).toBeLessThanOrEqual(OVER);
  }
  // The tolerance is wider than one frame of motion (text alone differs by about 1/255): the timing is pinned apart. Native frame 45 is
  // nearer Chrome's frame 45 than Chrome's 44 or 46, so a picture drawn one frame early or late fails here.
  const n45 = await frameAt(n, 45);
  const at = diff(n45, await frameAt(c, 45)).mean;
  for (const k of [44, 46]) {
    const other = diff(n45, await frameAt(c, k)).mean;
    expect(at, `${name}: native frame 45 is ${at.toFixed(3)} from Chrome's 45 and ${other.toFixed(3)} from Chrome's ${k}`).toBeLessThan(other);
  }
}

native('Native: a page rendered without Chrome is Chrome\'s export within a tolerance', () => {
  it('native-layers (shapes, text, images, a nested composition, a filter, a mask, a 2.5D card): 90 frames, frames 0, 45, 89 as Chrome\'s', async () => {
    await againstChrome('native-layers');
  }, 240_000);

  it('native-scenes (scene2d, scene3d, canvas, wgsl): 90 frames, frames 0, 45, 89 as Chrome\'s', async () => {
    await againstChrome('native-scenes');
  }, 240_000);

  it('native-sound: the picture as Chrome\'s, the sound at -16 LUFS as Chrome\'s (0.5 LU), as long as the picture (60 ms)', async () => {
    await againstChrome('native-sound');
    const n = await loudness(await renderNative('native-sound'));
    const c = await loudness(await chromeFile('native-sound'));
    console.log(`[native] native-sound loudness: native ${n.integrated} LUFS ${n.seconds} s, Chrome ${c.integrated} LUFS ${c.seconds} s`);
    expect(Math.abs(n.integrated - c.integrated), `native ${n.integrated} LUFS, Chrome ${c.integrated} LUFS`).toBeLessThanOrEqual(0.5);
    expect(Math.abs(n.integrated - -16), `native ${n.integrated} LUFS, asked -16`).toBeLessThanOrEqual(0.5);
    expect(Math.abs(n.seconds - 3), `the native sound lasts ${n.seconds} s, the picture 3 s`).toBeLessThanOrEqual(0.06);
  }, 240_000);

  it('native-video (a 24 fps file as it is, looped, at speed 2, backward, through time keyframes, as a luma matte): frames as Chrome\'s, its sound as Chrome\'s, no decoder or copy left', async () => {
    const before = readdirSync(tmpdir()).filter((f) => f.startsWith('pe-native-video-'));
    await againstChrome('native-video');
    expect(readdirSync(tmpdir()).filter((f) => f.startsWith('pe-native-video-')), 'the copies of the video are removed at the end').toEqual(before);
    const n = await loudness(await renderNative('native-video'));
    const c = await loudness(await chromeFile('native-video'));
    console.log(`[native] native-video loudness: native ${n.integrated} LUFS ${n.seconds} s, Chrome ${c.integrated} LUFS ${c.seconds} s`);
    expect(Math.abs(n.integrated - c.integrated), `native ${n.integrated} LUFS, Chrome ${c.integrated} LUFS`).toBeLessThanOrEqual(0.5);
    expect(Math.abs(n.seconds - 3), `the native sound lasts ${n.seconds} s, the picture 3 s`).toBeLessThanOrEqual(0.06);
  }, 240_000);

  it('twice the same page natively gives the same frames (native-layers, native-scenes, native-video)', async () => {
    for (const name of ['native-layers', 'native-scenes', 'native-video']) {
      const a = await framemd5(await renderNative(name));
      const b = await framemd5(await renderNative(name));
      expect(a.split('\n').length, `${name}: 90 frame hashes`).toBe(90);
      expect(b, `${name}: the second render's frames are the first's`).toBe(a);
    }
  }, 240_000);

  it('--range 1:2 gives the 30 frames from 1 s, the first one the full render\'s frame 30; --motion-blur 4 blurs what moves', async () => {
    const full = await renderNative('native-layers');
    const part = await renderNative('native-layers', ['--range', '1:2']);
    expect(await frameCount(part), '1 s at 30 fps').toBe(30);
    const d = diff(await frameAt(part, 0), await frameAt(full, 30));
    expect(d.mean, 'the range\'s first frame is the full render\'s frame 30').toBeLessThanOrEqual(0.5);
    const blurred = await renderNative('native-layers', ['--motion-blur', '4']);
    expect(await frameCount(blurred)).toBe(90);
    const b = diff(await frameAt(blurred, 45), await frameAt(full, 45));
    console.log(`[native] motion blur 4 vs none at frame 45: mean ${b.mean.toFixed(3)}/255, over-40 ${(b.over * 100).toFixed(3)} %`);
    expect(b.over, 'the moving layers are smeared: some values differ by more than 40/255').toBeGreaterThan(0);
  }, 240_000);
});
