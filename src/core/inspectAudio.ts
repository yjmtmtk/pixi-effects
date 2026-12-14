import type { AudioDescriptor } from '../types';
import type { MusicSummary } from '../audio/music/events';
import { playSpan, clockReach } from './audioRemap';
import type { MixStats } from './AudioMixer';
import { spectralCentroid } from './spectrum';
import { findSilences, LOUDNESS_NOTES, measureLoudness } from '../audio/loudness';
import { beatGrid, type BeatGrid } from '../audio/beatGrid';

export interface AudioInspectOptions {
  /** Width of each loudness window in seconds. Default 0.1. */
  window?: number;
  /** The scenes to measure one by one (`movie.inspectAudio()` fills this from the movie's named top-level compositions). Default: the whole movie as one. */
  scenes?: Array<{ name: string; start: number; end: number }>;
}

/** One sound measured ON ITS OWN (not mixed), so overlapping layers do not blur it. */
export interface SoundMeasure {
  /** Seconds of audio the source has (an sfx: its length; a file: the file's length). */
  length: number;
  /** Its own loudest sample, dBFS (before the layer's volume). */
  peakDb: number;
  /** Seconds from its start to its loudest sample — the moment to line up with the picture. */
  loudestAt: number;
  /** Spectral centroid in Hz: < 500 dark / boomy, 1–4 k mid, > 8 k airy / hissy. */
  brightnessHz: number;
}

export interface AudioSourceReport {
  /** `layer "pop-1"` (or `unnamed audio layer`). */
  layer: string;
  /** `sfx "pop"`, `asset "bgm"`, `video "green"`. */
  source: string;
  /** Movie time, seconds. */
  start: number;
  end: number;
  /** Loudest sample of the MIX while this source plays, dBFS (−120 = silence). */
  peakDb: number;
  sound: SoundMeasure;
  /**
   * How far below the loudest sample of the MIX around its own loudest moment this source is, dB (0 = it is the loudest thing there; 20 = the mix is 20 dB louder, so
   * the source is hardly heard). Absent for a sound inside a remapped composition (its time is not the movie's).
   */
  belowMixDb?: number;
  /** For a `music` layer: its score read back (bars per track, what starts in each bar, the drum spans). */
  music?: MusicSummary;
}

export interface AudioReport {
  duration: number;
  sampleRate: number;
  /** Loudest sample of the mix before limiting, dBFS. Above 0 the mix was limited. */
  peakDb: number;
  peakAt: number;
  /** Every audio layer / video soundtrack in the mix, in start order. */
  sources: AudioSourceReport[];
  /** The mix over time: one row per window, `t` = window start. */
  windows: Array<{ t: number; rmsDb: number; peakDb: number; brightnessHz: number }>;
  /** Problems worth fixing: limiting, clipping, a true peak above 0 dBTP, inaudible layers, sounds cut off by the end of the movie. Read this first. */
  issues: string[];
  /** The mix as a whole (ITU-R BS.1770 loudness; `integratedLufs` is null for a mix shorter than 0.4 s or with nothing above −70 LUFS). */
  loudness: { integratedLufs: number | null; truePeakDb: number; clippedSamples: number; silences: Array<{ start: number; end: number }> };
  /** The same measure for each scene (`silent`: nothing above −60 dBFS). */
  scenes: Array<{ name: string; start: number; end: number; lufs: number | null; peakDb: number; silent: boolean }>;
  /** When each sound starts: what a waveform marks. */
  cues: Array<{ t: number; name: string }>;
  /** Advice, not faults: a mix that is quiet or loud for web video, little headroom, silent stretches. */
  notes: string[];
}

interface PcmLike {
  numberOfChannels: number;
  sampleRate: number;
  length: number;
  getChannelData(ch: number): Float32Array;
}

/** A short sound effect this many dB under the loudest sample of the mix around its loudest moment is hardly heard. */
const BURIED_DB = 12;
/** Below this a source counts as inaudible. */
const INAUDIBLE_DB = -50;

const db = (x: number): number => Math.round(10 * Math.max(-120, 20 * Math.log10(x))) / 10;
const mono = (chans: Float32Array[]): Float32Array => {
  if (chans.length === 1) return chans[0]!;
  const out = new Float32Array(chans[0]!.length);
  for (const d of chans) for (let i = 0; i < out.length; i++) out[i] = out[i]! + d[i]! / chans.length;
  return out;
};

