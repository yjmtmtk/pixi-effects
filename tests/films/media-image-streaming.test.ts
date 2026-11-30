// @vitest-environment node
import { it, expect } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { runFilms, withFilm, pictureFrames } from './support/withFilm';

// Media: photos streamed under imageMemory. n photos of 64 x 64 (16 KB decoded each), one flat colour each, one image layer per photo,
// 0.5 s apiece, covering the 320 x 180 canvas (tests/films/media-image-streaming.html).
//
// Where the answers come from (written before the film was run):
// - docs/superpowers/specs/2026-11-29-image-streaming-design.md §1: the budget is movie.init({ imageMemory }) in MB, readable as
//   movie.imageMemory; the desktop default is 1024 MB. At or under the budget everything loads as today (Assets.get gives each photo);
//   over it, photos stream and their textures live in the movie's streamer, not in PixiJS's Assets cache (§2 "Where streamed textures live").
//   12 photos are 192 KB: under 1024 MB; over 0.05 MB (52 KB, 3 photos).
// - §0: a photo may be a Blob, a File or a blob: URL; the kind comes from the name, else from the MIME (a Blob's type, a fetched blob: URL's
//   content). The same photos given those ways draw the same frames. A MIME the library cannot use stops init with one sentence naming the
//   asset and the MIME. Sounds take the same sources.

type Rgb = [number, number, number];
const read = (query: string) => withFilm('media-image-streaming', async (film) => film.eval<any>(`(async () => ({
  logs: window.__logs, error: window.__error ?? null,
  stats: window.stats ? window.stats() : null, memory: window.movie.imageMemory,
  p0: window.hasAsset ? window.hasAsset('p0') : null, tone: window.toneSeconds ?? null, ticks: window.__assetTicks,
  logo: window.hasAsset ? window.hasAsset('logo') : null, clip: window.clipSeconds ?? null, same: window.sameTexture ?? null,
  again: window.hasAsset ? window.hasAsset('again') : null,
}))()`), { query });
const colours = (query: string) => withFilm('media-image-streaming', async (film) => {
  expect(await film.eval('window.__error ?? null'), query).toBeNull();
  return film.eval<Rgb[]>('colours()');
}, { query });

runFilms('Media: photos load whole under imageMemory, and are measured and streamed over it; a photo may be a Blob, a File or a blob URL', () => {
  it('without imageMemory (the desktop default, 1024 MB): no streaming, every photo in Assets, no warning', async () => {
    const r = await read('');
    expect(r.error).toBeNull();
    expect(r.logs).toEqual([]);
    expect(r.memory).toBe(1024);
    expect(r.stats.streaming).toBe(false);
    expect(r.stats.from).toBe('desktop');
    expect(r.stats.budgetMB).toBe(1024);
    expect(r.stats.totalBytes).toBe(12 * 64 * 64 * 4);
    expect(r.p0).toBe(true);
    expect(r.ticks, 'the assets stage of loadprogress ticks once per photo').toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  }, 120_000);

  it('imageMemory 0.05 (3 photos): streaming, the photos not in Assets, no warning', async () => {
    const r = await read('mem=0.05');
    expect(r.error).toBeNull();
    expect(r.logs).toEqual([]);
    expect(r.memory).toBe(0.05);
    expect(r.stats.streaming).toBe(true);
    expect(r.stats.from).toBe('written');
    expect(r.stats.totalBytes).toBe(12 * 64 * 64 * 4);
    expect(r.stats.streamed).toBe(12);
    expect(r.p0).toBe(false);
    expect(r.ticks, 'a measured photo is a tick too').toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    // the photos decoded at init stay resident only within the budget (3 of 16 KB in 0.05 MB), the first ones of the list
    expect(r.stats.residentCount).toBe(3);
    expect(r.stats.residentBytes).toBe(3 * 64 * 64 * 4);
    expect(r.stats.residentBytes).toBeLessThanOrEqual(0.05 * 1024 * 1024);
    expect(r.stats.peakBytes).toBeLessThanOrEqual(0.05 * 1024 * 1024);
  }, 120_000);

  it('photos and pictures whose kind a fetch found are handed over in the order of the assets, not in the order their loads land', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>('({ error: window.__error ?? null, logs: window.__logs, order: residents(), pinned: stats().pinned, reserved: stats().reservedBytes })'), { query: 'src=bloburl&mem=0.05&svgs=1' });
    expect(r.error).toBeNull();
    expect(r.logs).toEqual([]);
    expect(r.order.names).toEqual(Array.from({ length: 12 }, (_, i) => `p${i}`));
    expect(r.order.resident).toEqual(['p0', 'p1', 'p2']);
    expect(r.pinned).toEqual([{ name: 'sa', reason: 'not a photo format' }, { name: 'sb', reason: 'not a photo format' }]);
    expect(r.reserved, 'the two 4 x 4 SVGs are held whole: twice each (the decoded picture beside the GPU copy)').toBe(2 * 2 * 4 * 4 * 4);
  }, 120_000);

  for (const query of ['two=1', 'two=1&src=blob', 'two=1&together=1', 'two=1&together=1&src=blob'])
  it(`two movies on one page with the same photos under the budget (${query}): both draw every photo, no warning`, async () => {
    const r = await withFilm('media-image-streaming', async f => f.eval<any>(`(async () => {
      const frames = Array.from({ length: 12 }, (_, i) => i * 15 + 7);
      const one = [], two = [];
      for (const f of frames) { one.push(await colourAt(f)); two.push(await colour2At(f)); }   // one snapshot at a time
      return { error: window.__error ?? null, logs: window.__logs, one, two, same: sameSprites() };
    })()`), { query });
    expect(r.error).toBeNull();
    expect(r.logs).toEqual([]);
    expect(r.same, 'one texture per photo for both movies (the cache wins)').toBe(true);
    expect(r.two).toEqual(r.one);
    expect(new Set(r.one.map((c: Rgb) => c.join(','))).size).toBe(12);
  }, 120_000);

  it('imageMemory misspelt gets the did-you-mean of every option; a value that is not megabytes above 0 stops init with one sentence', async () => {
    const r = await read('typo=1');
    expect(r.error).toBeNull();
    expect(r.logs).toHaveLength(1);
    expect(r.logs[0]).toContain('pixi-effects: movie.init(): unknown option "imageMemroy" — did you mean "imageMemory"?');
    expect(r.stats.streaming).toBe(false);
    for (const mem of ['-1', '0'])
      expect((await read(`mem=${mem}`)).error, `mem=${mem}`).toBe(`pixi-effects: movie.init(): imageMemory is megabytes, a number above 0 (imageMemory: 512), got ${mem === '-1' ? -1 : 0}`);
  }, 120_000);

  it('the same photos as a Blob, a blob URL or a File (no extension) draw every frame as the data-URI film; over the budget they stream', async () => {
    const want = await colours('');
    // the data-URI film itself shows each photo's own colour in its half second (else the comparison would say nothing)
    expect(new Set(want.filter((_, f) => f % 15 === 7).map(c => c.join(','))).size).toBe(12);
    for (const src of ['blob', 'bloburl', 'file']) {
      expect(await colours(`src=${src}`), `src=${src}`).toEqual(want);
      const r = await read(`src=${src}&mem=0.05`);
      expect(r.error, `src=${src}&mem=0.05`).toBeNull();
      expect(r.logs, `src=${src}&mem=0.05`).toEqual([]);
      expect(r.stats.streaming, `src=${src}&mem=0.05`).toBe(true);
      expect(r.stats.totalBytes, `src=${src}&mem=0.05`).toBe(12 * 64 * 64 * 4);
      // streamed, each photo loaded again from its Blob at its turn: still every frame as the data-URI film
      expect(await colours(`src=${src}&mem=0.05`), `src=${src}&mem=0.05`).toEqual(want);
    }
  }, 300_000);

  it('a sound given as a blob URL loads as sound: its asset is the file\'s 1 s, and the movie has sound', async () => {
    const r = await read('sound=bloburl');
    expect(r.error).toBeNull();
    expect(r.logs).toEqual([]);
    expect(r.tone).toBeCloseTo(1, 1);
    expect(r.ticks.at(-1), 'the sound is an asset tick too').toBe(13);
    expect(await withFilm('media-image-streaming', f => f.eval<number | null>('window.movie.audioBuffer ? window.movie.audioBuffer.duration : null'), { query: 'sound=bloburl' })).toBeCloseTo(6, 1);
  }, 120_000);

  it('an SVG and a video given as Blobs load whole through Assets; over the budget the SVG is listed as kept loaded, not a photo format', async () => {
    for (const mem of ['', '&mem=0.05']) {
      const r = await read(`other=1${mem}`);
      expect(r.error, mem).toBeNull();
      expect(r.logs, mem).toEqual([]);
      expect(r.logo, `${mem}: the SVG is in Assets`).toBe(true);
      expect(r.clip, `${mem}: the video loaded`).toBeGreaterThan(0);
      expect(r.ticks.at(-1), mem).toBe(14);
      expect(r.stats.totalBytes, `${mem}: only the photos count`).toBe(12 * 64 * 64 * 4);
      expect(r.stats.pinned, mem).toEqual(mem ? [{ name: 'logo', reason: 'not a photo format' }] : []);
      // destroy() revokes the object URL the library made for the SVG's Blob, and the movie has no budget any more
      const gone = await withFilm('media-image-streaming', f => f.eval<any>('afterDestroy()'), { query: `other=1${mem}` });
      expect(gone.url, mem).toMatch(/^blob:/);
      expect(gone.answered, `${mem}: the object URL answers while the movie lives`).toBe(true);
      expect(gone.answers, `${mem}: the object URL is revoked`).toBe(false);
      expect(gone.memory, mem).toBeNull();
      expect(gone.stats, mem).toBeNull();
      expect(gone.logs, `${mem}: destroy() says nothing`).toEqual([]);
    }
  }, 120_000);

  it('one file under two names: decoded once and one texture under the budget; over it, the name no layer shows stays in the streamer, unloaded', async () => {
    for (const src of ['', '&src=blob']) {
      const under = await read(`dup=1${src}`);
      expect(under.error, src).toBeNull();
      expect(under.logs, src).toEqual([]);
      expect(under.same, `${src}: one texture`).toBe(true);
      expect(under.stats.totalBytes, `${src}: every name counts`).toBe(13 * 64 * 64 * 4);
      const over = await read(`dup=1&mem=0.05${src}`);
      expect(over.error, src).toBeNull();
      expect(over.logs, src).toEqual([]);
      // no layer shows 'again' (ruling R23): it stays in the streamer, measured, and is loaded only when something asks for it
      expect(over.stats.streamed, src).toBe(13);
      expect(over.stats.pinned, src).toEqual([]);
      expect(over.again, `${src}: 'again' is not in Assets`).toBe(false);
      expect(over.stats.totalBytes, src).toBe(13 * 64 * 64 * 4);
    }
  }, 120_000);

  it('under the budget a photo is in Assets as if Assets had loaded it: Assets.load(name) gives the same texture, Assets.unload(name) releases it', async () => {
    for (const src of ['', 'src=blob']) {
      const r = await withFilm('media-image-streaming', f => f.eval<any>(`loadAndUnload('p3')`), { query: src });
      expect(r, src).toEqual({ same: true, cached: false, destroyed: true, logs: [] });
    }
  }, 120_000);

  it('a gif with a resolution in its name (@2x) loads whole through Assets at that resolution, though PixiJS\'s texture loader does not know gif', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>('({ error: window.__error ?? null, width: window.dotWidth, logs: window.__logs })'), { query: 'gif2x=1' });
    expect(r.error).toBeNull();
    expect(r.width, 'a texture, 1 pixel at resolution 2').toBe(0.5);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('a file whose extension is none of ours (.json) loads through Assets as always, no fetch for its MIME', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`({ error: window.__error ?? null, logs: window.__logs, json: window.jsonValue, ticks: window.__assetTicks })`), { query: 'json=1' });
    expect(r.error).toBeNull();
    expect(r.logs).toEqual([]);
    expect(r.json).toEqual({ title: 'streaming', photos: 12 });
    expect(r.ticks.at(-1)).toBe(13);
  }, 120_000);

  it('the second init one task after the first, the first over its budget (it caches nothing): the second decodes its own photos and draws them, no warning', async () => {
    for (const src of ['', '&src=blob']) {
      const r = await withFilm('media-image-streaming', async f => f.eval<any>(`(async () => {
        const two = [];
        for (let i = 0; i < 12; i++) two.push(await colour2At(i * 15 + 7));
        return { error: window.__error ?? null, logs: window.__logs, two, first: movie.imageStats.streaming, second: movie2.imageStats.streaming,
          same: sameSprites(), cached: hasAsset('p0') };
      })()`), { query: `two=1&together=1&later=1&mem=0.05${src}` });
      expect(r.error, src).toBeNull();
      expect(r.logs, src).toEqual([]);
      expect([r.first, r.second], src).toEqual([true, false]);
      // the second's photos are its own decode, in Assets; the first shows the streamer's textures
      expect(r.cached, src).toBe(true);
      expect(r.same, src).toBe(false);
      expect(new Set(r.two.map((c: Rgb) => c.join(','))).size, `${src}: the second movie shows its 12 photos`).toBe(12);
    }
  }, 120_000);

  it('a photo a second movie took from the first stays loadable by name after the first is destroyed (Assets.unload, then Assets.load)', async () => {
    for (const src of ['', '&src=blob']) {
      const r = await withFilm('media-image-streaming', f => f.eval<any>(`reloadAfterDestroy('p3')`), { query: `two=1${src}` });
      expect(r, src).toEqual({ texture: true, width: 64, logs: [] });
    }
  }, 120_000);

  it('a photo that cannot be loaded stops init with the sentence playback gives; nothing is left unhandled and the object URLs made are revoked', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>('({ error: window.__error ?? null, logs: window.__logs, after: window.__afterFailure })'), { query: 'missing=1&other=1' });
    expect(r.error).toMatch(/^pixi-effects: image asset "p0" \(media\/no-such-photo\.png\) could not be loaded: .*404/);
    expect(r.logs.filter((l: string) => /^(unhandled|uncaught)/.test(l))).toEqual([]);
    expect(r.after.url).toMatch(/^blob:/);
    expect(r.after.answers, 'the SVG\'s object URL is revoked').toBe(false);
    expect(r.after.memory, 'no imageMemory after a failed init').toBeNull();
  }, 120_000);

  it('a failure half way through putting the photos in Assets leaves the ones already there alive and destroys nothing it handed over', async () => {
    for (const src of ['', '&src=blob']) {
      const r = await withFilm('media-image-streaming', f => f.eval<any>('({ error: window.__error ?? null, logs: window.__logs, after: window.__afterFailure })'), { query: `addthrows=p5${src}` });
      expect(r.error, src).toBe('add refused');
      expect(r.logs.filter((l: string) => /^(unhandled|uncaught)/.test(l)), src).toEqual([]);
      expect(r.after.cache, src).toEqual(['alive', 'alive', 'alive', 'alive', 'alive', 'none', 'none', 'none', 'none', 'none', 'none', 'none']);
      // Blobs: the cached photos' object URLs stay (like any src); the one made for p5, never cached, is revoked; none was made after it
      if (src) expect(r.after.urls, src).toEqual(['answers', 'answers', 'answers', 'answers', 'answers', 'revoked', 'none', 'none', 'none', 'none', 'none', 'none']);
    }
  }, 120_000);

  it('a Blob of any raster picture MIME (image/heic) is a photo: one the browser cannot decode stops init with the photo\'s sentence', async () => {
    const r = await read('src=heic');
    expect(r.memory, 'no imageMemory after a failed init').toBeNull();
    expect(r.error).toMatch(/^pixi-effects: image asset "p0" \(a Blob of type image\/heic\) could not be loaded: ./);
    expect(r.logs.filter((l: string) => /^(unhandled|uncaught)/.test(l))).toEqual([]);
  }, 120_000);

  it('a Blob whose MIME is no picture, sound or video stops init with one sentence naming the asset and the MIME', async () => {
    const r = await read('src=junk');
    expect(r.memory, 'no imageMemory after a failed init').toBeNull();
    expect(r.error).toBe('pixi-effects: asset "p0": could not tell what kind of file it is (MIME "application/octet-stream"); use a picture (png, jpg, webp, avif, gif, bmp, svg, ktx2), a sound (mp3, wav, ogg, m4a, flac or opus) or a video (mp4, webm, mov, mkv)');
  }, 120_000);
});

