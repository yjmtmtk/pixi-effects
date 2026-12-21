// @vitest-environment node
// Web Audio for Node: exactly what the library's mix uses (buffers, buffer sources, gains with their automation, an offline render), and
// decoding by ffmpeg. The library's own mixdown() runs on it unchanged.
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const A: any = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/audio.mjs')).href);
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

/** A context of `seconds` at `rate`, with one constant (or given) buffer source played through a gain; returns the left channel. */
async function play(o: { rate?: number; seconds?: number; data?: Float32Array; bufferRate?: number; when?: number; offset?: number; loop?: boolean; stop?: number; gain?: (g: any) => void }) {
  const rate = o.rate ?? 1000;
  const ctx = new A.NodeOfflineAudioContext(2, Math.round(rate * (o.seconds ?? 2)), rate);
  const data = o.data ?? new Float32Array(rate).fill(0.5);
  const buf = ctx.createBuffer(2, data.length, o.bufferRate ?? rate);
  buf.copyToChannel(data, 0); buf.copyToChannel(data, 1);
  const src = ctx.createBufferSource();
  src.buffer = buf; src.loop = !!o.loop;
  const gain = ctx.createGain();
  o.gain?.(gain.gain);
  src.connect(gain).connect(ctx.destination);
  src.start(o.when ?? 0, o.offset ?? 0);
  if (o.stop !== undefined) src.stop(o.stop);
  const out = await ctx.startRendering();
  expect(out.getChannelData(1)).toEqual(out.getChannelData(0));
  return out.getChannelData(0) as Float32Array;
}

describe('NodeOfflineAudioContext', () => {
  it('a buffer starts on the sample of its start time and lasts its length', async () => {
    const d = await play({ when: 0.25 });
    expect(d[249]).toBe(0); expect(d[250]).toBe(0.5); expect(d[1249]).toBe(0.5); expect(d[1250]).toBe(0); expect(d.length).toBe(2000);
  });
  it('a linear ramp runs from the previous event to its own', async () => {
    const d = await play({ data: new Float32Array(2000).fill(1), gain: g => { g.setValueAtTime(0, 0); g.linearRampToValueAtTime(1, 1); } });
    expect(d[0]).toBe(0); expect(d[500]).toBeCloseTo(0.5, 3); expect(d[1000]).toBe(1); expect(d[1500]).toBe(1);
  });
  it('an offset skips into the buffer', async () => {
    const ramp = Float32Array.from({ length: 1000 }, (_, i) => i / 1000);
    expect((await play({ data: ramp, offset: 0.5 }))[0]).toBeCloseTo(0.5, 6);
  });
  it('a looped buffer repeats', async () => {
    const d = await play({ data: Float32Array.from({ length: 100 }, (_, i) => i / 100), loop: true, seconds: 0.35 });
    expect(Array.from(d.subarray(100, 200))).toEqual(Array.from(d.subarray(0, 100)));
    expect(d[349]).toBeCloseTo(0.49, 6);
  });
  it('stop ends it', async () => {
    const d = await play({ stop: 0.5 });
    expect(d[499]).toBe(0.5); expect(d[500]).toBe(0);
  });
  it('a buffer at another rate is resampled (linear): twice as long at half the rate', async () => {
    const d = await play({ data: Float32Array.from({ length: 500 }, (_, i) => i / 500), bufferRate: 500 });
    expect(d[2]).toBeCloseTo(1 / 500, 6); expect(d[3]).toBeCloseTo(1.5 / 500, 6); expect(d[999]).toBeCloseTo(499 / 500, 6); expect(d[1000]).toBe(0);   // past the last sample there is nothing to lean towards: it holds
  });
  it('sources add up', async () => {
    const ctx = new A.NodeOfflineAudioContext(2, 100, 1000);
    for (const v of [0.25, 0.5]) { const b = ctx.createBuffer(1, 100, 1000); b.getChannelData(0).fill(v); const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0); }
    const out = await ctx.startRendering();
    expect(out.getChannelData(0)[10]).toBe(0.75); expect(out.getChannelData(1)[10]).toBe(0.75);   // a mono buffer plays on both sides
  });
  it("the library's own mixdown() on it: a file sound at half volume rising to full", async () => {
    (globalThis as any).OfflineAudioContext = A.NodeOfflineAudioContext;
    (globalThis as any).AudioBuffer = A.NodeAudioBuffer;
    try {
      const { mixdown } = await import('../../../src/core/AudioMixer');
      const buffer = new A.NodeAudioBuffer({ numberOfChannels: 2, length: 2000, sampleRate: 1000 });
      buffer.getChannelData(0).fill(0.5); buffer.getChannelData(1).fill(0.5);
      const out = (await mixdown([{ buffer, loop: false, start: 0.2, end: 1.2, initialVolume: 0.5, volumeKeyframes: [{ time: 1, value: 1 }] } as never], 2, 1000))!;
      const d = out.getChannelData(0);
      expect(d[199]).toBe(0);
      for (const n of [200, 600, 999]) expect(d[n], `sample ${n}`).toBeCloseTo(0.5 * (0.5 + 0.5 * (n / 1000 - 0.2) / 0.8), 6);
      expect(d[1100]).toBeCloseTo(0.5, 6); expect(d[1200]).toBe(0);
    } finally { delete (globalThis as any).OfflineAudioContext; delete (globalThis as any).AudioBuffer; }
  });
});

