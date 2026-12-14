import { suggestName, warnUnknownOptions } from '../../core/options';
import type { MusicOptions } from '../../types';
import { DRUMS, INSTRUMENTS, MONO_INSTRUMENTS, type DrumName, type InstrumentName, type VoiceOptions } from './instruments';
import { KITS, type KitName } from './kits';
import { midiToNote, parseDrumGrid, parseNotes, TempoMap, type MusicEvent, type TempoPoints } from './notation';
import { GUITAR_DRIVE_RECORDING, GUITAR_DRIVE_THRESHOLD, KIT_TO_RECORDED, RECORDED_KITS, SHARED_TO_RECORDED, catalogName, suggestCatalog } from './catalog';

export const MAX_TRACKS = 16;
export const MAX_SECONDS = 180;
export const MAX_NOTES = 20000;
export const DEFAULT_TAIL = 2.5;

const OPTION_KEYS = ['bpm', 'meter', 'tracks', 'drums', 'kit', 'grid', 'swing', 'reverb', 'humanize', 'drumVol', 'transpose', 'tail', 'seed', 'sound'] as const;
const TRACK_KEYS = ['inst', 'notes', 'vol', 'pan', 'step', 'strum', 'legato', 'tone', 'resonance', 'drive', 'crush', 'chorus', 'delay', 'sidechain', 'glide', 'arp', 'width', 'reverb', 'attack', 'release', 'ring', 'transpose', 'sound'] as const;
const ARP_MODES = ['up', 'down', 'updown', 'random'] as const;
export type ArpMode = (typeof ARP_MODES)[number];
/** Layer fields an author may put inside `music` by mistake. */
const LAYER_KEYS = ['duration', 'length', 'volume', 'at', 'loop'];

/** Words authors reach for, mapped to the instrument that makes that sound. */
const INSTRUMENT_ALIASES: Record<string, InstrumentName> = {
  ep: 'keys', rhodes: 'keys', epiano: 'keys', electricpiano: 'keys', wurlitzer: 'keys',
  acousticpiano: 'piano', grandpiano: 'piano', grand: 'piano', upright: 'piano', keyboard: 'piano',
  hammond: 'organ', b3: 'organ', churchorgan: 'organ', electricorgan: 'organ',
  orchestra: 'strings', ensemble: 'strings', string: 'strings', violins: 'strings',
  horn: 'brass', horns: 'brass', saxophone: 'brass',
  voice: 'choir', voices: 'choir', vocal: 'choir', vox: 'choir', aah: 'choir', ooh: 'choir',
  panflute: 'flute',
  electricguitar: 'guitar', distortion: 'guitar', overdrive: 'guitar', powerchord: 'guitar', rockguitar: 'guitar', egtr: 'guitar',
  acousticguitar: 'pluck', ukulele: 'pluck', mandolin: 'pluck',
  sawtooth: 'saw', synthlead: 'saw', synthbass: 'saw', acid: 'saw', '303': 'saw',
  trance: 'supersaw', hoover: 'supersaw', edm: 'supersaw', 'super-saw': 'supersaw',
  chip: 'square', chiptune: 'square', '8bit': 'square', '8-bit': 'square', nes: 'square', gameboy: 'square', pulse: 'square',
  tr808: '808', '808bass': '808', bass808: '808', trap: '808',
  mallet: 'marimba', mallets: 'marimba',
  synth: 'lead', melody: 'lead',
  glock: 'bell', chime: 'bell', vibes: 'bell', music_box: 'musicbox', musicbox: 'musicbox',
  sinebass: 'sub', bassline: 'bass',
};
const KIT_ALIASES: Record<string, KitName> = {
  default: 'classic', tr808: '808', trap: '808', hiphop: '808',
  real: 'acoustic', live: 'acoustic', rock: 'acoustic', kit: 'acoustic', 'lo-fi': 'lofi', dusty: 'lofi',
  '8bit': 'chip', '8-bit': 'chip', nes: 'chip', chiptune: 'chip', retro: 'chip',
};
/** A kit name as written → a recorded kit (a catalogue kit name), else the synth kit as {@link kitOf} reads it. */
function kitPick(v: unknown, where: string, warn: (m: string) => void): { kit: KitName | null; recordedKit: string | null } {
  if (v !== undefined && Object.prototype.hasOwnProperty.call(RECORDED_KITS, String(v))) return { kit: null, recordedKit: String(v) };
  return { kit: kitOf(v, where, warn), recordedKit: null };
}
/** `sound` as written → the sound, or a warning and null (the default is used). */
function soundOf(v: unknown, where: string, warn: (m: string) => void): Sound | null {
  if (v === undefined) return null;
  if (v === 'synth' || v === 'recorded') return v;
  warn(`pixi-effects: ${where}: sound ${JSON.stringify(v)} is not known: 'synth' (the default: the built-in synthesiser) or 'recorded' (recorded instruments, downloaded when used)`);
  return null;
}
/** A kit name as written → the kit, or a warning naming the nearest one (and null: the default is used). */
function kitOf(v: unknown, where: string, warn: (m: string) => void): KitName | null {
  if (v === undefined) return null;
  const name = String(v);
  if ((KITS as readonly string[]).includes(name)) return name as KitName;
  const guess = KIT_ALIASES[name.toLowerCase().replace(/\s+/g, '')] ?? (suggestName(name, KITS) as KitName | null);
  warn(`pixi-effects: ${where}: unknown kit "${name}"${guess ? ` — did you mean "${guess}"?` : ''} (kits: ${KITS.join(', ')}). The ${where.includes('drums') ? 'section uses the score\'s kit' : 'classic kit plays'}.`);
  return null;
}
const DRUM_ALIASES: Record<string, DrumName> = {
  bd: 'kick', bassdrum: 'kick', sd: 'snare', hihat: 'hat', hh: 'hat', closedhat: 'hat', oh: 'openhat', cymbal: 'crash', tambourine: 'shaker',
  sleighbells: 'sleigh', jingle: 'sleigh', bells: 'sleigh',
};