// Every frame path prepares the photos (Task 5 of docs/superpowers/plans/2026-11-29-image-streaming.md). Each case compares the film with
// imageMemory 0.05 MB (3 photos of 16 KB) against the same film with no imageMemory (everything loaded): a frame is a function of the script
// and the time (docs/philosophy.md §4), so streaming changes when memory is used and never what is drawn: the same pixels, hash for hash.
// - spec §3: prepare(t) before the layers are awaited, in the one frame path (seek, playback, export, thumbnails); photos are loaded a lead
//   of 3 s ahead; the least recently needed are released while the resident total is over the budget.
// - spec §2: an asset inside a composition with its own clock, a luma map and a scene2d ctx.texture are kept loaded (pinned) with that reason.
// - spec §3: what is on screen at once over the budget is all kept loaded, with one warning that names the time, the size and imageMemory;
//   photos whose layers have no duration last to their parent's end, and the warning says to give them one.
// - spec §4: thumbnail(frame) of a moment whose photo is not resident gives null and starts its load; asked again later it gives the picture.
// - plan "Review Focus" 1 to 5: sizes after a reload, scrubbing across a boundary, a photo shared and used as a mask, setVars while
//   playing, a photo lost after init (the init sentence, through 'error' with where 'playback'; export fails).

type Pic = { h: string; c: Rgb };
type Rec = Pic & { frame: number; playing: boolean };
const LAST = 180;                                  // 12 photos × 0.5 s at 30 fps: frames 0 … 180
const PHOTO = 64 * 64 * 4;
const MEM = 0.05 * 1024 * 1024;
const refs = new Map<string, Promise<Pic[]>>();
/** Every frame (0 … LAST) of the film opened with `query` and no imageMemory: the pictures streaming must give. */
const reference = (query = '') => {
  if (!refs.has(query)) refs.set(query, withFilm('media-image-streaming', async (f) => {
    expect(await f.eval('window.__error ?? null'), query).toBeNull();
    return f.eval<Pic[]>('allFrames()');
  }, { query }));
  return refs.get(query)!;
};
const forward = Array.from({ length: LAST + 1 }, (_, f) => f);
const expectFrames = (got: Array<Pic & { frame?: number }>, frames: number[], want: Pic[], what: string) => {
  expect(got.length, what).toBe(frames.length);
  got.forEach((p, i) => expect(p.h, `${what}: frame ${frames[i]} (centre ${p.c} against ${want[frames[i]!]!.c})`).toBe(want[frames[i]!]!.h));
};
const expectRecorded = (rec: Rec[], want: Pic[], what: string) => {
  for (const r of rec) expect(r.h, `${what}: frame ${r.frame} as drawn (centre ${r.c} against ${want[r.frame]!.c})`).toBe(want[r.frame]!.h);
};

