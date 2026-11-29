import { describe, it, expect } from 'vitest';
import { collectImageUses, collectImagePins, planImages } from '../../src/core/imagePlan';
import type { Sequence } from '../../src/sequences/Base';

interface Fake {
  spec: { type: string; asset?: string; name?: string; duration?: number };
  absoluteStart: number | null;
  duration: number | undefined;
  maskSequence?: Fake | null;
  _children?: Fake[];
  localClock?: () => (() => number) | null;
}

function image(asset: string, start: number, end: number, extra: Partial<Fake['spec']> = {}, more: Partial<Fake> = {}): Fake {
  return { spec: { type: 'image', asset, duration: end - start, ...extra }, absoluteStart: start, duration: end - start, ...more };
}
/** A built layer whose spec has no `duration`: the sequence got its parent's length at build and is bound to the timeline. */
function imageWithoutDuration(asset: string, start: number, end: number, name?: string): Fake {
  const seq = image(asset, start, end, name ? { name } : {});
  delete seq.spec.duration;
  return seq;
}
function group(children: Fake[], clocked = false): Fake {
  return { spec: { type: 'composition' }, absoluteStart: 0, duration: 10, _children: children, localClock: () => (clocked ? () => 0 : null) };
}
const uses = (root: Fake) => collectImageUses(root as unknown as Sequence);
const names = (s: Set<string>) => [...s].sort();

describe('collectImageUses', () => {
  it('lists one use per image layer with its interval and its name', () => {
    const root = group([image('a', 0, 2, { name: 'first' }), image('b', 2, 4)]);
    expect(uses(root)).toEqual([
      { asset: 'a', layer: 'layer "first"', start: 0, end: 2, clocked: false, noDuration: false, unplaced: false },
      { asset: 'b', layer: 'unnamed image layer', start: 2, end: 4, clocked: false, noDuration: false, unplaced: false },
    ]);
  });

  it('ignores layers that are not images', () => {
    const root = group([{ spec: { type: 'text' }, absoluteStart: 0, duration: 1 }, image('a', 0, 1)]);
    expect(uses(root).map(u => u.asset)).toEqual(['a']);
  });

  it('reads an image used as a mask', () => {
    const host = { spec: { type: 'shape' }, absoluteStart: 0, duration: 4, maskSequence: image('m', 1, 3) };
    expect(uses(group([host])).map(u => [u.asset, u.start, u.end])).toEqual([['m', 1, 3]]);
  });

  it('marks an image inside a composition with its own time as clocked, at any depth', () => {
    const root = group([group([group([image('a', 0, 1)])], true)]);
    expect(uses(root)[0].clocked).toBe(true);
  });

  it('a composition\'s own mask image takes the outer clock, not the composition\'s own', () => {
    const own = (): Fake => ({ ...group([], true), maskSequence: image('m', 0, 1) });
    expect(uses(group([own()]))[0].clocked).toBe(false);
    expect(uses(group([group([own()], true)]))[0].clocked).toBe(true);
  });

  it('marks a layer that is not bound to the timeline as unplaced', () => {
    const root = group([image('a', 0, 1, {}, { absoluteStart: null }), image('b', 0, 1, {}, { duration: undefined }), image('c', 0, 1)]);
    expect(uses(root).map(u => u.unplaced)).toEqual([true, true, false]);
  });

  it('marks a layer without a duration', () => {
    const root = group([imageWithoutDuration('a', 0, 4)]);
    const use = uses(root)[0];
    expect(use.noDuration).toBe(true);
    expect(use.unplaced).toBe(false);
    expect(use.end).toBe(4);
  });
});

