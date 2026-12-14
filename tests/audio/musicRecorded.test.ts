// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { createHash } from 'node:crypto';
import { resolveMusic } from '../../src/audio/music/resolve';
import { renderMusic } from '../../src/audio/music/render';
import type { Recordings } from '../../src/audio/music/sounds';
import { tinyRecordings } from './support/tinyBank';
import { RecordedTrack } from '../../src/audio/music/recorded';
import { loadedPlayer } from '../../src/audio/music/player';

const SR = 22050;
let rec: Recordings;
beforeAll(async () => { rec = await tinyRecordings(); });

const render = (score: unknown, seconds: number, loop = false, r: Recordings | null = rec) => renderMusic(resolveMusic(score, 'test', () => {})!, SR, seconds, loop, r ?? undefined);
const rms = (d: Float32Array, t0: number, t1: number): number => { let s = 0; const a = Math.round(t0 * SR), b = Math.round(t1 * SR); for (let i = a; i < b; i++) s += d[i]! * d[i]!; return Math.sqrt(s / Math.max(1, b - a)); };
const db = (x: number): number => 20 * Math.log10(x);

describe('rendering recorded instruments', () => {
  it('a synth score renders the same samples as 1.7.0', () => {
    const score = { bpm: [[0, 112], [24, 112], [32, 96]], swing: 0.12, kit: 'acoustic', seed: 4, tracks: [
      { inst: 'piano', vol: [[0, 0.3], [16, 0.8]], notes: 'C:4 G:4 Am:4 F:4 C:4 G:4 Am:4 F:4' },
      { inst: 'bass', step: 0.5, drive: 0.2, notes: 'c2 c2 g1 g1 a1 a1 f1 f1 '.repeat(4) },
      { inst: 'supersaw', sidechain: 0.7, vol: 0.4, tone: [[0, 0.3], [16, 1]], notes: 'C:8 Am:8 F:8 G:8' },
      { inst: 'guitar', drive: 0.7, pan: -0.5, chorus: 0.3, delay: 0.25, notes: '_:16 E5@2:2 G5@2:2 A5@2:4 E5@2:8' },
    ], drums: [{ kick: 'x...x...x...x...', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.xo' }] };
    const [l, r] = render(score, 8, false, null);
    const h = createHash('sha256'); h.update(Buffer.from(l.buffer)); h.update(Buffer.from(r.buffer));
    expect(h.digest('hex')).toBe('9b7492b696b0532b90286b0a80d456ab7cc17f60e90bbed88949bcdd455a18ff');   // v1.7.0's render of this score
  });

  it('a recorded score sounds, and the same score twice gives the same samples', () => {
    const score = { bpm: 100, sound: 'recorded', tracks: [{ inst: 'piano', notes: 'C@4:2 G@4:2 c4 e4 g4 c5' }] };
    const [a] = render(score, 6), [b] = render(score, 6);
    expect(rms(a, 0, 4)).toBeGreaterThan(0.01);
    expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(true);
  });

  it('a recorded kit plays its hits where they land', () => {
    const [l] = render({ bpm: 120, reverb: 0, kit: 'standard', tracks: [{ inst: 'piano', notes: '_:8' }], drums: { kick: 'x...', snare: '..x.' } }, 3);
    for (const beat of [1, 1.5, 2]) expect(rms(l, beat, beat + 0.05)).toBeGreaterThan(rms(l, beat - 0.06, beat - 0.01) * 2);
  });

  it('pan and vol points work on a recorded track', () => {
    const [l, r] = render({ bpm: 120, reverb: 0, tracks: [{ inst: 'grand-piano', pan: -1, notes: 'C@4:4' }] }, 3);
    expect(rms(r, 0, 2)).toBeLessThan(rms(l, 0, 2) * 0.01);
    const [v] = render({ bpm: 120, reverb: 0, tracks: [{ inst: 'grand-piano', vol: [[0, 0], [8, 1]], notes: 'c4 c4 c4 c4 c4 c4 c4 c4' }] }, 5);
    expect(rms(v, 0, 0.5)).toBeLessThan(rms(v, 3, 3.5) * 0.1);
  });

  it('loop: every repeat plays the recorded notes', () => {
    const score = { bpm: 120, reverb: 0, tail: 0, tracks: [{ inst: 'grand-piano', notes: 'c4 e4 g4 c5' }] };
    const [l] = render(score, 6, true);
    const first = rms(l, 0, 2);
    for (const t of [2, 4]) expect(Math.abs(db(rms(l, t, t + 2)) - db(first))).toBeLessThan(1);
  });

  it('a recorded track with sidechain ducks under the kicks of a recorded kit', () => {
    const [l] = render({ bpm: 120, reverb: 0, drumVol: 0, kit: 'standard', tracks: [{ inst: 'grand-piano', sidechain: 0.8, notes: 'C@4:8' }], drums: { kick: 'x...' } }, 4);
    for (const kick of [1, 1.5, 2]) expect(db(rms(l, kick + 0.015, kick + 0.025))).toBeLessThan(db(rms(l, kick - 0.025, kick - 0.015)) - 6);
  });

  it('a recorded score without its recordings stops with a sentence', () => {
    expect(() => render({ bpm: 100, tracks: [{ inst: 'cello', notes: 'c3' }] }, 2, false, null)).toThrow(/uses recorded instruments \(cello\); load them first/);
  });

  it('a drum struck again rings on: the second hit does not cut the first', () => {
    const entry = rec.get('standard');
    const bus = () => ({ L: new Float32Array(SR * 2), R: new Float32Array(SR * 2) });
    const play = (starts: number[]) => { const b = bus(); const t = new RecordedTrack(loadedPlayer(), entry, SR); for (const s of starts) t.note(49, s, 0, 0.8); t.renderInto(b); return b.L; };
    const again = Math.round(SR / 4);                                              // a crash struck again a quarter second later
    const a = play([0]), b = play([again]), both = play([0, again]);
    let diff = 0, tail = 0;
    for (let i = again; i < SR * 2; i++) { diff += (both[i]! - a[i]! - b[i]!) ** 2; tail += a[i]! ** 2; }
    expect(tail).toBeGreaterThan(0);
    expect(Math.sqrt(diff / tail)).toBeLessThan(0.01);                             // released, the first hit's tail was 7% off
  });

  it('a long recorded track is played in slices, so the page can paint between them', () => {
    const entry = rec.get('acoustic-grand-piano');
    const t = new RecordedTrack(loadedPlayer(), entry, SR);
    for (let k = 0; k < 40; k++) t.note(60, k * SR, SR / 2, 0.7);
    const b = { L: new Float32Array(SR * 44), R: new Float32Array(SR * 44) };
    const slices = [...t.renderSteps(b)].length;
    expect(slices).toBeGreaterThanOrEqual(Math.floor((SR * 44) / 65536));
    const again = { L: new Float32Array(SR * 44), R: new Float32Array(SR * 44) };
    const t2 = new RecordedTrack(loadedPlayer(), entry, SR);
    for (let k = 0; k < 40; k++) t2.note(60, k * SR, SR / 2, 0.7);
    t2.renderInto(again);
    expect(Buffer.from(again.L.buffer).equals(Buffer.from(b.L.buffer))).toBe(true);
  });
});