function measure(chans: Float32Array[], sampleRate: number): SoundMeasure {
  let peak = 0;
  let at = 0;
  for (const d of chans) for (let i = 0; i < d.length; i++) if (Math.abs(d[i]!) > peak) { peak = Math.abs(d[i]!); at = i; }
  return {
    length: Math.round((chans[0]!.length / sampleRate) * 1000) / 1000,
    peakDb: db(peak),
    loudestAt: Math.round((at / sampleRate) * 1000) / 1000,
    brightnessHz: spectralCentroid(mono(chans), sampleRate),
  };
}

/**
 * Measure the soundtrack so an author who cannot listen can still check it: every sound on its own
 * (length, level, loudest moment, brightness), when it plays and how loud the mix is there, the mix over
 * time, and issues. Pure: takes the mix and the list of sources that went into it.
 */
export function analyzeAudio(
  mix: PcmLike | null, sources: AudioDescriptor[], stats: MixStats | null, movieDuration: number, opts: AudioInspectOptions = {},
): AudioReport {
  // A sound inside a remapped composition has `start` / `end` in that composition's local time: report when it plays in the MOVIE's time.
  const warped = new Map<AudioDescriptor, { localEnd: number; reach: number }>();
  sources = sources.map(s => {
    if (!s.warp) return s;
    const moved = { ...s, ...playSpan(s, movieDuration) };
    warped.set(moved, { localEnd: s.end, reach: clockReach(s, movieDuration) });
    return moved;
  });
  if (!mix) {
    return { duration: movieDuration, sampleRate: 0, peakDb: -120, peakAt: 0, sources: [], windows: [],
      loudness: { integratedLufs: null, truePeakDb: -120, clippedSamples: 0, silences: [] }, scenes: [], cues: [], notes: [], issues: ['no audio: the movie has no audio layers (sound effects need no files: { type: "audio", sfx: "pop", at: 1 })'] };
  }
  const sr = mix.sampleRate;
  const chans = Array.from({ length: mix.numberOfChannels }, (_, c) => mix.getChannelData(c));
  const mixMono = mono(chans);
  const peakIn = (t0: number, t1: number): number => {
    let p = 0;
    const i1 = Math.min(mix.length, Math.ceil(t1 * sr));
    for (const d of chans) for (let i = Math.max(0, Math.floor(t0 * sr)); i < i1; i++) p = Math.max(p, Math.abs(d[i]!));
    return p;
  };

  // at least 10 ms: a smaller window would ask for a spectrum per sample
  const win = opts.window && opts.window > 0 ? Math.max(0.01, opts.window) : 0.1;
  const windows: AudioReport['windows'] = [];
  for (let t = 0; t < movieDuration - 1e-9; t += win) {
    const i0 = Math.floor(t * sr);
    const i1 = Math.min(mix.length, Math.floor((t + win) * sr));
    let sum = 0;
    let peak = 0;
    for (const d of chans) {
      for (let i = i0; i < i1; i++) {
        sum += d[i]! * d[i]!;
        peak = Math.max(peak, Math.abs(d[i]!));
      }
    }
    const n = Math.max(1, (i1 - i0) * chans.length);
    windows.push({ t: Math.round(t * 1000) / 1000, rmsDb: db(Math.sqrt(sum / n)), peakDb: db(peak), brightnessHz: spectralCentroid(mixMono, sr, i0, i1) });
  }

  const issues: string[] = [];
  if (stats && stats.peak > 1) {
    issues.push(`the mix peaks at ${db(stats.peak)} dBFS at ${stats.peakAt.toFixed(2)}s and was limited — lower the volume of the layers playing there`);
  }
  const rendered = new Map<string, SoundMeasure>();
  const soundOf = (s: AudioDescriptor): SoundMeasure => {
    if (s.synth) {
      let m = rendered.get(s.synth.key);
      if (!m) rendered.set(s.synth.key, (m = measure(s.synth.render(sr), sr)));
      return m;
    }
    const b = s.buffer!;
    return measure(Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c)), b.sampleRate);
  };
  const scoreNotes: string[] = [];
  const normGain = stats?.loudness?.gainDb ?? 0;
  const buried: Array<{ layer: string; source: string; ownDb: number; topVolume: number; around: number; belowMixDb: number; at: number }> = [];
  const list = [...sources].sort((a, b) => a.start - b.start).map(s => {
    const layer = s.layer ?? 'an audio layer';
    const source = s.source ?? 'audio';
    const peakDb = db(peakIn(s.start, Math.min(s.end, movieDuration)));
    const sound = soundOf(s);
    // The layer's OWN level: the sound's peak at the loudest volume it ever has. Judging the mix instead would
    // hide a nearly silent layer under a loud one.
    const topVolume = Math.max(s.initialVolume ?? 1, ...(s.volumeKeyframes ?? []).map(k => k.value));
    const ownDb = db(Math.pow(10, sound.peakDb / 20) * Math.max(0, topVolume));
    if (s.start >= movieDuration) {
      issues.push(`${layer} (${source}) starts at ${s.start.toFixed(2)}s, after the movie ends (${movieDuration}s)`);
    } else if (ownDb < INAUDIBLE_DB || peakDb < INAUDIBLE_DB) {
      issues.push(`${layer} (${source}) is inaudible from ${s.start.toFixed(2)}s to ${s.end.toFixed(2)}s (its own peak ${ownDb} dBFS at volume ${topVolume}; mix peak there ${peakDb} dBFS) — check its volume`);
    }
    const clock = warped.get(s);
    if (s.synth && s.start < movieDuration) {
      if (clock) {
        // inside a remapped composition: it is cut short when the composition's clock never gets to the end of the sound
        if (clock.reach < clock.localEnd - 1e-3) {
          issues.push(`${layer} (${source}) is cut off: its composition's clock only reaches ${clock.reach.toFixed(2)}s (the sound is ${clock.localEnd.toFixed(2)}s long), because the clock stops or the movie ends first — give the layer a shorter duration, or let the clock run on`);
        }
      } else if (s.end > movieDuration + 1e-6) {
        issues.push(`${layer} (${source}) is cut off by the end of the movie at ${movieDuration}s (it runs to ${s.end.toFixed(2)}s)`);
      }
    }
    // A written score (`music`) much longer than what plays: said as a NOTE (a trial: 19.2 s of music under a 10 s film; the read-back showed it but nothing said it).
    // Not a fault: music that outlasts the movie ends with it (see Audio.ts). A tail under 2 s or 15 % over is only the reverb tail; a looping layer is meant to be cut.
    if (s.music && !s.loop && s.start < movieDuration && !clock) {
      const plays = Math.min(s.end, movieDuration) - s.start;
      const over = s.music.seconds - plays;
      if (over > 2 && over / s.music.seconds > 0.15) scoreNotes.push(`${layer} (${source}): the score is ${Math.round(s.music.seconds * 10) / 10}s long but only ${Math.round(plays * 100) / 100}s of it play, so it is cut off mid-phrase. Write fewer bars (or a faster tempo) so it ends with the movie`);
    }
    // A track a bar or more shorter than the longest one is silent from its end on: usually a miscount of the beats (a trial: three agents; only the read-back showed it). A note, not a fault: a bell may come and go on purpose.
    if (s.music && s.music.tracks.length > 1) {
      const longest = Math.max(...s.music.tracks.map(t => t.beats));
      const short = s.music.tracks.filter(t => t.beats <= longest - s.music!.meter);
      if (short.length > 0) {
        scoreNotes.push(`${layer} (${source}): ${short.slice(0, 3).map(t => `the ${t.inst} track is ${Math.round(t.beats * 100) / 100} beats long against ${longest} for the longest and falls silent from beat ${Math.round(t.beats * 100) / 100} (bar ${Math.floor(t.beats / s.music!.meter) + 1})`).join('; ')}. If that is a miscount, add its missing beats (a rest is \`_:4\`); if it is on purpose, ignore this`);
      } else if (s.music.beats >= longest + s.music.meter) {
        scoreNotes.push(`${layer} (${source}): the drums run to beat ${s.music.beats}, past the end of every track at beat ${longest}: from there only the drums play`);
      }
    }
    // Buried: the sound's own peak against the mix around its loudest moment. A short sound effect 12 dB or more under what plays with it is a hit nobody hears.
    // (A layer with its own speed or `time` plays the sound at another pace: its loudest moment is not at start + loudestAt, so it is left out.)
    let belowMixDb: number | undefined;
    if (!clock && !s.sourceMap && s.start < movieDuration && ownDb > INAUDIBLE_DB) {
      const at = s.start + sound.loudestAt;
      const around = db(peakIn(Math.max(0, at - 0.05), Math.min(movieDuration, at + 0.05)));
      belowMixDb = Math.max(0, Math.round((around - (ownDb + normGain)) * 10) / 10);                  // (the mix may have been raised to a loudness target: the sound's own peak is read before that, so it gets the same gain)
      if (!s.music && source.startsWith('sfx') && sound.length <= 4 && belowMixDb >= BURIED_DB) {
        buried.push({ layer, source, ownDb: Math.round((ownDb + normGain) * 10) / 10, topVolume, around, belowMixDb, at: Math.round(at * 100) / 100 });
      }
    }
    return { layer, source, start: s.start, end: s.end, peakDb, sound, ...(belowMixDb !== undefined ? { belowMixDb } : {}), ...(s.music ? { music: s.music } : {}) };
  });

  // ONE note for the movie (an accent that is meant to be subtle is common: the numbers are in every source's `belowMixDb`): how many, and the worst
  if (buried.length > 0) {
    const worst = buried.reduce((a, b) => (b.belowMixDb > a.belowMixDb ? b : a));
    // layers with no name all carry the same label, so they are counted one by one; a named layer that plays many times counts once
    const distinct = new Set(buried.map(x => (x.layer === 'an audio layer' ? `#${buried.indexOf(x)}` : x.layer) + x.source)).size;
    scoreNotes.push(`${distinct === 1 ? '1 sound effect is' : `${distinct} sound effects are`} buried (${BURIED_DB} dB or more under the loudest sample of the mix around its loudest moment${buried.length > distinct ? `, ${buried.length} times in all` : ''}): the worst is ${worst.layer} (${worst.source}), its own peak ${worst.ownDb} dBFS at volume ${Math.round(worst.topVolume * 100) / 100} against ${worst.around} dBFS at ${worst.at} s, ${worst.belowMixDb} dB louder. If it is meant to be heard, raise its volume (this one to about ${Math.round(Math.min(4, worst.topVolume * 10 ** ((worst.belowMixDb - 3) / 20)) * 10) / 10}, which puts it about 3 dB under the mix; an accent over music needs 2 to 3) or lower what plays there; every source's belowMixDb has its own number`);
  }
  // the mix as a whole, scene by scene, and the advice
  const whole = measureLoudness(chans, sr);
  const silences = findSilences(chans, sr, { minLength: 1 });
  if (whole.clippedSamples > 0) issues.push(`${whole.clippedSamples} sample(s) of the mix are at full scale (clipped) — lower the volume of the layers that play loudest`);
  if (whole.truePeakDb! > 0) issues.push(`the mix's true peak is ${whole.truePeakDb} dBTP: it will distort when the video is encoded — lower the volume`);
  const notes: string[] = [...scoreNotes];
  if (whole.integratedLufs !== null) {
    if (whole.integratedLufs < LOUDNESS_NOTES.quietBelow && !stats?.loudness) notes.push(`the mix is quiet for web video: ${whole.integratedLufs} LUFS (typical −14 to −16); raise the volume, or ask for a loudness: movie.init({ loudness: -16 }), if that is not on purpose`);
    else if (whole.integratedLufs > LOUDNESS_NOTES.loudAbove) notes.push(`the mix is loud: ${whole.integratedLufs} LUFS (typical web video −14 to −16)`);
  }
  if (whole.truePeakDb! > LOUDNESS_NOTES.headroomDb && whole.truePeakDb! <= 0) notes.push(`the true peak is ${whole.truePeakDb} dBTP: little headroom left for encoding (keep it below ${LOUDNESS_NOTES.headroomDb} dBTP)`);
  const asked = stats?.loudness;
  if (asked) {
    // which layers play at a moment (the ones a peak there is made of); an unnamed layer is told by what it plays
    const playingAt = (t: number): string => {
      const at = sources.filter(x => x.start <= t && t < Math.min(x.end, movieDuration)).map(x => (x.layer && x.layer !== 'an audio layer' ? `${x.layer}${x.source ? ` (${x.source})` : ''}` : x.source ?? 'audio'));
      return [...new Set(at)].slice(0, 6).join(', ') || 'nothing that is listed';
    };
    if (asked.gainDb !== 0) notes.push(`the whole mix was ${asked.gainDb > 0 ? 'raised' : 'lowered'} by ${Math.abs(asked.gainDb)} dB ${asked.limited ? 'toward' : 'to reach'} ${asked.target} LUFS (init({ loudness: ${asked.target} }))`);
    if (asked.limited) {
      notes.push(`the mix could not reach ${asked.target} LUFS: it stopped at ${asked.reachedLufs} LUFS because its loudest moment${asked.limiterAt !== undefined ? ` (at ${asked.limiterAt} s, where ${playingAt(asked.limiterAt)} play)` : ''} would need more than ${asked.limiterDb ?? 10} dB of limiting to stay under -1 dBTP; lower the sound that peaks there (a click or hit on top of a quiet bed), or ask for less`);
    } else if (asked.limiterDb !== undefined && asked.limiterDb >= 3) {
      notes.push(`a limiter took up to ${asked.limiterDb} dB off the loudest peak (at ${asked.limiterAt} s, where ${playingAt(asked.limiterAt ?? 0)} play) so that the mix reaches ${asked.target} LUFS without passing -1 dBTP: if that sound should hit harder, lower what plays under it`);
    }
  }
  for (const q of silences.slice(0, 3)) notes.push(`the mix is silent from ${q.start} s to ${q.end} s (${Math.round((q.end - q.start) * 10) / 10} s)`);
  if (silences.length > 3) notes.push(`and ${silences.length - 3} more silent stretch(es) (loudness.silences lists them all)`);
  const sceneList = (opts.scenes && opts.scenes.length ? opts.scenes : [{ name: 'movie', start: 0, end: movieDuration }]).map(sc => {
    const a = Math.max(0, Math.round(sc.start * sr)), b = Math.min(mix.length, Math.round(sc.end * sr));
    const part = chans.map(c => c.subarray(a, Math.max(a, b)));
    const m = measureLoudness(part, sr, { truePeak: false });                    // the true peak is the slow part and is only wanted for the whole mix
    return { name: sc.name, start: sc.start, end: sc.end, lufs: m.integratedLufs, peakDb: m.samplePeakDb, silent: m.samplePeakDb < -60 };
  });

  return {
    duration: movieDuration,
    sampleRate: sr,
    peakDb: db(stats?.peak ?? peakIn(0, movieDuration)),
    peakAt: stats?.peakAt ?? 0,
    sources: list,
    windows,
    issues,
    loudness: { integratedLufs: whole.integratedLufs, truePeakDb: whole.truePeakDb ?? -120, clippedSamples: whole.clippedSamples, silences },
    scenes: sceneList,
    cues: list.map(s => ({ t: s.start, name: `${s.layer} (${s.source})` })),
    notes,
  };
}

