// @vitest-environment node
import { it, expect } from 'vitest';
import { runFilms, withFilm, type Film } from './support/withFilm';

// movie.rebuild() changes the movie's length in place, by the size's rule (docs/api.md, rebuild): rebuild({ duration }) sets it; a length
// init did not write follows the new composition's duration; a written one stays and the difference is said. Everything that follows the
// length follows it: the frames, the timeline, a time counted back from the end, the stops, the poster, the sound, the player's bar.
const T = 90_000;
const state = (film: Film) => film.eval<{ duration: number; totalFrames: number; currentFrame: number; posterFrame: number | null; stops: number; timeline: number }>(
  `({ duration: movie.duration, totalFrames: movie.totalFrames, currentFrame: movie.currentFrame, posterFrame: movie.posterFrame, stops: movie.stops.length, timeline: movie.timeline.duration() })`);
const logs = (film: Film) => film.eval<string[]>('window.__logs');
const WRITTEN = "pixi-effects: movie.rebuild(): the movie's duration 4 and the composition's duration 6 differ: the movie stays 4 s (write the length in one place, or rebuild({ duration }))";

runFilms('rebuild: the movie\'s length changes in place', () => {
  it('a longer composition, when init wrote no length: frames, timeline, the end-relative keyframe, the stops and the poster follow it', async () => {
    await withFilm('rebuild-duration', async (film) => {
      expect(await state(film)).toMatchObject({ duration: 4, totalFrames: 120, posterFrame: 105, stops: 2 });
      await film.eval('movie.rebuild({ composition: make(6) })');
      const s = await state(film);
      expect(s).toMatchObject({ duration: 6, totalFrames: 180, posterFrame: 165, stops: 2 });
      expect(s.timeline).toBeGreaterThanOrEqual(6);
      await film.eval('movie.gotoFrame(120)');
      expect(await film.eval<number>('boxX()'), 'the move now starts at 5.5 s').toBeCloseTo(0, 0);
      await film.eval('movie.gotoFrame(180)');
      expect(Math.abs(await film.eval<number>('boxX()') - 300)).toBeLessThanOrEqual(1);
    });
  }, T);

  it('rebuild({ duration }) shorter: the playhead past the new end lands on the last frame, a stop past it is dropped and said, the poster is counted from the new end', async () => {
    await withFilm('rebuild-duration', async (film) => {
      await film.eval('movie.gotoFrame(100)');
      const report = await film.eval<{ frame: number }>('movie.rebuild({ duration: 2 })');
      expect(report.frame).toBe(100);
      expect(await state(film)).toMatchObject({ duration: 2, totalFrames: 60, currentFrame: 60, posterFrame: 45, stops: 1 });
      expect((await logs(film)).some(l => /stops\[1\] at 3\.5 s is outside the movie/.test(l))).toBe(true);
    });
  }, T);

  it('a length init wrote stays when the composition says another, and that is said once', async () => {
    await withFilm('rebuild-duration', async (film) => {
      await film.eval('movie.rebuild({ composition: make(6) })');
      await film.eval('movie.rebuild({ composition: make(6) })');
      expect((await state(film)).duration).toBe(4);
      expect((await logs(film)).filter(l => l === `warn: ${WRITTEN}`)).toHaveLength(1);
    }, { query: 'written=1' });
  }, T);

  it('after rebuild({ duration }) the length is written: a new composition, setVars() and resize() keep it', async () => {
    await withFilm('rebuild-duration', async (film) => {
      await film.eval('movie.rebuild({ duration: 5 })');
      await film.eval('movie.rebuild({ composition: make(7) })');
      expect((await state(film)).duration).toBe(5);
      expect((await logs(film)).some(l => l.includes("the movie's duration 5 and the composition's duration 7 differ"))).toBe(true);
      await film.eval('movie.resize(400, 200)');
      await film.eval('movie.rebuild({})');
      expect(await state(film)).toMatchObject({ duration: 5, totalFrames: 150 });
    });
  }, T);

  it('a duration that is not a length rejects, says where, and leaves the old length', async () => {
    await withFilm('rebuild-duration', async (film) => {
      for (const bad of ['0', 'NaN', '-2', "'5'"]) {
        const msg = await film.eval<string>(`movie.rebuild({ duration: ${bad} }).then(() => 'resolved', e => e.message)`);
        expect(msg).toMatch(/pixi-effects: movie\.rebuild\(\): duration must be a length in seconds \(more than 0\)/);
      }
      expect(await film.eval<string[]>('window.__errors')).toEqual(['rebuild', 'rebuild', 'rebuild', 'rebuild']);
      expect(await state(film)).toMatchObject({ duration: 4, totalFrames: 120, posterFrame: 105, stops: 2 });
    });
  }, T);

  it('rebuilds joined while one runs: the latest duration wins', async () => {
    await withFilm('rebuild-duration', async (film) => {
      await film.eval('Promise.all([movie.rebuild({ duration: 3 }), movie.rebuild({ duration: 5 }), movie.rebuild({ duration: 8 })])');
      expect(await state(film)).toMatchObject({ duration: 8, totalFrames: 240 });
    });
  }, T);

  it('with sound, a new length mixes the sound again, as long as the movie', async () => {
    await withFilm('rebuild-duration', async (film) => {
      const report = await film.eval<{ audio: string }>('movie.rebuild({ duration: 6 })');
      expect(report.audio).toBe('mixed');
      expect(Math.abs(await film.eval<number>('movie.audioBuffer.duration') - 6)).toBeLessThanOrEqual(0.05);
    }, { query: 'sound=1' });
  }, T);

  it('the player bar follows the new length: the seek bar\'s maximum, where the playhead is, the time text', async () => {
    await withFilm('rebuild-duration', async (film) => {
      await film.eval('movie.gotoFrame(30)');
      await film.eval('movie.rebuild({ duration: 8 })');
      const bar = await film.eval<{ max: string | null; now: string | null; time: string | null }>(`(() => { const p = document.querySelector('.mc-progress'); return { max: p.getAttribute('aria-valuemax'), now: p.getAttribute('aria-valuenow'), time: document.querySelector('.mc-time').textContent }; })()`);
      expect(bar).toEqual({ max: '240', now: '30', time: '0:01 / 0:08' });
    });
  }, T);

  it('shorter while playing (no sound, the clock goes on): the movie ends at the new end; a looping one goes on from 0', async () => {
    await withFilm('rebuild-duration', async (film) => {
      const ended = await film.eval<boolean>(`(async () => {
        let ended = false; movie.on('ended', () => { ended = true; });
        movie.play();
        while (movie.currentFrame < 45) await new Promise(r => setTimeout(r, 20));
        await movie.rebuild({ duration: 1 });
        const t0 = performance.now();
        while (!ended && performance.now() - t0 < 2000) await new Promise(r => setTimeout(r, 20));
        return ended;
      })()`);
      expect(ended).toBe(true);
      expect(await film.eval<number>('movie.currentFrame')).toBeLessThanOrEqual(30);
    });
    await withFilm('rebuild-duration', async (film) => {
      const after = await film.eval<{ playing: boolean; frame: number; ended: boolean }>(`(async () => {
        let ended = false; movie.on('ended', () => { ended = true; });
        movie.loop = true;
        movie.play();
        while (movie.currentFrame < 45) await new Promise(r => setTimeout(r, 20));
        await movie.rebuild({ duration: 1 });
        await new Promise(r => setTimeout(r, 1000));
        return { playing: movie.isPlaying, frame: movie.currentFrame, ended };
      })()`);
      expect(after.ended).toBe(false);
      expect(after.playing).toBe(true);
      expect(after.frame).toBeLessThanOrEqual(30);
    });
  }, 2 * T);
});
