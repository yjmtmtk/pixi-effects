// @vitest-environment node
// The ffmpeg side of native rendering: the arguments for each format, and a real encode of raw frames and a mix.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const R: any = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/render.mjs')).href);
const E: any = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/encode.mjs')).href);
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const hasVideoToolbox = hasFfmpeg && / h264_videotoolbox /.test(spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout);
const base = { format: 'mp4', width: 1280, height: 720, frameRate: 30, pixFmt: 'bgra', frames: 90, out: 'o.mp4' };
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('ffmpegArgs', () => {
  it("--x264-preset: libx264's speed; medium when it is not given", () => {
    expect(after(E.ffmpegArgs({ ...base, x264Preset: 'veryfast' }), '-preset')).toBe('veryfast');
    expect(E.ffmpegArgs({ ...base, x264Preset: 'veryfast' })).not.toContain('medium');
    expect(after(E.ffmpegArgs(base), '-preset')).toBe('medium');
  });
  it('mp4 at high quality: CRF 18, a key frame every 2 s, the exact frame count, raw frames from stdin', () => {
    const a = E.ffmpegArgs(base);
    expect(after(a, '-crf')).toBe('18'); expect(after(a, '-g')).toBe('60'); expect(after(a, '-frames:v')).toBe('90');
    expect(after(a, '-pix_fmt')).toBe('bgra'); expect(after(a, '-s')).toBe('1280x720'); expect(after(a, '-i')).toBe('pipe:0');
    expect(a).toContain('+faststart'); expect(a).not.toContain('-c:a'); expect(a[a.length - 1]).toBe('o.mp4');
    expect(after(a, '-vf')).toBe('scale=out_color_matrix=bt709:out_range=tv,format=yuv420p');
  });
  it('a smaller picture: even sides, as the library rounds them', () => {
    expect(after(E.ffmpegArgs({ ...base, width: 1281, height: 721, scale: 0.5 }), '-vf')).toBe('scale=640:360:out_color_matrix=bt709:out_range=tv,format=yuv420p');
  });
  it('the quality ladder and a bitrate instead', () => {
    expect(after(E.ffmpegArgs({ ...base, quality: 'low' }), '-crf')).toBe('28');
    expect(after(E.ffmpegArgs({ ...base, quality: 'very-high' }), '-crf')).toBe('14');
    const b = E.ffmpegArgs({ ...base, videoBitrate: '8M' });
    expect(after(b, '-b:v')).toBe('8000000'); expect(after(b, '-maxrate')).toBe('8000000'); expect(after(b, '-bufsize')).toBe('16000000'); expect(b).not.toContain('-crf');
    // in whole bits a second, as the library reads it: to ffmpeg '8m' is 8 millibits
    for (const [v, bits] of [['8m', '8000000'], ['800k', '800000'], ['2.5M', '2500000'], ['8000000', '8000000']]) {
      expect(after(E.ffmpegArgs({ ...base, videoBitrate: v }), '-b:v'), v).toBe(bits);
      expect(after(E.ffmpegArgs({ ...base, videoBitrate: v, hardware: true }), '-b:v'), v).toBe(bits);
    }
  });
  it('with a mix: AAC at the quality’s bitrate, the float file as the second input', () => {
    const a = E.ffmpegArgs({ ...base, audioFile: 'a.f32' });
    expect(after(a, '-c:a')).toBe('aac'); expect(after(a, '-b:a')).toBe('192000');
    expect(a.join(' ')).toContain('-f f32le -ar 48000 -ac 2 -i a.f32');
    expect(after(E.ffmpegArgs({ ...base, audioFile: 'a.f32', quality: 'medium' }), '-b:a')).toBe('128000');
  });
  it('wav and ogg: the sound only', () => {
    const w = E.ffmpegArgs({ format: 'wav', audioFile: 'a.f32', out: 'o.wav' });
    expect(after(w, '-c:a')).toBe('pcm_s16le'); expect(w).not.toContain('pipe:0');
    const o = E.ffmpegArgs({ format: 'ogg', audioFile: 'a.f32', out: 'o.ogg' });
    expect(after(o, '-c:a')).toBe('libopus'); expect(after(o, '-b:a')).toBe('130000');
  });
  it('hardware (VideoToolbox): the quality ladder as its constant quality, matched to the x264 ladder by SSIM, or a bitrate', () => {
    const a = E.ffmpegArgs({ ...base, hardware: true });
    expect(after(a, '-c:v')).toBe('h264_videotoolbox'); expect(after(a, '-q:v')).toBe('77');
    expect(a).not.toContain('-crf'); expect(a).not.toContain('-preset'); expect(a).not.toContain('libx264');
    expect(after(a, '-g')).toBe('60'); expect(after(a, '-frames:v')).toBe('90');
    expect(after(a, '-vf')).toBe('scale=out_color_matrix=bt709:out_range=tv,format=yuv420p');
    expect(['very-low', 'low', 'medium', 'high', 'very-high'].map(q => after(E.ffmpegArgs({ ...base, hardware: true, quality: q }), '-q:v'))).toEqual(['47', '57', '67', '77', '82']);
    const b = E.ffmpegArgs({ ...base, hardware: true, videoBitrate: '8M' });
    expect(after(b, '-b:v')).toBe('8000000'); expect(b).not.toContain('-q:v');
  });
  it('encodeChoice: what the parsed command asks of the encoder (--draft, --quality, a quality word as --video-bitrate, --hardware)', () => {
    const choice = (...args: string[]) => E.encodeChoice(R.parseRenderArgs(['p.html', '--native', ...args]));
    expect(choice()).toEqual({ quality: 'high', videoBitrate: null, hardware: false });
    expect(choice('--draft', '--hardware', 'prefer-hardware')).toEqual({ quality: 'low', videoBitrate: null, hardware: true });
    expect(after(E.ffmpegArgs({ ...base, ...choice('--draft', '--hardware', 'prefer-hardware') }), '-q:v')).toBe('57');
    expect(choice('--draft', '--quality', 'very-high').quality).toBe('very-high');
    expect(choice('--video-bitrate', 'medium')).toEqual({ quality: 'medium', videoBitrate: null, hardware: false });
    expect(choice('--video-bitrate', '8m', '--hardware', 'prefer-hardware')).toEqual({ quality: 'high', videoBitrate: '8m', hardware: true });
    expect(choice('--hardware', 'prefer-software').hardware).toBe(false);
    expect(choice('--hardware', 'no-preference').hardware).toBe(false);
    expect(after(E.ffmpegArgs({ ...base, ...choice('--hardware', 'prefer-software') }), '-c:v')).toBe('libx264');
  });
  it('oddSides: H.264 needs even sides; a picture with an odd one is said before any frame (a smaller one is rounded even)', () => {
    expect(E.oddSides(1280, 720, 1)).toBe(null);
    expect(E.oddSides(321, 181, 0.5)).toBe(null);
    expect(E.oddSides(321, 180, 1)).toBe("native rendering encodes H.264, which needs even sides: this picture is 321 × 180 (give the movie an even width and height, or render it with --size 320x180 or --scale; Chrome's export, without --native, writes it as VP9)");
  });
  it("the audio bitrates are mediabunny's (what Chrome's export uses)", () => {
    expect(['very-low', 'low', 'medium', 'high', 'very-high'].map(q => E.audioBitrate('aac', q))).toEqual([96000, 96000, 128000, 192000, 192000]);
    expect(['very-low', 'low', 'medium', 'high', 'very-high'].map(q => E.audioBitrate('opus', q))).toEqual([19000, 36000, 69000, 130000, 247000]);
  });
});

