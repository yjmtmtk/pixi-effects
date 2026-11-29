import { beforeAll, describe, it, expect, vi } from 'vitest';
import { Assets, Cache, Texture, TextureSource, path } from 'pixi.js';
import { loadAssets } from '../../src/core/AssetLoader';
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
