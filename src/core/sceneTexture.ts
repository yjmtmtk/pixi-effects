// ctx.texture(name) of a scene2d or scene3d layer's setup: the texture of a movie asset. One implementation for both layer types.
import type { Texture } from 'pixi.js';
import { assetBinding, missingAsset, type AssetLookup } from './assetLookup';
import type { ImageStreamer } from './ImageStreamer';
import type { PinReason } from './imagePlan';

/**
 * The streamed photos a scene's `ctx.texture` gave it, kept loaded for the movie (by name), and those first asked for after setup (by their
 * key in the streamer), whose frame waits for them. Shared with the layer a reused scene goes to: its ctx is the old one's.
 */
export interface ScenePhotos { pins: Map<string, PinReason>; late: string[] }

export const newScenePhotos = (): ScenePhotos => ({ pins: new Map(), late: [] });

/** What a layer's tree gives: its assets (by the tree's own list, so a tree on stage finds what it was built with while a rebuild loads a new one), and the photos' streamer. */
interface SceneRoot { assets?: AssetLookup; images?: ImageStreamer | null; drawingThumbnail?: boolean }

/**
 * `ctx.texture(name)`: a picture held whole gives its texture; a streamed photo is pinned (so it is loaded before the first frame: every
 * frame waits for the pins, and it is never released) and gives the streamer's texture. First asked for while a frame is drawn (`inSetup()`
 * false), that frame waits for it (`awaitLatePhotos`) and the author is told, once, to ask in setup. An unknown name throws with the names
 * there are.
 */
export function sceneTexture(root: SceneRoot, photos: ScenePhotos, name: string, o: {
  inSetup: () => boolean; layer: 'scene2d' | 'scene3d'; say: (key: string, message: string) => void;
}): Texture {
  const found = assetBinding(root as never, name);
  if (!found) throw new Error(missingAsset(root as never, name));
  if (!('key' in found)) return pictureOf(name, found.value);
  const reason: PinReason = o.layer === 'scene3d' ? 'read by scene3d' : 'read by scene2d';
  if (!photos.pins.has(name)) {
    photos.pins.set(name, reason);
    if (!o.inSetup()) {
      photos.late.push(found.key);
      o.say(`late:${name}`, `ctx.texture("${name}") was first called in update(); call it in setup() so the picture is ready before the first frame`);
    }
  }
  return root.images!.pin(found.key, reason) as Texture;
}

/** The per-frame wait for the photos `update()` asked for first (kept on the list until loaded). A thumbnail does not wait: it sees the photo is not resident and gives null. */
export async function awaitLatePhotos(root: SceneRoot, photos: ScenePhotos): Promise<void> {
  const late = photos.late, images = root.images;
  if (late.length === 0 || !images || root.drawingThumbnail) return;
  await Promise.all([...late].map(name => images.loaded(name).then(() => { const i = late.indexOf(name); if (i >= 0) late.splice(i, 1); })));
}

/** A movie asset's texture: a picture, else a sentence. */
function pictureOf(name: string, t: unknown): Texture {
  if (t && typeof (t as { source?: unknown }).source === 'object') return t as Texture;
  throw new Error(`asset "${name}" is not a picture (ctx.texture gives the texture of an image asset)`);
}
