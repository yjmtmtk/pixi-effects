// @vitest-environment node
import { it, expect } from 'vitest';
import { runFilms, withFilm } from './support/withFilm';

// What the docs promise (docs/dsl.md, scene3d): setup's ctx.texture(name) gives the texture of a movie asset, as scene2d's: a streamed photo is
// kept loaded for the whole movie ('read by scene3d', counted against imageMemory); first asked for in update it is said once and that frame
// waits for it; an unknown name says which there are. Photo i is hsl(i * 30, 80%, 50%): p1 (30°) is about [230, 128, 26], p2 (60°) [230, 230, 26].
type Rgb = [number, number, number];
const near = (got: Rgb, want: Rgb) => got.every((v, i) => Math.abs(v - want[i]!) <= 6);
const P1: Rgb = [230, 128, 26], P2: Rgb = [230, 230, 26];
const run = <T>(query: string, body: string) => withFilm('scene3d-texture', (film) => film.eval<T>(`(async () => { ${body} })()`), { query });

runFilms('scene3d ctx.texture: a movie asset in a PixiJS 3D material, streamed or whole', () => {
  for (const backend of ['webgpu', 'webgl'])
  it(`${backend}: a streamed photo is pinned for the movie and drawn on every frame; nothing is said`, async () => {
    const r = await run<any>(`mem=0.05${backend === 'webgl' ? '&backend=webgl' : ''}`, `
      return { error: window.__error ?? null, renderer: movie.app.renderer.name, c0: await centre(0), c45: await centre(45), streaming: stats().streaming, pinned: stats().pinned, logs: window.__logs };`);
    expect(r.error).toBeNull();
    expect(r.renderer).toBe(backend);
    expect(r.streaming).toBe(true);
    expect(near(r.c0, P1), `frame 0: ${r.c0}`).toBe(true);
    expect(near(r.c45, P1), `frame 45: ${r.c45}`).toBe(true);
    expect(r.pinned).toContainEqual({ name: 'p1', reason: 'read by scene3d' });
    expect(r.logs).toEqual([]);
  }, 120_000);

  // pixi-express (1.6.0): with imageMemory far below one photo, nothing is resident when setup asks ctx.texture('p1'): the texture shows the
  // placeholder then, and the photo comes in later by swapping the texture's source. A PixiJS 3D material kept the placeholder.
  for (const backend of ['webgpu', 'webgl'])
  it(`${backend}: a streamed photo that is not loaded yet when setup asks for it is drawn once it is (the material follows the texture)`, async () => {
    const r = await run<any>(`mem=0.0001${backend === 'webgl' ? '&backend=webgl' : ''}`, `
      await new Promise(r => setTimeout(r, 300)); const shown = await stageCentre();
      return { error: window.__error ?? null, renderer: movie.app.renderer.name, shown, c0: await centre(0), c45: await centre(45) };`);
    expect(r.error).toBeNull();
    expect(r.renderer).toBe(backend);
    expect(near(r.shown, P1), `the canvas after init, no seek: ${r.shown}`).toBe(true);
    expect(near(r.c0, P1), `frame 0: ${r.c0}`).toBe(true);
    expect(near(r.c45, P1), `frame 45: ${r.c45}`).toBe(true);
  }, 120_000);

  it('a photo held whole (no imageMemory): the same picture', async () => {
    const r = await run<any>('', `return { error: window.__error ?? null, c: await centre(30), streaming: stats().streaming, logs: window.__logs };`);
    expect(r).toMatchObject({ error: null, streaming: false, logs: [] });
    expect(near(r.c, P1), `${r.c}`).toBe(true);
  }, 120_000);

  it('first asked for in update: said once, naming ctx.texture("p2") and scene3d, and the frame that asks shows it', async () => {
    const r = await run<any>('mem=0.05&late=1', `return { c: await centre(45), again: await centre(50), logs: window.__logs };`);
    expect(near(r.c, P2), `${r.c}`).toBe(true);
    expect(near(r.again, P2), `${r.again}`).toBe(true);
    expect(r.logs).toHaveLength(1);
    expect(r.logs[0]).toMatch(/ctx\.texture\("p2"\) was first called in update\(\)/);
    expect(r.logs[0]).toMatch(/scene3d/);
  }, 120_000);

  it('an unknown name stops init with the names there are', async () => {
    const r = await run<string | null>('nope=1', `return window.__error ?? null;`);
    expect(r).toMatch(/no asset named "nope"/);
    expect(r).toMatch(/p0, p1, p2/);
  }, 120_000);

  it('a reused layer (a setVars rebuild) keeps its pinned photo: setup does not run again and the photo is still drawn', async () => {
    const r = await run<any>('mem=0.05&reuse=1', `
      await movie.setVars({ shift: 20 });
      return { setups: window.__setups, c: await centre(30), pinned: stats().pinned, logs: window.__logs };`);
    expect(r.setups).toBe(1);
    expect(near(r.c, P1), `${r.c}`).toBe(true);
    expect(r.pinned).toContainEqual({ name: 'p1', reason: 'read by scene3d' });
    expect(r.logs).toEqual([]);
  }, 120_000);
});
