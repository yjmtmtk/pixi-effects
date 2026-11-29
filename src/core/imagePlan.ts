// When each photo is on screen: from the built, timeline-bound layers, the intervals of every asset an image layer shows.
// Pure: only types from the sequence classes, so a unit test can walk plain objects.

import type { Sequence } from '../sequences/Base';
import { describeLayer } from './lint';

/** One image layer's use of an asset, in movie time. */
export interface ImageUse {
  asset: string;
  /** How a sentence refers to the layer: `layer "name"`, or "unnamed image layer" (`describeLayer`). */
  layer: string;
  start: number;
  end: number;
  /** Inside a composition with its own time: the movie's time says nothing about when the photo is shown. */
  clocked: boolean;
  /** The layer's spec has no `duration` (it lasts as long as its parent). */
  noDuration: boolean;
  /** The layer has no start or no length yet (not bound to the timeline, not built): the interval below is not to be trusted. */
  unplaced: boolean;
}

/** Why an asset is kept for the whole movie instead of loaded near its turn. */
export type PinReason = 'inside a composition with its own time' | 'a luma map' | 'read by scene2d' | 'not a photo format' | 'not placed in time' | 'shown by no image layer';

export interface ImagePlan {
  /** Where each unpinned asset is on screen, as [start, end] seconds, sorted. */
  intervals: Map<string, Array<[number, number]>>;
  pinned: Map<string, PinReason>;
  /** Asset to the layers that show it without a `duration`. */
  noDuration: Map<string, string[]>;
  /** The assets on screen at `t` (ends included). */
  neededAt(t: number): Set<string>;
  /** The assets that start within the next `lead` seconds and are not on screen at `t`. */
  aheadOf(t: number, lead: number): Set<string>;
}

type Walked = Sequence & { _children?: Sequence[]; localClock?: () => (() => number) | null };

/**
 * One use per image sequence in the tree, masks included (the same walk as `collectVideoSequences`).
 * Meant to be called after `bindTimeline`: a layer with no `absoluteStart` or no `duration` is marked `unplaced`.
 */
export function collectImageUses(root: Sequence): ImageUse[] {
  const out: ImageUse[] = [];
  walk(root as Walked, false, out);
  return out;
}

function walk(seq: Walked, clocked: boolean, out: ImageUse[]): void {
  const spec = seq.spec as { type: string; asset?: string; name?: string; duration?: number };
  if (spec.type === 'image' && typeof spec.asset === 'string') {
    const unplaced = seq.absoluteStart == null || seq.duration === undefined;
    const start = seq.absoluteStart ?? 0;
    out.push({
      asset: spec.asset,
      layer: describeLayer(spec),
      start,
      end: start + (seq.duration ?? 0),
      clocked,
      noDuration: spec.duration === undefined,
      unplaced,
    });
  }
  if (seq.maskSequence) walk(seq.maskSequence as Walked, clocked, out);
  const own = clocked || seq.localClock?.() != null;
  for (const child of seq._children ?? []) walk(child as Walked, own, out);
}

/** The plan from the uses; `extraPins` are assets the caller keeps whole for its own reason (a luma map, a scene2d texture, a file that is not a photo). */
export function planImages(uses: ImageUse[], extraPins: Map<string, PinReason> = new Map()): ImagePlan {
  const pinned = new Map<string, PinReason>(extraPins);
  const intervals = new Map<string, Array<[number, number]>>();
  const noDuration = new Map<string, string[]>();
  for (const u of uses) {
    if (u.clocked && !pinned.has(u.asset)) pinned.set(u.asset, 'inside a composition with its own time');
    else if (u.unplaced && !pinned.has(u.asset)) pinned.set(u.asset, 'not placed in time');
    if (u.noDuration) noDuration.set(u.asset, [...(noDuration.get(u.asset) ?? []), u.layer]);
    if (u.clocked || u.unplaced) continue;
    const list = intervals.get(u.asset) ?? [];
    list.push([u.start, u.end]);
    intervals.set(u.asset, list);
  }
  for (const asset of pinned.keys()) intervals.delete(asset);
  for (const list of intervals.values()) list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const neededAt = (t: number): Set<string> => {
    const set = new Set<string>();
    for (const [asset, list] of intervals) if (list.some(([s, e]) => s <= t && t <= e)) set.add(asset);
    return set;
  };
  const aheadOf = (t: number, lead: number): Set<string> => {
    const now = neededAt(t);
    const set = new Set<string>();
    for (const [asset, list] of intervals) if (!now.has(asset) && list.some(([s]) => t < s && s <= t + lead)) set.add(asset);
    return set;
  };
  return { intervals, pinned, noDuration, neededAt, aheadOf };
}

type Pinning = Sequence & { _children?: Sequence[]; imagePins?: () => Iterable<[string, PinReason]> };

/**
 * The assets the built tree keeps loaded for its own reasons, beside what the plan sees in the image layers: a luma map (a filter with
 * `imagePin`), a scene2d layer's `ctx.texture` (a layer with `imagePins()`). The same walk as `collectImageUses`.
 */
export function collectImagePins(root: Sequence, out: Map<string, PinReason> = new Map()): Map<string, PinReason> {
  const seq = root as Pinning;
  for (const [name, reason] of seq.imagePins?.() ?? []) if (!out.has(name)) out.set(name, reason);
  for (const f of (seq.filters ?? []) as Array<{ imagePin?: { name: string; reason: PinReason } | null }>) {
    if (f.imagePin && !out.has(f.imagePin.name)) out.set(f.imagePin.name, f.imagePin.reason);
  }
  if (seq.maskSequence) collectImagePins(seq.maskSequence, out);
  for (const child of seq._children ?? []) collectImagePins(child, out);
  return out;
}
