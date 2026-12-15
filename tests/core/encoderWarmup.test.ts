import { describe, it, expect, afterEach } from 'vitest';
import { warmH264Encoder, warmsEncoder, WARM_FLAG } from '../../src/core/encoderWarmup';

// Chrome's hardware H.264 encoder takes about 4 s to start its constant-quality mode, once per browser (measured 2026-12-16 on an M1 Pro):
// one 16 × 16 frame through such an encoder starts it, so the export's own encoder starts at once.
const g = globalThis as Record<string, unknown>;
const saved = { VideoEncoder: g.VideoEncoder, VideoFrame: g.VideoFrame, OffscreenCanvas: g.OffscreenCanvas };
afterEach(() => { Object.assign(g, saved); delete g[WARM_FLAG]; });

function fakeWebCodecs(failConfigure = false) {
  const configs: Record<string, unknown>[] = [], encodes: unknown[] = [];
  g.OffscreenCanvas = class { constructor(public width: number, public height: number) {} getContext() { return { fillRect() {} }; } };
  g.VideoFrame = class { constructor(public source: unknown, public init: unknown) {} close() {} };
  g.VideoEncoder = class {
    configure(c: Record<string, unknown>) { if (failConfigure) throw new Error('NotSupportedError'); configs.push(c); }
    encode(_f: unknown, o: unknown) { encodes.push(o); }
    flush() { return Promise.resolve(); }
    close() {}
  };
  return { configs, encodes };
}

describe('warmH264Encoder', () => {
  it('one 16 × 16 frame through an H.264 encoder in constant-quality mode, once per page', () => {
    const { configs, encodes } = fakeWebCodecs();
    warmH264Encoder(); warmH264Encoder();
    expect(configs).toEqual([{ codec: 'avc1.42001f', width: 16, height: 16, framerate: 30, bitrateMode: 'quantizer' }]);
    expect(encodes).toEqual([{ keyFrame: true, avc: { quantizer: 30 } }]);
    expect(g[WARM_FLAG]).toBe(true);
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