describe('planImages', () => {
  const two = () => planImages(uses(group([image('a', 0, 2), image('b', 2, 4)])));

  it('says what is on screen at a time, ends included', () => {
    const plan = two();
    expect(names(plan.neededAt(1))).toEqual(['a']);
    expect(names(plan.neededAt(2))).toEqual(['a', 'b']);
    expect(names(plan.neededAt(5))).toEqual([]);
  });

  it('says what starts within the lead and is not on screen yet', () => {
    const plan = two();
    expect(names(plan.aheadOf(0.5, 3))).toEqual(['b']);
    expect(names(plan.aheadOf(1.5, 0.4))).toEqual([]);
    expect(names(plan.aheadOf(1.5, 0.5))).toEqual(['b']);
  });

  it('keeps one interval per use of the same asset, sorted', () => {
    const plan = planImages(uses(group([image('a', 5, 6), image('a', 0, 1)])));
    expect(plan.intervals.get('a')).toEqual([[0, 1], [5, 6]]);
    expect(names(plan.neededAt(3))).toEqual([]);
    expect(names(plan.aheadOf(3, 3))).toEqual(['a']);
  });

  it('pins an asset used inside a composition with its own time', () => {
    const plan = planImages(uses(group([group([image('a', 0, 1)], true), image('b', 0, 1)])));
    expect(plan.pinned.get('a')).toBe('inside a composition with its own time');
    expect(plan.intervals.has('a')).toBe(false);
    expect(names(plan.neededAt(0.5))).toEqual(['b']);
    expect(names(plan.aheadOf(-1, 5))).toEqual(['b']);
  });

  it('pins what the caller names, and a pin leaves the intervals alone', () => {
    const plan = planImages(uses(group([image('w', 0, 1), image('a', 0, 1)])), new Map([['w', 'a luma map' as const]]));
    expect(plan.pinned.get('w')).toBe('a luma map');
    expect(names(plan.neededAt(0.5))).toEqual(['a']);
  });

  it('pins an asset that is not placed in time, so it is never left out of a moment', () => {
    const plan = planImages(uses(group([image('a', 0, 1, {}, { absoluteStart: null }), image('b', 0, 1)])));
    expect(plan.pinned.get('a')).toBe('not placed in time');
    expect(plan.intervals.has('a')).toBe(false);
    expect(names(plan.neededAt(0.5))).toEqual(['b']);
  });

  it('the caller\'s reason wins over the clocked one', () => {
    const plan = planImages(uses(group([group([image('a', 0, 1)], true)])), new Map([['a', 'a luma map' as const]]));
    expect(plan.pinned.get('a')).toBe('a luma map');
  });

  it('pins an asset no layer shows (only named by the caller)', () => {
    const plan = planImages([], new Map([['x', 'not a photo format' as const]]));
    expect(plan.pinned.get('x')).toBe('not a photo format');
    expect(names(plan.neededAt(0))).toEqual([]);
  });

  it('lists the layers without a duration under their asset', () => {
    const plan = planImages(uses(group([imageWithoutDuration('a', 0, 4, 'bg'), imageWithoutDuration('a', 0, 4), image('b', 0, 1)])));
    expect(plan.noDuration.get('a')).toEqual(['layer "bg"', 'unnamed image layer']);
    expect(plan.pinned.has('a')).toBe(false);
    expect(plan.intervals.get('a')).toEqual([[0, 4], [0, 4]]);
    expect(plan.noDuration.has('b')).toBe(false);
  });
});

describe('collectImagePins', () => {
  it('collects the pins of filters and of layers that read photos, masks and nested layers included, the first reason of a name kept', () => {
    const luma = (name: string) => ({ imagePin: { name, reason: 'a luma map' as const } });
    const reader = (names: string[]) => ({ spec: { type: 'scene2d' }, absoluteStart: 0, duration: 1, imagePins: () => names.map(n => [n, 'read by scene2d'] as [string, 'read by scene2d']) });
    const masked = { ...image('m', 0, 1), maskSequence: { ...image('k', 0, 1), filters: [luma('mask-map')] } };
    const root = { ...group([{ ...image('a', 0, 1), filters: [luma('wipe'), { imagePin: null }] }, reader(['p3', 'wipe']), group([reader(['deep'])]), masked]) };
    const pins = collectImagePins(root as unknown as Sequence);
    expect([...pins]).toEqual([['wipe', 'a luma map'], ['p3', 'read by scene2d'], ['deep', 'read by scene2d'], ['mask-map', 'a luma map']]);
  });
});
