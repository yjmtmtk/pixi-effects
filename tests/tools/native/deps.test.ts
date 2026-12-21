// @vitest-environment node
// Native rendering finds Dawn, the napi canvas and ffmpeg, or says the one line that installs what is missing.
import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const { findNativeDeps, probeHardwareEncoder } = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/deps.mjs')).href);
const notFound = (spec: string) => Object.assign(new Error(`Cannot find package '${spec}'`), { code: 'ERR_MODULE_NOT_FOUND' });
const importer = (missing: string[] = [], broken: Record<string, string> = {}) => async (spec: string) => {
  if (missing.includes(spec)) throw notFound(spec);
  if (broken[spec]) throw new Error(broken[spec]);
  return { name: spec };
};
const ffmpeg = () => 'ffmpeg version 7.1';
const appleSiliconVT = process.platform === 'darwin' && process.arch === 'arm64' && / h264_videotoolbox /.test(spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout ?? '');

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
  it('--hardware prefer-hardware on Linux says VideoToolbox is macOS only, without probing', async () => {
    let probed = false;
    const r = await findNativeDeps({ importer: importer(), ffmpegVersion: ffmpeg, hardware: true, platform: 'linux', probe: () => { probed = true; return null; } });
    expect(probed).toBe(false);
    expect(r.ok).toBe(false);
    expect(r.problems).toContain('--hardware prefer-hardware uses VideoToolbox, which only macOS has: leave --hardware out to encode with libx264');
  });
  it('no ffmpeg: where to get it', async () => {
    const r = await findNativeDeps({ importer: importer(), ffmpegVersion: () => null });
    expect(r.problems).toEqual(['native rendering needs ffmpeg on the PATH (macOS: brew install ffmpeg; Debian/Ubuntu: apt install ffmpeg)']);
  });
  it('a package that is there but fails to load says its own error, not the install line', async () => {
    const r = await findNativeDeps({ importer: importer([], { webgpu: 'dlopen failed: libvulkan.so.1' }), ffmpegVersion: ffmpeg });
    expect(r.problems).toEqual(['native rendering could not load webgpu: dlopen failed: libvulkan.so.1']);
  });
  it('--hardware prefer-hardware on a Mac where VideoToolbox cannot encode a frame (an Intel Mac at a --quality, a Mac VM): what ffmpeg said, and the ways out', async () => {
    const asked: unknown[] = [];
    const r = await findNativeDeps({ importer: importer(), ffmpegVersion: ffmpeg, hardware: true, platform: 'darwin', probe: (o: unknown) => { asked.push(o); return '-q:v qscale not available for encoder. Use -b:v bitrate instead.'; } });
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual(['--hardware prefer-hardware: this ffmpeg cannot encode with h264_videotoolbox here (-q:v qscale not available for encoder. Use -b:v bitrate instead.): it needs macOS, and a --quality needs Apple silicon (on an Intel Mac give --video-bitrate, e.g. 8M); leave --hardware out to encode with libx264']);
    expect(asked).toEqual([{ bitrate: false }]);
    const ok = await findNativeDeps({ importer: importer(), ffmpegVersion: ffmpeg, hardware: true, bitrate: true, platform: 'darwin', probe: (o: unknown) => { asked.push(o); return null; } });
    expect(ok).toMatchObject({ ok: true, problems: [] });
    expect(asked[1]).toEqual({ bitrate: true });   // asked the way the render will encode: a bitrate works on an Intel Mac
    expect((await findNativeDeps({ importer: importer(), ffmpegVersion: ffmpeg, probe: () => { throw new Error('not asked without --hardware'); } })).ok).toBe(true);
  });
});

describe.skipIf(!appleSiliconVT)('probeHardwareEncoder, for real (a Mac with Apple silicon)', () => {
  it('one frame encodes: null, at a quality and at a bitrate', () => {
    expect(probeHardwareEncoder({ bitrate: false })).toBe(null);
    expect(probeHardwareEncoder({ bitrate: true })).toBe(null);
  });
});
