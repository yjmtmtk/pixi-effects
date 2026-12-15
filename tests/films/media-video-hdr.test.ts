// @vitest-environment node
import { it, expect } from 'vitest';
import { runFilms, withFilm } from './support/withFilm';

// A 10-bit HDR video (HLG, HEVC) as a video layer (tests/films/media-video-hdr.html). Chrome decodes its frames as GPU-backed VideoFrames (format
// null), on which allocationSize() throws; the frame cache measured every first frame with it, took the throw for a passing decode hiccup
// (logged at debug level only) and drew nothing, in playback and in the export, with no warning. Where the answers come from: the clip is
// red on the left half and blue on the right (assets/LICENSES.md); Chrome maps HLG to the canvas's SDR colours, so a half is "mostly red"
// or "mostly blue", not an exact value. A browser that cannot decode HEVC stops init with the library's own sentence: nothing to check there.

runFilms('Video: a 10-bit HDR video layer is drawn (GPU-backed frames)', () => {
  it('the frames of an HLG HEVC clip are on the canvas, red on the left and blue on the right, with no warning', async () => {
    const r = await withFilm('media-video-hdr', async (film) => ({
      error: await film.eval<string | null>('window.__error ?? null'),
      logs: await film.eval<string[]>('window.__logs'),
      frames: await film.eval<{ left: number[]; right: number[] }[]>('(async () => [await picture(0), await picture(7), await picture(14)])()'),
    }));
    if (r.error && /video track cannot be decoded/.test(r.error)) { console.log('[media-video-hdr] this browser cannot decode HEVC: skipped'); return; }
    expect(r.error).toBeNull();
    for (const { left, right } of r.frames) {
      expect(left[0], `left ${left}`).toBeGreaterThan(180); expect(left[1]).toBeLessThan(80); expect(left[2]).toBeLessThan(80);
      expect(right[2], `right ${right}`).toBeGreaterThan(180); expect(right[0]).toBeLessThan(80); expect(right[1]).toBeLessThan(80);
    }
    expect(r.logs).toEqual([]);
  }, 120_000);
});
