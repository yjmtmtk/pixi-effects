// @vitest-environment node
// Native rendering finds Dawn, the napi canvas and ffmpeg, or says the one line that installs what is missing.
import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { findNativeDeps, hardwareEncoder } = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/deps.mjs')).href);
const notFound = (spec: string) => Object.assign(new Error(`Cannot find package '${spec}'`), { code: 'ERR_MODULE_NOT_FOUND' });
const importer = (missing: string[] = [], broken: Record<string, string> = {}) => async (spec: string) => {
  if (missing.includes(spec)) throw notFound(spec);
  if (broken[spec]) throw new Error(broken[spec]);
  return { name: spec };
};
const ffmpeg = () => 'ffmpeg version 7.1';

describe('findNativeDeps', () => {
  it('everything there: ok, and the modules handed back', async () => {
    const r = await findNativeDeps({ importer: importer(), ffmpegVersion: ffmpeg });
    expect(r).toMatchObject({ ok: true, problems: [], webgpu: { name: 'webgpu' }, canvas: { name: '@napi-rs/canvas' } });
  });
  it('the packages missing: one sentence with the whole install line (it also works where pixi-effects ran from the npx cache: installed in the page\'s folder, npx uses that copy)', async () => {
    const r = await findNativeDeps({ importer: importer(['webgpu', '@napi-rs/canvas']), ffmpegVersion: ffmpeg });
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual(["native rendering needs webgpu, @napi-rs/canvas installed beside pixi-effects: npm i -D pixi-effects pixi.js webgpu @napi-rs/canvas (in the page's folder; npx pixi-effects then runs that copy)"]);
  });
  it("a package the page needs joins the same line", async () => {
    const r = await findNativeDeps({ importer: importer(['webgpu', '@napi-rs/canvas']), ffmpegVersion: ffmpeg, extra: ['pixi-filters'] });
    expect(r.problems).toEqual(["native rendering needs webgpu, @napi-rs/canvas, pixi-filters installed beside pixi-effects: npm i -D pixi-effects pixi.js webgpu @napi-rs/canvas pixi-filters (in the page's folder; npx pixi-effects then runs that copy)"]);
  });
  it('no ffmpeg: where to get it', async () => {
    const r = await findNativeDeps({ importer: importer(), ffmpegVersion: () => null });
    expect(r.problems).toEqual(['native rendering needs ffmpeg on the PATH (macOS: brew install ffmpeg; Debian/Ubuntu: apt install ffmpeg)']);
  });
  it('a package that is there but fails to load says its own error, not the install line', async () => {
    const r = await findNativeDeps({ importer: importer([], { webgpu: 'dlopen failed: libvulkan.so.1' }), ffmpegVersion: ffmpeg });
    expect(r.problems).toEqual(['native rendering could not load webgpu: dlopen failed: libvulkan.so.1']);
  });
  it('--hardware prefer-hardware with an ffmpeg that has no hardware H.264 encoder: what to do instead', async () => {
    const r = await findNativeDeps({ importer: importer(), ffmpegVersion: ffmpeg, hardware: true, encoders: () => ' V....D libx264  libx264 H.264' });
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual(['--hardware prefer-hardware: this ffmpeg has no hardware H.264 encoder (native rendering uses h264_videotoolbox, on macOS); leave --hardware out to encode with libx264']);
    const ok = await findNativeDeps({ importer: importer(), ffmpegVersion: ffmpeg, hardware: true, encoders: () => ' V....D h264_videotoolbox    VideoToolbox H.264 Encoder (codec h264)' });
    expect(ok).toMatchObject({ ok: true, problems: [] });
  });
});

describe('hardwareEncoder', () => {
  it("the name when ffmpeg lists it, null when it does not or there is no ffmpeg", () => {
    expect(hardwareEncoder(() => ' V....D h264_videotoolbox    VideoToolbox H.264 Encoder (codec h264)\n V....D libx264')).toBe('h264_videotoolbox');
    expect(hardwareEncoder(() => ' V....D libx264  libx264 H.264')).toBe(null);
    expect(hardwareEncoder(() => null)).toBe(null);
  });
});