runFilms('Media: over imageMemory every frame path prepares the photos it draws, and draws what the film draws with everything loaded', () => {
  it('every frame: forward, backward and by jumps, each frame is the frame of the film with everything loaded', async () => {
    const want = await reference();
    expect(new Set(want.filter((_, f) => f % 15 === 7).map(p => p.c.join(','))).size, 'the reference shows 12 photos').toBe(12);
    const jumps = [17, 2, 40, 2, 0, LAST];
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const fwd = await allFrames();
      const back = await framesAt(Array.from({ length: ${LAST + 1} }, (_, i) => ${LAST} - i));
      const jumps = await framesAt(${JSON.stringify(jumps)});
      return { fwd, back, jumps, logs: window.__logs, streaming: stats().streaming };
    })()`), { query: 'mem=0.05' });
    expect(r.streaming).toBe(true);
    expect(r.logs).toEqual([]);
    expectFrames(r.fwd, forward, want, 'forward');
    expectFrames(r.back, [...forward].reverse(), want, 'backward');
    expectFrames(r.jumps, jumps, want, 'jumps');
  }, 300_000);

  it('export: every frame render() draws is the frame of the film with everything loaded, and the file has all 180 frames', async () => {
    const want = await reference();
    await withFilm('media-image-streaming', async (film) => {
      await film.eval('startRecording()');
      const file = await film.render();
      const rec = await film.eval<Rec[]>('stopRecording()');
      expect((await pictureFrames(file)).frames).toBe(180);
      expect(rec.map(r => r.frame), 'export draws frames 0 to 179').toEqual(forward.slice(0, 180));
      expectRecorded(rec, want, 'export');
      expect(await film.eval('window.__logs')).toEqual([]);
    }, { query: 'mem=0.05' });
  }, 300_000);

  it('playback: every frame drawn while playing is the frame of the film with everything loaded (no placeholder at a photo\'s first frame)', async () => {
    const want = await reference();
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      startRecording();
      const landed = await movie.playUntil();
      return { landed, rec: stopRecording(), logs: window.__logs, errors: window.__errors };
    })()`), { query: 'mem=0.05' });
    expect(r.landed).toBe(true);
    const played = r.rec.filter((x: Rec) => x.playing);
    expect(played.length, 'frames drawn while playing').toBeGreaterThan(60);
    expectRecorded(r.rec, want, 'playback');
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('resident bound: after each seek the photos held fit in imageMemory, and the most ever held is the budget and one photo at most', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const after = [];
      for (const fr of [0, 30, 60, 90, 120, 150, 180, 170, 100, 10, 175, 5, 90, 0]) { await movie.gotoFrame(fr); after.push(stats().residentBytes); }
      return { after, peak: stats().peakBytes, logs: window.__logs };
    })()`), { query: 'mem=0.05' });
    expect(r.logs, 'no warning: one photo on screen at a time').toEqual([]);
    for (const bytes of r.after) expect(bytes).toBeLessThanOrEqual(MEM);
    expect(r.peak).toBeLessThanOrEqual(MEM + PHOTO);
  }, 120_000);

  // the final review (item 3): PixiJS's TextureSource.destroy() drops an ImageBitmap without close(), so its pixels wait for the garbage
  // collector on top of the GPU copy (on iOS, the same memory). Since the iPhone check it is closed sooner: as soon as it is on the GPU,
  // while the photo is still resident. A closed ImageBitmap is 0 x 0.
  it('a streamed photo\'s decoded picture is closed while it is resident, not left to the garbage collector; the one loaded again draws', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      await movie.gotoFrame(7);
      const bitmap = movie._images.entries.get('p0').source.resource;
      const before = bitmap.width;
      for (const fr of [60, 120, 170]) await movie.gotoFrame(fr);
      const released = !residents().resident.includes('p0');
      const after = bitmap.width;
      return { before, after, released, frame: await frameAt(7), logs: window.__logs };
    })()`), { query: 'mem=0.05' });
    const want = await reference();
    expect(r.released, 'p0 was released').toBe(true);
    expect(r.before, 'closed once it is on the GPU, while resident').toBe(0);
    expect(r.after, 'closed').toBe(0);
    expect(r.frame.h, 'loaded again, it draws').toBe(want[7]!.h);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('sizes after a reload: a keyframed width and a cover scale give the same box after the photo was released and loaded again', async () => {
    const boxes = `(async () => { const out = [];
      for (const fr of [0, 7, 14, 22]) { const r = await movie.inspect(fr, { layers: 'all' }); out.push(r.layers.filter(l => /^photo [01]$/.test(l.name ?? '')).map(l => ({ name: l.name, bounds: l.bounds }))); }
      return out; })()`;
    const want = await withFilm('media-image-streaming', f => f.eval<any>(boxes), { query: 'sizes=1' });
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      for (const fr of [100, 130, 160, ${LAST}]) await movie.gotoFrame(fr);
      const released = !residents().resident.includes('p0') && !residents().resident.includes('p1');
      return { released, boxes: await ${boxes}, pics: await framesAt([0, 7, 14, 22]), logs: window.__logs };
    })()`), { query: 'sizes=1&mem=0.05' });
    expect(r.released, 'at the end p0 and p1 are not resident').toBe(true);
    expect(r.boxes).toEqual(want);
    const ref = await reference('sizes=1');
    expectFrames(r.pics, [0, 7, 14, 22], ref, 'sizes');
    expect(r.logs).toEqual([]);
  }, 300_000);

  // as the Controller's seek bar does it (src/Controller.ts bindScrubbing): a press pauses a playing movie, each move seeks without waiting,
  // the release plays on
  it('scrub: seeks back and forth across the boundary of photos 3 and 4, from a playing movie, draw no wrong frame and do not loop on reloads', async () => {
    const want = await reference();
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      movie.play();
      await sleep(100);
      startRecording();
      movie.pause();
      const names = Array.from({ length: 12 }, (_, i) => 'p' + i), counts = () => names.map(fetches);
      const before = counts();
      for (let i = 0; i < 10; i++) { movie.gotoFrame(i % 2 ? 65 : 55); await sleep(50); }
      const during = counts().map((c, i) => c - before[i]);
      movie.play();
      await sleep(300);
      movie.pause();
      await sleep(200);
      const rec = stopRecording();
      return { rec, during, loads: stats().loads, all: await allFrames(), logs: window.__logs, errors: window.__errors };
    })()`), { query: 'mem=0.05' });
    expect(r.rec.length).toBeGreaterThan(10);
    // what the back and forth needs stays: no photo is fetched twice (released at one end, loaded again at the other)
    for (const [i, n] of r.during.entries()) expect(n, `p${i} fetched during the back and forth`).toBeLessThanOrEqual(1);
    expectRecorded(r.rec, want, 'while scrubbing');
    expect(r.loads, 'loads after the scrub').toBeLessThanOrEqual(2 * 12);
    expectFrames(r.all, forward, want, 'after the scrub');
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  // the same back and forth from a page that seeks while the movie plays on (no pause): playback's own frames come between the seeks. What
  // is checked is the part in which playback is still in photo 0 (a photo of its own is new memory: a reload is then fair), read from the
  // frames drawn (each with the fetch counts at that moment), not from the clock
  it('scrub while playing: seeks back and forth across the boundary of photos 3 and 4 without a pause draw no wrong frame and do not loop on reloads', async () => {
    const want = await reference();
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      movie.play();
      await sleep(100);
      startRecording();
      for (let i = 0; i < 10; i++) { movie.gotoFrame(i % 2 ? 65 : 55); await sleep(30); }
      const rec = stopRecording();
      movie.pause();
      return { rec, logs: window.__logs, errors: window.__errors };
    })()`), { query: 'mem=0.05' });
    expectRecorded(r.rec, want, 'while scrubbing and playing');
    const left = r.rec.findIndex((x: Rec & { fetched: number[] }) => x.frame >= 15 && x.frame < 50);   // playback reached photo 1
    const part = (left < 0 ? r.rec : r.rec.slice(0, left)) as Array<Rec & { fetched: number[] }>;
    expect(part.filter(x => x.frame >= 50).length, 'seeks drawn while playback was in photo 0').toBeGreaterThanOrEqual(4);
    expect(part.some(x => x.frame < 15), 'and playback frames between them').toBe(true);
    const first = part[0]!.fetched, last = part.at(-1)!.fetched;
    for (let i = 0; i < first.length; i++) expect(last[i]! - first[i]!, `p${i} fetched during the back and forth`).toBeLessThanOrEqual(1);
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('shared and mask: p0 shown at the start, as the mask of photo 5 and again at the end draws as the film with everything loaded; it is loaded again at most once', async () => {
    const want = await reference('shared=1');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const before = fetches('p0');
      const out = [], counts = [];
      for (let fr = 0; fr <= ${LAST}; fr++) { out.push(await frameAt(fr)); counts.push(fetches('p0') - before); }
      return { out, counts, logs: window.__logs };
    })()`), { query: 'shared=1&mem=0.05' });
    expectFrames(r.out, forward, want, 'shared');
    expect(r.counts.at(-1), 'p0 fetched again during the pass').toBeLessThanOrEqual(1);
    // never released while it is on screen: within each of its three turns (frames 0-15, 75-90, 165-180) it is not fetched again
    for (const [a, b] of [[0, 15], [75, 90], [165, 180]]) expect(r.counts[b], `frames ${a}-${b}`).toBe(r.counts[a]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('setVars while playing: the frames after the rebuild are the frames of the film with everything loaded and that variable; no resident photo is loaded again', async () => {
    const want = await withFilm('media-image-streaming', f => f.eval<Pic[]>(`(async () => { await movie.setVars({ tint: '#ff0000' }); return allFrames(); })()`), { query: 'vars=1' });
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      movie.play();
      while (movie.currentFrame < 20) await sleep(5);
      const resident = residents().resident, before = Object.fromEntries(resident.map(n => [n, fetches(n)]));
      await movie.setVars({ tint: '#ff0000' });
      startRecording();
      while (movie.currentFrame < 50) await sleep(5);   // through photo 2 (tinted, frames 30-45) and into photo 3 (loaded after the rebuild)
      const rec = stopRecording();
      movie.pause();
      return { rec, resident, before, after: Object.fromEntries(resident.map(n => [n, fetches(n)])), logs: window.__logs, errors: window.__errors };
    })()`), { query: 'vars=1&mem=0.05' });
    expect(r.rec.length).toBeGreaterThan(0);
    expectRecorded(r.rec, want, 'after setVars');
    expect(r.after, `the photos resident before setVars (${r.resident}) are not fetched again`).toEqual(r.before);
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('a photo lost after init (404): render() fails with the sentence init gives, naming the asset; playback says it through error, where "playback"', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      window.__fail404 = true;
      const render = await movie.render().then(() => null, e => e.message);
      const fetched = fetches('p8');
      await movie.gotoFrame(100);
      movie.play();
      while (movie.isPlaying && movie.currentFrame < 140) await sleep(20);   // through p8's half second (frames 120 to 135) and on
      movie.pause();
      return { render, errors: window.__errors, logs: window.__logs, refetched: fetches('p8') - fetched };
    })()`), { query: 'lost=1&mem=0.05' });
    // said once, though every frame of its half second fails the same way; and not fetched again by playback (a playback frame gives the
    // failure render() met again; a seek, a snapshot, render() or the next pass of a loop would load it again)
    expect(r.errors.filter((e: { where: string }) => e.where === 'playback'), JSON.stringify(r.errors)).toHaveLength(1);
    expect(r.logs.filter((l: string) => l.includes('failed during playback'))).toHaveLength(1);
    expect(r.refetched).toBe(0);
    expect(r.render).toMatch(/^pixi-effects: image asset "p8" \(media\/photo8\.png\) could not be loaded: .*404/);
    const playback = r.errors.find((e: { where: string }) => e.where === 'playback');
    expect(playback, JSON.stringify(r.errors)).toBeDefined();
    expect(playback.message).toContain('image asset "p8"');
    expect(r.logs.filter((l: string) => /^(unhandled|uncaught)/.test(l))).toEqual([]);
  }, 300_000);

  it('pins: a photo inside a composition with speed 0.5, a luma map and a scene2d texture are kept loaded with their reason, and draw as with everything loaded', async () => {
    const want = await reference('pins=1');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => ({ pics: await allFrames(), pinned: stats().pinned, logs: window.__logs }))()`), { query: 'pins=1&mem=0.1' });
    expectFrames(r.pics, forward, want, 'pins');
    expect([...r.pinned].sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name))).toEqual([
      { name: 'p1', reason: 'inside a composition with its own time' },
      { name: 'p2', reason: 'a luma map' },
      { name: 'p3', reason: 'read by scene2d' },
    ]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('photos on screen together over the budget: all drawn, one warning that names the moment, the size and imageMemory', async () => {
    const want = await reference('atonce=1');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => ({ pics: await allFrames(), logs: window.__logs }))()`), { query: 'atonce=1&mem=0.05' });
    expectFrames(r.pics, forward, want, 'at once');
    expect(r.logs).toEqual(['warn: pixi-effects: 6 photos on screen at 0 s need 0.094 MB, over imageMemory 0.05 MB: they are all kept loaded; show fewer at once or set imageMemory to 1 MB']);
  }, 300_000);

  it('photos kept loaded that take the photo on screen over the budget: the warning counts them apart, with their reasons, and gives no duration advice', async () => {
    // p1 (a composition with speed 0.5), p2 (a luma map) and p3 (scene2d) are 48 KB; with p0 on screen at 0 s, 64 KB, over 0.05 MB (52 KB)
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => { await movie.gotoFrame(0); return { error: window.__error ?? null, logs: window.__logs }; })()`), { query: 'pins=1&noduration=1&mem=0.05' });
    expect(r.error).toBeNull();
    expect(r.logs).toHaveLength(1);
    const m = /^warn: pixi-effects: (\d+) photos? on screen at 0 s plus 3 kept loaded \(([^)]*)\) need [\d.]+ MB, over imageMemory 0\.05 MB: they are all kept loaded(.*)$/.exec(r.logs[0]);
    expect(m, r.logs[0]).not.toBeNull();
    expect(m![2].split('; ').sort()).toEqual(['a luma map: p2', 'inside a composition with its own time: p1', 'read by scene2d: p3']);
    // every photo layer here has no duration; p1's own layer is one of them, but p1 is kept loaded by its composition all the same
    expect(m![3], 'the duration advice is about the photos on screen only').toContain('(layer "photo 0")');
  }, 120_000);

  it('layers with no duration over the budget: the warning says to give them a duration', async () => {
    // photo k lasts from k × 0.5 s to the end: at 1.5 s four are on screen (64 KB)
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => { await movie.gotoFrame(45); return { error: window.__error ?? null, logs: window.__logs }; })()`), { query: 'noduration=1&mem=0.05' });
    expect(r.error).toBeNull();
    expect(r.logs).toHaveLength(1);
    expect(r.logs[0]).toMatch(/^warn: pixi-effects: .*give them a duration/);
  }, 120_000);

  it('thumbnail: of a moment whose photo is not resident it gives null and leaves the canvas as it was; a second later it gives the picture', async () => {
    const want = await reference();
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      await movie.gotoFrame(0);
      const first = await movie.thumbnail(${LAST});
      const stage = await stageNow();
      const p0 = residents().resident.includes('p0');
      await sleep(1000);
      const second = await movie.thumbnail(${LAST});
      return { first, stage, p0, second: second ? canvasPicture(second) : null, logs: window.__logs };
    })()`), { query: 'mem=0.05' });
    expect(r.first).toBeNull();
    expect(r.stage.h, 'the canvas still shows frame 0').toBe(want[0]!.h);
    expect(r.p0, 'frame 0\'s photo is still resident').toBe(true);
    expect(r.second, 'the last photo\'s colour').toEqual(want[LAST]!.c);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('two movies on one page with the same photos, both streaming: neither loses a picture when the other releases it', async () => {
    const want = await reference();
    const mid = 90;
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const a1 = await frameAt(${LAST}), b1 = await frameAt(0, movie2);
      const a2 = await frameAt(${mid}), b2 = await frameAt(${mid}, movie2);
      return { a1, b1, a2, b2, streaming: [movie.imageStats.streaming, movie2.imageStats.streaming], logs: window.__logs };
    })()`), { query: 'twin=1&mem=0.05' });
    expect(r.streaming).toEqual([true, true]);
    expect(r.a1.h).toBe(want[LAST]!.h);
    expect(r.b1.h).toBe(want[0]!.h);
    expect(r.a2.h).toBe(want[mid]!.h);
    expect(r.b2.h).toBe(want[mid]!.h);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('seeks not awaited one after another, and thumbnails asked during playback: every frame drawn is the frame of the film with everything loaded', async () => {
    const want = await reference();
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      startRecording();
      window.__seeked = [];
      await Promise.all([40, 100, 7, 160, 70, 130].map(fr => movie.gotoFrame(fr)));
      const seeks = stopRecording(), seeked = window.__seeked.slice();
      const last = await stageNow();
      await movie.gotoFrame(0);
      startRecording();
      movie.play();
      const thumbs = [];
      for (let i = 0; i < 40; i++) {
        const fr = (i * 37) % ${LAST + 1};
        const t = await movie.thumbnail(fr);
        if (t) thumbs.push({ frame: fr, c: canvasPicture(t) });
        await sleep(30);
      }
      movie.pause();
      return { seeks, seeked, last, played: stopRecording(), thumbs, logs: window.__logs, errors: window.__errors };
    })()`), { query: 'mem=0.05' });
    // a seek overtaken while it waited draws nothing (only the newest is worth its photos): the first is drawn, the last lands
    expect(r.seeks.length).toBeGreaterThan(0);
    expect(r.seeks.at(-1).frame, 'the last seek lands').toBe(130);
    for (const x of r.seeks) expect([40, 100, 7, 160, 70, 130]).toContain(x.frame);
    // docs/api.md: 'seeked' carries the frame a seek lands on; an overtaken one says the frame it was asked for, in the order asked
    expect(r.seeked).toEqual([40, 100, 7, 160, 70, 130]);
    expectRecorded(r.seeks, want, 'seeks not awaited');
    expect(r.last.h, 'the canvas is left on the last seek').toBe(want[130]!.h);
    expect(r.played.length).toBeGreaterThan(10);
    expectRecorded(r.played, want, 'playing while thumbnails are made');
    expect(r.thumbs.length, 'some thumbnails were made').toBeGreaterThan(0);
    for (const t of r.thumbs) expect(t.c, `thumbnail of frame ${t.frame}`).toEqual(want[t.frame]!.c);
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('scaleMode nearest on a streamed photo: drawn nearest, and still nearest after it was released and loaded again', async () => {
    const want = await reference('nearest=1');
    const linear = await reference('nearest=linear');
    expect(want[82]!.h, 'nearest and linear are different pictures of p5').not.toBe(linear[82]!.h);
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const placeholder = movie._images.placeholderSource.scaleMode;
      const first = await frameAt(82);
      for (const fr of [120, 150, ${LAST}]) await movie.gotoFrame(fr);
      const released = !residents().resident.includes('p5');
      const again = await frameAt(82);
      return { placeholder, first, released, again, after: movie._images.placeholderSource.scaleMode, logs: window.__logs };
    })()`), { query: 'nearest=1&mem=0.05' });
    expect(r.first.h).toBe(want[82]!.h);
    expect(r.released).toBe(true);
    expect(r.again.h).toBe(want[82]!.h);
    expect([r.placeholder, r.after], 'the placeholder is never set to nearest').toEqual(['linear', 'linear']);
    expect(r.logs).toEqual([]);
  }, 300_000);
});

// What the review of Task 5 asked for (rulings R16 and after): seeks under the budget as before the streamer, the swap of a rebuild, the
// images held whole counted against imageMemory, a scale mode changed on a texture already on the GPU, a photo first asked for in update().
type Tick = Pic & { frame: number; tree: 0 | 1 };

