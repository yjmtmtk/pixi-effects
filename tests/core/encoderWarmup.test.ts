import { describe, it, expect, afterEach } from 'vitest';
import { warmH264Encoder, warmsEncoder, encoderWarm, WARM_FLAG } from '../../src/core/encoderWarmup';

// Chrome's hardware H.264 encoder takes about 4 s to start its constant-quality mode, once per browser (measured 2026-12-16 on an M1 Pro):
// one 16 × 16 frame through such an encoder starts it, so the export's own encoder starts at once.
const g = globalThis as Record<string, unknown>;
const saved = { VideoEncoder: g.VideoEncoder, VideoFrame: g.VideoFrame, OffscreenCanvas: g.OffscreenCanvas };
afterEach(() => { Object.assign(g, saved); delete g[WARM_FLAG]; });

function fakeWebCodecs(failConfigure = false, fail: { encode?: boolean; flush?: boolean; close?: boolean; flushResolve?: Promise<void> } = {}) {
  const configs: Record<string, unknown>[] = [], encodes: unknown[] = [], closed: number[] = [];
  g.OffscreenCanvas = class { constructor(public width: number, public height: number) {} getContext() { return { fillRect() {} }; } };
  g.VideoFrame = class { constructor(public source: unknown, public init: unknown) {} close() {} };
  g.VideoEncoder = class {
    configure(c: Record<string, unknown>) { if (failConfigure) throw new Error('NotSupportedError'); configs.push(c); }
    encode(_f: unknown, o: unknown) { if (fail.encode) throw new Error('EncodingError'); encodes.push(o); }
    flush() { return fail.flush ? Promise.reject(new Error('NotSupportedError: Unsupported bitrate mode')) : fail.flushResolve ?? Promise.resolve(); }
    close() { closed.push(1); if (fail.close) throw new Error('InvalidStateError: closed'); }
  };
  return { configs, encodes, closed };
}

describe('warmH264Encoder', () => {
  it('one 16 × 16 frame through an H.264 encoder in constant-quality mode, once per page', () => {
    const { configs, encodes } = fakeWebCodecs();
    warmH264Encoder(); warmH264Encoder();
    expect(configs).toEqual([{ codec: 'avc1.42001f', width: 16, height: 16, framerate: 30, bitrateMode: 'quantizer' }]);
    expect(encodes).toEqual([{ keyFrame: true, avc: { quantizer: 30 } }]);
    expect(g[WARM_FLAG]).toBeTruthy();
  });
  it('an encoder that fails later (flush rejects, close throws, as Chrome says "unsupported" asynchronously): no unhandled rejection, and the warm-up counts as finished', async () => {
    fakeWebCodecs(false, { flush: true, close: true });
    const unhandled: unknown[] = []; const on = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', on);
    try {
      warmH264Encoder();
      await encoderWarm();
      await new Promise((r) => setTimeout(r, 20));
    } finally { process.off('unhandledRejection', on); }
    expect(unhandled).toEqual([]);
  });
  it('an encode that throws closes the encoder it opened (a hardware encoder is not left to the garbage collector)', async () => {
    const { closed } = fakeWebCodecs(false, { encode: true });
    warmH264Encoder();
    await encoderWarm();
    expect(closed.length).toBe(1);
  });
  it('encoderWarm waits until the warm-up encoder is closed, so the export\'s own encoder never runs beside it (a machine with few hardware encoder sessions)', async () => {
    let finish!: () => void;
    const { closed } = fakeWebCodecs(false, { flushResolve: new Promise<void>((r) => { finish = r; }) });
    warmH264Encoder();
    let done = false; const waiting = encoderWarm(5000).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    finish(); await waiting;
    expect(closed.length).toBe(1);
  });
  it('encoderWarm gives up after its time limit when the warm-up never ends, and does not wait again', async () => {
    fakeWebCodecs(false, { flushResolve: new Promise<void>(() => {}) });
    warmH264Encoder();
    const t = Date.now(); await encoderWarm(50); expect(Date.now() - t).toBeLessThan(1000);
    const t2 = Date.now(); await encoderWarm(5000); expect(Date.now() - t2).toBeLessThan(100);
  });
  it('encoderWarm without a warm-up (a webm, another browser) returns at once', async () => {
    const t = Date.now(); await encoderWarm(5000); expect(Date.now() - t).toBeLessThan(100);
  });
  it('a browser without WebCodecs, or an encoder that refuses: nothing, and no error', () => {
    delete g.VideoEncoder;
    expect(() => warmH264Encoder()).not.toThrow();
    fakeWebCodecs(true);
    delete g[WARM_FLAG];
    expect(() => warmH264Encoder()).not.toThrow();
  });
  it('a page that was warmed already (the render command does it at the first line) is not warmed again', () => {
    const { configs } = fakeWebCodecs();
    g[WARM_FLAG] = true;
    warmH264Encoder();
    expect(configs).toEqual([]);
  });
});

describe('warmsEncoder: only an export that will use that mode', () => {
  it('mp4 or mov in H.264 at a quality word (the usual export), unless the software encoder is asked for', () => {
    expect(warmsEncoder('mp4', undefined)).toBe(true);
    expect(warmsEncoder('mov', { bitrate: 'low' })).toBe(true);
    expect(warmsEncoder('mp4', { codec: 'avc', hardware: 'prefer-hardware' })).toBe(true);
    expect(warmsEncoder('mp4', { hardware: 'no-preference' })).toBe(true);
    expect(warmsEncoder('mp4', { codec: null as unknown as string })).toBe(true);   // null is unset to chooseVideoCodec too
  });
  it('not for webm or mkv (VP9), another codec, a bitrate in bits a second (bitrate mode starts at once) or the software encoder', () => {
    expect(warmsEncoder('webm', undefined)).toBe(false);
    expect(warmsEncoder('mkv', undefined)).toBe(false);
    expect(warmsEncoder('mp4', { codec: 'hevc' })).toBe(false);
    expect(warmsEncoder('mp4', { bitrate: 8_000_000 })).toBe(false);
    expect(warmsEncoder('mp4', { bitrate: '8M' })).toBe(false);
    expect(warmsEncoder('mp4', { hardware: 'prefer-software' })).toBe(false);
  });
});