/** What `inspectSound` says about a sound. */
export interface SoundReport {
  /** Seconds, the sample rate and the number of channels of what was measured. */
  duration: number;
  sampleRate: number;
  channels: number;
  /** The loudest sample, dBFS. */
  peakDb: number;
  /** ITU-R BS.1770 loudness, true peak, samples at full scale and silences, as `check` reports them for a movie's mix. */
  loudness: AudioReport['loudness'];
  /** The level over time: the RMS of each window (`window` seconds, 0.1 by default), dBFS. */
  windows: Array<{ t: number; rmsDb: number }>;
  /** Advice (quiet or loud for web video, little headroom, silent stretches) and what would distort when encoded. */
  notes: string[];
  /** Seconds of silence (under −45 dBFS) before the sound starts: a sound effect placed on a beat sounds that much late. Null: silent. */
  start: number | null;
  /** For a sound of 10 s or less: the starts of its separate hits, in seconds (a generated "single tap" can hold five). Null for longer. */
  hits: number[] | null;
  /** For a sound of 3 s or more: tempo, first beat and periodicity (see `audioEnvelope`'s `grid`; a periodicity under about 0.4 is no steady beat). Null for silence or a steady tone. */
  grid: BeatGrid | null;
}

const START_DB = -45, HITS_MAX_SECONDS = 10;

