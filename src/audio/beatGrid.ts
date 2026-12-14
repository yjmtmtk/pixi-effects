import { fft } from '../core/spectrum';

/** The beat grid of a piece of music: beats fall at `firstBeat + k × 60 / bpm` (k = 0, 1, 2 …). */
export interface BeatGrid {
  /** The grid's tempo: the `bpm` you gave, or the measured one. Half or double a tempo is the same grid. */
  bpm: number;
  /** Seconds: the first beat of the grid, in [0, one beat). */
  firstBeat: number;
  /** How strongly the onsets repeat at the grid's tempo, 0–1: above about 0.4 is a steady beat, low values a loose or absent one. */
  periodicity: number;
}

const N = 2048, HOP = 512, STEP = 0.002, LOW_HZ = 160, MIN_EXCESS = 3;

/**
 * Measure the tempo and the beat grid of mono samples. Onset strength is spectral flux (a 2048-point FFT, hop 512, at the file's own
 * rate); the tempo is the strongest period between 40 and 240 BPM, weighted towards 120 BPM as listeners hear it (a dense eighth-note
 * pattern correlates almost as well at 1.5 beats as at 1, and would read as 80), then refined over the whole file. The phase is
 * searched on the exact period in seconds (a period rounded to whole hops drifts tens of ms over a track). Off-beat hi-hats and strums
 * often outweigh the kick in full-band flux and put the grid half a beat off, so the flux below 160 Hz is scanned too: when it lands
 * clearly on the other half of the beat, the beat is there. On synthetic click tracks: tempo within a few hundredths of a BPM, first beat within about 10 ms.
 * `measured` is the tempo the sound shows (the grid uses it unless `bpm` is given). Null for silence, under about 3 s, no repeating
 * onsets, or a steady tone / drone.
 */
