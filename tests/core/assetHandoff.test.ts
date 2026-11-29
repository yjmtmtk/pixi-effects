import { beforeAll, describe, it, expect, vi } from 'vitest';
import { Assets, Cache, Texture, TextureSource, path } from 'pixi.js';
import { loadAssets, lookupOf, stageAssets } from '../../src/core/AssetLoader';
import type { TextureOps } from '../../src/core/ImageStreamer';

// The handoff of photos under the budget, with fake decoding: two inits of the same photos whose decodes land at the same moment hand
// over in the same microtask checkpoint. The last look at the cache is made with no wait before the texture goes in, so the second takes
// the first's texture (the cache wins) and no "[Cache] already has key" is said.

function fakeOps() {
  const waiting: Array<() => void> = [];
  const made: TextureSource[] = [];
  const ops = {
    load: () => new Promise<TextureSource>(resolve => {
      waiting.push(() => { const s = new TextureSource({ width: 8, height: 8 }); made.push(s); resolve(s); });
    }),
    measure: async () => ({ width: 8, height: 8 }),
  } as unknown as TextureOps<Texture, TextureSource>;
  const releaseAll = () => { for (const go of waiting.splice(0)) go(); };
  return { ops, made, releaseAll, waiting };
}

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise<void>(r => setTimeout(r, 0)); };
const audio = {} as AudioContext;

// happy-dom cannot decode the images PixiJS probes the formats with: its init waits for ever unless told to skip them
beforeAll(async () => { await Assets.init({ skipDetections: true }); });

describe('loadAssets: two inits of the same photos handing over at the same moment', () => {
  it('the second takes the first\'s texture, destroys its own copy, and nothing warns', async () => {
    const warn = vi.spyOn(console, 'warn');
    const src = 'data:image/png;base64,iVBORw0KGgo=handoff';
    const assets = [{ name: 'hand-a', src }];
    const a = fakeOps(), b = fakeOps();
    const first = loadAssets(assets, audio, { mb: 1024 }, a.ops);
    const second = loadAssets(assets, audio, { mb: 1024 }, b.ops);
    await settle();
    expect([a.waiting.length, b.waiting.length], 'both decode (neither found the other cached yet)').toEqual([1, 1]);
    a.releaseAll(); b.releaseAll();                     // both decodes land in one task: the two handoffs run in the same checkpoint
    const [one, two] = await Promise.all([first, second]);
    expect(one.streamer).toBeNull();
    expect(two.streamer).toBeNull();
    const tex = Cache.get<Texture>('hand-a');
    expect(tex.source).toBe(a.made[0]);
    expect(b.made[0].destroyed, 'the second init\'s copy is destroyed').toBe(true);
    expect(await Assets.load('hand-a')).toBe(tex);
    expect(warn.mock.calls.map(c => c.join(' ')).filter(s => /already has key/.test(s))).toEqual([]);
    warn.mockRestore();
  });

  it('a URL the page loaded as something that is not a picture is not overwritten: init stops with a sentence naming the asset', async () => {
    const src = 'data:image/png;base64,iVBORw0KGgo=conflict';
    const key = path.toAbsolute(src);
    const pages = { promise: Promise.resolve('some text'), parser: undefined } as never;
    Assets.loader.promiseCache[key] = pages;                       // page code loaded this URL as a text
    const f = fakeOps();
    await expect(loadAssets([{ name: 'clash', src }], audio, { mb: 1024 }, f.ops)).rejects.toThrow(
      'pixi-effects: image asset "clash" (data:image/png;base64,…) could not be loaded: the page already loaded this URL through Assets as something that is not a picture; unload it first (Assets.unload) or give the asset another src');
    expect(f.waiting, 'nothing decoded').toHaveLength(0);
    expect(Assets.loader.promiseCache[key], 'the page\'s load is left as it was').toBe(pages);
    expect(Cache.has('clash')).toBe(false);
    delete Assets.loader.promiseCache[key];
  });
});