runFilms('Media: streaming, the review round', () => {
  it('no streamer (under the budget): seeks not awaited go as before the streamer: one draw and one frame event each, the last seek on the canvas', async () => {
    const want = await reference();
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      startRecording();
      await Promise.all([40, 100, 7, 160, 70, 130].map(fr => movie.gotoFrame(fr)));
      return { seeks: stopRecording(), last: await stageNow(), streaming: stats().streaming, logs: window.__logs };
    })()`), { query: '' });
    expect(r.streaming).toBe(false);
    // as before the streamer (a build of a6dd697 gave the same, see the Task 5 report): each seek draws and says 'frame', all six after the
    // last one has moved the playhead, so each shows frame 130
    expect(r.seeks.map((x: Rec) => x.frame)).toEqual([130, 130, 130, 130, 130, 130]);
    expectRecorded(r.seeks, want, 'seeks not awaited, no streamer');
    expect(r.last.h, 'the last seek is on the canvas').toBe(want[130]!.h);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('setVars while playing near a photo boundary: every picture the ticker draws is a frame of the old tree or of the new one, never the new tree at 0 s', async () => {
    const tinted = await withFilm('media-image-streaming', f => f.eval<Pic[]>(`(async () => { await movie.setVars({ tint: '#ff0000' }); return allFrames(); })()`), { query: 'vars=1' });
    const plain = await reference('vars=1');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      movie.play();
      while (movie.currentFrame < 26) await sleep(5);
      startTicks();
      await movie.setVars({ tint: '#ff0000' });                    // photo 2 (tinted) comes at frame 30
      while (movie.currentFrame < 50) await sleep(5);
      movie.pause();
      return { ticks: stopTicks(), swap: window.__swapAt, logs: window.__logs, errors: window.__errors };
    })()`), { query: 'vars=1&mem=0.05' });
    expect(r.swap.time, 'the new tree goes on stage at the moment shown').toBeCloseTo(r.swap.shown, 9);
    expect(r.ticks.some((t: Tick) => t.tree === 1), 'pictures of the new tree were drawn').toBe(true);
    for (const t of r.ticks as Tick[]) {
      const ref = (t.tree === 0 ? plain : tinted)[t.frame]!;
      expect(t.c, `the ticker's picture at frame ${t.frame} (${t.tree ? 'new' : 'old'} tree)`).toEqual(ref.c);
    }
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('images held whole (an SVG) are counted against imageMemory: the streamer reserves their bytes; a photo no layer shows is not held', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const after = [];
      for (const fr of [0, 60, 120, 180, 30]) { await movie.gotoFrame(fr); const s = stats(); after.push(s.residentBytes + s.reservedBytes); }
      return { reserved: stats().reservedBytes, after, logs: window.__logs };
    })()`), { query: 'other=1&dup=1&mem=0.05' });
    expect(r.reserved, "the 8 x 8 SVG ('again' streams), twice: its decoded picture stays beside the GPU copy").toBe(2 * 8 * 8 * 4);
    for (const bytes of r.after) expect(bytes).toBeLessThanOrEqual(MEM);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('under the budget, a layer rebuilt with another scaleMode draws with it though its texture is already on the GPU (WebGL kept the old filter)', async () => {
    const nearest = await reference('nearest=1');
    const linear = await reference('nearest=linear');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const before = await frameAt(82);
      await movie.setVars({ mode: 'nearest' });
      const after = await frameAt(82);
      await movie.setVars({ mode: 'linear' });
      return { before, after, back: await frameAt(82), streaming: stats().streaming, logs: window.__logs };
    })()`), { query: 'nearest=var' });
    expect(r.streaming).toBe(false);
    expect(r.before.h).toBe(linear[82]!.h);
    expect(r.after.h).toBe(nearest[82]!.h);
    expect(r.back.h).toBe(linear[82]!.h);
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('a streamed photo first asked for in a scene2d update(): that frame waits for it (export too), and one warning says to ask in setup()', async () => {
    const want = await reference('late=1');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      startRecording();
      await movie.render();
      return { rec: stopRecording(), pics: await framesAt([0, 50, 100]), logs: window.__logs };
    })()`), { query: 'late=1&mem=0.05' });
    expectRecorded(r.rec, want, 'export');
    expectFrames(r.pics, [0, 50, 100], want, 'late');
    expect(r.logs).toEqual(['warn: pixi-effects: scene2d layer "late reader": ctx.texture("p0") was first called in update(); call it in setup() so the picture is ready before the first frame']);
    const under = await withFilm('media-image-streaming', f => f.eval<string[]>('window.__logs'), { query: 'late=1' });
    expect(under, 'under the budget the texture is there: nothing to say').toEqual([]);
  }, 300_000);

  it('a photo that answers 404 for a while and then comes back: playback says it once; a seek and render() afterwards load it again', async () => {
    const want = await reference('lost=1');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      window.__fail404 = true;
      await movie.gotoFrame(100);
      movie.play();
      while (movie.isPlaying && movie.currentFrame < 140) await sleep(20);   // through p8's half second (frames 120 to 135)
      movie.pause();
      window.__fail404 = false;                                     // the file is back
      const seek = await frameAt(127);
      const render = await movie.render().then(() => 'ok', e => e.message);
      return { seek, render, errors: window.__errors, logs: window.__logs };
    })()`), { query: 'lost=1&mem=0.05' });
    expect(r.errors.filter((e: { where: string }) => e.where === 'playback')).toHaveLength(1);
    expect(r.seek.h, 'frame 127 after the file came back').toBe(want[127]!.h);
    expect(r.render).toBe('ok');
    expect(r.errors.filter((e: { where: string }) => e.where !== 'playback')).toEqual([]);
  }, 300_000);

  it('a seek asked while a rebuild waits to swap lands where it was asked, on the new tree', async () => {
    const tinted = await withFilm('media-image-streaming', f => f.eval<Pic[]>(`(async () => { await movie.setVars({ tint: '#ff0000' }); return allFrames(); })()`), { query: 'vars=1' });
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      await movie.gotoFrame(20);
      const held = holdNextPrepare();                              // the swap's prepare (paused: nothing else prepares)
      const rebuilt = movie.setVars({ tint: '#ff0000' });
      const go = await held;
      const seek = movie.gotoFrame(40);                            // asked while the swap waits
      go();
      await Promise.all([rebuilt, seek]);
      return { frame: movie.currentFrame, pic: await stageNow(), logs: window.__logs, errors: window.__errors };
    })()`), { query: 'vars=1&mem=0.05' });
    expect(r.frame).toBe(40);
    expect(r.pic.h, 'frame 40 of the new tree').toBe(tinted[40]!.h);
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('a thumbnail during which a scene2d update() asks for a photo not resident gives null (it does not wait), and later the picture', async () => {
    const want = await withFilm('media-image-streaming', f => f.eval<string>(`(async () => canvasHash(await movie.thumbnail(100)))()`), { query: 'late=p8' });
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const first = await movie.thumbnail(100);                    // photo 6 not resident: its load starts
      await sleep(500);
      const second = await movie.thumbnail(100);                   // drawn, but update() asks for p8 first now: not resident
      const stage = await stageNow();
      await sleep(500);
      const third = await movie.thumbnail(100);
      return { first, second, stage, third: third ? canvasHash(third) : null, logs: window.__logs };
    })()`), { query: 'late=p8&mem=0.05' });
    const ref = await reference('late=p8');
    expect(r.first).toBeNull();
    expect(r.second).toBeNull();
    expect(r.stage.h, 'the canvas still shows frame 0').toBe(ref[0]!.h);
    expect(r.third).toBe(want);
    expect(r.logs).toHaveLength(1);
    expect(r.logs[0]).toContain('ctx.texture("p8") was first called in update()');
  }, 300_000);

  it('a photo first asked for in update() that fails to load stays asked for: the seek says the failure, the next frame loads it', async () => {
    const want = await reference('late=p8&lost=1');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      window.__fail404 = true;
      const failed = await movie.gotoFrame(100).then(() => null, e => e.message);
      window.__fail404 = false;
      return { failed, next: await frameAt(101), logs: window.__logs };
    })()`), { query: 'late=p8&lost=1&mem=0.05' });
    expect(r.failed).toMatch(/^pixi-effects: image asset "p8" \(media\/photo8\.png\) could not be loaded: .*404/);
    expect(r.next.h, 'frame 101 shows p8 in the scene2d layer').toBe(want[101]!.h);
  }, 300_000);

  it('a seek asked while the swap waits for its turn behind another seek lands where it was asked, on the new tree', async () => {
    const tinted = await withFilm('media-image-streaming', f => f.eval<Pic[]>(`(async () => { await movie.setVars({ tint: '#ff0000' }); return allFrames(); })()`), { query: 'vars=1' });
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      await movie.gotoFrame(20);
      const held = holdNextPrepare();
      const first = movie.gotoFrame(100);                          // its photo load is held: it keeps the turn
      const go = await held;
      const rebuilt = movie.setVars({ tint: '#ff0000' });
      while (movie._turns < 2) await sleep(5);                     // the swap waits for its turn behind it
      const seek = movie.gotoFrame(40);                            // asked while the swap waits
      go();
      await Promise.all([first, rebuilt, seek]);
      return { frame: movie.currentFrame, pic: await stageNow(), logs: window.__logs, errors: window.__errors };
    })()`), { query: 'vars=1&mem=0.05' });
    expect(r.frame).toBe(40);
    expect(r.pic.h, 'frame 40 of the new tree').toBe(tinted[40]!.h);
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('a looping movie tries a photo that failed again on its next pass: the photo that came back is drawn there', async () => {
    const want = await reference('lost=1');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      window.__fail404 = true;
      movie.loop = true;
      await movie.gotoFrame(100);
      startRecording();
      movie.play();
      while (!window.__errors.some(e => e.where === 'playback')) await sleep(10);
      window.__fail404 = false;                                     // back before the next pass
      let wrapped = false;
      while (!(wrapped && movie.currentFrame > 140)) { if (movie.currentFrame < 50) wrapped = true; await sleep(10); }
      movie.pause();
      return { rec: stopRecording(), errors: window.__errors };
    })()`), { query: 'lost=1&mem=0.05' });
    const wrap = r.rec.findIndex((x: Rec, i: number) => i > 0 && x.frame < r.rec[i - 1].frame);
    const second = r.rec.slice(wrap).filter((x: Rec) => x.frame >= 120 && x.frame <= 135);
    expect(second.length, 'frames of p8 drawn on the second pass').toBeGreaterThan(0);
    expectRecorded(second, want, 'second pass');
    expect(r.errors.filter((e: { where: string }) => e.where === 'playback')).toHaveLength(1);
  }, 300_000);
});

// rebuild({ assets }) (spec §8, Task 6 of docs/superpowers/plans/2026-11-29-image-streaming.md): the whole new list of assets. An asset is the
// same when its name and src are (===; a Blob by identity) and is kept as loaded; the others are added (loaded while the old composition
// plays) or removed (let go after the swap; a replaced one is both). The report says which. The budget is counted again with the new list:
// streaming turns on when the new total is over it. A composition that names a removed asset fails as an unknown asset fails init, and the
// old composition stays. rebuildWith(k, opts) in the film rebuilds with the first k photos (tests/films/media-image-streaming.html).
// The pictures come from the same film initialised with that list (a frame is a function of the script and the time).
runFilms('Media: rebuild({ assets }) adds, removes and replaces assets in place', () => {
  for (const mem of ['', '&mem=0.05'])
  it(`add (${mem || 'under the budget'}): a 12-photo film rebuilt with 15 photos draws every frame of the film initialised with 15`, async () => {
    const want = await reference('n=15');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const r = await rebuildWith(15);
      return { ...r, frames: await allFrames(), stats: stats(), p14: hasAsset('p14'), logs: window.__logs, errors: window.__errors };
    })()`), { query: `n=12&dur=7.5${mem}` });
    expect(r.error).toBeNull();
    expect(r.report.assets).toEqual({ added: ['p12', 'p13', 'p14'], removed: [] });
    expectFrames(r.frames, Array.from({ length: 226 }, (_, f) => f), want, 'after the rebuild');
    expect(r.stats.totalBytes).toBe(15 * PHOTO);
    expect(r.stats.streaming).toBe(mem !== '');
    expect(r.p14, 'under the budget the new photo is in Assets; over it, the streamer\'s').toBe(mem === '');
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  for (const mem of ['', '&mem=0.05'])
  it(`remove (${mem || 'under the budget'}): rebuilt with 9 photos, the 3 removed are let go and no longer counted`, async () => {
    const want = await reference('n=9&dur=6');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const old = cached('p9');
      const r = await rebuildWith(9);
      return { ...r, frames: await allFrames(), stats: stats(), p9: hasAsset('p9'), p8: hasAsset('p8'), destroyed: old ? old.destroyed : null, logs: window.__logs };
    })()`), { query: mem.slice(1) });
    expect(r.error).toBeNull();
    expect(r.report.assets).toEqual({ added: [], removed: ['p9', 'p10', 'p11'] });
    expectFrames(r.frames, forward, want, 'after the rebuild');
    expect(r.p9, 'p9 is not in Assets').toBe(false);
    expect(r.stats.totalBytes).toBe(9 * PHOTO);
    if (mem) expect(r.stats.streamed).toBe(9);
    else {
      expect(r.p8, 'p8 still is').toBe(true);
      expect(r.destroyed, 'p9\'s texture is destroyed').toBe(true);
    }
    expect(r.logs).toEqual([]);
  }, 300_000);

  for (const query of ['', 'mem=0.05', 'src=blob', 'src=blob&mem=0.05'])
  it(`replace (${query || 'under the budget'}): p0 given a new source of another colour draws it; p0 is both added and removed`, async () => {
    const want = await reference(`hue=0:200${query ? `&${query}` : ''}`);
    const old = await reference(query);
    expect(want[0]!.c, 'the new colour is another colour').not.toEqual(old[0]!.c);
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const before = cached('p0');
      const r = await rebuildWith(12, { replace: { p0: 200 } });
      return { ...r, frames: await allFrames(), stats: stats(), destroyed: before ? before.destroyed : null, logs: window.__logs };
    })()`), { query });
    expect(r.error).toBeNull();
    expect(r.report.assets).toEqual({ added: ['p0'], removed: ['p0'] });
    expectFrames(r.frames, forward, want, 'after the rebuild');
    expect(r.stats.totalBytes).toBe(12 * PHOTO);
    if (!query.includes('mem')) expect(r.destroyed, 'the old p0\'s texture is destroyed after the swap').toBe(true);
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('replace while the old tree is on screen with that photo: until the swap it draws the old picture, after it the new one', async () => {
    const want = await reference('hue=0:200&mem=0.05');
    const old = await reference('mem=0.05');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      await movie.gotoFrame(5);
      const held = holdNextPrepare();                              // the swap's prepare: the new p0 is added, the old one still shown
      const rebuilt = rebuildWith(12, { replace: { p0: 200 } });
      const go = await held;
      const during = await stageNow();
      go();
      await rebuilt;
      return { during, after: await stageNow(), logs: window.__logs };
    })()`), { query: 'mem=0.05' });
    expect(r.during.h, 'the old p0 while the rebuild waits').toBe(old[5]!.h);
    expect(r.after.h, 'the new p0 after the swap').toBe(want[5]!.h);
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('cross the budget: 2 photos under imageMemory 0.15 rebuilt with 12 (over it): the photos stream, every frame as with everything loaded', async () => {
    const want = await reference();
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const before = stats().streaming;
      await movie.gotoFrame(10);                                    // p0 on screen: it moves into the streamer with the swap
      const r = await rebuildWith(12);
      const after = stats(), p0 = hasAsset('p0');
      return { ...r, before, after, p0, frames: await allFrames(), logs: window.__logs, errors: window.__errors };
    })()`), { query: 'n=2&dur=6&mem=0.15' });
    expect(r.error).toBeNull();
    expect(r.before).toBe(false);
    expect(r.report.assets.added).toEqual(Array.from({ length: 10 }, (_, i) => `p${i + 2}`));
    expect(r.after.streaming).toBe(true);
    expect(r.after.totalBytes).toBe(12 * PHOTO);
    expect(r.p0, 'p0 left Assets for the streamer').toBe(false);
    expectFrames(r.frames, forward, want, 'after the rebuild');
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('cross the budget while playing: the movie plays on, every frame drawn (before, at and after the swap) is a frame of the film', async () => {
    const want = await reference();
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      movie.play();
      while (movie.currentFrame < 8) await sleep(5);
      startTicks();
      const r = await rebuildWith(12);
      const playing = movie.isPlaying, streaming = stats().streaming;
      while (movie.currentFrame < 50) await sleep(5);
      const ticks = stopTicks();
      movie.pause();
      return { ...r, playing, streaming, ticks, logs: window.__logs, errors: window.__errors };
    })()`), { query: 'n=2&dur=6&mem=0.15' });
    expect(r.error).toBeNull();
    expect([r.playing, r.streaming]).toEqual([true, true]);
    expect(r.ticks.some((t: Tick) => t.tree === 1), 'pictures of the new tree were drawn').toBe(true);
    // every picture PixiJS's ticker drew: the old tree shows photos 0 and 1 as the 12-photo film does (black after them, before frame 30)
    for (const t of r.ticks as Tick[]) if (t.tree === 1 || t.frame < 30) expect(t.c, `the ticker's picture at frame ${t.frame} (${t.tree ? 'new' : 'old'} tree)`).toEqual(want[t.frame]!.c);
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  for (const mem of ['', '&mem=0.05'])
  it(`while playing (${mem || 'under the budget'}): the movie plays on through the rebuild, every frame drawn is a frame of the film with 15 photos`, async () => {
    const want = await reference('n=15');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      movie.play();
      while (movie.currentFrame < 20) await sleep(5);
      startRecording();
      const r = await rebuildWith(15);
      const playing = movie.isPlaying;
      while (movie.currentFrame < 60) await sleep(5);
      const rec = stopRecording();
      movie.pause();
      return { ...r, playing, rec, logs: window.__logs, errors: window.__errors };
    })()`), { query: `n=12&dur=7.5${mem}` });
    expect(r.error).toBeNull();
    expect(r.playing).toBe(true);
    expect(r.report.playing).toBe(true);
    expect(r.rec.length).toBeGreaterThan(10);
    expectRecorded(r.rec, want, 'playing through the rebuild');
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  for (const mem of ['', '&mem=0.05'])
  it(`removed but named (${mem || 'under the budget'}): the rebuild fails with the sentence of an unknown asset; the old composition stays, with every asset`, async () => {
    const want = await reference();
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const r = await rebuildWith(11, { layers: 12 });            // p11 removed, still named by a layer
      const errors = window.__errors.slice(), frames = await framesAt([0, 172]), total = stats().totalBytes, p11 = hasAsset('p11');
      const again = await rebuildWith(11);
      return { r, errors, frames, total, p11, again, logs: window.__logs };
    })()`), { query: mem.slice(1) });
    expect(r.r.report).toBeNull();
    const names = Array.from({ length: 11 }, (_, i) => `p${i}`).join(', ');
    expect(r.r.error).toBe(`pixi-effects: layer "photo 11": no asset named "p11" (assets: ${names}) — did you mean "p1"?: list it in movie.init({ assets }) or movie.rebuild({ assets })`);
    expect(r.errors.map((e: { where: string }) => e.where)).toEqual(['rebuild']);
    expectFrames(r.frames, [0, 172], want, 'the old composition, p11 at 172');
    expect(r.total).toBe(12 * PHOTO);
    expect(r.p11, 'under the budget p11 is in Assets again').toBe(mem === '');
    expect(r.again.error).toBeNull();
    expect(r.again.report.assets).toEqual({ added: [], removed: ['p11'] });
    expect(r.logs).toEqual([]);
  }, 300_000);

  for (const mem of ['', '&mem=0.05'])
  it(`blob identity (${mem || 'under the budget'}): the same Blob objects again are the same assets: nothing added, removed or loaded`, async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      await movie.gotoFrame(0);
      const loads = stats().loads, texture = cached('p0');
      const r = await rebuildWith(12);
      return { ...r, loads, after: stats().loads, same: cached('p0') === texture, logs: window.__logs };
    })()`), { query: `src=blob${mem}` });
    expect(r.error).toBeNull();
    expect(r.report.assets).toEqual({ added: [], removed: [] });
    expect(r.after, 'no photo loaded again').toBe(r.loads);
    expect(r.same, 'the same texture in Assets').toBe(true);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('a sound added or replaced makes the sound mix again; removed, the movie has no sound', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const add = await rebuildWith(12, { sound: true });
      const withSound = movie.audioBuffer ? movie.audioBuffer.duration : null, tone = cached('tone') ? cached('tone').duration : null;
      const first = cached('tone');
      const replace = await rebuildWith(12, { sound: true });        // 'tone' again, from a new blob URL of the same file
      const other = cached('tone') !== first;
      const remove = await rebuildWith(12);
      return { add, withSound, tone, replace, other, remove, without: movie.audioBuffer, cachedAfter: cached('tone'), logs: window.__logs };
    })()`), { query: '' });
    expect(r.add.error).toBeNull();
    expect(r.add.report.assets).toEqual({ added: ['tone'], removed: [] });
    expect(r.add.report.audio).toBe('mixed');
    expect(r.withSound).toBeCloseTo(6, 1);
    expect(r.tone).toBeCloseTo(1, 1);
    expect(r.replace.report.assets).toEqual({ added: ['tone'], removed: ['tone'] });
    expect(r.replace.report.audio, 'another sound buffer: mixed again').toBe('mixed');
    expect(r.other).toBe(true);
    expect(r.remove.report.assets).toEqual({ added: [], removed: ['tone'] });
    expect(r.remove.report.audio).toBe('none');
    expect(r.without).toBeNull();
    expect(r.cachedAfter, 'tone is not in Assets').toBeNull();
    expect(r.logs).toEqual([]);
  }, 120_000);

  for (const mem of ['', '&mem=0.05'])
  it(`an SVG and a video given as Blobs, removed (${mem || 'under the budget'}): let go, and the object URLs the library made for them revoked`, async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const urls = [urlOf('logo'), urlOf('clip')], before = await Promise.all(urls.map(answers));
      const r = await rebuildWith(12, { extras: false });
      return { ...r, urls, before, after: await Promise.all(urls.map(answers)), logo: cached('logo'), clip: cached('clip'), stats: stats(), logs: window.__logs };
    })()`), { query: `other=1${mem}` });
    expect(r.error).toBeNull();
    expect(r.report.assets).toEqual({ added: [], removed: ['logo', 'clip'] });
    for (const url of r.urls) expect(url).toMatch(/^blob:/);
    expect(r.before).toEqual([true, true]);
    expect(r.after, 'revoked').toEqual([false, false]);
    expect([r.logo, r.clip]).toEqual([null, null]);
    if (mem) {
      expect(r.stats.pinned, 'no picture kept loaded whole now').toEqual([]);
      expect(r.stats.reservedBytes).toBe(0);
    }
    expect(r.logs).toEqual([]);
  }, 120_000);

  for (const how of ['data', 'blob'])
  it(`under the budget, a removed photo (${how}) is let go whole: its decoded picture closed${how === 'blob' ? ', the object URL made for its Blob revoked' : ''}`, async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const bitmap = cached('p9').source.resource, url = urlOf('p9');
      const before = { width: bitmap.width, answers: await answers(url) };
      const r = await rebuildWith(9);
      return { ...r, before, width: bitmap.width, answers: await answers(url), blobUrl: url.startsWith('blob:'), logs: window.__logs };
    })()`), { query: `src=${how}` });
    expect(r.error).toBeNull();
    expect(r.before).toEqual({ width: 64, answers: true });
    expect(r.width, 'closed').toBe(0);
    expect(r.blobUrl).toBe(how === 'blob');
    if (how === 'blob') expect(r.answers, 'nothing loads from it now: revoked').toBe(false);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('two movies with the same photos under the budget: one rebuilt without 3 of them, the other still shows them under their names', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const r = await rebuildWith(9);
      const two = [];
      for (const i of [8, 9, 10, 11]) two.push(await colour2At(i * 15 + 7));
      const tex = movie2._rootSequence._children[9].target.texture;
      return { ...r, two, alive: !tex.destroyed, width: tex.source.resource.width, url: await answers(urlOf('p9')), p9: hasAsset('p9'), logs: window.__logs };
    })()`), { query: 'two=1&src=blob' });
    const want = await reference();
    expect(r.error).toBeNull();
    expect(r.report.assets.removed).toEqual(['p9', 'p10', 'p11']);
    expect(r.two).toEqual([8, 9, 10, 11].map(i => want[i * 15 + 7]!.c));
    expect(r.alive, 'the texture the second movie shows is not destroyed').toBe(true);
    expect(r.width, 'nor is its picture closed').toBe(64);
    expect(r.url, 'nor the object URL made for its Blob revoked').toBe(true);
    expect(r.p9, 'the second movie knows p9 by that name: it stays in Assets').toBe(true);
    expect(r.logs).toEqual([]);
  }, 120_000);

  for (const mem of ['', '&mem=0.1'])
  it(`a scene2d layer that reads a replaced photo is built again, not taken over (${mem || 'under the budget'}): it draws the new picture`, async () => {
    const want = await reference('pins=1&hue=3:200');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const r = await rebuildWith(12, { replace: { p3: 200 } });
      return { ...r, frames: await allFrames(), logs: window.__logs };
    })()`), { query: `pins=1${mem}` });
    expect(r.error).toBeNull();
    expectFrames(r.frames, forward, want, 'after the rebuild');
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('a list that is not an array of { name, src }, or that names an asset twice, is refused with a sentence; nothing changes', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const said = async (assets) => movie.rebuild({ assets }).then(() => null, e => e.message);
      const twice = [{ name: 'p0', src: 'x.png' }, { name: 'p0', src: 'y.png' }];
      return { notList: await said('p0.png'), noName: await said([{ src: 'a.png' }]), twice: await said(twice), total: stats().totalBytes };
    })()`), { query: '' });
    expect(r.notList).toBe('pixi-effects: movie.rebuild({ assets }) is the whole new list of assets, as in movie.init({ assets }): an array of { name, src }; got string');
    expect(r.noName).toBe('pixi-effects: movie.rebuild({ assets }): each asset is { name, src }, as in movie.init({ assets }); got {"src":"a.png"}');
    expect(r.twice).toBe('pixi-effects: movie.rebuild({ assets }): the name "p0" is given twice; give each asset a name of its own');
    expect(r.total).toBe(12 * PHOTO);
  }, 120_000);
});

// What the review of Task 6 asked for: until the swap the tree on stage finds the assets it was built with (a by-name reader such as a
// scene2d update() or a luma map read at its first draw sees neither a replaced photo early nor a removed one gone); an unknown asset
// says which ones there are (ruling R21); a name is taken out of Assets only while it names this movie's asset; a non-photo the page loaded
// itself is not unloaded; photos the new tree does not show leave the streamer; a failed rebuild after streaming turned on, a rebuild queued
// behind another, destroy() while a rebuild loads.
runFilms('Media: rebuild({ assets }), the review round', () => {
  it('an image layer naming an asset the movie does not have stops init with one sentence that names the layer and the asset', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<string>(`initErrorFor('nope')`), { query: '' });
    expect(r).toBe('pixi-effects: unnamed image layer: no asset named "nope": list it in movie.init({ assets }) or movie.rebuild({ assets })');
  }, 120_000);

  for (const mem of ['', '&mem=0.05'])
  it(`a scene2d update() of the tree on stage reads a replaced photo by name: the old picture until the swap, the new one after (${mem || 'under the budget'})`, async () => {
    const old = await reference('late=p0');
    const want = await reference('late=p0&hue=0:200');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      await movie.gotoFrame(100);
      const held = holdNextConstruct();
      const rebuilt = rebuildWith(12, { replace: { p0: 200 } });
      const go = await held;                                      // the new list is loaded; the swap has not come
      const during = await frameAt(100);
      movie.play();
      startRecording();
      while (movie.currentFrame < 115) await sleep(5);
      const played = stopRecording();
      movie.pause();
      const stats = window.stats();
      go();
      const res = await rebuilt;
      return { during, played, stats, res, after: await frameAt(100), logs: window.__logs, errors: window.__errors };
    })()`), { query: `late=p0${mem}` });
    expect(r.res.error).toBeNull();
    expect(r.during.h, 'the old picture before the swap').toBe(old[100]!.h);
    expect(r.played.length).toBeGreaterThan(3);
    expectRecorded(r.played, old, 'playing before the swap');
    expect(JSON.stringify(r.stats), 'no retired key in the stats').not.toContain('\\u0000');
    expect(r.after.h, 'the new picture after it').toBe(want[100]!.h);
    expect(r.errors).toEqual([]);
    expect(r.logs.filter((l: string) => !l.includes('was first called in update()'))).toEqual([]);
  }, 300_000);

  for (const mem of ['', '&mem=0.1'])
  it(`a luma map replaced before its transition's first draw: the tree on stage draws the old map until the swap (${mem || 'under the budget'})`, async () => {
    const old = await reference('pins=1');
    const want = await reference('pins=1&hue=2:200');
    const frames = [35, 45, 55];
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const held = holdNextConstruct();
      const rebuilt = rebuildWith(12, { replace: { p2: 200 } });
      const go = await held;
      const during = await framesAt(${JSON.stringify(frames)});
      go();
      const res = await rebuilt;
      return { during, res, after: await framesAt(${JSON.stringify(frames)}), logs: window.__logs };
    })()`), { query: `pins=1${mem}` });
    expect(r.res.error).toBeNull();
    expectFrames(r.during, frames, old, 'before the swap');
    expectFrames(r.after, frames, want, 'after the swap');
    expect(r.logs, 'no "not a built-in map" warning').toEqual([]);
  }, 300_000);

  for (const mem of ['', '&mem=0.05'])
  it(`a photo removed while a scene2d update() of the tree on stage reads it: no throw, no warning, the old picture until the swap (${mem || 'under the budget'})`, async () => {
    const old = await reference('late=p11');
    const want = await reference('n=11&dur=6');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      await movie.gotoFrame(100);
      const held = holdNextConstruct();
      const rebuilt = rebuildWith(11, { late: false });
      const go = await held;
      const during = await framesAt([100, 110]);
      go();
      const res = await rebuilt;
      return { during, res, after: await frameAt(100), logs: window.__logs, errors: window.__errors };
    })()`), { query: `late=p11${mem}` });
    expect(r.res.error).toBeNull();
    expect(r.res.report.assets).toEqual({ added: [], removed: ['p11'] });
    expectFrames(r.during, [100, 110], old, 'before the swap');
    expect(r.after.h, 'after it, the film of 11 photos').toBe(want[100]!.h);
    expect(r.errors).toEqual([]);
    expect(r.logs.filter((l: string) => !l.includes('was first called in update()'))).toEqual([]);
  }, 300_000);

  it('two movies share p0: one replaces it, then the other removes it; the first draws its new p0 on every rebuild after, and nothing is said', async () => {
    const want = await reference('hue=0:200');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const a = await rebuildWith(12, { replace: { p0: 200 } });
      const b = await movie2.rebuild({ assets: __assets.filter(x => x.name !== 'p0'), composition: { layers: __composition.layers.filter(l => l.asset !== 'p0') } })
        .then(r => r.assets, e => e.message);
      const again = await movie.rebuild().then(() => null, e => e.message);
      // the page's name p0 is still the first movie's new picture: the second's removal took out only what named its own asset
      const named = cached('p0') === movie._rootSequence._children[0].target.texture;
      return { a: a.error, b, again, named, first: await frameAt(7), second: await colour2At(22), logs: window.__logs };
    })()`), { query: 'two=1' });
    expect(r.a).toBeNull();
    expect(r.b).toEqual({ added: [], removed: ['p0'] });
    expect(r.again, 'the first movie rebuilds').toBeNull();
    expect(r.named, 'Assets.get("p0") is the first movie\'s replacement').toBe(true);
    expect(r.first.h).toBe(want[7]!.h);
    expect(r.second).toEqual((await reference())[22]!.c);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('a file that is not a photo which the page loaded itself is not unloaded when the movie removes it; one the movie loaded is', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const r = await rebuildWith(12, { extras: false });
      return { removed: r.report.assets.removed, loaded: loaderHas('media/data.json'), named: cached('data') };
    })()`), { query: 'json=1&pagejson=1' });
    expect(r).toEqual({ removed: ['data'], loaded: true, named: null });
    const own = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const r = await rebuildWith(12, { extras: false });
      return { removed: r.report.assets.removed, loaded: loaderHas('media/data.json'), named: cached('data') };
    })()`), { query: 'json=1' });
    expect(own).toEqual({ removed: ['data'], loaded: false, named: null });
  }, 120_000);

  // ruling R23: while the photos stream, one no layer shows stays in the streamer, unloaded, until a layer, a luma map or ctx.texture asks
  it('photos of the list that the new tree does not show stay in the streamer, not in Assets, and are released like any other', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      for (const fr of [150, 165, 179]) await movie.gotoFrame(fr);      // p10, p11 resident
      const r = await rebuildWith(12, { layers: 9 });
      for (const fr of [0, 30, 60, 90, 120]) await movie.gotoFrame(fr);
      return { r, stats: stats(), resident: residents().resident, p9: hasAsset('p9'), logs: window.__logs };
    })()`), { query: 'mem=0.05' });
    expect(r.r.error).toBeNull();
    expect(r.r.report.assets).toEqual({ added: [], removed: [] });
    expect(r.stats.streamed).toBe(12);
    expect(r.stats.pinned).toEqual([]);
    expect(r.stats.reservedBytes).toBe(0);
    expect(r.stats.totalBytes).toBe(12 * PHOTO);
    expect(r.p9, 'p9 is not in Assets').toBe(false);
    for (const name of ['p10', 'p11']) expect(r.resident, `${name} was released`).not.toContain(name);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('switching between two compositions of the same list (photos 0 to 5, then 6 to 11, and back) draws each, holds no photo in Assets and stays within imageMemory', async () => {
    // A is photos 0 to 5 at their times; B is photos 6 to 11 at the times of 0 to 5: the film of 6 photos with the hues of 6 to 11
    const wantA = await reference('n=6&dur=6');
    const wantB = await reference(`n=6&dur=6&${[0, 1, 2, 3, 4, 5].map(i => `hue=${i}:${(i + 6) * 30}`).join('&')}`);
    const frames = [0, 7, 22, 37, 52, 67, 82, 100, 150];
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const a = { layers: __composition.layers.slice(0, 6) }, b = { layers: __composition.layers.slice(6, 12).map((l, i) => ({ ...l, at: i * 0.5 })) };
      const out = [];
      for (const [which, c] of [['B', b], ['A', a], ['B', b], ['A', a]]) {
        await movie.rebuild({ assets: __assets, composition: c });
        const pics = await framesAt(${JSON.stringify(frames)});
        const s = stats();
        out.push({ which, pics, inAssets: __assets.filter(x => hasAsset(x.name)).length, held: s.residentBytes + s.reservedBytes, pinned: s.pinned.length });
      }
      return { out, logs: window.__logs };
    })()`), { query: 'mem=0.05' });
    for (const [i, o] of r.out.entries()) {
      expectFrames(o.pics, frames, o.which === 'A' ? wantA : wantB, `switch ${i + 1} (${o.which})`);
      expect(o.inAssets).toBe(0);
      expect(o.pinned).toBe(0);
      expect(o.held).toBeLessThanOrEqual(MEM);
    }
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('a rebuild whose photos start to stream keeps the decoded pictures of the photos the new tree shows first: they are not loaded again at their turn', async () => {
    // init: photos 0 to 3 held whole under 0.13 MB (twice their 64 KB fits; streamed, 8 photos fit); the rebuild adds 4 to 8 (over it, all
    // five decoded and resident) and shows 4, 5 at 0 s and 2, 3 at 4 s; 0 and 1 come before them in the list and no layer shows them. Room
    // is left for three of the four kept pictures.
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const cover = { scale: 'cover' };
      const layers = [['p4', 0], ['p5', 0.5], ['p2', 4], ['p3', 4.5]].map(([asset, at]) => ({ type: 'image', asset, at, duration: 0.5, initial: cover }));
      const r = await rebuildWith(9, { composition: { layers } });
      const resident = residents().resident, before = ['p2', 'p3'].map(fetches);
      await movie.gotoFrame(125);
      await movie.gotoFrame(140);
      const after = ['p2', 'p3'].map(fetches);
      return { r, streaming: stats().streaming, resident, fetched: after.map((n, i) => n - before[i]), logs: window.__logs };
    })()`), { query: 'n=4&dur=6&mem=0.13' });
    expect(r.r.error).toBeNull();
    expect(r.streaming).toBe(true);
    expect(r.resident).toEqual(expect.arrayContaining(['p2', 'p3', 'p4', 'p5']));
    expect(r.resident, 'the photo no layer shows that came last has no room').not.toContain('p1');
    expect(r.fetched, 'p2 and p3 are not loaded again at their turn').toEqual([0, 0]);
    expect(r.logs).toEqual([]);
  }, 120_000);

  for (const [query, k, layers] of [['mem=0.05', 13, 12], ['n=2&dur=6&mem=0.15', 12, 11]] as const)
  it(`an added photo that streams and no layer shows (${query}, ${k} photos, ${layers} layers): in the streamer, not in Assets, nothing said`, async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const r = await rebuildWith(${k}, { layers: ${layers} });
      return { r, stats: stats(), last: hasAsset('p${k - 1}'), logs: window.__logs };
    })()`), { query });
    expect(r.r.error).toBeNull();
    expect(r.stats.streaming).toBe(true);
    expect(r.stats.streamed, 'every photo of the list streams').toBe(k);
    expect(r.stats.totalBytes).toBe(k * PHOTO);
    expect(r.last).toBe(false);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('a reused scene2d layer when the photos start to stream with this list: built again, it draws its photo (no throw in update())', async () => {
    const want = await reference('pins=1');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const before = stats().streaming;
      const r = await rebuildWith(12);
      return { before, r, streaming: stats().streaming, frames: await allFrames(), logs: window.__logs, errors: window.__errors };
    })()`), { query: 'pins=1&n=4&dur=6&mem=0.15' });
    expect(r.before).toBe(false);
    expect(r.r.error).toBeNull();
    expect(r.streaming).toBe(true);
    expectFrames(r.frames, forward, want, 'after the rebuild');
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('a photo of the list that the page unloaded (Assets.unload) says so when a rebuild needs it; loaded again, it draws', async () => {
    const want = await reference();
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      await pageAssets.unload('p3');
      const failed = await movie.rebuild().then(() => null, e => e.message);
      await pageAssets.load('p3');
      const ok = await movie.rebuild().then(() => null, e => e.message);
      return { failed, ok, frame: await frameAt(52) };
    })()`), { query: '' });
    expect(r.failed).toBe('pixi-effects: layer "photo 3": asset "p3" was unloaded by the page (Assets.unload): load it again (await Assets.load("p3")) before the movie draws it');
    expect(r.ok).toBeNull();
    expect(r.frame.h).toBe(want[52]!.h);
  }, 120_000);

  it('a picture that is not a photo (an SVG) that the page unloaded and loaded again: a rebuild shows the texture loaded again, not the destroyed one', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const first = cached('sb');
      await pageAssets.unload('sb');
      const again = await pageAssets.load('sb');
      const layers = [{ type: 'image', name: 'svg', asset: 'sb', at: 0, duration: 6, initial: { width: 320, height: 180 } }];
      const failed = await movie.rebuild({ composition: { layers } }).then(() => null, e => e.message);
      const tex = movie._rootSequence._children[0].target.texture;
      return { failed, firstDestroyed: first.destroyed, destroyed: tex.destroyed, same: tex === again, centre: (await frameAt(3)).c, logs: window.__logs };
    })()`), { query: 'svgs=1' });
    expect(r.failed).toBeNull();
    expect(r.firstDestroyed).toBe(true);
    expect(r.destroyed, 'the layer was handed a texture that is alive').toBe(false);
    expect(r.same, 'the one the page loaded again').toBe(true);
    expect(r.centre, 'the white SVG drawn').toEqual([255, 255, 255]);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('a rebuild that fails after the new list went over the budget leaves the movie as it was: no streaming, its photos in Assets, its frames', async () => {
    const want = await reference('n=2&dur=6');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const failed = await rebuildWith(11, { layers: 12 });       // 11 photos, over the budget; a layer names p11, which the list does not have
      const after = stats(), p0 = hasAsset('p0'), frames = await framesAt([0, 20, 40]);
      const ok = await rebuildWith(12);
      return { failed: failed.error, after, p0, frames, ok: ok.error, streaming: stats().streaming, logs: window.__logs };
    })()`), { query: 'n=2&dur=6&mem=0.15' });
    expect(r.failed).toMatch(/^pixi-effects: layer "photo 11": no asset named "p11"/);
    expect(r.after).toMatchObject({ streaming: false, totalBytes: 2 * PHOTO });
    expect(r.p0).toBe(true);
    expectFrames(r.frames, [0, 20, 40], want, 'after the failed rebuild');
    expect(r.ok).toBeNull();
    expect(r.streaming).toBe(true);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('a rebuild with assets asked while another runs is run after it, from the list that one left', async () => {
    const want = await reference('n=15');
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const held = holdNextConstruct();
      const first = rebuildWith(13);
      const go = await held;                                      // the first runs
      const second = rebuildWith(15);                             // asked meanwhile: queued
      await sleep(50);
      go();
      const [a, b] = await Promise.all([first, second]);
      return { a: a.report && a.report.assets, b: b.report && b.report.assets, frames: await allFrames(), logs: window.__logs };
    })()`), { query: 'n=12&dur=7.5&mem=0.05' });
    expect(r.a).toEqual({ added: ['p12'], removed: [] });
    expect(r.b).toEqual({ added: ['p13', 'p14'], removed: [] });
    expectFrames(r.frames, Array.from({ length: 226 }, (_, f) => f), want, 'after both');
    expect(r.logs).toEqual([]);
  }, 300_000);

  it('destroy() while a rebuild loads its new list: the rebuild fails with a sentence, nothing is left unhandled', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const held = holdNextLoad();
      const rebuilt = rebuildWith(12, { replace: { p0: 200 } });  // (a colour no photo has: decoded, not found in the cache)
      const go = await held;                                      // decoding the new p0
      await movie.destroy();
      go();
      const res = await rebuilt;
      await sleep(300);
      return { error: res.error, stats: movie.imageStats, logs: window.__logs };
    })()`), { query: '' });
    expect(r.error).toBe('pixi-effects: the movie was destroyed while it was being rebuilt');
    expect(r.stats).toBeNull();
    expect(r.logs.filter((l: string) => /^(unhandled|uncaught)/.test(l))).toEqual([]);
  }, 120_000);
});

// `check` prints one images line (docs/superpowers/specs/2026-11-29-image-streaming-design.md §1 and §5): when the photos stream, how many,
// their total if all were loaded, the budget and where it came from, how many stream, the most the frames need at once and when (from the plan:
// over the budget it is the least imageMemory to write), and the kept-loaded ones with their reason; under the budget nothing (the 192 KB of this
// film would not stream on a phone either).
const checkRoot = resolve(__dirname, '../..');
async function check(query: string): Promise<{ code: number; stdout: string; report: any }> {
  const out = mkdtempSync(join(tmpdir(), 'streaming-check-'));
  let stdout = '';
  const args = [join(checkRoot, 'ai/tools/check.mjs'), join(checkRoot, 'tests/films/media-image-streaming.html'), '--no-export', '--frames', '4', '--out', out, '--timeout', '120', ...(query ? ['--query', query] : [])];
  const code = await promisify(execFile)('node', args, { timeout: 150_000 })
    .then((r) => { stdout = r.stdout; return 0; }, (e: any) => { stdout = e.stdout ?? ''; return e.code as number; });
  return { code, stdout, report: JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')) };
}

runFilms('check: the images line', () => {
  it('imageMemory 0.05 (3 of the 12 photos): the line says the 12 photos, the written budget, that 12 stream and the most the frames need at once', async () => {
    const r = await check('mem=0.05');
    expect(r.code, r.stdout).toBe(0);
    // not the three photos init decoded (it fills the budget): at 0.5 s photo 0 ends as photo 1 starts, two on screen (an end counts)
    expect(r.stdout).toContain('\n  images    12 photos, 192 KB if all loaded · imageMemory 0.05 MB (written): 12 stream, at most 32 KB needed at once (at 0.5 s)\n');
    expect(r.report.images).toMatchObject({ streaming: true, from: 'written', streamed: 12 });
  }, 200_000);

  it('six photos on screen at once over the budget: the most needed at once is over it, with its time and the imageMemory to write, and the warning is a problem', async () => {
    const r = await check('atonce=1&mem=0.05');
    expect(r.code).toBe(1);
    // the six for the whole movie, and at 3.5 s photo 6 ends as photo 7 starts: eight of 16 KB
    expect(r.stdout, r.stdout).toContain('\n  images    12 photos, 192 KB if all loaded · imageMemory 0.05 MB (written): 12 stream, at most 128 KB needed at once (at 3.5 s), more than imageMemory: set it to 1 MB or more\n');
    expect(r.report.images).toMatchObject({ neededPeakBytes: 128 * 1024, neededPeakAt: 3.5 });
    expect(r.report.logs.some((l: string) => /6 photos on screen at 0 s need/.test(l))).toBe(true);
  }, 200_000);

  it('three photos kept loaded: the line names each with its reason', async () => {
    const r = await check('pins=1&mem=0.1');
    // the three kept loaded (48 KB) and, at 2.5 s, photos 4 and 5 (the first two on screen together that are not kept loaded)
    expect(r.stdout).toMatch(/\n {2}images {4}12 photos, 192 KB if all loaded · imageMemory 0\.1 MB \(written\): 9 stream, at most 80 KB needed at once \(at 2\.5 s\) · kept loaded: [^\n]*\n/);
    const kept = /kept loaded: ([^\n]*)/.exec(r.stdout)![1];
    expect(kept.split(/, (?=p\d)/).sort()).toEqual(['p1 (inside a composition with its own time)', 'p2 (a luma map)', 'p3 (read by scene2d)']);
  }, 200_000);

  it('without imageMemory (the desktop default) the 192 KB do not stream, here or on a phone: no images line', async () => {
    const r = await check('');
    expect(r.code, r.stdout).toBe(0);
    expect(r.stdout).toContain('  loading   ');
    expect(r.stdout).not.toMatch(/\n {2}images /);
  }, 200_000);
});

// A decoded photo is an ImageBitmap; PixiJS copies it to the GPU and keeps the bitmap beside the copy (it uploads from it again), so a
// photo took twice its pixels (WebKit measured 880 MB for 372 MB of streamed photos; an iPhone reloaded the tab at the 384 MB default).
// What the library promises since (docs/dsl.md, Assets): a streamed photo's bitmap is closed as soon as it is on the GPU, so it counts once;
// a photo held whole in Assets keeps its bitmap (page code and another movie's renderer upload it from there), so it counts twice: the
// photos load whole only while twice their decoded size fits imageMemory.
runFilms('Media: a streamed photo is on the GPU only; a photo held whole counts twice against imageMemory', () => {
  it('a streamed photo\'s decoded picture is closed once it is on the GPU; a photo held whole in Assets keeps it', async () => {
    const streamed = await withFilm('media-image-streaming', (film) => film.eval<any>('(async () => { await movie.gotoFrame(0); await colourAt(20); return { open: openBitmaps(), logs: window.__logs }; })()'), { query: 'mem=0.05' });
    expect(streamed).toEqual({ open: { streamed: [], whole: [] }, logs: [] });
    const whole = await withFilm('media-image-streaming', (film) => film.eval<any>('(async () => { await colourAt(20); return openBitmaps(); })()'), { query: '' });
    expect(whole).toEqual({ streamed: [], whole: Array.from({ length: 12 }, (_, i) => `p${i}`) });
  }, 120_000);

  it('the 192 KB of photos stream under 0.3 MB (twice them is 384 KB) and load whole under 0.4 MB', async () => {
    expect((await read('mem=0.3')).stats).toMatchObject({ streaming: true, budgetMB: 0.3 });
    expect((await read('mem=0.4')).stats).toMatchObject({ streaming: false, budgetMB: 0.4 });
  }, 120_000);

  it('pick { alpha } reads a streamed photo from the GPU: its clear half is not a hit, its opaque half is, and nothing is said', async () => {
    for (const query of ['mem=0.05&holes=1', 'holes=1', 'mem=0.05&holes=1&backend=webgl']) {
      const r = await withFilm('media-image-streaming', (film) => film.eval<any>(`(async () => {
        await movie.gotoFrame(0);
        const names = (x) => movie.pickAll(x, 90, { alpha: 0.1 }).map(h => h.name);
        return { clear: names(40), opaque: names(280), logs: window.__logs };
      })()`), { query });
      expect(r, query).toEqual({ clear: [], opaque: ['photo 0'], logs: [] });
    }
  }, 180_000);

  // the review of the change: PixiJS's own texture GC (ImageSource: autoGarbageCollect on, 60 s unused) unloads a GPU copy and the next draw
  // uploads it again from the bitmap: a streamed photo's is closed, so the streamer is its memory manager and the GC leaves it alone
  for (const backend of ['webgpu', 'webgl'])
  it(`${backend}: PixiJS's texture GC leaves a streamed photo alone: after a GC run that would unload every texture, the photo on screen and one loaded before still draw`, async () => {
    const r = await withFilm('media-image-streaming', (film) => film.eval<any>(`(async () => {
      const want = [await frameAt(7), await frameAt(20)];
      await movie.gotoFrame(7); await movie.gotoFrame(20);
      const gc = movie.app.renderer.gc; gc.maxUnusedTime = -1; gc.run(); gc.maxUnusedTime = 60000;
      const shown = (await stageNow()).c;
      const back = await frameAt(7);
      return { want, shown, back, logs: window.__logs, errors: window.__errors };
    })()`), { query: `mem=0.05${backend === 'webgl' ? '&backend=webgl' : ''}` });
    expect(r.shown, 'the photo on screen after the GC run').toEqual(r.want[1].c);
    expect(r.back.h, 'the photo shown before it').toBe(r.want[0].h);
    expect(r).toMatchObject({ logs: [], errors: [] });
  }, 120_000);

  // the iPhone check (iPhone 15 Plus, WebGPU): with the bitmaps closed, the tab still reloaded after 25 to 90 photos, at any imageMemory
  // (186 MB resident at 192); run PixiJS's GC every second and it played all 200. A native bind group PixiJS caches holds the texture it
  // was made with, and the cache keeps it until the GC finds it unused for 60 s: a streamed photo released was still held there (WebKit
  // on iOS keeps the texture's memory while a bind group holds it). So a release lets go of the cached bind groups no draw used since.
  it('WebGPU: a released photo leaves no cached bind group that holds its texture', async () => {
    const r = await withFilm('media-image-streaming', (film) => film.eval<any>(`(async () => {
      const r = movie.app.renderer;
      if (r.name !== 'webgpu') return { renderer: r.name };
      // each native bind group made, with the texture sources it was made over
      const made = new Map();
      const create = r.bindGroup._createBindGroup.bind(r.bindGroup);
      r.bindGroup._createBindGroup = (group, ...a) => { const g = create(group, ...a); made.set(g, Object.values(group.resources).filter(x => x && x._resourceType === 'textureSource')); return g; };
      // photo 5 (2.5 s to 3 s) is first drawn now, after the wrap: its bind groups are recorded
      await movie.gotoFrame(80);
      const source = movie._images.entries.get('p5').source;
      const before = Object.values(r.bindGroup._hash).filter(e => e.gpuBindGroup && (made.get(e.gpuBindGroup) ?? []).includes(source)).length;
      for (const f of [120, 150, 170]) await movie.gotoFrame(f);
      const released = !residents().resident.includes('p5');
      const cached = Object.values(r.bindGroup._hash).filter(e => e.gpuBindGroup && (made.get(e.gpuBindGroup) ?? []).includes(source)).length;
      return { renderer: r.name, released, before, cached, frame: (await frameAt(80)).h, logs: window.__logs, errors: window.__errors };
    })()`), { query: 'mem=0.05' });
    expect(r.renderer).toBe('webgpu');
    expect(r.before, 'drawn: a cached bind group holds it').toBeGreaterThan(0);
    expect(r.released, 'p5 was released').toBe(true);
    expect(r.cached, 'bind groups in the cache that hold the released photo').toBe(0);
    expect(r.frame, 'loaded again, it draws').toBe((await reference())[80]!.h);
    expect(r).toMatchObject({ logs: [], errors: [] });
  }, 120_000);

  it('WebGPU: a rebuild that removes the photo on screen leaves no cached bind group that holds it once the next frame is drawn', async () => {
    const r = await withFilm('media-image-streaming', (film) => film.eval<any>(`(async () => {
      const r = movie.app.renderer;
      if (r.name !== 'webgpu') return { renderer: r.name };
      const made = new Map();
      const create = r.bindGroup._createBindGroup.bind(r.bindGroup);
      r.bindGroup._createBindGroup = (group, ...a) => { const g = create(group, ...a); made.set(g, Object.values(group.resources).filter(x => x && x._resourceType === 'textureSource')); return g; };
      await movie.gotoFrame(80);   // photo 5, first drawn after the wrap
      const source = movie._images.entries.get('p5').source;
      const holding = () => Object.values(r.bindGroup._hash).filter(e => e && e.gpuBindGroup && (made.get(e.gpuBindGroup) ?? []).includes(source)).length;
      const before = holding();
      const rebuilt = await rebuildWith(5);   // photos 0 to 4: photo 5, on screen, goes at the swap
      await stageNow(); await stageNow();
      return { renderer: r.name, error: rebuilt.error, destroyed: source.destroyed, before, after: holding(), logs: window.__logs, errors: window.__errors };
    })()`), { query: 'mem=0.05' });
    expect(r.renderer).toBe('webgpu');
    expect(r.error).toBeNull();
    expect(r.before).toBeGreaterThan(0);
    expect(r.destroyed, 'photo 5 was let go').toBe(true);
    expect(r.after).toBe(0);
    expect(r).toMatchObject({ logs: [], errors: [] });
  }, 120_000);

  it('a photo released between the prepare and the draw (the GPU lost its textures then) is prepared again before the frame is drawn', async () => {
    const r = await withFilm('media-image-streaming', (film) => film.eval<any>(`(async () => {
      const want = await frameAt(40);
      await movie.gotoFrame(0);
      const wait = movie._awaitVideoFrames.bind(movie);
      movie._awaitVideoFrames = async (...a) => { movie._awaitVideoFrames = wait; movie._images.gpuLost(); return wait(...a); };
      await movie.gotoFrame(40);
      return { want: want.c, shown: (await stageNow()).c, logs: window.__logs };
    })()`), { query: 'mem=0.05' });
    expect(r.shown).toEqual(r.want);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('WebGL: a context given back while a seek waits for its turn does not drop that seek: it lands on its frame', async () => {
    const r = await withFilm('media-image-streaming', (film) => film.eval<any>(`(async () => {
      const want = await frameAt(130);
      await movie.gotoFrame(0);
      const held = holdNextLoad();
      const first = movie.gotoFrame(100);
      const release = await held;
      const second = movie.gotoFrame(130);
      await loseContext();
      release();
      await first; await second;
      return { frame: movie.currentFrame, want: want.c, shown: (await stageNow()).c, logs: window.__logs };
    })()`), { query: 'mem=0.05&backend=webgl' });
    expect(r.frame).toBe(130);
    expect(r.shown).toEqual(r.want);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('WebGL: a context given back while a rebuild that starts to stream builds its tree: the photos it made ready load again, every frame draws its photo', async () => {
    const run = (lose: boolean) => withFilm('media-image-streaming', (film) => film.eval<any>(`(async () => {
      const layers = [12, 13, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((k, i) => ({ type: 'image', name: 'photo ' + i, asset: 'p' + k, at: i * 0.5, duration: 0.5, initial: { scale: 'cover' } }));
      const held = ${lose} ? holdNextConstruct() : null;
      const rebuilt = rebuildWith(14, { composition: { layers } });
      if (held) { const go = await held; await loseContext(); go(); }
      const r = await rebuilt;
      return { error: r.error, streaming: stats().streaming, colours: await colours(), logs: window.__logs, errors: window.__errors };
    })()`), { query: 'mem=0.4&backend=webgl' });
    const plain = await run(false), lost = await run(true);
    expect(plain).toMatchObject({ error: null, streaming: true, logs: [] });
    expect(lost).toMatchObject({ error: null, streaming: true, logs: [], errors: [] });
    expect(lost.colours).toEqual(plain.colours);
  }, 180_000);

  it('WebGPU: after the device is lost and PixiJS makes a new one, the paused movie shows its frame again and every frame draws its photo', async () => {
    const r = await withFilm('media-image-streaming', (film) => film.eval<any>(`(async () => {
      if (movie.app.renderer.name !== 'webgpu') return { renderer: movie.app.renderer.name };
      const before = await colours();
      await movie.gotoFrame(40);
      const shown = (await stageNow()).c;
      const renewed = await loseDevice();
      const after = (await stageNow()).c;
      const again = await colours();
      return { renderer: 'webgpu', renewed, same: JSON.stringify(before) === JSON.stringify(again), shown, after, logs: window.__logs, errors: window.__errors };
    })()`), { query: 'mem=0.05' });
    expect(r.renderer).toBe('webgpu');
    expect(r.renewed, 'PixiJS made a new device').toBe(true);
    expect(r.after).toEqual(r.shown);
    expect(r).toMatchObject({ same: true, errors: [] });
    expect(r.logs.filter((l: string) => !/WebGPU device|device was lost/i.test(l))).toEqual([]);
  }, 180_000);

  it('pick { alpha }: a streamed photo whose GPU copy cannot be read says so (not the advice about another origin), and the box counts as the picture', async () => {
    const r = await withFilm('media-image-streaming', (film) => film.eval<any>(`(async () => {
      await movie.gotoFrame(0);
      movie.app.renderer.extract.pixels = () => { throw new Error('no read'); };
      const hits = movie.pickAll(40, 90, { alpha: 0.1 }).map(h => h.name);
      return { hits, logs: window.__logs };
    })()`), { query: 'mem=0.05&holes=1' });
    expect(r.hits).toEqual(['photo 0']);
    expect(r.logs).toHaveLength(1);
    expect(r.logs[0]).toMatch(/pick: the picture of layer "photo 0" could not be read from the GPU for \{ alpha \}/);
    expect(r.logs[0]).not.toMatch(/another origin/);
  }, 120_000);

  it('pictures that are not photos count in whether the photos load whole: 192 KB of photos and two SVGs of 64 B stream under 0.3751 MB, the photos alone do not', async () => {
    expect((await read('src=bloburl&mem=0.3751')).stats).toMatchObject({ streaming: false });
    expect((await read('src=bloburl&mem=0.3751&svgs=1')).stats).toMatchObject({ streaming: true });
  }, 120_000);

  it('the pictures held whole are reserved before the photos decoded at init are made resident: right after init they are within imageMemory together', async () => {
    // 0.04692 MB holds three photos of 16 KB without the SVGs' 256 B (twice their 128), two with them
    const r = await read('src=bloburl&mem=0.04692&svgs=1');
    expect(r.stats.reservedBytes).toBe(256);
    expect(r.stats.residentBytes + r.stats.reservedBytes).toBeLessThanOrEqual(0.04692 * 1024 * 1024);
    expect(r.stats.residentCount).toBe(2);
  }, 120_000);

  it('WebGL: after the context is lost and given back, the paused movie shows its frame again and every frame draws its photo', async () => {
    const r = await withFilm('media-image-streaming', (film) => film.eval<any>(`(async () => {
      if (movie.app.renderer.name !== 'webgl') return { renderer: movie.app.renderer.name };
      const before = await colours();
      await movie.gotoFrame(40);
      const shown = (await stageNow()).c;
      await loseContext();
      const after = (await stageNow()).c;
      const again = await colours();
      return { renderer: 'webgl', same: JSON.stringify(before) === JSON.stringify(again), shown, after, logs: window.__logs, errors: window.__errors };
    })()`), { query: 'mem=0.05&backend=webgl' });
    expect(r.renderer).toBe('webgl');
    expect(r.after).toEqual(r.shown);
    expect(r).toMatchObject({ same: true, logs: [], errors: [] });
  }, 180_000);
});

// docs/superpowers/specs/2026-11-30-photo-apps-1-6-design.md §3: init({ imageMaxSize }) decodes a photo at most that many pixels on its long
// side, its aspect kept; its size stays the photo's own (the source's resolution is decoded / own, so texture.width is the own width and
// every box is as before); the budget counts the decoded pixels. With a cap the photos are the movie's own: never taken from Assets nor put
// there, held by its streamer whatever the budget, each decoded picture closed once it is on the GPU. Capped decodes run two at a time.
runFilms('Media: imageMaxSize decodes photos smaller, at their own size, held by the movie', () => {
  const boxes = `(async () => { const out = []; for (const f of [0, 7, 20, 100]) { const r = await movie.inspect(f, { layers: 'all' });
    out.push(r.layers.filter(l => /^photo /.test(l.name ?? '')).map(l => ({ name: l.name, bounds: l.bounds }))); } return out; })()`;

  it('max=16: each 64 x 64 photo is a 16 x 16 source of resolution 1/4 whose texture is 64 wide; boxes and colours as uncapped; 1 KB each; not in Assets', async () => {
    const plain = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => ({ boxes: await ${boxes}, colours: await colours() }))()`), { query: '' });
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => ({
      source: sourceOf('p0'), memory: movie.imageMaxSize, stats: stats(), inAssets: hasAsset('p0'),
      boxes: await ${boxes}, colours: await colours(), logs: window.__logs }))()`), { query: 'max=16' });
    expect(r.source).toEqual({ pw: 16, ph: 16, w: 64, h: 64, resolution: 0.25 });
    expect(r.memory).toBe(16);
    expect(r.inAssets, 'the movie holds its photos, not Assets').toBe(false);
    expect(r.stats).toMatchObject({ streaming: true, residentBytes: 12 * 16 * 16 * 4, maxSize: 16 });
    expect(r.boxes).toEqual(plain.boxes);
    expect(r.colours).toEqual(plain.colours);
    expect(r.logs).toEqual([]);
  }, 180_000);

  it('max=16 with photos of 64 x 32: decoded 16 x 8, the texture 64 x 32', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>('sourceOf("p3")'), { query: 'max=16&wide=1' });
    expect(r).toEqual({ pw: 16, ph: 8, w: 64, h: 32, resolution: 0.25 });
  }, 120_000);

  it('max=128 over photos of 64 px: full size at resolution 1, and still the movie\'s own (not in Assets)', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>('({ source: sourceOf("p0"), inAssets: hasAsset("p0"), logs: window.__logs })'), { query: 'max=128' });
    expect(r).toEqual({ source: { pw: 64, ph: 64, w: 64, h: 64, resolution: 1 }, inAssets: false, logs: [] });
  }, 120_000);

  it('max=16: pick { alpha } reads the photo at its own size: the clear half is no hit, the opaque half is', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => { await movie.gotoFrame(0);
      const names = (x) => movie.pickAll(x, 90, { alpha: 0.1 }).map(h => h.name); return { clear: names(40), opaque: names(280), logs: window.__logs }; })()`), { query: 'max=16&holes=1' });
    expect(r).toEqual({ clear: [], opaque: ['photo 0'], logs: [] });
  }, 120_000);

  it('a browser that ignores the resize options: the photo is still decoded 16 px (drawn smaller in a canvas)', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>('({ source: sourceOf("p0"), logs: window.__logs })'), { query: 'max=16&noresize=1' });
    expect(r).toEqual({ source: { pw: 16, ph: 16, w: 64, h: 64, resolution: 0.25 }, logs: [] });
  }, 120_000);

  it('capped decodes run two at a time (each is a moment of the photo at full size)', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>('window.__decodesAtOnce'), { query: 'max=16&src=blob' });
    expect(r).toBeGreaterThan(0);
    expect(r).toBeLessThanOrEqual(2);
  }, 120_000);

  it('under the budget, a photo a rebuild adds is decoded during the rebuild, not at its turn', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => { const r = await rebuildWith(13, { layers: 12 });
      return { error: r.error, resident: residents().resident.includes('p12'), source: sourceOf('p12'), logs: window.__logs }; })()`), { query: 'max=16&mem=0.05' });
    expect(r).toEqual({ error: null, resident: true, source: { pw: 16, ph: 16, w: 64, h: 64, resolution: 0.25 }, logs: [] });
  }, 120_000);

  it('two movies with other caps each draw their own decode; neither puts its photos in Assets', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`({ first: sourceOf('p0'), second: sourceOf('p0', movie2), inAssets: hasAsset('p0'), logs: window.__logs })`), { query: 'two=1&max=16&max2=64' });
    expect(r).toEqual({ first: { pw: 16, ph: 16, w: 64, h: 64, resolution: 0.25 }, second: { pw: 64, ph: 64, w: 64, h: 64, resolution: 1 }, inAssets: false, logs: [] });
  }, 120_000);
});

