import { Biquad, clearVoiceTables, reverbSteps, setSampleRate, VOICES, type Bus, type VoiceOptions } from './instruments';
import { hitKit } from './kits';
import { drumKey } from './catalog';
import { loadedPlayer } from './player';
import { RecordedTrack } from './recorded';
import type { Recordings } from './sounds';
import { musicRecordings } from './resolve';
import { chorusRun, crushRun, delayRun, delayRunVarying, driveRun, sweepRun } from './effects';
import { TempoMap } from './notation';
import type { ResolvedMusic, ResolvedTrack } from './resolve';

/** The loudest sample of music at `volume: 1` (−6 dBFS), so it sits under speech and sound effects (sfx peak at −12 dBFS). */
export const MUSIC_PEAK = 0.5;
const RMS_CAP = 0.12;

/** Seeded random numbers (mulberry32): the same seed always gives the same music. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The first and the last index where the bus is not 0 (`[total, -1]` when it is all 0). */
function extent(b: Bus): [number, number] {
  let lo = b.L.length, hi = -1;
  for (let i = 0; i < b.L.length; i++) if (b.L[i] !== 0 || b.R[i] !== 0) { lo = i; break; }
  for (let i = b.L.length - 1; i >= lo; i--) if (b.L[i] !== 0 || b.R[i] !== 0) { hi = i; break; }
  return [lo, hi];
}

/** How long the music plays, in seconds: its notes plus the tail of the reverb. */
export function musicLength(m: ResolvedMusic): number {
  return m.seconds + m.tail;
}

/** The beats of a score as times in seconds (the kick hits when there are drums with a kick, otherwise every beat): what `react()` pulses on. */
export function musicBeatTimes(m: ResolvedMusic, until = m.seconds): number[] {
  const map = new TempoMap(m.tempo);
  const times: number[] = [];
  if (m.drums.some(s => s.drums.some(d => d.kind === 'kick'))) {
    for (const s of m.drums) {
      const kick = s.drums.find(d => d.kind === 'kick');
      if (!kick) continue;
      const end = Math.min(s.to, m.beats);
      for (let rep = 0; s.from + rep * s.repeat < end; rep++) for (const h of kick.hits) {
        const b = s.from + rep * s.repeat + h.i / m.grid;
        if (b < end) times.push(map.seconds(b));
      }
    }
    times.sort((a, b) => a - b);
  } else {
    for (let b = 0; b < m.beats; b++) times.push(map.seconds(b));
  }
  return times.filter(t => t < until);
}


/** A level that dips by `amount` at every kick and comes back over `tau` seconds (the pump of house music). Asked in rising order. */
function ducked(level: (sec: number) => number, kicks: number[], amount: number, tau: number): (sec: number) => number {
  let j = -1;
  return sec => {
    while (j + 1 < kicks.length && kicks[j + 1]! <= sec) j++;
    if (j < 0) return level(sec);
    const d = sec - kicks[j]!, env = d < 0.003 ? d / 0.003 : Math.exp(-(d - 0.003) / tau);
    return level(sec) * (1 - amount * env);
  };
}

/** The tone filter (two cascaded biquads per channel) over [i, stop): a plain function, so the loop is not inside the generator. Returns where it stopped. */
function toneRun(scratch: Bus, a: Biquad[], b: Biquad[], i: number, stop: number, end: number): number {
  const L = scratch.L, R = scratch.R;
  const a0 = a[0]!, a1 = a[1]!, b0 = b[0]!, b1 = b[1]!;
  for (; i < stop && (i < end || !(a0.settled() && a1.settled() && b0.settled() && b1.settled())); i++) {
    L[i] = a1.run(a0.run(L[i]!));
    R[i] = b1.run(b0.run(R[i]!));
  }
  return i;
}
/** Level, pan and the sends of one track over [i, stop): a plain function for the same reason. */
function mixRun(scratch: Bus, out: Bus, send: Bus, i: number, stop: number, level: (sec: number) => number, constant: boolean, g: number, gl: number, gr: number, rv: number, sampleRate: number): void {
  const sL = scratch.L, sR = scratch.R, oL = out.L, oR = out.R, eL = send.L, eR = send.R;
  for (; i < stop; i++) {
    if (!constant) g = level(i / sampleRate);
    const l = sL[i]! * g * gl, r = sR[i]! * g * gr;
    oL[i]! += l; oR[i]! += r;
    eL[i]! += l * rv; eR[i]! += r * rv;
  }
}
function tanhRun(out: Bus, i: number, stop: number, acc: Float64Array): void {
  const L = out.L, R = out.R;
  let peak = acc[0]!, sum = acc[1]!;
  for (; i < stop; i++) {
    const l = (L[i] = Math.tanh(L[i]! * 0.9)), r = (R[i] = Math.tanh(R[i]! * 0.9));
    peak = Math.max(peak, Math.abs(l), Math.abs(r));
    sum += l * l + r * r;
  }
  acc[0] = peak; acc[1] = sum;
}