export interface ResolvedTrack {
  /** The synthesiser voice; null only for a recording that has no synth name (`cello`). */
  inst: InstrumentName | null;
  /** The recorded instrument the track plays (a catalogue name), or null: the synthesiser. */
  recording: string | null;
  /** Why it plays that recording, when the score did not name it (the read-back says it): `distortion-guitar (drive chose it)`. */
  recordingNote: string | null;
  events: MusicEvent[];
  length: number;
  vol: number | Array<[number, number]>;
  pan: number;
  strum: number;
  legato: number;
  /** Brightness 0–1, or `[beat, value]` points (a filter sweep). */
  tone: number | Array<[number, number]>;
  resonance: number;
  drive: number;
  crush: number;
  chorus: number;
  delay: { beats: number; mix: number; feedback: number } | null;
  sidechain: number;
  /** Seconds each note slides from the one before (mono voices). */
  glide: number;
  reverb: number;
  transpose: number;
  voice: VoiceOptions;
}
export interface ResolvedDrums {
  from: number;
  to: number;
  /** Beats one repeat of the pattern lasts. */
  repeat: number;
  /** The drum sounds of this section. */
  kit: KitName;
  /** The recorded kit this section plays instead (a catalogue kit), or null: the synthesised `kit`. */
  recordedKit: string | null;
  drums: Array<{ kind: DrumName; hits: Array<{ i: number; vel: number }> }>;
}
export interface ResolvedMusic {
  tempo: TempoPoints;
  /** `sound` of the score: 'synth' (default) or 'recorded'. */
  sound: Sound;
  /** Beats in a bar: bar numbers and bar counts only, playback does not use it. */
  meter: number;
  /** The score gave a number as `meter` (when it did not, or gave something else, 4 is only assumed). */
  meterSet: boolean;
  swing: number;
  reverb: number;
  humanize: number;
  drumVol: number;
  grid: number;
  tail: number;
  seed: number;
  tracks: ResolvedTrack[];
  drums: ResolvedDrums[];
  /** Length of the music in beats (the longest track; drums fill up to it). */
  beats: number;
  /** Length of the music in seconds, without the tail. */
  seconds: number;
}