// A rebuild with a new list of assets under the budget (spec §8): two movies of the same photo share its texture ("the cache wins"), so a
// movie that removes it lets it go only when no other movie shows it, and leaves the names another movie knows it by. Until the swap (the
// commit) the page's names are the old list's and the tree on stage finds the old assets; the new tree finds the new list through its
// lookup. A rebuild that fails leaves everything as it was.
describe('stageAssets under the budget', () => {
  /** Decodes at once: an 8 x 8 source per load. */
  const quickOps = () => ({ load: async () => new TextureSource({ width: 8, height: 8 }), measure: async () => ({ width: 8, height: 8 }) }) as unknown as TextureOps<Texture, TextureSource>;
  const value = (b: { value?: unknown } | { key: string } | null) => (b && 'value' in b ? b.value : b);

  it('a photo two movies show: removed by one, the other keeps it under its name; removed by both, it is let go', async () => {
    const src = 'data:image/png;base64,iVBORw0KGgo=stage-shared';
    const a = await loadAssets([{ name: 'shared', src }], audio, { mb: 1024 }, quickOps());
    const b = await loadAssets([{ name: 'shared', src }], audio, { mb: 1024 }, quickOps());
    const tex = Cache.get<Texture>('shared');
    const one = await stageAssets([], a, () => {});
    expect(one.removed).toEqual(['shared']);
    expect(one.lookup.get('shared'), 'the new tree does not find it').toBeNull();
    expect(Cache.get('shared'), 'until the commit the page\'s name is as it was').toBe(tex);
    one.commit();
    expect(Cache.get('shared'), 'the other movie knows it by that name').toBe(tex);
    expect(tex.destroyed).toBe(false);
    const two = await stageAssets([], b, () => {});
    two.commit();
    expect(Cache.has('shared'), 'no movie names it now').toBe(false);
    expect(tex.destroyed).toBe(true);
    expect(Assets.loader.promiseCache[path.toAbsolute(src)]).toBeUndefined();
    expect(Cache.has(src)).toBe(false);
  });

  it('until the commit the old tree finds the old assets and the new tree the new ones; a rebuild that fails leaves every name as it was', async () => {
    const [s1, s2, s3] = ['r1', 'r2', 'r3'].map(x => `data:image/png;base64,iVBORw0KGgo=stage-${x}`);
    const a = await loadAssets([{ name: 'one', src: s1 }, { name: 'two', src: s2 }], audio, { mb: 1024 }, quickOps());
    const t1 = Cache.get<Texture>('one'), t2 = Cache.get<Texture>('two');
    const change = await stageAssets([{ name: 'two', src: s3 }], a, () => {});
    expect(change.added).toEqual(['two']);
    expect(change.removed).toEqual(['one', 'two']);
    const t3 = value(change.lookup.get('two')) as Texture;
    expect(t3).not.toBe(t2);
    expect(change.lookup.get('one')).toBeNull();
    expect([value(lookupOf(a).get('one')), value(lookupOf(a).get('two'))], 'the tree on stage').toEqual([t1, t2]);
    expect([Cache.get('one'), Cache.get('two')], 'the page\'s names').toEqual([t1, t2]);
    change.rollback();
    expect(Cache.get('one')).toBe(t1);
    expect(Cache.get('two')).toBe(t2);
    expect(t3.destroyed).toBe(true);
    expect([t1.destroyed, t2.destroyed]).toEqual([false, false]);
    expect(await Assets.load('two')).toBe(t2);
    expect([...a.held.keys()]).toEqual(['one', 'two']);
  });

  it('the commit: the state is the new list first, the old names leave and the new ones go in; a step that throws stops no other', async () => {
    const [s1, s2, s3] = ['c1', 'c2', 'c3'].map(x => `data:image/png;base64,iVBORw0KGgo=stage-${x}`);
    const a = await loadAssets([{ name: 'c-one', src: s1 }, { name: 'c-two', src: s2 }], audio, { mb: 1024 }, quickOps());
    const t1 = Cache.get<Texture>('c-one'), t2 = Cache.get<Texture>('c-two');
    const change = await stageAssets([{ name: 'c-two', src: s3 }], a, () => {});
    const t3 = value(change.lookup.get('c-two')) as Texture;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    t1.destroy = () => { throw new Error('refused'); };          // the release of c-one throws
    change.commit();
    expect([...a.held.keys()], 'the new list').toEqual(['c-two']);
    expect(a.totalBytes).toBe(8 * 8 * 4);
    expect(Cache.has('c-one')).toBe(false);
    expect(Cache.get('c-two'), 'the replaced name gives the new picture').toBe(t3);
    expect(t2.destroyed, 'the old c-two is let go').toBe(true);
    expect(warn.mock.calls.map(c => String(c[0]))).toEqual(['pixi-effects: cleanup step threw, continuing:']);
    warn.mockRestore();
    expect(change.lookup.get('c-two'), 'after the commit the new tree finds the movie\'s list').toEqual({ value: t3 });
  });
});