export function beatGrid(x: Float32Array, sampleRate: number, bpm?: number): (BeatGrid & { measured: number }) | null {
  const frames = Math.max(0, Math.floor((x.length - N) / HOP) + 1);
  const fps = sampleRate / HOP;
  if (frames < Math.ceil(3 * fps)) return null;                                    // under about 3 s: too few beats to say
  // scaled to a peak of 1: the log magnitudes below then weigh onsets alike in a quiet file and a loud one
  let peak = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]!); if (a > peak) peak = a; }
  if (!(peak > 0)) return null;
  const gain = 1 / peak;
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const re = new Float64Array(N), im = new Float64Array(N);
  const kLow = Math.max(2, Math.floor((LOW_HZ * N) / sampleRate));
  let prev: Float64Array | null = null, prevLin: Float64Array | null = null;
  const flux: number[] = [], fluxLow: number[] = [];
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N; i++) { re[i] = x[f * HOP + i]! * gain * win[i]!; im[i] = 0; }
    fft(re, im);
    const mag = new Float64Array(N / 2 + 1), lin = new Float64Array(kLow + 1);
    for (let k = 0; k <= N / 2; k++) { const m = Math.sqrt(re[k]! * re[k]! + im[k]! * im[k]!); mag[k] = Math.log1p(m); if (k <= kLow) lin[k] = m; }
    if (prev && prevLin) {
      // the low band in linear magnitude: on a log scale, what sharp attacks higher up leak into it counts like a kick
      let s = 0, lo = 0;
      for (let k = 0; k <= N / 2; k++) s += Math.max(0, mag[k]! - prev[k]!);
      for (let k = 1; k <= kLow; k++) lo += Math.max(0, lin[k]! - prevLin[k]!);
      flux.push(s); fluxLow.push(lo);
    }
    prev = mag; prevLin = lin;
  }
  const centred = (a: number[]): Float64Array => { const m = a.reduce((p, v) => p + v, 0) / (a.length || 1); return Float64Array.from(a, v => v - m); };
  const fl = centred(flux), flLow = centred(fluxLow);
  const maxLag = Math.ceil(1.5 * fps) + 1;
  const ac = new Float64Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) { let s = 0; for (let i = 0; i + lag < fl.length; i++) s += fl[i]! * fl[i + lag]!; ac[lag] = s; }
  if (!(ac[0]! > 0)) return null;
  // weighted towards 120 BPM: log-normal, one octave wide (as in librosa)
  const prior = (lag: number): number => Math.exp(-0.5 * Math.log2((60 * fps) / lag / 120) ** 2);
  let best = 0, bestLag = 0;
  for (let lag = Math.ceil(0.25 * fps); lag < 1.5 * fps && lag <= maxLag; lag++) { const v = ac[lag]! * prior(lag); if (v > best) { best = v; bestLag = lag; } }
  if (!bestLag) return null;
  // the onset at flux index i sits between frames i and i + 1: the centre of frame i + 1
  const at = (i: number): number => ((i + 1) * HOP + N / 2) / sampleRate;
  const measured = refinePeriod(fl, at, bestLag / fps);
  const P = bpm ? 60 / bpm : measured, period = Math.min(maxLag, Math.round(P * fps));
  // onset strength on a grid of period P, for every phase in steps of STEP
  const scan = (f: Float64Array): Float64Array => {
    const out = new Float64Array(Math.ceil(P / STEP));
    for (let j = 0; j < out.length; j++) {
      const ph = j * STEP; let s = 0;
      for (let i = 0; i < f.length; i++) { const d = (((at(i) - ph) % P) + P) % P, e = Math.min(d, P - d); if (e < 0.02) s += f[i]! * (1 - e / 0.02); }
      out[j] = s;
    }
    return out;
  };
  const full = scan(fl), n = full.length;
  const near = (a: Float64Array, j: number, r: number): number => { let b = j; for (let o = -r; o <= r; o++) { const k = (((j + o) % n) + n) % n; if (a[k]! > a[b]!) b = k; } return b; };
  let jBeat = 0;
  for (let j = 1; j < n; j++) if (full[j]! > full[jBeat]!) jBeat = j;
  // A steady tone, chord or drone still gives a tiny periodic flux (the hop beating against its pitch), which correlates as well as
  // a real beat. What it lacks is size: at the grid's best phase it adds about 0.05–1.1 (log magnitude, summed over bins) per beat
  // over the average phase, against 9 for kicks at −40 dBFS before peak scaling and 26–1000 for kicks, hats and notes after it.
  let meanFull = 0;
  for (const v of full) meanFull += v / n;
  if ((full[jBeat]! - meanFull) / (fl.length / fps / P) < MIN_EXCESS) return null;
  const low = scan(flLow), r = Math.round(0.03 / STEP), jOff = Math.round(jBeat + n / 2) % n;
  const lowHere = low[near(low, jBeat, r)]!, lowOff = low[near(low, jOff, r)]!;
  if (lowOff > 0 && lowOff > 1.5 * Math.max(0, lowHere)) jBeat = near(full, near(low, jOff, r), Math.round(0.01 / STEP));
  return { bpm: 60 / P, firstBeat: jBeat * STEP, periodicity: Math.max(0, Math.min(1, ac[period]! / ac[0]!)), measured: 60 / measured };
}

// The autocorrelation's period is whole hops (about 11 ms at 48 kHz, about 1 BPM at 120), which drifts off the beat over a track.
// Refine it: the period within ±2 % whose grid, at its best phase, lands on the most onset strength (the 400 strongest onsets).
function refinePeriod(fl: Float64Array, at: (i: number) => number, coarse: number): number {
  let peaks: Array<[number, number]> = [];
  for (let i = 1; i + 1 < fl.length; i++) if (fl[i]! > 0 && fl[i]! >= fl[i - 1]! && fl[i]! > fl[i + 1]!) peaks.push([at(i), fl[i]!]);
  if (peaks.length < 8) return coarse;
  if (peaks.length > 400) peaks = peaks.sort((a, b) => b[1] - a[1]).slice(0, 400);
  const score = (P: number): number => {
    let top = -Infinity;
    for (let ph = 0; ph < P; ph += STEP) {
      let s = 0;
      for (const [t, w] of peaks) { const d = (((t - ph) % P) + P) % P, e = Math.min(d, P - d); if (e < 0.02) s += w * (1 - e / 0.02); }
      if (s > top) top = s;
    }
    return top;
  };
  let bestP = coarse, bestS = -Infinity;
  for (let P = coarse * 0.98; P <= coarse * 1.02; P += coarse * 0.0005) { const s = score(P); if (s > bestS) { bestS = s; bestP = P; } }
  const mid = bestP;
  for (let P = mid - coarse * 0.0005; P <= mid + coarse * 0.0005; P += coarse * 0.00002) { const s = score(P); if (s > bestS) { bestS = s; bestP = P; } }
  return bestP;
}