// docs/superpowers/specs/2026-11-30-photo-apps-1-6-design.md §4: destroy({ releaseAssets: true }) lets go of every asset this movie loaded
// that no other live movie holds (out of Assets, destroyed; the object URLs the library made for its Blobs revoked), and leaves the page's
// own and another movie's. Without it, as in 1.x: Assets keeps what the movie loaded.
runFilms('Media: destroy({ releaseAssets }) lets go of what only this movie held', () => {
  it('a Blob photo: out of Assets, and the object URL made for it no longer answers; nothing said', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const url = urlOf('p0'); const before = await answers(url);
      await movie.destroy({ releaseAssets: true });
      return { before, after: await answers(url), inAssets: hasAsset('p0'), cached: cached('p0'), logs: window.__logs };
    })()`), { query: 'src=blob' });
    expect(r).toEqual({ before: true, after: false, inAssets: false, cached: null, logs: [] });
  }, 120_000);

  it('without the option, as before: the photo stays in Assets', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => { await movie.destroy(); return { inAssets: hasAsset('p0'), logs: window.__logs }; })()`), { query: 'src=blob' });
    expect(r).toEqual({ inAssets: true, logs: [] });
  }, 120_000);

  it('another live movie that shows the same photos keeps them: it draws every frame as before, and Assets still has them', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => {
      const frames = [0, 20, 45, 100]; const before = []; for (const fr of frames) before.push(await colour2At(fr));
      await movie.destroy({ releaseAssets: true });
      const after = []; for (const fr of frames) after.push(await colour2At(fr));
      return { same: JSON.stringify(before) === JSON.stringify(after), inAssets: hasAsset('p0'), logs: window.__logs };
    })()`), { query: 'two=1&src=blob' });
    expect(r).toEqual({ same: true, inAssets: true, logs: [] });
  }, 120_000);

  it('what the page loaded through Assets itself stays; an SVG and a video the movie loaded go', async () => {
    // the movie names the file the page loaded itself (?json=1 adds media/data.json as 'data'; ?pagejson=1 loads it first): the page's load stays
    const page = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => { const before = loaderHas('media/data.json'); await movie.destroy({ releaseAssets: true }); return { before, after: loaderHas('media/data.json'), logs: window.__logs }; })()`), { query: 'json=1&pagejson=1' });
    expect(page).toEqual({ before: true, after: true, logs: [] });
    const other = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => { await movie.destroy({ releaseAssets: true }); return { logo: cached('logo'), clip: cached('clip'), logs: window.__logs }; })()`), { query: 'other=1' });
    expect(other).toEqual({ logo: null, clip: null, logs: [] });
  }, 120_000);

  it('a photo the page named and loaded itself keeps its name and its texture (the movie used it as it was)', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => { const same = window.__pageP0 === cached('p0');
      await movie.destroy({ releaseAssets: true });
      return { same, named: pageAssets.resolver.hasKey('p0'), texture: cached('p0') === window.__pageP0, alive: !window.__pageP0.destroyed, logs: window.__logs }; })()`), { query: 'pagep0=1' });
    expect(r).toEqual({ same: true, named: true, texture: true, alive: true, logs: [] });
  }, 120_000);

  it('a misspelt option says what was meant', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => { await movie.destroy({ releaseAsset: true }); return window.__logs; })()`), { query: '' });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatch(/movie\.destroy\(\).*releaseAsset.*did you mean "releaseAssets"/);
  }, 120_000);
});

// The final review of 1.6: what the capped path must keep exactly, and the memory it must not overshoot.
runFilms('Media: imageMaxSize, the review round', () => {
  // 12 photos of 64 x 64 at max=16: 1 KB decoded, 16 KB at their own size. Two capped decodes are in flight at once, each a moment of 16 KB.
  it('init stops decoding once the decoded photos and the two full-size decodes in flight would pass the budget; every frame still draws', async () => {
    const tight = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => ({ count: stats().residentCount, colours: await colours(), logs: window.__logs }))()`), { query: 'max=16&mem=0.02' });
    const roomy = await withFilm('media-image-streaming', f => f.eval<any>(`stats().residentCount`), { query: 'max=16&mem=0.05' });
    const want = await withFilm('media-image-streaming', f => f.eval<any>('colours()'), { query: '' });
    expect(tight.count, '0.02 MB: one or two decoded, the rest measured').toBeLessThanOrEqual(2);
    expect(roomy, '0.05 MB: 12 KB + 32 KB fit').toBe(12);
    expect(tight.colours).toEqual(want);
    expect(tight.logs).toEqual([]);
  }, 180_000);

  it('a rebuild makes an added photo resident only while it fits beside what is resident and two decodes in flight', async () => {
    // 0.04395 MB = 46085 B: the 12 photos (12 288 B) and two moments of 16 KB (32 768 B) leave 1029 B: one added photo of 1 KB
    const r = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => { const before = stats().residentCount; const r = await rebuildWith(15, { layers: 12 });
      return { before, error: r.error, added: ['p12', 'p13', 'p14'].filter(n => residents().resident.includes(n)), bytes: stats().residentBytes, logs: window.__logs }; })()`), { query: 'max=16&mem=0.04395' });
    expect(r.before).toBe(12);
    expect(r.error).toBeNull();
    expect(r.added).toEqual(['p12']);
    expect(r.bytes).toBe(13 * 1024);
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('an SVG under a cap is left as it is (in Assets, its own pixels); a photo loaded at its turn in a browser that ignores the resize is still made smaller', async () => {
    const svg = await withFilm('media-image-streaming', f => f.eval<any>(`(() => { const t = cached('sa'); return { px: t && t.source.pixelWidth, inAssets: hasAsset('sa'), pinned: stats().pinned, logs: window.__logs }; })()`), { query: 'max=16&src=bloburl&svgs=1' });
    expect(svg.px).toBe(4);
    expect(svg.pinned).toContainEqual({ name: 'sa', reason: 'not a photo format' });
    expect(svg.logs).toEqual([]);
    const late = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => { const before = sourceOf('p6'); await movie.gotoFrame(100); return { before, after: sourceOf('p6'), logs: window.__logs }; })()`), { query: 'max=16&noresize=1&mem=0.0001' });
    expect(late.before, 'measured at init, not resident').toBeNull();
    expect(late.after).toEqual({ pw: 16, ph: 16, w: 64, h: 64, resolution: 0.25 });
  }, 120_000);

  it('two capped movies loading at once still run two full-size decodes at a time on the page, not two each', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>('({ most: window.__decodesAtOnce, a: sourceOf("p0"), b: sourceOf("p0", movie2), logs: window.__logs })'), { query: 'two=1&together=1&max=16&max2=16&src=blob' });
    expect(r.most).toBeLessThanOrEqual(2);
    expect(r.a).toMatchObject({ pw: 16 });
    expect(r.b).toMatchObject({ pw: 16 });
    expect(r.logs).toEqual([]);
  }, 120_000);

  it('a capped photo whose URL answers 404 says so, as an uncapped one does (not "could not be decoded")', async () => {
    const r = await withFilm('media-image-streaming', f => f.eval<any>('window.__error ?? null'), { query: 'max=16&missing=1' });
    expect(r).toMatch(/^pixi-effects: image asset "p0" \(media\/no-such-photo\.png\) could not be loaded: .*404/);
  }, 120_000);

  it('a cap that does not divide the sides (64 x 42 at 48: decoded 48 x 32): the photo is 64 x 42 whether it was decoded at init or measured, and its boxes are the uncapped ones', async () => {
    const sizes = `(async () => { const out = {}; for (const n of ['p0', 'p5', 'p11']) out[n] = entrySize(n); return out; })()`;
    const boxes = `(async () => { const out = []; for (const f of [0, 60, 170]) { const r = await movie.inspect(f, { layers: 'all' });
      out.push(r.layers.filter(l => /^photo /.test(l.name ?? '')).map(l => ({ name: l.name, bounds: l.bounds }))); } return out; })()`;
    const own = { width: 64, height: 42 };
    const decoded = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => ({ sizes: await ${sizes}, boxes: await ${boxes}, source: sourceOf('p0') }))()`), { query: 'max=48&ph=42' });
    const measured = await withFilm('media-image-streaming', f => f.eval<any>(`(async () => ({ sizes: await ${sizes}, boxes: await ${boxes} }))()`), { query: 'max=48&ph=42&mem=0.0001' });
    const plain = await withFilm('media-image-streaming', f => f.eval<any>(boxes), { query: 'ph=42' });
    expect(decoded.sizes).toEqual({ p0: own, p5: own, p11: own });
    expect(measured.sizes).toEqual({ p0: own, p5: own, p11: own });
    expect(decoded.source).toMatchObject({ pw: 48, ph: 32 });
    expect(decoded.boxes).toEqual(plain);
    expect(measured.boxes).toEqual(plain);
  }, 180_000);
});
