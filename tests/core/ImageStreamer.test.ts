import { describe, it, expect, vi } from 'vitest';
import { ImageStreamer, type TextureOps } from '../../src/core/ImageStreamer';
import { planImages, type ImageUse, type PinReason } from '../../src/core/imagePlan';
import { MB } from '../../src/core/imageBudget';

interface Src { id: string; bytes: number }
interface Tex { w: number; h: number; source: Src }

/** Fake texture ops: a load waits for `release(url)` (or resolves at once with `auto`), every call is counted. */
function fakeOps(auto = false) {
  const placeholder: Src = { id: 'placeholder', bytes: 0 };
  const waiting = new Map<string, Array<{ resolve: (s: Src) => void; reject: (e: unknown) => void }>>();
  const loads: string[] = [];
  const uploads: string[] = [];
  const destroyed: string[] = [];
  const destroyedTextures: Tex[] = [];
  let n = 0;
  const ops: TextureOps<Tex, Src> = {
    makeTexture: (w, h, p) => ({ w, h, source: p }),
    setSource: (tex, src) => { tex.source = src; },
    load(url) {
      loads.push(url as string);
      const src: Src = { id: `${url}#${++n}`, bytes: 40_000 };
      if (auto) return Promise.resolve(src);
      return new Promise<Src>((resolve, reject) => {
        const list = waiting.get(url as string) ?? [];
        list.push({ resolve: () => resolve(src), reject });
        waiting.set(url as string, list);
      });
    },
    measure: async () => ({ width: 100, height: 100 }),
    upload: src => { uploads.push(src.id); },
    destroySource: src => { destroyed.push(src.id); },
    destroyTexture: tex => { destroyedTextures.push(tex); },
    placeholder: () => placeholder,
  };
  const release = (url: string) => { for (const w of waiting.get(url) ?? []) w.resolve(undefined as never); waiting.delete(url); };
  const fail = (url: string, err: unknown) => { for (const w of waiting.get(url) ?? []) w.reject(err); waiting.delete(url); };
  /** The sources made for `url` that are not destroyed: read from the calls, so nothing takes a texture to look. */
  const liveFor = (url: string) => uploads.filter(id => id.startsWith(`${url}#`) && !destroyed.includes(id));
  return { ops, placeholder, loads, uploads, destroyed, destroyedTextures, release, fail, waiting, liveFor };
}

const settle = () => new Promise<void>(r => setTimeout(r, 0));

function use(asset: string, start: number, end: number, more: Partial<ImageUse> = {}): ImageUse {
  return { asset, layer: `layer "${asset}"`, start, end, clocked: false, noDuration: false, unplaced: false, ...more };
}

/** A streamer over 100×100 photos (40 000 bytes each) with a budget of two of them. */
function setup(names: string[], { auto = false, lead, budget = 80_000 }: { auto?: boolean; lead?: number; budget?: number } = {}) {
  const f = fakeOps(auto);
  const warn = vi.fn();
  const s = new ImageStreamer<Tex, Src>(f.ops, budget, { lead, warn, budgetMB: budget / MB });
  for (const name of names) s.add(name, `${name}.png`, { width: 100, height: 100 });
  const resident = () => names.filter(name => f.liveFor(`${name}.png`).length > 0);
  return { ...f, s, warn, resident };
}