type Warn = (message: string) => void;
export type Sound = 'synth' | 'recorded';
const defaultWarn: Warn = m => console.warn(m);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Check an author's `music` value, warn about everything that will not do what they meant, and return what to render (null: silent). */
export function resolveMusic(music: unknown, who: string, warn: Warn = defaultWarn): ResolvedMusic | null {
  if (!music || typeof music !== 'object' || Array.isArray(music)) {
    warn(`pixi-effects: ${who}: music must be an object like { bpm: 96, tracks: [{ inst: 'keys', notes: 'Cmaj7:4 Am7:4' }], drums: { kick: 'x...x...' } } (got ${JSON.stringify(music)}). The layer is silent.`);
    return null;
  }
  const o = music as Record<string, unknown>;
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (LAYER_KEYS.includes(k)) warn(`pixi-effects: ${who}: "${k}" goes on the audio layer, not inside music${k === 'duration' || k === 'length' ? ' (the music lasts as long as its notes; a shorter layer duration cuts it)' : ''}`);
    else rest[k] = v;
  }
  warnUnknownOptions(`${who} music`, rest, OPTION_KEYS);

  const num = (key: string, lo: number, hi: number, fallback: number): number => {
    const v = o[key];
    if (v === undefined) return fallback;
    if (!finite(v)) { warn(`pixi-effects: ${who}: music.${key} must be a number (got ${JSON.stringify(v)}); using ${fallback}`); return fallback; }
    if (v < lo || v > hi) { warn(`pixi-effects: ${who}: music.${key} ${v} is outside ${lo}–${hi}; using ${clamp(v, lo, hi)}`); return clamp(v, lo, hi); }
    return v;
  };

  // tempo
  let tempo: TempoPoints | null = null;
  if (finite(o.bpm)) tempo = [[0, clamp(o.bpm, 20, 400)]];
  else if (Array.isArray(o.bpm) && o.bpm.length > 0 && o.bpm.every(p => Array.isArray(p) && finite(p[0]) && finite(p[1]) && p[1] > 0)) {
    tempo = (o.bpm as Array<[number, number]>).map(([b, t]) => [Math.max(0, b), clamp(t, 20, 400)] as [number, number]).sort((a, b) => a[0] - b[0]);
  }
  if (!tempo) {
    warn(`pixi-effects: ${who}: music.bpm is required: beats per minute (96), or [beat, bpm] points for a tempo change ([[0, 96], [28, 96], [32, 60]]) (got ${JSON.stringify(o.bpm)}). The layer is silent.`);
    return null;
  }
  if (finite(o.bpm) && (o.bpm < 20 || o.bpm > 400)) warn(`pixi-effects: ${who}: music.bpm ${o.bpm} is outside 20–400; using ${tempo[0]![1]}`);

  const meter = num('meter', 1, 16, 4);
  const swing = num('swing', 0, 0.4, 0);
  const reverbAmount = num('reverb', 0, 0.6, 0.22);
  const humanize = num('humanize', 0, 0.06, 0.012);
  const drumVol = num('drumVol', 0, 1, 0.8);
  const grid = Math.round(num('grid', 1, 12, 4));
  const tail = num('tail', 0, 10, DEFAULT_TAIL);
  const transpose = num('transpose', -36, 36, 0);
  const seed = Math.trunc(num('seed', -1e9, 1e9, 1));
  const sound: Sound = soundOf(o.sound, `${who} music`, warn) ?? 'synth';
  const scoreKit = kitPick(o.kit, `${who} music.kit`, warn);
  const kit: KitName = scoreKit.kit ?? 'classic';
  const scoreRecordedKit = scoreKit.recordedKit ?? (sound === 'recorded' ? KIT_TO_RECORDED[kit] ?? null : null);

  // tracks
  const rawTracks: unknown[] = o.tracks === undefined ? [] : Array.isArray(o.tracks) ? o.tracks : [];
  if (o.tracks !== undefined && !Array.isArray(o.tracks)) warn(`pixi-effects: ${who}: music.tracks must be a list of { inst, notes } objects (got ${typeof o.tracks})`);
  if (rawTracks.length > MAX_TRACKS) warn(`pixi-effects: ${who}: music has ${rawTracks.length} tracks; only the first ${MAX_TRACKS} play`);
  const tracks: ResolvedTrack[] = [];
  let notes = 0;
  rawTracks.slice(0, MAX_TRACKS).forEach((raw, i) => {
    const where = `${who} music.tracks[${i}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { warn(`pixi-effects: ${where} must be an object like { inst: 'keys', notes: 'c4 e4 g4' }. The track is skipped.`); return; }
    const t = raw as Record<string, unknown>;
    warnUnknownOptions(where, t, TRACK_KEYS);
    const name = String(t.inst);
    const ownSound = soundOf(t.sound, where, warn);
    const trackSound = ownSound ?? sound;
    const inst = (INSTRUMENTS as readonly string[]).includes(name) ? (name as InstrumentName) : null;
    let recording = inst ? (trackSound === 'recorded' ? SHARED_TO_RECORDED[inst] ?? null : null) : catalogName(name);
    let recordingNote: string | null = null;
    if (!inst && !recording) {
      const alias = name.toLowerCase().replace(/\s+/g, '');
      const guess = (Object.hasOwn(INSTRUMENT_ALIASES, alias) ? INSTRUMENT_ALIASES[alias] : null) ?? suggestCatalog(name) ?? (suggestName(name, INSTRUMENTS) as InstrumentName | null);
      warn(`pixi-effects: ${where}: unknown instrument "${name}"${guess ? ` — did you mean "${guess}"?` : ''} (instruments: ${INSTRUMENTS.join(', ')}; the recorded instruments: \`npx pixi-effects sounds list\`). The track is skipped.`);
      return;
    }
    const label = inst !== null && recording === null ? inst : recording!;
    if (ownSound === 'synth' && inst === null) warn(`pixi-effects: ${where} (${label}): sound 'synth' does nothing here: ${label} has no synthesised voice; it plays as recorded`);
    if (ownSound === 'recorded' && inst !== null && recording === null) warn(`pixi-effects: ${where} (${label}): sound 'recorded' does nothing here: ${inst} is a synthesiser voice with no recording; it plays synthesised`);
    const ignored = (key: string): boolean => {
      if (recording === null || t[key] === undefined) return false;
      warn(`pixi-effects: ${where} (${label}): ${key} is ignored on a recorded instrument (it shapes the synthesiser's own voice); it plays as recorded`);
      return true;
    };
    if (typeof t.notes !== 'string') { warn(`pixi-effects: ${where} (${label}): notes must be a string like 'c4 e4 g4:2 _ Am7:4' (got ${JSON.stringify(t.notes)}). The track is skipped.`); return; }
    const knob = (key: string, lo: number, hi: number, fallback: number): number => {
      const v = t[key];
      if (v === undefined) return fallback;
      if (!finite(v)) { warn(`pixi-effects: ${where}: ${key} must be a number (got ${JSON.stringify(v)}); using ${fallback}`); return fallback; }
      if (v < lo || v > hi) { warn(`pixi-effects: ${where}: ${key} ${v} is outside ${lo}–${hi}; using ${clamp(v, lo, hi)}`); return clamp(v, lo, hi); }
      return v;
    };
    let parsed;
    try { parsed = parseNotes(t.notes, knob('step', 0.0625, 16, 1)); } catch (e) { warn(`pixi-effects: ${where} (${label}): ${(e as Error).message}. The track is skipped.`); return; }
    let vol: ResolvedTrack['vol'] = 0.8;
    if (t.vol !== undefined) {
      if (finite(t.vol)) vol = clamp(t.vol, 0, 1.5);
      else if (Array.isArray(t.vol) && t.vol.length > 0 && t.vol.every(p => Array.isArray(p) && finite(p[0]) && finite(p[1]))) {
        vol = (t.vol as Array<[number, number]>).map(([b, v]) => [b, clamp(v, 0, 1.5)] as [number, number]).sort((a, b) => a[0] - b[0]);
      } else warn(`pixi-effects: ${where}: vol must be a number (0.8) or [beat, level] points ([[0, 0], [8, 0.8]]) (got ${JSON.stringify(t.vol)}); using 0.8`);
    }
    const voice: VoiceOptions = {};
    for (const k of ['attack', 'release', 'ring'] as const) if (t[k] !== undefined && !ignored(k)) voice[k] = knob(k, k === 'ring' ? 0.1 : 0.001, k === 'ring' ? 6 : 8, 0.5);
    if (t.width !== undefined && !ignored('width')) {
      if (inst === 'square') voice.width = knob('width', 0.05, 0.5, 0.5);
      else warn(`pixi-effects: ${where} (${label}): width only applies to square (its pulse width: 0.125 / 0.25 / 0.5); it is ignored here`);
    }
    let tone: ResolvedTrack['tone'] = 1;
    if (Array.isArray(t.tone)) {
      if (t.tone.length > 0 && t.tone.every(p => Array.isArray(p) && finite(p[0]) && finite(p[1]))) tone = (t.tone as Array<[number, number]>).map(([b, v]) => [b, clamp(v, 0, 1)] as [number, number]).sort((a, b) => a[0] - b[0]);
      else warn(`pixi-effects: ${where}: tone must be a number 0–1 (0.6) or [beat, value] points for a filter sweep ([[0, 0.2], [16, 1]]) (got ${JSON.stringify(t.tone)}); using 1`);
    } else tone = knob('tone', 0, 1, 1);
    let glide = ignored('glide') ? 0 : knob('glide', 0, 2, 0);
    if (glide > 0 && inst !== null && !MONO_INSTRUMENTS.includes(inst)) {
      warn(`pixi-effects: ${where} (${label}): glide is ignored on ${inst}: it slides one note into the next, so it works on the instruments that play one note at a time (${MONO_INSTRUMENTS.join(', ')})`);
      glide = 0;
    }
    let delay: ResolvedTrack['delay'] = null;
    if (t.delay !== undefined) {
      if (finite(t.delay)) { const mix = clamp(t.delay, 0, 1); if (mix !== t.delay) warn(`pixi-effects: ${where}: delay ${t.delay} is outside 0–1; using ${mix}`); if (mix > 0) delay = { beats: 0.75, mix, feedback: 0.35 }; }
      else if (t.delay && typeof t.delay === 'object' && !Array.isArray(t.delay)) {
        const d = t.delay as Record<string, unknown>;
        unknownKeys(`${where} delay`, d, ['beats', 'mix', 'feedback'], warn);
        const val = (k: string, lo: number, hi: number, fb: number): number => {
          const v = d[k];
          if (v === undefined) return fb;
          if (!finite(v)) { warn(`pixi-effects: ${where}: delay.${k} must be a number (got ${JSON.stringify(v)}); using ${fb}`); return fb; }
          if (v < lo || v > hi) warn(`pixi-effects: ${where}: delay.${k} ${v} is outside ${lo}–${hi}; using ${clamp(v, lo, hi)}`);
          return clamp(v, lo, hi);
        };
        delay = { beats: val('beats', 0.0625, 4, 0.75), mix: val('mix', 0, 1, 0.35), feedback: val('feedback', 0, 0.9, 0.35) };
      } else warn(`pixi-effects: ${where}: delay must be a number 0–1 (how loud the echoes are: 0.3) or { beats, mix, feedback } (got ${JSON.stringify(t.delay)}); no delay`);
    }
    let events = parsed.events;
    if (t.arp !== undefined) {
      const a = arpOf(t.arp, where, warn);
      if (a) events = arpeggiate(events, a, seed + i * 7919);
    }
    notes += events.length;                                          // after the arp: it multiplies the notes
    if (t.resonance !== undefined && finite(t.resonance) && t.resonance > 0 && tone === 1) {
      warn(`pixi-effects: ${where} (${label}): resonance peaks at the filter's cutoff, and with tone 1 the filter is open (its cutoff above hearing): give tone a number below 1 (0.4) or [beat, value] points for a sweep, or the resonance only makes the track quieter`);
    }
    let drive = knob('drive', 0, 1, 0);
    if (inst === 'guitar' && recording !== null && drive >= GUITAR_DRIVE_THRESHOLD) {
      recording = GUITAR_DRIVE_RECORDING;
      recordingNote = `${GUITAR_DRIVE_RECORDING} (drive ${drive} chose it, so it is not driven again)`;
      drive = 0;
    }
    tracks.push({
      inst, recording, recordingNote,
      events, length: parsed.length, vol, pan: knob('pan', -1, 1, 0), strum: knob('strum', 0, 0.2, 0), legato: knob('legato', 0.1, 1, 0.96),
      tone, resonance: knob('resonance', 0, 1, 0), drive, crush: knob('crush', 0, 1, 0), chorus: knob('chorus', 0, 1, 0),
      delay, sidechain: knob('sidechain', 0, 1, 0), glide,
      reverb: knob('reverb', 0, 1, 1), transpose: transpose + knob('transpose', -36, 36, 0), voice,
    });
  });
  if (notes > MAX_NOTES) { warn(`pixi-effects: ${who}: music has ${notes} notes; the limit is ${MAX_NOTES}. The layer is silent.`); return null; }

  // drums
  const sections: ResolvedDrums[] = [];
  const rawDrums: unknown[] = o.drums === undefined ? [] : Array.isArray(o.drums) ? o.drums : [o.drums];
  rawDrums.forEach((raw, i) => {
    const where = `${who} music.drums${Array.isArray(o.drums) ? `[${i}]` : ''}`;
    if (!raw || typeof raw !== 'object') { warn(`pixi-effects: ${where} must be an object like { kick: 'x...x...', snare: '....x...' } (steps: x hit, o soft hit, . nothing). It is skipped.`); return; }
    const d = raw as Record<string, unknown>;
    const drums: ResolvedDrums['drums'] = [];
    let steps = 0;
    for (const [key, pattern] of Object.entries(d)) {
      if (key === 'from' || key === 'to' || key === 'kit') continue;
      const kind = (DRUMS as readonly string[]).includes(key) ? (key as DrumName) : null;
      if (!kind) {
        const guess = DRUM_ALIASES[key.toLowerCase()] ?? (suggestName(key, DRUMS) as DrumName | null);
        warn(`pixi-effects: ${where}: unknown drum "${key}"${guess ? ` — did you mean "${guess}"?` : ''} (drums: ${DRUMS.join(', ')}, and from / to / kit). It is skipped.`);
        continue;
      }
      if (typeof pattern !== 'string') { warn(`pixi-effects: ${where}.${key} must be a string of steps like 'x...x...' (got ${JSON.stringify(pattern)}). It is skipped.`); continue; }
      try {
        const g = parseDrumGrid(pattern);
        drums.push({ kind, hits: g.hits });
        steps = Math.max(steps, g.steps);
      } catch (e) { warn(`pixi-effects: ${where}.${key}: ${(e as Error).message}. It is skipped.`); }
    }
    if (drums.length === 0 || steps === 0) return;
    const from = finite(d.from) ? Math.max(0, d.from) : 0, to = finite(d.to) ? d.to : Infinity;
    if (d.from !== undefined && !finite(d.from)) warn(`pixi-effects: ${where}.from must be a beat number (got ${JSON.stringify(d.from)}); using 0`);
    const own = d.kit === undefined ? null : kitPick(d.kit, where, warn);
    const sectionKit = own?.kit ?? kit;
    const recordedKit = own?.recordedKit ?? (own?.kit ? (sound === 'recorded' ? KIT_TO_RECORDED[own.kit] ?? null : null) : scoreRecordedKit);
    sections.push({ from, to, repeat: steps / grid, kit: sectionKit, recordedKit, drums });
  });

  if (tracks.some(t => t.sidechain > 0) && !sections.some(s => s.drums.some(d => d.kind === 'kick'))) {
    warn(`pixi-effects: ${who}: sidechain ducks a track under the kick, and the drums have no kick: add one (drums: { kick: 'x...x...x...x...' }; drumVol: 0 keeps it silent), or drop sidechain`);
  }
  const beats = Math.max(0, ...tracks.map(t => t.length), ...sections.map(s => (Number.isFinite(s.to) ? s.to : 0)));
  const map = new TempoMap(tempo);
  const seconds = map.seconds(beats);
  if (beats === 0) {
    warn(`pixi-effects: ${who}: music has no notes${sections.length ? ' (drums alone do not set the length: add a track, or a rest such as notes: \'_:16\')' : ''}. The layer is silent.`);
    return null;
  }
  if (seconds > MAX_SECONDS) { warn(`pixi-effects: ${who}: the music lasts ${Math.round(seconds)} s; the limit is ${MAX_SECONDS} s. The layer is silent.`); return null; }
  return { tempo, sound, meter, meterSet: finite(o.meter), swing, reverb: reverbAmount, humanize, drumVol, grid, tail, seed, tracks, drums: sections, beats, seconds };
}

