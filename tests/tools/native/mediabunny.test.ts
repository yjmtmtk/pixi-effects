// @vitest-environment node
// The stand-in for mediabunny under --native: what the library's video loader and FrameCache use (Input, the tracks, Conversion to a WAV,
// VideoSampleSink), done with ffprobe and ffmpeg. Frames keep the file's own times and are not rotated, as Chrome's export draws them.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const napi: any = await import('@napi-rs/canvas');
const M: any = await import(pathToFileURL(path.resolve(__dirname, '../../../ai/tools/native/mediabunny.mjs')).href);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-mb-test-'));
const file = (n: string) => path.join(dir, n);
const ff = (...args: string[]) => { const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...args]); if (r.status !== 0) throw new Error(String(r.stderr)); };
const blobOf = (n: string) => new Blob([fs.readFileSync(file(n))]);
const bytes = (frame: any) => Buffer.from(frame.getContext('2d').getImageData(0, 0, frame.displayWidth, frame.displayHeight).data);

beforeAll(() => {
  if (!hasFfmpeg) return;
  // the page's globals the stand-in draws frames with (the shim gives the same ones)
  (globalThis as any).document ??= { createElement: () => napi.createCanvas(1, 1) };
  (globalThis as any).ImageData ??= napi.ImageData;
  ff('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '8', '-c:a', 'aac', '-shortest', file('clip.mp4'));
  ff('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file('silent.mp4'));
  ff('-i', file('clip.mp4'), '-c', 'copy', '-output_ts_offset', '0.5', file('late.mp4'));
  ff('-display_rotation', '90', '-i', file('clip.mp4'), '-c', 'copy', file('turned.mp4'));
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'aac', file('sound.m4a'));
  // frames that say their own number (the grey of frame N is 16 + 4N): open GOPs (leading B-frames decoded after their key frame, which
  // refer to the GOP before), the same frames cut with an edit list (packets the decoder drops), and two frames one tick apart
  const numbered = 'nullsrc=size=64x64:rate=24:duration=1,geq=lum=16+4*N:cb=128:cr=128';
  ff('-f', 'lavfi', '-i', numbered, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-x264-params', 'open-gop=1:keyint=12:min-keyint=1:scenecut=0:bframes=3',
    '-video_track_timescale', '12288', file('open.mp4'));
  ff('-ss', '0.3', '-i', file('open.mp4'), '-c', 'copy', file('trim.mp4'));
  ff('-f', 'lavfi', '-i', numbered, '-vf', 'setpts=(N*512-eq(N\\,5)*511)/(12288*TB)', '-fps_mode', 'passthrough', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-video_track_timescale', '12288', file('tick.mp4'));
});
afterAll(() => { M.endAll?.(); fs.rmSync(dir, { recursive: true, force: true }); });

async function open(n: string) {
  const input = new M.Input({ source: new M.BlobSource(blobOf(n)), formats: M.ALL_FORMATS });
  return { input, video: await input.getPrimaryVideoTrack(), audio: await input.getPrimaryAudioTrack() };
}
/** The number a numbered frame shows (its grey, read back through BT.709 limited range). */
const number = (frame: any) => Math.round(frame.getContext('2d').getImageData(32, 32, 1, 1).data[0] / (255 / 219 * 4));
async function all(sink: any, start = 0) { const out: any[] = []; for await (const s of sink.samples(start)) out.push(s); return out; }

describe.skipIf(!hasFfmpeg)('the mediabunny stand-in', { timeout: 30_000 }, () => {   // each test starts ffmpeg several times: slow on a busy machine
  it('has the names the library loads it by, and an Output that says what native rendering writes with', () => {
    for (const k of ['Input', 'BlobSource', 'ALL_FORMATS', 'Output', 'WavOutputFormat', 'BufferTarget', 'Conversion', 'VideoSampleSink']) expect(M[k], k).toBeDefined();
    expect(typeof M.Output).toBe('function');
    const out = new M.Output({ format: {}, target: new M.BufferTarget() });
    expect(() => out.start()).toThrow(/native rendering writes the file with ffmpeg/);
  });

  it('a video track decodes and lasts as long as its frames; a file with no video has none', async () => {
    const { video, audio } = await open('clip.mp4');
    expect(await video.canDecode()).toBe(true);
    expect(await video.computeDuration()).toBeCloseTo(1, 6);
    expect(await audio.computeDuration()).toBeGreaterThan(0.9);
    expect((await open('silent.mp4')).audio).toBeNull();
    expect((await open('sound.m4a')).video).toBeNull();
  });

  it('samples() gives every frame in order with the file\'s times; a frame is a canvas of the picture\'s size', async () => {
    const { video } = await open('clip.mp4');
    const got = await all(new M.VideoSampleSink(video));
    expect(got.length).toBe(24);
    got.forEach((s, k) => expect(s.timestamp).toBeCloseTo(k / 24, 9));
    const f = got[5].toVideoFrame();
    expect([f.displayWidth, f.displayHeight]).toEqual([320, 180]);
    expect(f.allocationSize()).toBe(320 * 180 * 4);
    expect(bytes(f)).not.toEqual(bytes(got[6].toVideoFrame()));     // the counter in the picture moves: a frame is its own picture
    for (const s of got) s.close();
  });

  it('a pass from the middle starts at the frame that covers the time, with the same picture as read from the start', async () => {
    const { video } = await open('clip.mp4');
    const sink = new M.VideoSampleSink(video);
    const whole = await all(sink);
    const mid = await all(sink, 0.51);                            // frame 12 starts at 0.5 and covers 0.51 (between key frames: -g 8)
    expect(mid[0].timestamp).toBeCloseTo(0.5, 9);
    expect(mid.length).toBe(12);
    expect(bytes(mid[0].toVideoFrame())).toEqual(bytes(whole[12].toVideoFrame()));
    expect(bytes(mid[3].toVideoFrame())).toEqual(bytes(whole[15].toVideoFrame()));
    const one = await sink.getSample(0.51);
    expect(one.timestamp).toBeCloseTo(0.5, 9);
    expect(bytes(one.toVideoFrame())).toEqual(bytes(whole[12].toVideoFrame()));
    expect(bytes((await sink.getSample(1 / 24)).toVideoFrame())).toEqual(bytes(whole[1].toVideoFrame()));   // exactly on a frame's start
  }, 90_000);                                                        // 9 s alone in Docker; past 30 s beside the films on lavapipe

  it('videos opened at the same time stay apart (each its own copy): a page loads its video assets together', async () => {
    ff('-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file('small.mp4'));
    const [a, b] = await Promise.all([open('clip.mp4'), open('small.mp4')]);
    expect([a.video.displayWidth, b.video.displayWidth]).toEqual([320, 160]);
    const [fa, fb] = await Promise.all([new M.VideoSampleSink(a.video).getSample(0), new M.VideoSampleSink(b.video).getSample(0)]);
    expect([fa.toVideoFrame().displayWidth, fb.toVideoFrame().displayWidth]).toEqual([320, 160]);
  });

  it('a file that is not a video stops with a sentence that names no temporary path', async () => {
    const input = new M.Input({ source: new M.BlobSource(new Blob([Buffer.from('not a video at all')])), formats: M.ALL_FORMATS });
    const err = await input.getPrimaryVideoTrack().catch((e: Error) => e);
    expect(err.message).toMatch(/^the video could not be read by ffprobe \(.+\)$/);
    expect(err.message).not.toMatch(/pe-native-video|\/var\/|\/tmp\//);
  });

  it('times are the file\'s own: a file that starts late has no frame before its start', async () => {
    const { video } = await open('late.mp4');
    const sink = new M.VideoSampleSink(video);
    expect(await sink.getSample(0.2)).toBeNull();
    expect((await sink.getSample(0.5)).timestamp).toBeCloseTo(0.5, 9);
    const got = await all(sink, 0.2);
    expect(got[0].timestamp).toBeCloseTo(0.5, 9);
    expect(got.length).toBe(24);
  });

  it('a phone video\'s rotation is not applied, as Chrome\'s export draws it', async () => {
    const { video } = await open('turned.mp4');
    const f = (await new M.VideoSampleSink(video).getSample(0)).toVideoFrame();
    expect([f.displayWidth, f.displayHeight]).toEqual([320, 180]);
  });

  it('closing a pass early ends its ffmpeg; endAll ends every one', async () => {
    const { video } = await open('clip.mp4');
    const sink = new M.VideoSampleSink(video);
    const it1 = sink.samples(0);
    await it1.next();
    expect(M.liveProcesses()).toBe(1);
    await it1.return(undefined);
    expect(M.liveProcesses()).toBe(0);
    const it2 = sink.samples(0);
    await it2.next();
    expect(M.liveProcesses()).toBe(1);
    M.endAll();
    expect(M.liveProcesses()).toBe(0);
  });

  it('Conversion to WAV gives the sound of the file, which the native decodeAudioData reads', async () => {
    const { input } = await open('clip.mp4');
    const out = new M.Output({ format: new M.WavOutputFormat(), target: new M.BufferTarget() });
    const conv = await M.Conversion.init({ input, output: out, video: { discard: true } });
    await conv.execute();
    const buf = Buffer.from(out.target.buffer);
    expect(out.target.buffer).toBeInstanceOf(ArrayBuffer);
    expect(buf.subarray(0, 4).toString()).toBe('RIFF');
    expect(buf.subarray(8, 12).toString()).toBe('WAVE');
    const { NodeOfflineAudioContext } = await import(pathToFileURL(path.resolve(__dirname, '../../../ai/tools/native/audio.mjs')).href);
    const decoded = await new NodeOfflineAudioContext(2, 48000, 48000).decodeAudioData(out.target.buffer);
    expect(decoded.duration).toBeGreaterThan(0.9);
    expect(Math.max(...decoded.getChannelData(0).subarray(10000, 11000))).toBeGreaterThan(0.1);
  });

  it('every frame of an open-GOP file is its own picture, read alone or by a pass from it (a leading frame is decoded from the GOP before)', async () => {
    const { video } = await open('open.mp4');
    const sink = new M.VideoSampleSink(video);
    expect(video.times.length).toBe(24);
    expect(video.keys.length).toBe(2);                            // key frames 0 and 12: frames 10 and 11 lead the second GOP
    expect((await all(sink)).map((s) => number(s.toVideoFrame()))).toEqual([...Array(24).keys()]);
    const wrong: string[] = [];
    for (let k = 0; k < 24; k++) {
      const one = await sink.getSample(video.times[k]);
      if (number(one.toVideoFrame()) !== k || Math.abs(one.timestamp - video.times[k]) > 1e-9) wrong.push(`get ${k}: ${number(one.toVideoFrame())}`);
      const it = sink.samples(video.times[k] + 0.001);
      for (const want of [k, k + 1]) { const r = await it.next(); if (want < 24 && (r.done || number(r.value.toVideoFrame()) !== want)) wrong.push(`pass ${k}: ${r.done ? 'end' : number(r.value.toVideoFrame())} for ${want}`); }
      await it.return(undefined);
    }
    expect(wrong).toEqual([]);
  }, 120_000);                                                       // 48 ffmpeg runs: slow on a busy machine

  it('a file cut with an edit list lists only the frames it shows: the ones the decoder drops are not frames', async () => {
    const { video } = await open('trim.mp4');
    const sink = new M.VideoSampleSink(video);
    const got = (await all(sink)).map((s) => [s.timestamp, number(s.toVideoFrame())]);
    expect(got.length).toBe(video.times.length);
    expect(got[0][0]).toBeGreaterThanOrEqual(0);
    got.forEach(([, n], i) => expect(n).toBe((got[0][1] as number) + i));
    expect(number((await sink.getSample(video.times[3])).toVideoFrame())).toBe((got[0][1] as number) + 3);
  });

  it('two frames one tick apart are two frames: each is found by its own time', async () => {
    const { video } = await open('tick.mp4');
    const sink = new M.VideoSampleSink(video);
    expect(video.times[5] - video.times[4]).toBeCloseTo(1 / 12288, 9);
    expect(number((await sink.getSample(video.times[4])).toVideoFrame())).toBe(4);
    expect(number((await sink.getSample(video.times[5])).toVideoFrame())).toBe(5);
    const it5 = sink.samples(video.times[5]);
    expect(number((await it5.next()).value.toVideoFrame())).toBe(5);
    await it5.return(undefined);
  });

  it("the sound's conversion is one of the module's ffmpeg processes: endAll ends it too", async () => {
    ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=600', '-c:a', 'flac', file('long.mkv'));
    const { input } = await open('long.mkv');
    await input._path();
    const out = new M.Output({ format: new M.WavOutputFormat(), target: new M.BufferTarget() });
    const running = (await M.Conversion.init({ input, output: out })).execute().then(() => 'done', (e: Error) => e.message);
    await new Promise((r) => setImmediate(r));
    expect(M.liveProcesses()).toBe(1);
    M.endAll();
    expect(M.liveProcesses()).toBe(0);
    expect(await running).toMatch(/ffmpeg could not read the sound of the video/);
  });

  it('a video opened after endAll (a late load at the end of a run) leaves no temporary folder when the process exits', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-mb-exit-'));
    const script = `const M = await import(${JSON.stringify(pathToFileURL(path.resolve(__dirname, '../../../ai/tools/native/mediabunny.mjs')).href)});
      const fs = await import('node:fs');
      const input = (b) => new M.Input({ source: new M.BlobSource(new Blob([b])) });
      await input(Buffer.from('one'))._path(); M.endAll();
      await input(Buffer.from('two'))._path();
      console.log(fs.readdirSync(${JSON.stringify(tmp)}).length);`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TMPDIR: tmp }, encoding: 'utf8' });
    expect(r.stdout.trim(), r.stderr).toBe('1');               // the second copy was there while the process ran
    expect(fs.readdirSync(tmp)).toEqual([]);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