const strip = (names: string[]) => names.map(n => n.replace(/\.png#\d+$/, ''));

describe('ImageStreamer', () => {
  it('loads what is needed, starts the next photos ahead within the budget, and evicts the least recently needed', async () => {
    const { s, loads, release, resident, destroyed } = setup(['a', 'b', 'c', 'd']);
    s.setPlan(planImages([use('a', 0, 1), use('b', 1, 2), use('c', 2, 3), use('d', 3, 4)]));

    const p1 = s.prepare(0.5);
    await settle();
    expect(loads).toEqual(['a.png']);
    release('a.png');
    await p1;
    // b, c and d start within the 3 s lead; only b fits next to a
    expect(loads).toEqual(['a.png', 'b.png']);
    release('b.png');
    await settle();
    expect(resident()).toEqual(['a', 'b']);

    const p2 = s.prepare(2.5);
    await settle();
    expect(strip(destroyed)).toEqual(['a']);   // the least recently needed makes room for c
    release('c.png');
    await p2;
    expect(strip(destroyed)).toEqual(['a', 'b']);   // b makes room for d, which starts within the lead
    expect(loads).toEqual(['a.png', 'b.png', 'c.png', 'd.png']);
    release('d.png');
    await settle();
    expect(resident()).toEqual(['c', 'd']);

    const before = s.stats.loads;
    const p3 = s.prepare(0.5);
    await settle();
    release('a.png');
    await p3;
    expect(s.stats.loads).toBe(before + 1);
    // every resident photo is ahead of 0.5 s: the latest of them (d) goes, last, rather than pass the budget
    expect(resident()).toEqual(['a', 'c']);
    expect(s.stats.residentBytes).toBe(80_000);
  });

  it('never evicts what is needed at protectAt', async () => {
    const run = async (protectAt?: number) => {
      const { s, resident } = setup(['a', 'c', 'd'], { auto: true, lead: 0 });
      s.setPlan(planImages([use('a', 0, 1), use('c', 2, 3), use('d', 3, 4)]));
      await s.prepare(2.5);
      await s.prepare(0.5);   // c is now the least recently needed
      await s.prepare(3.5, protectAt);
      return resident();
    };
    expect(await run()).toEqual(['a', 'd']);
    expect(await run(2.5)).toEqual(['c', 'd']);
  });

  it('awaits pins before the needed loads and never evicts them', async () => {
    const { s, loads, release, resident, destroyed } = setup(['p', 'a', 'c']);
    s.setPlan(planImages([use('a', 0, 1), use('c', 2, 3)]));
    const tex = s.pin('p', 'read by scene2d');
    expect(tex).toBe(s.texture('p'));
    expect(loads).toEqual(['p.png']);   // the load starts at pin()

    const p1 = s.prepare(0.5);
    await settle();
    expect(loads).toEqual(['p.png']);   // a waits for the pin
    release('p.png');
    await settle();
    expect(loads).toEqual(['p.png', 'a.png']);
    release('a.png');
    await p1;

    const p2 = s.prepare(2.5);
    await settle();
    release('c.png');
    await p2;
    expect(strip(destroyed)).toEqual(['a']);
    expect(resident()).toEqual(['p', 'c']);
    expect(s.pins).toEqual(new Map([['p', 'read by scene2d']]));
    expect(s.stats.pinned).toEqual([{ name: 'p', reason: 'read by scene2d' }]);
  });

  it('keeps the plan\'s pins loaded and does not list them in pins', async () => {
    const { s, loads, release, resident } = setup(['k', 'a', 'c']);
    s.setPlan(planImages([use('k', 0, 1, { clocked: true }), use('a', 0, 1), use('c', 2, 3)]));
    expect(loads).toEqual(['k.png']);
    const p = s.prepare(2.5);
    await settle();
    release('k.png');
    await settle();
    release('c.png');
    await p;
    expect(resident()).toEqual(['k', 'c']);
    expect(s.pins.size).toBe(0);
    expect(s.stats.pinned).toEqual([{ name: 'k', reason: 'inside a composition with its own time' }]);
    expect(s.residentAt(2.5)).toBe(true);

    // a new plan without the pin lets it go like any other photo
    s.setPlan(planImages([use('a', 0, 1), use('c', 2, 3)]));
    expect(s.stats.pinned).toEqual([]);
  });

  it('loads each asset once when two prepares run at once', async () => {
    const { s, loads, release } = setup(['a', 'b']);
    s.setPlan(planImages([use('a', 0, 1), use('b', 1, 2)]));
    const p1 = s.prepare(0.5);
    const p2 = s.prepare(0.5);
    await settle();
    release('a.png');
    await Promise.all([p1, p2]);
    release('b.png');
    await settle();
    expect(loads).toEqual(['a.png', 'b.png']);
  });

  it('keeps everything on screen when it is over the budget, and says so once', async () => {
    const { s, warn, resident } = setup(['p1', 'p2', 'p3', 'p4'], { auto: true });
    s.setPlan(planImages(['p1', 'p2', 'p3', 'p4'].map(a => use(a, 0, 4))));
    await s.prepare(0);
    await s.prepare(1);
    expect(resident()).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('pixi-effects: 4 photos on screen at 0 s need 0.15 MB, over imageMemory 0.0762939453125 MB: they are all kept loaded; show fewer at once or set imageMemory to 1 MB');
  });

  it('counts the photos kept loaded apart from those on screen in the over-budget warning, and gives the duration advice only for those on screen', async () => {
    const { s, warn } = setup(['a', 'b', 'p', 'q'], { auto: true });
    // q is in a composition with its own time and its layer has no duration: a duration would change nothing there
    s.setPlan(planImages([use('a', 0, 1), use('b', 0, 1), use('q', 0, 4, { clocked: true, noDuration: true })]));
    s.pin('p', 'read by scene2d');
    s.setPlan(planImages([use('a', 0, 1), use('b', 0, 1), use('q', 0, 4, { clocked: true, noDuration: true })], s.pins));
    await s.prepare(0.5);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('pixi-effects: 2 photos on screen at 0.5 s plus 2 kept loaded (read by scene2d: p; inside a composition with its own time: q) need 0.15 MB, ' +
      'over imageMemory 0.0762939453125 MB: they are all kept loaded; show fewer at once or set imageMemory to 1 MB');
  });

  it('says only the photos kept loaded when they alone are over the budget, nothing on screen', async () => {
    const { s, warn } = setup(['m1', 'm2', 'm3'], { auto: true });
    s.setPlan(planImages([], new Map<string, PinReason>([['m1', 'a luma map'], ['m2', 'a luma map'], ['m3', 'a luma map']])));
    await s.prepare(0.5);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('pixi-effects: 3 photos kept loaded (a luma map: m1, m2, m3) need 0.11 MB, over imageMemory 0.0762939453125 MB: they are all kept loaded; set imageMemory to 1 MB');
  });

  it('names the layers without a duration in the over-budget warning', async () => {
    const { s, warn } = setup(['p1', 'p2', 'p3', 'p4'], { auto: true });
    s.setPlan(planImages(['p1', 'p2', 'p3', 'p4'].map(a => use(a, 0, 4, { noDuration: true }))));
    await s.prepare(1.25);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe(
      'pixi-effects: 4 photos on screen at 1.25 s need 0.15 MB, over imageMemory 0.0762939453125 MB: they are all kept loaded' +
      ' — 4 of them last to their parent\'s end because their layers have no duration (layer "p1", layer "p2", layer "p3"…): give them a duration and they load only around their turn, or set imageMemory to 1 MB');
  });

  it('writes sizes from a gigabyte up in GB', async () => {
    const f = fakeOps(true);
    const warn = vi.fn();
    const s = new ImageStreamer<Tex, Src>(f.ops, 1024 * MB, { warn, budgetMB: 1024 });
    for (const n of ['a', 'b', 'c']) s.add(n, `${n}.png`, { width: 16384, height: 8192 });   // 512 MB each
    s.setPlan(planImages(['a', 'b', 'c'].map(a => use(a, 0, 1))));
    await s.prepare(0);
    expect(warn.mock.calls[0][0]).toContain('at 0 s need 1.5 GB, over imageMemory 1024 MB: they are all kept loaded; show fewer at once or set imageMemory to 1536 MB');
  });

  it('tells whether a frame is resident and starts its loads on request', async () => {
    const { s, release, loads } = setup(['a', 'b']);
    s.setPlan(planImages([use('a', 0, 1), use('b', 1, 2)]));
    expect(s.residentAt(0.5)).toBe(false);
    s.startAhead(0.5);
    expect(loads).toEqual(['a.png']);
    release('a.png');
    await settle();
    expect(s.residentAt(0.5)).toBe(true);
    expect(s.residentAt(1.5)).toBe(false);
  });

  it('rejects prepare with a sentence when a load fails; a playback prepare gives the same error without a fetch, any other prepare tries again', async () => {
    const { s, fail, release, loads } = setup(['a']);
    s.setPlan(planImages([use('a', 0, 1)]));
    const p = s.prepare(0.5, undefined, { playback: true });
    await settle();
    fail('a.png', new Error('404 Not Found'));
    const first = await p.then(() => null, (e: Error) => e);
    expect(first?.message).toBe('pixi-effects: image asset "a" (a.png) could not be loaded: 404 Not Found');
    // playback: remembered, no fetch, the same error (a playing movie says it once, not once a frame)
    const second = await s.prepare(0.5, undefined, { playback: true }).then(() => null, (e: Error) => e);
    expect(second).toBe(first);
    expect(loads).toEqual(['a.png']);
    // a seek, a snapshot, an export frame: tries again
    const again = s.prepare(0.5);
    await settle();
    expect(loads).toEqual(['a.png', 'a.png']);
    release('a.png');
    await again;
    expect(s.residentAt(0.5)).toBe(true);
  });

  it('does not remember the failure of a load nobody waited for (ahead): the next prepare that needs the photo tries again', async () => {
    const { s, fail, release, loads } = setup(['a', 'b']);
    s.setPlan(planImages([use('a', 0, 1), use('b', 1, 2)]));
    const p = s.prepare(0.5);
    await settle();
    release('a.png');
    await p;
    await settle();
    expect(loads).toEqual(['a.png', 'b.png']);                  // b started ahead
    fail('b.png', new Error('network went away'));
    await settle();
    await s.prepare(0.6, undefined, { playback: true });       // b still ahead: not tried ahead again (no request on every frame)
    expect(loads).toEqual(['a.png', 'b.png']);
    const q = s.prepare(1.5, undefined, { playback: true });   // needed now, even by playback: nobody was told of that failure
    await settle();
    expect(loads).toEqual(['a.png', 'b.png', 'b.png']);
    release('b.png');
    await q;
    expect(s.residentAt(1.5)).toBe(true);
  });

  for (const [label, step, opts] of [
    ['30 fps', 1 / 30, { playback: true }], ['2 fps', 1 / 2, { playback: true }], ['1 fps', 1, { playback: true }],
    ['ticks that skip 0.3 s', 0.3, { playback: true }], ['an export at 30 fps', 1 / 30, { inOrder: true }],
  ] as const)
  it(`loads every photo ahead of its turn in forward playback at a budget of three (${label})`, async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const { s } = setup(names, { auto: true, budget: 120_000 });
    s.setPlan(planImages(names.map((n, i) => use(n, i, i + 1))));
    const waits: number[] = [];
    let second = -1;
    for (let t = 1e-3; t < 7; t += step) {
      if (Math.floor(t) !== second) { second = Math.floor(t); if (!s.residentAt(t)) waits.push(second); }
      await s.prepare(t, undefined, opts);
      await settle();
    }
    expect(waits, 'the seconds at which the photo on screen was not resident yet').toEqual([0]);
  });

  it('startAhead (a thumbnail hovered while playing) does not release the photo coming next at the playhead to make room; paused, it may', async () => {
    const { s, resident, loads } = setup(['a', 'b', 'c', 'd'], { auto: true });
    s.setPlan(planImages([use('a', 0, 1), use('b', 1, 2), use('c', 2, 3), use('d', 5, 6)]));
    await s.prepare(0.5, undefined, { playback: true });
    await settle();
    expect(resident(), 'a on screen, b loaded ahead').toEqual(['a', 'b']);
    s.startAhead(5.5, 0.5, { playing: true });               // the seek bar hovered at d, the playhead playing at 0.5 s
    await settle();
    expect(resident(), 'b is next at the playhead: d does not fit, it is skipped').toEqual(['a', 'b']);
    expect(loads).not.toContain('d.png');
    s.startAhead(5.5, 0.5);                                   // paused: b is loaded again when the movie plays, d gets its room
    await settle();
    expect(resident()).toEqual(['a', 'd']);
  });

  it('startAhead loads a pin that is not resident (its quiet load failed), so a thumbnail does not stay without a picture', async () => {
    const { s, fail, release, loads } = setup(['a', 'p']);
    s.setPlan(planImages([use('a', 0, 1)]));
    s.pin('p', 'read by scene2d');
    await settle();
    fail('p.png', new Error('network went away'));
    await settle();
    expect(s.residentAt(0.5)).toBe(false);
    s.startAhead(0.5);
    await settle();
    expect(loads.filter(u => u === 'p.png')).toHaveLength(2);
    release('p.png');
    release('a.png');
    await settle();
    expect(s.residentAt(0.5)).toBe(true);
  });

  it('says when the images held whole are over the budget by themselves, not that anything is on screen at once', async () => {
    const { s, warn } = setup(['a'], { auto: true, budget: 80_000 });
    s.reserve(100_000);
    s.setPlan(planImages([use('a', 0, 1)]));
    await s.prepare(5);                                            // nothing on screen
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/^pixi-effects: the images kept loaded whole \(.*\) are 0\.095 MB, over imageMemory 0\.076\d* MB by themselves: no photo loads ahead of its turn; set imageMemory to 1 MB$/);
  });

  it('counts the bytes reserved for images held elsewhere against the budget, and in the at-once warning', async () => {
    const { s, resident, warn } = setup(['a', 'b', 'c'], { auto: true, budget: 120_000 });
    s.reserve(40_000);
    s.setPlan(planImages([use('a', 0, 1), use('b', 1, 2), use('c', 2, 3)]));
    await s.prepare(0.5);
    await settle();
    expect(resident(), 'one ahead next to a: the reserve takes the third place').toEqual(['a', 'b']);
    expect(s.stats.reservedBytes).toBe(40_000);
    expect(warn).not.toHaveBeenCalled();
    s.reserve(100_000);
    await s.prepare(1.5);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toBe('pixi-effects: 1 photo on screen at 1.5 s needs 0.13 MB with the 0.095 MB of images kept loaded whole, over imageMemory 0.11444091796875 MB: they are all kept loaded; show fewer at once or set imageMemory to 1 MB');
  });

  it('loaded(name) waits for a pinned photo made while a frame is drawn', async () => {
    const { s, release } = setup(['a']);
    s.setPlan(planImages([]));
    s.pin('a', 'read by scene2d');
    let done = false;
    const w = s.loaded('a').then(() => { done = true; });
    await settle();
    expect(done).toBe(false);
    release('a.png');
    await w;
    expect(s.isPlaceholder(s.texture('a').source)).toBe(false);
  });

  it('shortens a data URL in the failure sentence', async () => {
    const f = fakeOps();
    const s = new ImageStreamer<Tex, Src>(f.ops, 80_000, { warn: vi.fn(), budgetMB: 1 });
    const url = 'data:image/png;base64,' + 'A'.repeat(500);
    s.add('a', url, { width: 100, height: 100 });
    s.setPlan(planImages([use('a', 0, 1)]));
    const p = s.prepare(0.5);
    await settle();
    f.fail(url, 'broken');
    await expect(p).rejects.toThrow('pixi-effects: image asset "a" (data:image/png;base64,…) could not be loaded: broken');
  });

  it('loads a photo given as a Blob from that Blob, each time it is needed again, and names it in the failure sentence', async () => {
    const f = fakeOps(true);
    const s = new ImageStreamer<Tex, Src>(f.ops, 40_000, { warn: vi.fn(), budgetMB: 1, lead: 0 });
    const blob = new Blob(['a'], { type: 'image/png' });
    s.add('a', blob, { width: 100, height: 100 });
    s.add('b', 'b.png', { width: 100, height: 100 });
    s.setPlan(planImages([use('a', 0, 1), use('b', 2, 3)]));
    await s.prepare(0.5);
    await s.prepare(2.5);                                          // b takes a's place (the budget holds one)
    await s.prepare(0.5);
    expect(f.loads.filter(x => x === blob as unknown)).toHaveLength(2);
    expect(f.loads).toHaveLength(3);

    const g = fakeOps();
    const t = new ImageStreamer<Tex, Src>(g.ops, 80_000, { warn: vi.fn(), budgetMB: 1 });
    const file = new File(['x'], 'holiday.jpg', { type: 'image/jpeg' });
    t.add('blob', blob, { width: 100, height: 100 });
    t.add('file', file, { width: 100, height: 100 });
    t.setPlan(planImages([use('blob', 0, 1), use('file', 0, 1)]));
    const p = t.prepare(0.5);
    await settle();
    g.fail(blob as never, 'broken');
    await expect(p).rejects.toThrow('pixi-effects: image asset "blob" (a Blob of type image/png) could not be loaded: broken');
    t.setPlan(planImages([use('file', 0, 1)]));                     // (the failed one remembered until a new plan: this one has the file only)
    const q = t.prepare(0.5);
    await settle();
    g.fail(file as never, 'broken');
    await expect(q).rejects.toThrow('pixi-effects: image asset "file" (the file holiday.jpg) could not be loaded: broken');
  });

  it('hands out one stable texture, the placeholder while the photo is not resident', async () => {
    const { s, placeholder, release } = setup(['a', 'b', 'c']);
    s.setPlan(planImages([use('a', 0, 1), use('b', 5, 6), use('c', 10, 11)]));
    const tex = s.texture('a');
    expect(s.texture('a')).toBe(tex);
    expect(tex).toEqual({ w: 100, h: 100, source: placeholder });
    const p = s.prepare(0.5);
    await settle();
    release('a.png');
    await p;
    expect(tex.source.id).toMatch(/^a\.png#/);
    for (const t of [5.5, 10.5]) {
      const q = s.prepare(t);
      await settle();
      release(t === 5.5 ? 'b.png' : 'c.png');
      await q;
    }
    expect(tex.source).toBe(placeholder);   // evicted: back to the placeholder
    expect(s.texture('a')).toBe(tex);
    expect(s.size('a')).toEqual({ width: 100, height: 100 });
  });

  it('uploads a source when it arrives, and treats a source from init as resident', async () => {
    const { s, uploads, release, loads } = setup(['a']);
    const given = { id: 'given', bytes: 40_000 };
    s.add('z', 'z.png', { width: 100, height: 100 }, given);
    expect(uploads).toEqual(['given']);
    expect(s.texture('z').source).toBe(given);
    s.setPlan(planImages([use('a', 0, 1), use('z', 0, 1)]));
    const p = s.prepare(0.5);
    await settle();
    expect(loads).toEqual(['a.png']);
    release('a.png');
    await p;
    expect(strip(uploads)).toEqual(['given', 'a']);
  });

  it('counts the peak, the bytes and the loads', async () => {
    const { s, release } = setup(['a', 'b', 'c']);
    s.setPlan(planImages([use('a', 0, 1), use('b', 5, 6), use('c', 10, 11)]));
    s.pin('c', 'a luma map');
    expect(s.stats).toEqual({ budgetMB: 80_000 / MB, totalBytes: 120_000, residentBytes: 0, reservedBytes: 0, residentCount: 0, peakBytes: 0, peakAt: null,
      neededPeakBytes: 80_000, neededPeakAt: 0, streamed: 2, pinned: [{ name: 'c', reason: 'a luma map' }], loads: 1 });
    const p = s.prepare(0.5);
    await settle();
    release('c.png');
    await settle();
    release('a.png');
    await p;
    expect(s.stats).toMatchObject({ residentBytes: 80_000, residentCount: 2, peakBytes: 80_000, peakAt: 0.5, loads: 2 });
    const q = s.prepare(5.5);
    await settle();
    release('b.png');
    await q;
    expect(s.stats).toMatchObject({ residentBytes: 80_000, residentCount: 2, peakBytes: 80_000, peakAt: 0.5, loads: 3 });
  });

  it('says the most the plan needs at once and when: the photos on screen together, the kept-loaded ones and the reserve, from the plan alone', async () => {
    const { s } = setup(['a', 'b', 'c', 'd', 'p']);
    expect(s.stats, 'no plan yet: nothing needed').toMatchObject({ neededPeakBytes: 0, neededPeakAt: null });
    s.reserve(10_000);
    s.pin('p', 'read by scene2d');
    expect(s.stats, 'no plan yet: the kept-loaded ones and the reserve, at no time').toMatchObject({ neededPeakBytes: 50_000, neededPeakAt: null });
    // at 1 s a and b (an end counts); at 1.5 s b, c and d: the most, the first moment it is reached
    s.setPlan(planImages([use('a', 0, 1), use('b', 1, 2), use('c', 1.5, 3), use('d', 1.5, 2), use('p', 2, 3)], s.pins));
    expect(s.stats).toMatchObject({ neededPeakBytes: 3 * 40_000 + 40_000 + 10_000, neededPeakAt: 1.5 });
    expect(s.residentAt(1.5), 'nothing was loaded for it').toBe(false);
  });

  it('drops an asset: its photo is destroyed and it no longer counts', () => {
    const { s, destroyed } = setup(['a', 'b']);
    s.add('c', 'c.png', { width: 100, height: 100 }, { id: 'c-init', bytes: 40_000 });
    s.drop('c');
    expect(destroyed).toEqual(['c-init']);
    expect(s.has('c')).toBe(false);
    expect(s.names()).toEqual(['a', 'b']);
    expect(s.stats.totalBytes).toBe(80_000);
  });

  it('destroys every real source and the placeholder, and any load that lands later', async () => {
    const { s, release, destroyed } = setup(['a', 'b'], {});
    s.add('z', 'z.png', { width: 100, height: 100 }, { id: 'z-init', bytes: 40_000 });
    s.setPlan(planImages([use('a', 0, 1), use('b', 1, 2)]));
    const p = s.prepare(0.5);
    await settle();
    release('a.png');
    await p;
    s.destroy();
    expect(strip(destroyed).sort()).toEqual(['a', 'placeholder', 'z-init']);
    release('b.png');   // the ahead load lands after destroy
    await settle();
    expect(strip(destroyed).sort()).toEqual(['a', 'b', 'placeholder', 'z-init']);
  });

  it('replaces an asset added again under the same name', () => {
    const { s, destroyed } = setup([]);
    s.add('a', 'a.png', { width: 100, height: 100 }, { id: 'old', bytes: 40_000 });
    s.add('a', 'a2.png', { width: 50, height: 50 });
    expect(destroyed).toEqual(['old']);
    expect(s.size('a')).toEqual({ width: 50, height: 50 });
    expect(s.stats).toMatchObject({ totalBytes: 10_000, residentBytes: 0, residentCount: 0 });
  });

  it('does not release the frame a prepare just made ready to an older prepare still running', async () => {
    const { s, placeholder, release } = setup(['a', 'c'], { lead: 0, budget: 40_000 });
    s.setPlan(planImages([use('a', 0, 1), use('c', 2, 3)]));
    const ta = s.texture('a');
    let seen: Src | null = null;
    const A = s.prepare(0.5).then(() => { seen = ta.source; });
    const B = s.prepare(2.5);
    await settle();
    release('a.png');
    release('c.png');   // both land in the same tick
    await Promise.all([A, B]);
    expect(seen).not.toBe(placeholder);
    expect(seen!.id).toMatch(/^a\.png#/);
    // the next prepare, started after both resolved, may release it
    await (async () => { const p = s.prepare(2.5); await settle(); await p; })();
    expect(ta.source).toBe(placeholder);
  });

  it('waits for a pin a setPlan() adds while it waits', async () => {
    const { s, release, loads } = setup(['x', 'k']);
    s.setPlan(planImages([use('x', 0, 1)]));
    const p = s.prepare(0.5);
    await settle();
    s.setPlan(planImages([use('x', 0, 1), use('k', 0, 1, { clocked: true })]));
    release('x.png');
    let done = false;
    p.then(() => { done = true; });
    await settle();
    expect(loads).toEqual(['x.png', 'k.png']);
    expect(done).toBe(false);
    release('k.png');
    await p;
    expect(s.residentAt(0.5)).toBe(true);
  });

  it('waits for a pin() made while it waits', async () => {
    const { s, release } = setup(['x', 'q']);
    s.setPlan(planImages([use('x', 0, 1)]));
    const p = s.prepare(0.5);
    await settle();
    s.pin('q', 'read by scene2d');
    release('x.png');
    let done = false;
    p.then(() => { done = true; });
    await settle();
    expect(done).toBe(false);
    release('q.png');
    await p;
    expect(s.residentAt(0.5)).toBe(true);
  });

  it('waits for what a setPlan() puts on screen at t while it waits', async () => {
    const { s, release } = setup(['x', 'y']);
    s.setPlan(planImages([use('x', 0, 1)]));
    const p = s.prepare(0.5);
    await settle();
    s.setPlan(planImages([use('x', 0, 1), use('y', 0, 1)]));
    release('x.png');
    await settle();
    release('y.png');
    await p;
    expect(s.residentAt(0.5)).toBe(true);
  });

  it('keeps startAhead under the budget and never releases the playhead\'s photos', async () => {
    const names = Array.from({ length: 10 }, (_, i) => `p${i}`);
    const { s, release, resident } = setup(names, { lead: 0 });
    s.setPlan(planImages(names.map((n, i) => use(n, i, i + 0.9))));
    const p = s.prepare(0.5);
    await settle();
    release('p0.png');
    await p;
    for (let i = 1; i < 10; i++) {
      s.startAhead(i + 0.5, 0.5);
      release(`p${i}.png`);
      await settle();
      expect(s.stats.residentBytes).toBeLessThanOrEqual(80_000);
      expect(resident()).toEqual(['p0', `p${i}`]);
    }
  });

  it('skips a startAhead load that does not fit', async () => {
    const { s, loads, release } = setup(['a', 'b', 'c'], { lead: 0 });
    s.setPlan(planImages([use('a', 0, 1), use('b', 0, 1), use('c', 5, 6)]));
    const p = s.prepare(0.5);
    await settle();
    release('a.png');
    release('b.png');
    await p;
    s.startAhead(5.5, 0.5);   // a and b are the playhead's: nothing may go
    expect(loads).toEqual(['a.png', 'b.png']);
    expect(s.residentAt(5.5)).toBe(false);
  });

  it('puts the placeholder in the texture of a dropped or replaced asset, forgets its pin, and destroys it with the streamer', async () => {
    const { s, placeholder, destroyedTextures, destroyed } = setup([]);
    s.add('a', 'a.png', { width: 100, height: 100 }, { id: 'a-init', bytes: 40_000 });
    const old = s.pin('a', 'read by scene2d');
    expect(old.source.id).toBe('a-init');
    s.add('a', 'a2.png', { width: 50, height: 50 });
    expect(old.source).toBe(placeholder);
    expect(s.pins.size).toBe(0);
    const fresh = s.texture('a');
    expect(fresh).not.toBe(old);
    s.add('b', 'b.png', { width: 100, height: 100 });
    const tb = s.texture('b');
    s.drop('b');
    expect(tb.source).toBe(placeholder);
    s.destroy();
    expect(destroyedTextures).toEqual(expect.arrayContaining([old, fresh, tb]));
    expect(destroyedTextures).toHaveLength(3);
    expect(destroyed).toEqual(['a-init', 'placeholder']);
  });

  it('pins a plan\'s asset that is added after the plan', async () => {
    const { s, release, resident, loads } = setup(['a', 'c']);
    s.setPlan(planImages([use('p', 0, 9, { clocked: true }), use('a', 0, 1), use('c', 2, 3)]));
    s.add('p', 'p.png', { width: 100, height: 100 });
    expect(loads).toEqual(['p.png']);
    expect(s.stats.pinned).toEqual([{ name: 'p', reason: 'inside a composition with its own time' }]);
    for (const [t, url] of [[0.5, 'a.png'], [2.5, 'c.png']] as const) {
      const p = s.prepare(t);
      await settle();
      release('p.png');
      await settle();
      release(url);
      await p;
    }
    expect(resident()).toEqual(['c']);
    expect(s.residentAt(2.5)).toBe(true);   // p, pinned, is still resident
    expect(s.stats.residentCount).toBe(2);
  });

  it('loads and releases an asset nobody took a texture for', async () => {
    const { s, release, resident, destroyed, placeholder } = setup(['a', 'b', 'c']);
    s.setPlan(planImages([use('a', 0, 1), use('b', 5, 6), use('c', 10, 11)]));
    for (const [t, url] of [[0.5, 'a.png'], [5.5, 'b.png'], [10.5, 'c.png']] as const) {
      const p = s.prepare(t);
      await settle();
      release(url);
      await p;
    }
    expect(strip(destroyed)).toEqual(['a']);
    expect(resident()).toEqual(['b', 'c']);
    expect(s.texture('a').source).toBe(placeholder);   // made after its release
    expect(s.texture('b').source.id).toMatch(/^b\.png#/);   // made while resident
  });

  it('stops with a sentence for a name it does not hold', () => {
    const { s } = setup(['a']);
    expect(() => s.texture('nope')).toThrow('pixi-effects: image asset "nope" is not in movie.init({ assets })');
  });

  for (const [lo, hi] of [[1.9, 2.1], [1.95, 2.05], [1.5, 2.5]] as const)
  it(`does not release the photo of the frame shown before to load one ahead: seeks back and forth across a boundary (${lo} and ${hi} s) load nothing again`, async () => {
    // a budget of three; b and c meet at 2 s; d, e start within the lead. A seek as Movie makes it: prepare(target, shown), draw, prepare(target, target)
    const { s, loads } = setup(['a', 'b', 'c', 'd', 'e'], { auto: true, budget: 120_000 });
    s.setPlan(planImages([use('a', 0, 1), use('b', 1, 2), use('c', 2, 3), use('d', 3, 4), use('e', 4, 5)]));
    let shown = lo;
    const seek = async (t: number) => { await s.prepare(t, shown); await settle(); shown = t; await s.prepare(t, t); await settle(); };
    await seek(lo);
    await seek(hi);
    const before = loads.length;
    for (let i = 0; i < 6; i++) await seek(i % 2 ? hi : lo);
    expect(loads.slice(before), 'nothing loaded again').toEqual([]);
  });

  it('keeps the two frames shown last for an ahead load: a back and forth with playback frames between its seeks loads nothing again', async () => {
    // a budget of three; a playing movie's frames (0.2 s, photo a) come between seeks to 1.9 s (b) and 2.1 s (c)
    const { s, loads } = setup(['a', 'b', 'c', 'd', 'e'], { auto: true, budget: 120_000 });
    s.setPlan(planImages([use('a', 0, 1), use('b', 1, 2), use('c', 2, 3), use('d', 3, 4), use('e', 4, 5)]));
    const tick = () => s.prepare(0.2, undefined, { playback: true });
    for (const t of [0.2, 1.9, 0.2, 2.1, 0.2]) { await (t === 0.2 ? tick() : s.prepare(t)); await settle(); }
    const before = loads.length;
    for (let i = 0; i < 6; i++) { await s.prepare(i % 2 ? 2.1 : 1.9); await settle(); await tick(); await settle(); }
    expect(loads.slice(before), 'nothing loaded again').toEqual([]);
  });

  it('keeps the frames shown last when playback moves on from a seek: a seek, then one playback frame, back and forth 1.9 and 2.1 s, loads nothing again', async () => {
    // a playing movie scrubbed: the playback frame after a seek moves on from a frame that was not playback's own, so it is still a jump
    // (R18; frames after it that move on from playback's own let the frames behind go, as playback does)
    const ticks = 1;
    const { s, loads } = setup(['a', 'b', 'c', 'd', 'e'], { auto: true, budget: 120_000 });
    s.setPlan(planImages([use('a', 0, 1), use('b', 1, 2), use('c', 2, 3), use('d', 3, 4), use('e', 4, 5)]));
    let shown = 1.9;
    const go = async (t: number, o: { playback?: boolean }) => { await s.prepare(t, shown, o); await settle(); shown = t; await s.prepare(t, t, o); await settle(); };
    const round = async (t: number) => { await go(t, {}); for (let k = 1; k <= ticks; k++) await go(t + k / 30, { playback: true }); };
    await round(1.9);
    await round(2.1);
    const before = loads.length;
    for (let i = 0; i < 6; i++) await round(i % 2 ? 2.1 : 1.9);
    expect(loads.slice(before), 'nothing loaded again').toEqual([]);
  });

  it('forgets the pins of the names a rebuild no longer reads', async () => {
    const { s } = setup(['a', 'b'], { auto: true });
    s.pin('a', 'a luma map');
    s.pin('b', 'read by scene2d');
    s.retainPins(['b']);
    expect([...s.pins]).toEqual([['b', 'read by scene2d']]);
  });

  it('tells its placeholder from a photo, and names what it holds', async () => {
    const { s, placeholder } = setup(['a', 'b'], { auto: true });
    expect(s.isPlaceholder(placeholder)).toBe(true);
    expect(s.isPlaceholder(s.texture('a').source)).toBe(true);
    s.setPlan(planImages([use('a', 0, 1)]));
    await s.prepare(0.5);
    expect(s.isPlaceholder(s.texture('a').source)).toBe(false);
    expect(s.names()).toEqual(['a', 'b']);
  });

  // a rebuild with a new list of assets (spec §8): a photo removed or replaced is still shown by the tree on stage until the swap
  it('retire: the photo leaves its name, keeps its picture and texture under the key given, and a new asset may take the name', async () => {
    const { s, placeholder, destroyed, destroyedTextures } = setup([]);
    s.add('a', 'a.png', { width: 100, height: 100 }, { id: 'a-init', bytes: 40_000 });
    const old = s.pin('a', 'read by scene2d');
    const key = s.retire('a');
    expect(s.has('a')).toBe(false);
    expect(s.names()).toEqual([]);
    expect(old.source.id, 'the tree on stage still shows the old picture').toBe('a-init');
    expect(s.texture(key)).toBe(old);
    expect([...s.pins], 'its pin goes with it').toEqual([[key, 'read by scene2d']]);
    s.add('a', 'a2.png', { width: 50, height: 50 });
    expect(old.source.id, 'a new asset under the name leaves it alone').toBe('a-init');
    expect(s.size('a')).toEqual({ width: 50, height: 50 });
    const fresh = s.texture('a');
    s.dropRetired();
    expect(destroyed).toEqual(['a-init']);
    expect(destroyedTextures, 'its texture is destroyed now (the tree that showed it is gone)').toEqual([old]);
    expect(old.source).toBe(placeholder);
    expect(s.texture('a')).toBe(fresh);
    expect(s.stats).toMatchObject({ totalBytes: 10_000, residentBytes: 0 });
  });

  it('retire: the plan of the tree on stage names the retired photo by its key, and a prepare loads it from its old URL', async () => {
    const { s, release, loads } = setup(['a', 'b'], { lead: 0 });
    const key = s.retire('a');
    s.add('a', 'a-new.png', { width: 100, height: 100 });
    s.setPlan(planImages([use(key, 0, 1), use('b', 1, 2)]));
    const p = s.prepare(0.5);
    await settle();
    release('a.png');
    await p;
    expect(loads).toEqual(['a.png']);
    expect(s.texture(key).source.id).toMatch(/^a\.png#/);
    expect(s.residentAt(0.5)).toBe(true);
  });

  it('restoreRetired: a failed rebuild puts each retired photo back under its name, dropping what was added there meanwhile', () => {
    const { s, destroyed, destroyedTextures } = setup([]);
    s.add('a', 'a.png', { width: 100, height: 100 }, { id: 'a-init', bytes: 40_000 });
    const old = s.texture('a');
    s.retire('a');
    s.add('a', 'a2.png', { width: 50, height: 50 }, { id: 'a2-init', bytes: 10_000 });
    const added = s.texture('a');
    s.restoreRetired();
    expect(s.names()).toEqual(['a']);
    expect(s.texture('a')).toBe(old);
    expect(old.source.id).toBe('a-init');
    expect(s.size('a')).toEqual({ width: 100, height: 100 });
    expect(destroyed).toEqual(['a2-init']);
    expect(destroyedTextures).toEqual([added]);
    s.dropRetired();
    expect(s.has('a'), 'nothing retired is left to drop').toBe(true);
  });

  it('adopt: a picture decoded elsewhere becomes resident while it fits, and is destroyed when it does not or is not needed', () => {
    const { s, destroyed, uploads } = setup(['a', 'b', 'c']);
    expect(s.adopt('a', { id: 'a-whole', bytes: 40_000 })).toBe(true);
    expect(s.texture('a').source.id).toBe('a-whole');
    expect(uploads).toContain('a-whole');
    expect(s.adopt('a', { id: 'a-twice', bytes: 40_000 }), 'resident already').toBe(false);
    expect(s.adopt('b', { id: 'b-whole', bytes: 40_000 })).toBe(true);
    expect(s.adopt('c', { id: 'c-whole', bytes: 40_000 }), 'over the budget').toBe(false);
    expect(s.adopt('zz', { id: 'zz-whole', bytes: 40_000 }), 'not one of its assets').toBe(false);
    expect(destroyed).toEqual(['a-twice', 'c-whole', 'zz-whole']);
    expect(s.stats).toMatchObject({ residentBytes: 80_000, residentCount: 2 });
  });
});