/**
 * The starts of separate hits in mono samples: a 10 ms frame at least 10 dB above the mean power of the 50 ms before it, within 30 dB
 * of the loudest frame, and 80 ms or more after the last start; the sound coming in (its first frame within 30 dB of the loudest)
 * is one too. A swell or a decay is one hit; a ding-dong is two; noise that dips for
 * 10 ms is not a new hit (the mean of the 50 ms before, not its quietest frame).
 */
export function soundHits(x: Float32Array, sampleRate: number): number[] {
  const n = Math.max(1, Math.round(sampleRate / 100)), en: number[] = [];
  for (let i = 0; i + n <= x.length; i += n) { let e = 0; for (let k = i; k < i + n; k++) e += x[k]! * x[k]!; en.push(e / n + 1e-12); }
  if (!en.length) return [];
  const db = en.map(e => 10 * Math.log10(e));
  let top = -Infinity;
  for (const v of db) if (v > top) top = v;
  if (top < START_DB) return [];
  const at: number[] = [];
  for (let i = 0; i < db.length; i++) {
    let sum = 0, cnt = 0;
    for (let j = Math.max(0, i - 5); j < i; j++) { sum += en[j]!; cnt++; }
    const before = cnt ? 10 * Math.log10(sum / cnt) : -Infinity;
    if (db[i]! > top - 30 && db[i]! - before >= 10 && (!at.length || i - at[at.length - 1]! >= 8)) at.push(i);
  }
  // the sound coming in is a hit, however slowly it rises: a swell from silence never jumps 10 dB in 50 ms
  const first = db.findIndex(v => v > top - 30);
  if (first >= 0 && (!at.length || at[0]! - first >= 8)) at.unshift(first);
  return at.map(i => Math.round((i * n) / sampleRate * 1000) / 1000);
}

