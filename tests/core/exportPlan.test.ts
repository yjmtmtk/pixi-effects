// @vitest-environment node
// The export plan: what a render of a movie covers (range, motion blur, size, sound), decided once for movie.render() and the native renderer.
import { describe, it, expect } from 'vitest';
import { planExport } from '../../src/core/Renderer';

const movie = (over: object = {}) => ({
  frameRate: 30, totalFrames: 120, duration: 4, audioBuffer: null, motionBlur: null,
  timelineData: () => ({ rows: [{ name: 'intro', depth: 0, start: 1, end: 2.5 }] }),
  ...over,
}) as never;

describe('planExport', () => {
  it('the whole movie when nothing is asked', () => {
    expect(planExport(movie(), {}).range).toMatchObject({ fromFrame: 0, toFrame: 120, partial: false });
  });
  it('a range is [from, to) in frames', () => {
    expect(planExport(movie(), { range: [1, 2.5] }).range).toMatchObject({ fromFrame: 30, toFrame: 75, partial: true });
  });
  it('a scene is the span of a top-level layer', () => {
    expect(planExport(movie(), { scene: 'intro' }).range).toMatchObject({ fromFrame: 30, toFrame: 75 });
  });
  it('draft: half size and no motion blur, even when the movie has one', () => {
    const p = planExport(movie({ motionBlur: { samples: 4, shutter: 0.5 } }), { draft: true });
    expect(p.scale).toBe(0.5);
    expect(p.motionBlur).toBeNull();
  });
  it('sound only (wav, ogg): no motion blur is planned, and a motion blur option is not read (as before the plan existed: the picture is not drawn)', () => {
    expect(planExport(movie({ motionBlur: { samples: 4, shutter: 0.5 } }), { format: 'wav' }).motionBlur).toBeNull();
    expect(() => planExport(movie(), { format: 'ogg', motionBlur: { samples: 'many' } as never })).not.toThrow();
  });
  it("the movie's own motion blur when the render names none", () => {
    expect(planExport(movie({ motionBlur: { samples: 4, shutter: 0.5 } }), {}).motionBlur).toMatchObject({ samples: 4 });
  });
  it("the render's motion blur wins", () => {
    expect(planExport(movie(), { motionBlur: { samples: 8 } }).motionBlur!.samples).toBe(8);
  });
  it('the format, mp4 by default; no sound when the movie has none', () => {
    const p = planExport(movie(), {});
    expect(p.format).toBe('mp4');
    expect(p.audio).toBeNull();
    expect(planExport(movie(), { format: 'wav' }).format).toBe('wav');
  });
});