/** The music as a sequence of slices: each `yield` is how much is done (0..1); the return value is the samples. */
function* renderMusicSteps(m: ResolvedMusic, sampleRate: number, length: number, loop: boolean, recordings?: Recordings): Generator<number, [Float32Array, Float32Array], void> {
  const needed = musicRecordings(m);
  if (needed.length && !recordings) throw new Error(`pixi-effects: this score uses recorded instruments (${needed.join(', ')}); load them first (loadRecordings) before rendering it`);
  const recorded = (name: string): RecordedTrack => new RecordedTrack(loadedPlayer(), recordings!.get(name), sampleRate);
  setSampleRate(sampleRate);
  // work is counted in units (a track, the drums, the reverb, the last pass): a yield says how many are done, as 0..1
  const units = m.tracks.length + (m.drums.length ? 1 : 0) + 2;
  let unit = 0;
  const total = Math.max(2, Math.round(length * sampleRate));
  const rnd = rng(m.seed);
  const map = new TempoMap(m.tempo);
  const loopSec = map.seconds(m.beats);
  const repeats = loop ? Math.max(1, Math.ceil(length / Math.max(0.1, loopSec))) : 1;
  const bus = (): Bus => ({ L: new Float32Array(total), R: new Float32Array(total) });
  const out = bus(), send = bus(), scratch = bus();
  const swingShift = (beat: number): number => {
    const frac = beat - Math.floor(beat);
    return beat + (Math.abs(frac - 0.5) < 1e-6 ? m.swing * 0.5 : Math.abs(frac - 0.75) < 1e-6 ? m.swing * 0.25 : 0);
  };

  const levelAt = (vol: ResolvedTrack['vol']): ((sec: number) => number) => {
    if (typeof vol === 'number') return () => vol;
    const pts = vol.map(([b, v]) => [map.seconds(b), v] as const);
    // played in order (a render asks for seconds that only rise) the segment is found by moving on, not by searching from the start
    if (!loop && pts.every((p, i) => i === 0 || p[0] >= pts[i - 1]![0])) {
      let j = 1;
      return sec => {
        if (sec <= pts[0]![0]) return pts[0]![1];
        while (j < pts.length && !(sec < pts[j]![0])) j++;
        if (j < pts.length) return pts[j - 1]![1] + ((pts[j]![1] - pts[j - 1]![1]) * (sec - pts[j - 1]![0])) / (pts[j]![0] - pts[j - 1]![0]);
        return pts[pts.length - 1]![1];
      };
    }
    return sec => {
      const t = loop && loopSec > 0 ? sec % loopSec : sec;
      if (t <= pts[0]![0]) return pts[0]![1];
      for (let i = 1; i < pts.length; i++) {
        if (t < pts[i]![0]) return pts[i - 1]![1] + ((pts[i]![1] - pts[i - 1]![1]) * (t - pts[i - 1]![0])) / (pts[i]![0] - pts[i - 1]![0]);
      }
      return pts[pts.length - 1]![1];
    };
  };

  // a sidechained track is mixed after the drums, so it ducks under each kick where it really lands (swing and humanize included)
  const hasKick = m.drums.some(s => s.drums.some(d => d.kind === 'kick'));
  const deferred: Array<{ tr: ResolvedTrack; lo: number; end: number; L: Float32Array; R: Float32Array }> = [];
  const kicks: number[] = [];
  /** Level, pan and the sends of one track into the mix (a nested generator: it hands control back between slices). */
  function* mixTrack(tr: ResolvedTrack, bus: Bus, lo: number, end: number, level: (sec: number) => number, u: number, us: number): Generator<number, void, void> {
    const pan = Math.max(-1, Math.min(1, tr.pan));
    const gl = Math.cos(((pan + 1) * Math.PI) / 4) * 1.3, gr = Math.sin(((pan + 1) * Math.PI) / 4) * 1.3;
    const constant = typeof tr.vol === 'number' && !(tr.sidechain > 0 && hasKick);
    const g = constant ? level(0) : 0;
    for (let i = lo; i < end; ) {
      const stop = Math.min(end, (i | 65535) + 1);
      mixRun(bus, out, send, i, stop, level, constant, g, gl, gr, tr.reverb, sampleRate);
      i = stop; yield (u + 0.95) / us;
    }
  }
  for (const tr of m.tracks) {
    // a recorded track collects its notes and plays them into the scratch bus after the loop; a synth track draws each note as it comes
    const rec = tr.recording ? recorded(tr.recording) : null;
    const inst = rec ? null : VOICES[tr.inst!];
    let prev: number | null = null;                                  // the note a gliding track slides from
    for (let r = 0; r < repeats; r++) {
      const offset = r * loopSec;
      for (let ei = 0; ei < tr.events.length; ei++) {
        const e = tr.events[ei]!;
        yield (unit + ei / tr.events.length) / units;
        const strum = e.midi.length > 1 ? tr.strum : 0;
        const startBeat = swingShift(e.t);
        const lenSec = Math.max(0.05, (map.seconds(e.t + e.dur) - map.seconds(e.t)) * tr.legato);
        e.midi.forEach((midi, k) => {
          const t0 = offset + map.seconds(startBeat) + (rnd() - 0.5) * m.humanize + k * strum;
          const vel = Math.min(1, e.vel * (0.93 + rnd() * 0.14));
          if (t0 * sampleRate >= total) return;
          const at = Math.max(0, Math.round(t0 * sampleRate));
          if (rec) { rec.note(midi + tr.transpose, at, Math.round(lenSec * sampleRate), vel); return; }
          const voice: VoiceOptions = tr.glide > 0 && k === 0 && prev !== null && prev !== midi ? { ...tr.voice, bend: prev - midi, bendTime: tr.glide } : tr.voice;
          inst!(midi + tr.transpose, lenSec, vel, scratch, at, rnd, voice);
        });
        if (tr.glide > 0 && e.midi.length) prev = e.midi[0]!;
      }
    }
    if (rec) for (const _ of rec.renderSteps(scratch)) yield (unit + 0.5) / units;
    // where the track made sound: before and after it the scratch bus is exactly 0, so nothing there is filtered or mixed
    const [lo, hi] = extent(scratch);
    let end = hi + 1;
    if (lo < total) {
      if (tr.drive > 0) end = driveRun(scratch, lo, end, tr.drive);
      if (tr.crush > 0) crushRun(scratch, lo, end, tr.crush);
      if (typeof tr.tone !== 'number' || tr.resonance > 0) {
        const pts = typeof tr.tone === 'number' ? [[0, tr.tone] as const] : tr.tone.map(([b, v]) => [map.seconds(b), v] as const);
        end = sweepRun(scratch, lo, end, pts, tr.resonance, loop ? loopSec : 0);
      }
    }
    if (typeof tr.tone === 'number' && tr.tone < 1 && tr.resonance === 0) {
      const fc = 400 * 50 ** tr.tone;
      const a = [new Biquad('lp', fc, 0.7), new Biquad('lp', fc, 0.7)], b = [new Biquad('lp', fc, 0.7), new Biquad('lp', fc, 0.7)];
      let i = lo;
      // up to the last sound, then until the filter has run out (what it gives from there on is 0 in a Float32Array)
      for (;;) {
        const stop = Math.min(total, (i | 65535) + 1);
        const j = toneRun(scratch, a, b, i, stop, end);
        if (j < stop || j >= total) { i = j; break; }
        i = j; yield (unit + 0.9) / units;
      }
      end = Math.max(end, i);
    }
    if (lo < total) {
      if (tr.chorus > 0) end = chorusRun(scratch, lo, end, tr.chorus);
      if (tr.delay) {
        if (m.tempo.every(p => p[1] === m.tempo[0]![1])) end = delayRun(scratch, lo, end, Math.round((60 / map.bpmAt(0)) * tr.delay.beats * sampleRate), tr.delay.mix, tr.delay.feedback);
        else {
          // the tempo changes: an echo is `beats` later in beats, so its distance in samples follows the tempo where it lands
          const beats = tr.delay.beats;
          end = delayRunVarying(scratch, lo, end, sec => { const t = loop && loopSec > 0 ? sec % loopSec : sec; return (t - map.seconds(map.beatAt(t) - beats)) * sampleRate; }, tr.delay.mix, tr.delay.feedback);
        }
      }
    }
    if (tr.sidechain > 0 && hasKick && lo < end) {
      deferred.push({ tr, lo, end, L: scratch.L.slice(lo, end), R: scratch.R.slice(lo, end) });
      scratch.L.fill(0, lo, end); scratch.R.fill(0, lo, end);
      unit++;
      continue;
    }
    yield* mixTrack(tr, scratch, lo, end, levelAt(tr.vol), unit, units);
    scratch.L.fill(0, lo, end); scratch.R.fill(0, lo, end);
    unit++;
  }

  if (m.drums.length) {
    scratch.L.fill(0); scratch.R.fill(0);
    const kits = new Map<string, RecordedTrack>();                     // one player per recorded kit, for every section that uses it
    for (let r = 0; r < repeats; r++) {
      const offset = r * loopSec;
      for (const s of m.drums) {
        const kit = s.recordedKit ? kits.get(s.recordedKit) ?? kits.set(s.recordedKit, recorded(s.recordedKit)).get(s.recordedKit)! : null;
        yield unit / units;
        const end = Math.min(s.to, m.beats);
        for (let rep = 0; s.from + rep * s.repeat < end - 1e-6; rep++) for (const d of s.drums) for (const h of d.hits) {
          const beat = s.from + rep * s.repeat + h.i / m.grid;
          if (beat >= end) continue;
          const vel = h.vel * (0.9 + rnd() * 0.2);
          const t0 = offset + map.seconds(swingShift(beat)) + (rnd() - 0.5) * m.humanize * 0.5;
          if (t0 * sampleRate >= total) continue;
          const at = Math.max(0, Math.round(t0 * sampleRate));
          if (d.kind === 'kick') kicks.push(at / sampleRate);
          if (kit) kit.note(drumKey(s.recordedKit!, d.kind), at, 0, vel);
          else hitKit(s.kit, d.kind, vel, scratch, at, rnd);
        }
      }
    }
    for (const kit of kits.values()) for (const _ of kit.renderSteps(scratch)) yield unit / units;
    for (let i = 0; i < total; i++) {
      const l = scratch.L[i]! * m.drumVol, r = scratch.R[i]! * m.drumVol;
      out.L[i]! += l; out.R[i]! += r; send.L[i]! += l; send.R[i]! += r;
    }
    unit++;
  }
  if (deferred.length) {
    kicks.sort((a, b) => a - b);
    const tau = 0.18 * (60 / map.bpmAt(0));
    for (const d of deferred) {
      scratch.L.fill(0); scratch.R.fill(0);
      scratch.L.set(d.L, d.lo); scratch.R.set(d.R, d.lo);
      yield* mixTrack(d.tr, scratch, d.lo, d.end, ducked(levelAt(d.tr.vol), kicks, d.tr.sidechain, tau), unit, units);
    }
    scratch.L.fill(0); scratch.R.fill(0);
  }

  for (const f of reverbSteps(send, out, m.reverb, 0.8)) yield (unit + f) / units;
  unit++;
  const acc = new Float64Array(2);
  for (let i = 0; i < total; ) {
    const stop = Math.min(total, (i | 65535) + 1);
    tanhRun(out, i, stop, acc);
    i = stop; yield (unit + (0.5 * i) / total) / units;
  }
  const peak = acc[0]!, sum = acc[1]!;
  const rms = Math.sqrt(sum / (2 * total));
  const gain = peak > 0 ? Math.min(MUSIC_PEAK / peak, RMS_CAP / Math.max(rms, 1e-9)) : 0;
  const fade = Math.min(Math.floor(0.4 * sampleRate), total >> 2);
  for (let i = 0; i < total; i++) {
    const f = i >= total - fade ? (total - 1 - i) / fade : 1;
    out.L[i]! *= gain * f; out.R[i]! *= gain * f;
  }
  clearVoiceTables();
  return [out.L, out.R];
}

/**
 * Stereo samples `[left, right]` of the music at `sampleRate`, `length` seconds long: cut (with a short fade) if shorter than the music,
 * silent after it if longer, or repeated from the start with `loop`. Same music, same samples.
 */
export function renderMusic(m: ResolvedMusic, sampleRate: number, length: number, loop = false, recordings?: Recordings): [Float32Array, Float32Array] {
  const it = renderMusicSteps(m, sampleRate, length, loop, recordings);
  for (;;) { const r = it.next(); if (r.done) return r.value; }
}

/** The same samples, made in slices: `pace(done)` (0..1) runs between them and may wait, so the page can paint while a long piece is made. */
export async function renderMusicAsync(
  m: ResolvedMusic, sampleRate: number, length: number, loop = false, recordings?: Recordings, pace?: (done: number) => Promise<void> | void,
): Promise<[Float32Array, Float32Array]> {
  const it = renderMusicSteps(m, sampleRate, length, loop, recordings);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
    if (pace) await pace(r.value);
  }
}

