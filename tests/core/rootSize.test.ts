import { describe, it, expect } from 'vitest';
import { rootSize, rebuildDuration } from '../../src/core/rootSize';

// The size and the length of a movie can be written in two places: init({ width, height, duration }) and the composition's own
// width / height / duration. One place is enough; two that differ are said (the composition used to be cut silently to init's length).
describe('rootSize', () => {
  it('init alone, the composition alone, or neither (1920 × 1080, 10 s)', () => {
    expect(rootSize({ width: 1280, height: 720, duration: 4 })).toEqual({ width: 1280, height: 720, duration: 4, warnings: [] });
    expect(rootSize({ composition: { width: 1080, height: 1920, duration: 12 } })).toEqual({ width: 1080, height: 1920, duration: 12, warnings: [] });
    expect(rootSize({})).toEqual({ width: 1920, height: 1080, duration: 10, warnings: [] });
  });
  it('both, the same: nothing said; both, different: init wins and it is said', () => {
    expect(rootSize({ duration: 6, composition: { duration: 6 } }).warnings).toEqual([]);
    const r = rootSize({ width: 1920, height: 1080, duration: 6, composition: { width: 1280, height: 720, duration: 12 } });
    expect(r).toMatchObject({ width: 1920, height: 1080, duration: 6 });
    expect(r.warnings).toEqual([
      expect.stringMatching(/movie\.init\(\): duration 6 and the composition's duration 12 differ: the movie is 6 s \(write the length in one place\)/),
      expect.stringMatching(/movie\.init\(\): width × height 1920 × 1080 and the composition's 1280 × 720 differ: the movie is 1920 × 1080 \(write the size in one place\)/),
    ]);
  });
});

// A rebuild's length, by the size's rule: rebuild({ duration }) sets it (and it is written from then on); a written length stays and a
// composition that differs is said; an unwritten one follows the new composition's duration.
describe('rebuildDuration', () => {
  it('a given duration wins and is written from then on; a new composition that says another length is said', () => {
    expect(rebuildDuration({ current: 10, written: false, given: 24 })).toEqual({ duration: 24, written: true, warning: null });
    expect(rebuildDuration({ current: 10, written: false, given: 24, composition: { duration: 24 } }).warning).toBeNull();
    expect(rebuildDuration({ current: 10, written: true, given: 5, composition: { duration: 7 } })).toEqual({ duration: 5, written: true,
      warning: "pixi-effects: movie.rebuild(): duration 5 and the composition's duration 7 differ: the movie is 5 s (write the length in one place)" });
  });
  it('an unwritten length follows the composition, or stays when it has none or a bad one', () => {
    expect(rebuildDuration({ current: 10, written: false, composition: { duration: 18 } })).toEqual({ duration: 18, written: false, warning: null });
    expect(rebuildDuration({ current: 10, written: false, composition: {} }).duration).toBe(10);
    expect(rebuildDuration({ current: 10, written: false }).duration).toBe(10);
    for (const bad of [0, -3, '5', NaN]) expect(rebuildDuration({ current: 10, written: false, composition: { duration: bad } }).duration).toBe(10);
  });
  it('a written length stays and a differing composition duration is said', () => {
    const r = rebuildDuration({ current: 10, written: true, composition: { duration: 18 } });
    expect(r.duration).toBe(10); expect(r.written).toBe(true);
    expect(r.warning).toBe("pixi-effects: movie.rebuild(): the movie's duration 10 and the composition's duration 18 differ: the movie stays 10 s (write the length in one place, or rebuild({ duration }))");
    expect(rebuildDuration({ current: 10, written: true, composition: { duration: 10 } }).warning).toBeNull();
  });
});
