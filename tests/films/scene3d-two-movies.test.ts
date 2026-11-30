// @vitest-environment node
import { it, expect } from 'vitest';
import { runFilms, withFilm } from './support/withFilm';

// pixi-express (1.6.0): two movies with a scene3d layer on one page; destroying one broke the other ("Cannot read properties of null
// (reading 'aNormal')" at its next frame), whichever was destroyed first. Each movie is a renderer of its own: one going leaves the other whole.
runFilms('scene3d: two movies on one page, one destroyed, the other draws on', () => {
  for (const backend of ['webgpu', 'webgl']) for (const lit of [false, true]) for (const first of ['A', 'B'])
  it(`${backend}, ${lit ? 'lit' : 'flat'}: ${first} destroyed first, the other still seeks and draws its red plane`, async () => {
    const r = await withFilm('scene3d-two-movies', (film) => film.eval<any>(`(async () => {
      const A = await make(), B = await make();
      const [gone, kept] = ${first === 'A' ? '[A, B]' : '[B, A]'};
      const before = await centre(kept, 10);
      await gone.destroy();
      let threw = null, after = null;
      try { await kept.gotoFrame(30); after = await centre(kept, 45); } catch (e) { threw = e.message; }
      await kept.destroy();
      return { renderer: kept.app === null ? null : 'gone', before, after, threw, logs: window.__logs, errors: window.__errors };
    })()`), { query: `${backend === 'webgl' ? 'backend=webgl' : ''}${lit ? '&lit=1' : ''}` });
    expect(r.threw).toBeNull();
    expect(r.before[0], `before: ${r.before}`).toBeGreaterThan(150);
    expect(r.after, 'after').toEqual(r.before);
    expect(r.errors).toEqual([]);
    expect(r.logs.filter((l: string) => !/tone|exposure/i.test(l))).toEqual([]);
  }, 120_000);
});