/** The recorded instruments and kits a score plays, sorted, each once: what has to be loaded before it renders ([] for a synth score). */
export function musicRecordings(m: ResolvedMusic): string[] {
  const names = new Set<string>();
  for (const t of m.tracks) if (t.recording) names.add(t.recording);
  for (const s of m.drums) if (s.recordedKit) names.add(s.recordedKit);
  return [...names].sort();
}

/** Cache key: equal keys render equal samples (the score is plain data, so its JSON is the key; recordings add `Recordings.key`). */
export function musicKey(m: ResolvedMusic, length: number, loop: boolean, sounds?: string): string {
  const parts: unknown[] = [m.tempo, m.swing, m.reverb, m.humanize, m.drumVol, m.grid, m.tail, m.seed, m.tracks, m.drums, length, loop];
  if (musicRecordings(m).length) parts.push(sounds ?? '');
  return `music|${JSON.stringify(parts)}`;
}

interface Arp { mode: ArpMode; rate: number; octaves: number }
function arpOf(v: unknown, where: string, warn: Warn): Arp | null {
  const mode = (m: unknown): ArpMode | null => {
    if ((ARP_MODES as readonly string[]).includes(String(m))) return m as ArpMode;
    const guess = suggestName(String(m), ARP_MODES) ?? (/^up/i.test(String(m)) ? 'up' : /^down/i.test(String(m)) ? 'down' : null);
    warn(`pixi-effects: ${where}: arp "${String(m)}" is not a direction${guess ? ` — did you mean "${guess}"?` : ''} (${ARP_MODES.join(', ')}); the chords are played as chords`);
    return null;
  };
  if (typeof v === 'string') { const m = mode(v); return m ? { mode: m, rate: 0.25, octaves: 1 } : null; }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    unknownKeys(`${where} arp`, o, ['mode', 'rate', 'octaves'], warn);
    const m = mode(o.mode ?? 'up');
    if (!m) return null;
    const rate = finite(o.rate) ? clamp(o.rate, 0.0625, 4) : 0.25, octaves = finite(o.octaves) ? clamp(Math.round(o.octaves), 1, 4) : 1;
    if (o.rate !== undefined && !(finite(o.rate) && o.rate >= 0.0625 && o.rate <= 4)) warn(`pixi-effects: ${where}: arp.rate is beats per note, 0.0625–4 (got ${JSON.stringify(o.rate)}); using ${rate}`);
    if (o.octaves !== undefined && !(finite(o.octaves) && o.octaves >= 1 && o.octaves <= 4)) warn(`pixi-effects: ${where}: arp.octaves is how many octaves the arpeggio climbs, 1–4 (got ${JSON.stringify(o.octaves)}); using ${octaves}`);
    return { mode: m, rate, octaves };
  }
  warn(`pixi-effects: ${where}: arp must be a direction ('up', 'down', 'updown', 'random') or { mode, rate, octaves } (got ${JSON.stringify(v)}); the chords are played as chords`);
  return null;
}

