import { beforeAll, describe, it, expect, vi } from 'vitest';
import { Assets, Cache, ExtensionType, Texture, TextureSource, extensions, loadTextures, path } from 'pixi.js';

// A canary for the PixiJS fields src/core/AssetLoader.ts reads and writes that are not PixiJS's public API: a photo decoded by the library
// is put in the loader's promise cache as `{ promise, parser }` (cacheAsLoaded), and one name is taken out of the cache and the resolver,
// and put back, through `Cache._cacheMap` and the resolver's `_assetMap` / `_resolverHash` (unbindName). A PixiJS release that renames
// or reshapes one of them must fail here, loudly, not as a photo that silently stays in memory or a name that never comes back.

type CacheFields = { _cacheMap: Map<string, { keys: string[] }> };
type ResolverFields = { _assetMap: Record<string, unknown>; _resolverHash: Record<string, unknown> };

// happy-dom cannot decode the images PixiJS probes the formats with: its init waits for ever unless told to skip them
beforeAll(async () => { await Assets.init({ skipDetections: true }); });

describe('the PixiJS fields the asset loader relies on', () => {
  it('Cache._cacheMap holds, for each key, the keys it was set with; Cache.remove takes them all', () => {
    const map = (Cache as unknown as CacheFields)._cacheMap;
    expect(map, 'Cache._cacheMap').toBeInstanceOf(Map);
    const value = { canary: 1 };
    Cache.set(['canary-a', 'canary-b'], value);
    expect(map.get('canary-a')?.keys).toEqual(['canary-a', 'canary-b']);
    expect(map.get('canary-b')?.keys).toEqual(['canary-a', 'canary-b']);
    Cache.remove('canary-a');
    expect(Cache.has('canary-b'), 'removing one key removes every key set with it (why unbindName sets the rest again)').toBe(false);
  });

  it('the resolver keeps an added name in _assetMap and a resolved one in _resolverHash; removeAlias takes both', () => {
    const resolver = Assets.resolver as unknown as ResolverFields;
    expect(typeof resolver._assetMap, 'resolver._assetMap').toBe('object');
    expect(typeof resolver._resolverHash, 'resolver._resolverHash').toBe('object');
    Assets.add({ alias: 'canary-name', src: 'canary-name.png' });
    expect(resolver._assetMap['canary-name'], '_assetMap after Assets.add').toBeDefined();
    expect(Assets.resolver.resolve('canary-name')?.src).toBe('canary-name.png');
    expect(resolver._resolverHash['canary-name'], '_resolverHash after resolve').toBeDefined();
    const asset = resolver._assetMap['canary-name'], hash = resolver._resolverHash['canary-name'];
    Assets.resolver.removeAlias('canary-name');
    expect(Assets.resolver.hasKey('canary-name')).toBe(false);
    // put back as unbindName's undo does: the name resolves again
    resolver._assetMap['canary-name'] = asset;
    resolver._resolverHash['canary-name'] = hash;
    expect(Assets.resolver.hasKey('canary-name')).toBe(true);
    expect(Assets.resolver.resolve('canary-name')?.src).toBe('canary-name.png');
  });

  it('the loader\'s promise cache is keyed by the absolute URL and holds { promise, parser }: Assets.load reads the promise, Assets.unload the parser', async () => {
    const unload = vi.fn();
    const parser = {
      extension: { type: ExtensionType.LoadParser, name: 'canary-parser' },
      name: 'canary-parser',
      test: (url: string) => url.endsWith('.canary'),
      load: async () => ({ canary: true }),
      unload,
    };
    extensions.add(parser);
    try {
      const value = await Assets.load('a.canary');
      const entry = Assets.loader.promiseCache[path.toAbsolute('a.canary')] as unknown as Record<string, unknown>;
      expect(entry, 'promiseCache[absolute URL]').toBeDefined();
      expect(entry.promise).toBeInstanceOf(Promise);
      expect(await entry.promise).toBe(value);
      expect((entry.parser as { name?: string }).name).toBe('canary-parser');
      await Assets.unload('a.canary');
      expect(unload, 'the parser of the entry unloads it').toHaveBeenCalledTimes(1);
      expect(Assets.loader.promiseCache[path.toAbsolute('a.canary')]).toBeUndefined();
    } finally {
      extensions.remove(parser);
    }
  });

  it('an entry written as cacheAsLoaded writes it is what Assets.load gives, and Assets.unload destroys it with PixiJS\'s texture parser', async () => {
    expect(loadTextures.id, 'the parser name addNames gives a photo').toBe('texture');
    const texture = new Texture({ source: new TextureSource({ width: 4, height: 4 }) });
    const key = path.toAbsolute('canary-photo.png');
    Assets.loader.promiseCache[key] = { promise: Promise.resolve(texture), parser: loadTextures } as (typeof Assets.loader.promiseCache)[string];
    Assets.add({ alias: 'canary-photo', src: 'canary-photo.png', parser: 'texture' });
    expect(await Assets.load('canary-photo'), 'no fetch: the entry is the load').toBe(texture);
    await Assets.unload('canary-photo');
    expect(texture.destroyed).toBe(true);
    expect(Assets.loader.promiseCache[key]).toBeUndefined();
  });
});