describe.skipIf(!hasFfmpeg)('decoding by ffmpeg', () => {
  it('an mp3 becomes stereo float samples at the rate asked for', async () => {
    const b = await A.decodeWithFfmpeg(readFileSync(resolve(__dirname, '../../films/assets/bgm.mp3')), 48000);
    const seconds = Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', resolve(__dirname, '../../films/assets/bgm.mp3')], { encoding: 'utf8' }).stdout);
    expect(b.numberOfChannels).toBe(2); expect(b.sampleRate).toBe(48000);
    expect(Math.abs(b.length / 48000 - seconds)).toBeLessThan(0.05);
  });
  it('a mono file stays one channel at its own level, as a browser decodes it (the mix sends it to both sides at full level)', async () => {
    const wav = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-c:a', 'pcm_f32le', '-f', 'wav', 'pipe:1']).stdout;
    const b = await A.decodeWithFfmpeg(wav, 48000);
    expect(b.numberOfChannels).toBe(1);
    expect(Math.max(...b.getChannelData(0))).toBeCloseTo(0.125, 2);       // lavfi's sine is 1/8: not 3 dB down (ffmpeg's own -ac 2 up-mix)
  });
  it('a 5.1 file is mixed down to stereo with the Web Audio speaker rule (L + 0.7071 (C + SL)), the LFE left out', async () => {
    // one tone per channel at 0.1: FL 0.1, FC 0.1, LFE 0.1, SL 0.1 → left 0.1 + 0.7071 × 0.2
    const wav = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'aevalsrc=0.1|0|0.1|0.1|0.1|0:s=48000:d=0.2:c=5.1(side)', '-c:a', 'pcm_f32le', '-f', 'wav', 'pipe:1']).stdout;
    const b = await A.decodeWithFfmpeg(wav, 48000);
    expect(b.numberOfChannels).toBe(2);
    expect(b.getChannelData(0)[100]).toBeCloseTo(0.1 + 0.7071 * 0.2, 3);
    expect(b.getChannelData(1)[100]).toBeCloseTo(0.7071 * 0.1, 3);         // FR 0, FC 0.1, SR 0
  });
  it('a file with two sound streams: the first, which the channel count was read from (not the one ffmpeg would pick, with more channels)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pe-audio-two-'));
    try {
      const f = join(dir, 'two.mka');
      spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'aevalsrc=0.25:s=48000:d=0.2', '-f', 'lavfi', '-i', 'aevalsrc=0.05|0.05|0.05|0.05|0.05|0.05:s=48000:d=0.2:c=5.1(side)',
        '-map', '0', '-map', '1', '-c:a', 'pcm_f32le', '-disposition:a:0', '0', '-disposition:a:1', 'default', f]);
      const b = await A.decodeWithFfmpeg(readFileSync(f), 48000);
      expect(b.numberOfChannels).toBe(1);
      expect(b.getChannelData(0)[100]).toBeCloseTo(0.25, 3);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('decoding does not hold the page up: the channel count is read without waiting for ffprobe', () => {
    const wav = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', '-c:a', 'pcm_f32le', '-f', 'wav', 'pipe:1']).stdout;
    // against what waiting for ffprobe costs on this machine now (a busy one, as lavapipe beside the films, spawns slowly: 22 ms once)
    const s0 = performance.now();
    spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=channels', '-of', 'csv=p=0', '-i', 'pipe:0'], { input: wav });
    const waiting = performance.now() - s0;
    const t0 = performance.now();
    const p = A.decodeWithFfmpeg(wav, 48000);
    const held = performance.now() - t0;
    expect(held, `held ${held.toFixed(1)} ms; a wait for ffprobe took ${waiting.toFixed(1)} ms`).toBeLessThan(Math.max(10, waiting / 2));
    return p;
  });
  it("what ffmpeg cannot read is an EncodingError, as browsers name it", async () => {
    await expect(A.decodeWithFfmpeg(Uint8Array.of(1, 2, 3), 48000)).rejects.toThrow(/^EncodingError/);
  });
  it('an AudioContext decodes at its own rate and never plays', async () => {
    const ctx = new A.NodeAudioContext();
    expect(ctx.sampleRate).toBe(48000); expect(ctx.state).toBe('suspended');
    const b = await ctx.decodeAudioData(readFileSync(resolve(__dirname, '../../films/assets/bgm.mp3')).buffer.slice(0));
    expect(b.sampleRate).toBe(48000);
  });
});