describe.skipIf(!hasFfmpeg)('a real encode', () => {
  const probe = (file: string, entries: string, stream = 'v:0') => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', stream, '-show_entries', entries, '-of', 'json', file], { encoding: 'utf8' }).stdout);
  it('10 raw frames become 10 frames of H.264, yuv420p, that decode to the colour written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pe-enc-'));
    try {
      const out = join(dir, 'o.mp4');
      const enc = E.spawnEncoder(E.ffmpegArgs({ format: 'mp4', width: 64, height: 32, frameRate: 30, pixFmt: 'rgba', frames: 10, out }));
      const frame = new Uint8Array(64 * 32 * 4); for (let i = 0; i < frame.length; i += 4) { frame[i + 2] = 255; frame[i + 3] = 255; }
      for (let k = 0; k < 10; k++) await enc.write(frame);
      await enc.finish();
      const s = probe(out, 'stream=codec_name,pix_fmt,width,height,nb_read_frames').streams[0];
      expect(s).toMatchObject({ codec_name: 'h264', pix_fmt: 'yuv420p', width: 64, height: 32, nb_read_frames: '10' });
      const px = spawnSync('ffmpeg', ['-v', 'error', '-i', out, '-vf', 'select=eq(n\\,5)', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']).stdout;
      expect(Math.abs(px[32 * 3 * 16 + 0] - 0)).toBeLessThanOrEqual(3); expect(Math.abs(px[32 * 3 * 16 + 2] - 255)).toBeLessThanOrEqual(3);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it.skipIf(!hasVideoToolbox)('hardware: 10 raw frames become 10 frames of H.264 from VideoToolbox that decode to the colour written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pe-enc-'));
    try {
      const out = join(dir, 'o.mp4');
      const enc = E.spawnEncoder(E.ffmpegArgs({ format: 'mp4', width: 160, height: 96, frameRate: 30, pixFmt: 'rgba', frames: 10, out, hardware: true }));
      const frame = new Uint8Array(160 * 96 * 4); for (let i = 0; i < frame.length; i += 4) { frame[i + 2] = 255; frame[i + 3] = 255; }
      for (let k = 0; k < 10; k++) await enc.write(frame);
      await enc.finish();
      const s = probe(out, 'stream=codec_name,pix_fmt,width,height,nb_read_frames').streams[0];
      expect(s).toMatchObject({ codec_name: 'h264', pix_fmt: 'yuv420p', width: 160, height: 96, nb_read_frames: '10' });
      expect(probe(out, 'stream_tags=encoder').streams[0].tags.encoder).toMatch(/h264_videotoolbox/);
      const px = spawnSync('ffmpeg', ['-v', 'error', '-i', out, '-vf', 'select=eq(n\\,5)', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']).stdout;
      const at = (48 * 160 + 80) * 3;
      expect(px[at]).toBeLessThanOrEqual(6); expect(px[at + 2]).toBeGreaterThanOrEqual(249);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('a second of a mix beside 30 frames: AAC at 48 kHz, as long as the picture', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pe-enc-'));
    try {
      const out = join(dir, 'o.mp4'), audio = join(dir, 'a.f32');
      const l = Float32Array.from({ length: 48000 }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 440 * i / 48000));
      E.writeAudioFile({ numberOfChannels: 2, length: 48000, getChannelData: () => l }, audio);
      const enc = E.spawnEncoder(E.ffmpegArgs({ format: 'mp4', width: 64, height: 32, frameRate: 30, pixFmt: 'rgba', frames: 30, out, audioFile: audio }));
      for (let k = 0; k < 30; k++) await enc.write(new Uint8Array(64 * 32 * 4));
      await enc.finish();
      const s = probe(out, 'stream=codec_name,sample_rate,duration', 'a:0').streams[0];
      expect(s.codec_name).toBe('aac'); expect(s.sample_rate).toBe('48000');
      expect(Math.abs(Number(s.duration) - 1)).toBeLessThanOrEqual(0.05);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('a dead ffmpeg: write rejects with what ffmpeg said', async () => {
    const enc = E.spawnEncoder(['-hide_banner', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', '64x32', '-i', 'pipe:0', '-c:v', 'no-such-codec', '-f', 'null', '-']);
    let err: Error | null = null;
    try { for (let k = 0; k < 200; k++) await enc.write(new Uint8Array(64 * 32 * 4)); await enc.finish(); } catch (e) { err = e as Error; }
    expect(err?.message).toMatch(/no-such-codec|Unknown encoder/);
  });
});
