// @vitest-environment node
import { it, expect } from 'vitest';
import { runFilms, withFilm } from './support/withFilm';

// What the docs promise (docs/api.md, init options): keepAwake (default true) keeps the screen on while the movie plays or exports, with
// the browser's Screen Wake Lock; false never asks; a value that is not a boolean stops init. The film stubs navigator.wakeLock.
const run = <T>(query: string, body: string) => withFilm('keep-awake', (film) => film.eval<T>(`(async () => { ${body} })()`), { query });

runFilms('keepAwake: the screen stays on while the movie plays or exports', () => {
  it('asked when it plays, let go when it pauses, asked again when it plays again', async () => {
    const r = await run<any>('', `
      const before = window.__lock.slice();
      movie.play(); await sleep(100); const playing = __held();
      movie.pause(); await sleep(50); const paused = __held();
      movie.play(); await sleep(100); const again = __held(); movie.pause(); await sleep(50);
      return { before, playing, paused, again, lock: window.__lock, logs: window.__logs };`);
    expect(r.before, 'nothing asked before it plays').toEqual([]);
    expect(r).toMatchObject({ playing: true, paused: false, again: true, logs: [] });
    expect(r.lock).toEqual(['request:screen', 'release', 'request:screen', 'release']);
  }, 60_000);

  it('let go when it plays to its end; a looping movie keeps it across the loop', async () => {
    const end = await run<any>('', `movie.play(); await ended(); await sleep(50); return { held: __held(), lock: window.__lock };`);
    expect(end).toEqual({ held: false, lock: ['request:screen', 'release'] });
    const loop = await run<any>('loop=1', `movie.play(); await sleep(1600); const held = __held(); movie.pause(); await sleep(50); return { held, lock: window.__lock };`);
    expect(loop).toEqual({ held: true, lock: ['request:screen', 'release'] });
  }, 60_000);

  it('held while it exports, let go after; let go at destroy() while it plays', async () => {
    const r = await run<any>('', `
      let during = null; const t = setInterval(() => { if (during === null && window.__lock.length) during = __held(); }, 5);
      await movie.render({ format: 'webm' }); clearInterval(t); await sleep(50);
      const after = __held();
      movie.play(); await sleep(100); await movie.destroy(); await sleep(50);
      return { during, after, destroyed: __held(), lock: window.__lock, logs: window.__logs };`);
    expect(r).toMatchObject({ during: true, after: false, destroyed: false, logs: [] });
    expect(r.lock).toEqual(['request:screen', 'release', 'request:screen', 'release']);
  }, 120_000);

  it('two exports at once: held until the last one is done', async () => {
    const r = await run<any>('', `
      const a = movie.render({ format: 'webm' }), b = movie.render({ format: 'webm' });
      await Promise.race([a, b]); const between = __held();
      await Promise.all([a, b]); await sleep(50);
      return { between, after: __held(), lock: window.__lock, logs: window.__logs };`);
    expect(r).toMatchObject({ between: true, after: false, logs: [] });
    expect(r.lock).toEqual(['request:screen', 'release']);
  }, 120_000);

  it('destroy(null) and destroy used as a click handler (it gets the Event) tear the movie down as destroy() does, and say nothing', async () => {
    const nul = await run<any>('', `let threw = null; try { await movie.destroy(null); } catch (e) { threw = e.message; } return { threw, app: movie.app, logs: window.__logs };`);
    expect(nul).toEqual({ threw: null, app: null, logs: [] });
    const click = await run<any>('', `await movie.destroy(new Event('click')); return { app: movie.app, logs: window.__logs };`);
    expect(click).toEqual({ app: null, logs: [] });
  }, 60_000);

  it('keepAwake: false never asks; a value that is not a boolean stops init with a sentence', async () => {
    const off = await run<any>('off=1', `movie.play(); await sleep(150); movie.pause(); return { lock: window.__lock, logs: window.__logs };`);
    expect(off).toEqual({ lock: [], logs: [] });
    const bad = await run<any>('bad=1', `return window.__error ?? null;`);
    expect(bad).toMatch(/movie\.init\(\{ keepAwake \}\) is true or false/);
  }, 60_000);
});