/**
 * Measure the sound of any file, not only a movie's mix: its loudness, peak, clipping, silences and level over time, with the same code `movie.inspectAudio()` uses, so
 * `check` and the `pixi-effects sound` command give the same numbers for the same samples. Takes decoded PCM (an AudioBuffer works).
 */
/** Where a file's sound starts, its hits (short sounds) and its beat grid (3 s or more), from the channels averaged. */
function soundShape(pcm: PcmLike, duration: number): Pick<SoundReport, 'start' | 'hits' | 'grid'> {
  const mono = new Float32Array(pcm.length);
  for (let c = 0; c < pcm.numberOfChannels; c++) { const d = pcm.getChannelData(c); for (let i = 0; i < pcm.length; i++) mono[i]! += d[i]! / pcm.numberOfChannels; }
  const floor = 10 ** (START_DB / 20);
  let first = -1;
  for (let i = 0; i < mono.length; i++) if (Math.abs(mono[i]!) > floor) { first = i; break; }
  const start = first < 0 ? null : Math.round((first / pcm.sampleRate) * 1000) / 1000;
  const hits = duration <= HITS_MAX_SECONDS ? soundHits(mono, pcm.sampleRate) : null;
  const g = start === null ? null : beatGrid(mono, pcm.sampleRate);
  const grid = g ? { bpm: Math.round(g.bpm * 1000) / 1000, firstBeat: Math.round(g.firstBeat * 1000) / 1000, periodicity: Math.round(g.periodicity * 100) / 100 } : null;
  return { start, hits, grid };
}

export function inspectSound(pcm: PcmLike, opts: { window?: number } = {}): SoundReport {
  const duration = pcm.length / pcm.sampleRate;
  const r = analyzeAudio(pcm, [], null, duration, opts.window ? { window: opts.window } : {});
  // a file that ends a few ms into a window would show that sliver as a row (a 36 ms tail of encoder padding reads as −90 dBFS): a last window under half the width is dropped
  const width = opts.window ?? 0.1;
  let windows = r.windows;
  if (windows.length > 1 && duration - windows[windows.length - 1]!.t < width / 2) windows = windows.slice(0, -1);
  return {
    duration: Math.round(duration * 1000) / 1000, sampleRate: pcm.sampleRate, channels: pcm.numberOfChannels, peakDb: r.peakDb,
    loudness: r.loudness, windows: windows.map(w => ({ t: w.t, rmsDb: w.rmsDb })), notes: [...r.notes, ...r.issues],
    ...soundShape(pcm, duration),
  };
}

