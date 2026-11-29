// How a layer finds a movie asset by its name: through the tree it belongs to (spec §8 of the image-streaming design).
import { Assets } from 'pixi.js';
import { suggestName } from './options';

/** A movie asset as a tree finds it: a streamed photo by its key in the movie's streamer, anything else by what Assets loaded. */
export type AssetBinding = { key: string } | { value: unknown };

/**
 * The assets of the list a tree was built for, by name. The tree on stage keeps finding the assets it was built with while a
 * `rebuild({ assets })` loads a new list, and the new tree finds the new list's before the page's Assets names move to it (at the swap).
 */
export interface AssetLookup {
  /** The asset under `name`, or null when the list has none (a name the page put in Assets itself is found there). */
  get(name: string): AssetBinding | null;
  /** The names of the list. */
  names(): string[];
  /** Why `get(name)` gave null, as the end of a sentence: not in the list (which names there are), or unloaded by the page. */
  missing(name: string): string;
}

/**
 * What a layer of the tree under `root` finds under `name`. A tree built without a movie (a unit test) finds the streamer's photos, then
 * what Assets gives, as before the movie had a list (the value may be a promise there: a layer that builds awaits it).
 */
export function assetBinding(root: { assets?: AssetLookup; images?: { has(name: string): boolean } }, name: string): AssetBinding | null {
  if (root.assets) return root.assets.get(name);
  if (root.images?.has(name)) return { key: name };
  if (Assets.cache && !Assets.cache.has(name)) return null;
  return { value: Assets.get(name) };
}

/** The names a layer may use, for the sentence of an unknown one: the list's, else the plain names in Assets' cache. */
export function assetNames(root: { assets?: AssetLookup }): string[] {
  if (root.assets) return root.assets.names();
  return [...((Assets.cache as unknown as { _cache?: Map<string, unknown> } | undefined)?._cache?.keys() ?? [])].filter(k => !/[/:.]/.test(k) && !k.startsWith('pixi-effects-'));
}

/** Why a layer of the tree under `root` finds nothing under `name`, as the end of a sentence. */
export function missingAsset(root: { assets?: AssetLookup }, name: string): string {
  return root.assets ? root.assets.missing(name) : unknownAsset(name, assetNames(root));
}

/** A photo of the list whose texture the page took out of Assets: where to put it back. */
export function unloadedAsset(name: string): string {
  return `asset "${name}" was unloaded by the page (Assets.unload): load it again (await Assets.load("${name}")) before the movie draws it`;
}

/** The sentence for a name that is not an asset of the movie: what there is, the name it looks like, where to list it. */
export function unknownAsset(name: string, names: string[]): string {
  const guess = suggestName(name, names);
  return `no asset named "${name}"${names.length ? ` (assets: ${names.join(', ')})` : ''}${guess ? ` — did you mean "${guess}"?` : ''}: list it in movie.init({ assets }) or movie.rebuild({ assets })`;
}