/** Chords → their notes one after another at `rate` beats, over `octaves`, in the order asked; single notes stay as they are. */
function arpeggiate(events: MusicEvent[], a: Arp, seed: number): MusicEvent[] {
  let s = seed >>> 0;
  const rnd = (): number => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const out: MusicEvent[] = [];
  for (const e of events) {
    if (e.midi.length < 2) { out.push(e); continue; }
    const base = [...e.midi].sort((x, y) => x - y), notes: number[] = [];
    for (let k = 0; k < a.octaves; k++) for (const n of base) notes.push(n + 12 * k);
    const order = a.mode === 'down' ? [...notes].reverse() : a.mode === 'updown' ? [...notes, ...notes.slice(1, -1).reverse()] : notes;
    const count = Math.max(1, Math.floor(e.dur / a.rate + 1e-9));
    for (let j = 0; j < count; j++) {
      const midi = a.mode === 'random' ? notes[Math.floor(rnd() * notes.length)]! : order[j % order.length]!;
      const t0 = e.t + j * a.rate, dur = j === count - 1 ? e.t + e.dur - t0 : a.rate;
      out.push({ t: t0, dur, midi: [midi], vel: e.vel, name: midiToNote(midi) });
    }
  }
  return out;
}

/** Keys of a small option object that are not known, each named with the nearest one, through this score's warn. */
function unknownKeys(where: string, o: Record<string, unknown>, valid: readonly string[], warn: Warn): void {
  for (const k of Object.keys(o)) if (!valid.includes(k)) { const g = suggestName(k, valid); warn(`pixi-effects: ${where}: unknown option "${k}"${g ? ` — did you mean "${g}"?` : ''} (valid: ${valid.join(', ')})`); }
}
