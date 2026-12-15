// @vitest-environment node
import { it, expect } from 'vitest';
import { runFilms, withFilm } from './support/withFilm';

// render() starts Chrome's H.264 encoder early (one 16 × 16 frame in constant-quality mode, which takes about 4 s to start once per browser);
// only for an export that will use that mode, and the file is the same either way.
const CASE = (opts: object) => `(async () => {
  delete globalThis.__pixiEffectsEncoderWarm;
  const blob = await movie.render(${JSON.stringify({ range: [0, 0.2], ...opts })});
  return { warmed: !!globalThis.__pixiEffectsEncoderWarm, bytes: blob.size };
})()`;

runFilms('Export: the H.264 encoder is started early', () => {
  it('an mp4 at a quality warms it; a webm, a bitrate in bits a second and the software encoder do not; each file is written', async () => {
    await withFilm('export-range', async (film) => {
      const mp4 = await film.eval<{ warmed: boolean; bytes: number }>(CASE({}));
      expect(mp4.warmed).toBe(true); expect(mp4.bytes).toBeGreaterThan(1000);
      // the same file whether the encoder was started in this call or long before
      const HASH = `(async () => { const b = await movie.render({ range: [0, 0.2] }); return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].map(x => x.toString(16).padStart(2, '0')).join(''); })()`;
      await film.eval('delete globalThis.__pixiEffectsEncoderWarm');
      const first = await film.eval<string>(HASH), again = await film.eval<string>(HASH);
      expect(again).toBe(first);
      for (const opts of [{ format: 'webm' }, { video: { bitrate: '2M' } }, { video: { hardware: 'prefer-software' } }]) {
        const r = await film.eval<{ warmed: boolean; bytes: number }>(CASE(opts));
        expect(r.warmed, JSON.stringify(opts)).toBe(false); expect(r.bytes, JSON.stringify(opts)).toBeGreaterThan(1000);
      }
    });
  }, 180000);
});
