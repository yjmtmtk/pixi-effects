// @vitest-environment node
import { it, expect } from 'vitest';
import { runFilms, withFilm } from './support/withFilm';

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
    const r = await withFilm('media-image-streaming', f => f.eval<any>('({ error: window.__error ?? null, logs: window.__logs, order: residents(), pinned: stats().pinned })'), { query: 'src=bloburl&mem=0.05&svgs=1' });
    expect(r.error).toBeNull();
    expect(r.logs).toEqual([]);
    expect(r.order.names).toEqual(Array.from({ length: 12 }, (_, i) => `p${i}`));
    expect(r.order.resident).toEqual(['p0', 'p1', 'p2']);
    expect(r.pinned).toEqual([{ name: 'sa', reason: 'not a photo format' }, { name: 'sb', reason: 'not a photo format' }]);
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

  it('one file under two names: decoded once and one texture under the budget; over it, two photos in the streamer, one of them resident from init', async () => {
    for (const src of ['', '&src=blob']) {
      const under = await read(`dup=1${src}`);
      expect(under.error, src).toBeNull();
      expect(under.logs, src).toEqual([]);
      expect(under.same, `${src}: one texture`).toBe(true);
      expect(under.stats.totalBytes, `${src}: every name counts`).toBe(13 * 64 * 64 * 4);
      const over = await read(`dup=1&mem=0.05${src}`);
      expect(over.error, src).toBeNull();
      expect(over.logs, src).toEqual([]);
      expect(over.stats.streamed, src).toBe(13);
      expect(over.stats.totalBytes, src).toBe(13 * 64 * 64 * 4);
    }
  }, 120_000);

  it('under the budget a photo is in Assets as if Assets had loaded it: Assets.load(name) gives the same texture, Assets.unload(name) releases it', async () => {
    for (const src of ['', 'src=blob']) {
      const r = await withFilm('media-image-streaming', f => f.eval<any>(`loadAndUnload('p3')`), { query: src });
      expect(r, src).toEqual({ same: true, cached: false, destroyed: true, logs: [] });
    }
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

  it('a Blob whose MIME is no picture, sound or video stops init with one sentence naming the asset and the MIME', async () => {
    const r = await read('src=junk');
    expect(r.memory, 'no imageMemory after a failed init').toBeNull();
    expect(r.error).toBe('pixi-effects: asset "p0": could not tell what kind of file it is (MIME "application/octet-stream"); use a picture (png, jpg, webp, avif, gif, bmp, svg), a sound (mp3, wav, ogg, m4a, flac or opus) or a video (mp4, webm, mov, mkv)');
  }, 120_000);
});
