/**
 * The recorded instruments `music` can play (1.8): the 128 General MIDI programs and eight drum kits, packaged one file each in
 * `pixi-effects-sounds` (from GeneralUser GS). Names only, no audio: resolving reads them, the loader fetches the files.
 */

import { suggestName } from '../../core/options';
import type { InstrumentName } from './instruments';
import type { KitName } from './kits';

/** The General MIDI programs in lowercase kebab case: the index is the program number (0 = acoustic grand piano). */
export const GM_NAMES: readonly string[] = [
  'acoustic-grand-piano', 'bright-acoustic-piano', 'electric-grand-piano', 'honky-tonk-piano', 'electric-piano-1', 'electric-piano-2', 'harpsichord', 'clavinet',
  'celesta', 'glockenspiel', 'music-box', 'vibraphone', 'marimba', 'xylophone', 'tubular-bells', 'dulcimer',
  'drawbar-organ', 'percussive-organ', 'rock-organ', 'church-organ', 'reed-organ', 'accordion', 'harmonica', 'tango-accordion',
  'acoustic-guitar-nylon', 'acoustic-guitar-steel', 'electric-guitar-jazz', 'electric-guitar-clean', 'electric-guitar-muted', 'overdriven-guitar', 'distortion-guitar', 'guitar-harmonics',
  'acoustic-bass', 'electric-bass-finger', 'electric-bass-pick', 'fretless-bass', 'slap-bass-1', 'slap-bass-2', 'synth-bass-1', 'synth-bass-2',
  'violin', 'viola', 'cello', 'contrabass', 'tremolo-strings', 'pizzicato-strings', 'orchestral-harp', 'timpani',
  'string-ensemble-1', 'string-ensemble-2', 'synth-strings-1', 'synth-strings-2', 'choir-aahs', 'voice-oohs', 'synth-voice', 'orchestra-hit',
  'trumpet', 'trombone', 'tuba', 'muted-trumpet', 'french-horn', 'brass-section', 'synth-brass-1', 'synth-brass-2',
  'soprano-sax', 'alto-sax', 'tenor-sax', 'baritone-sax', 'oboe', 'english-horn', 'bassoon', 'clarinet',
  'piccolo', 'flute', 'recorder', 'pan-flute', 'blown-bottle', 'shakuhachi', 'whistle', 'ocarina',
  'lead-1-square', 'lead-2-sawtooth', 'lead-3-calliope', 'lead-4-chiff', 'lead-5-charang', 'lead-6-voice', 'lead-7-fifths', 'lead-8-bass-lead',
  'pad-1-new-age', 'pad-2-warm', 'pad-3-polysynth', 'pad-4-choir', 'pad-5-bowed', 'pad-6-metallic', 'pad-7-halo', 'pad-8-sweep',
  'fx-1-rain', 'fx-2-soundtrack', 'fx-3-crystal', 'fx-4-atmosphere', 'fx-5-brightness', 'fx-6-goblins', 'fx-7-echoes', 'fx-8-sci-fi',
  'sitar', 'banjo', 'shamisen', 'koto', 'kalimba', 'bagpipe', 'fiddle', 'shanai',
  'tinkle-bell', 'agogo', 'steel-drums', 'woodblock', 'taiko-drum', 'melodic-tom', 'synth-drum', 'reverse-cymbal',
  'guitar-fret-noise', 'breath-noise', 'seashore', 'bird-tweet', 'telephone-ring', 'helicopter', 'applause', 'gunshot',
];

/** The recorded drum kits and their GS drum program (bank 128). */
export const RECORDED_KITS: Readonly<Record<string, number>> = { standard: 0, room: 8, power: 16, electronic: 24, 'tr-808': 25, jazz: 32, brush: 40, orchestra: 48 };

/** Under `sound: 'recorded'`, the recording a synth name plays. The synthesisers (pad, lead, saw, supersaw, square, sub, 808) are not here: they stay synthesised. */
export const SHARED_TO_RECORDED: Readonly<Partial<Record<InstrumentName, string>>> = {
  piano: 'acoustic-grand-piano', keys: 'electric-piano-1', organ: 'drawbar-organ', pluck: 'acoustic-guitar-nylon', guitar: 'electric-guitar-clean',
  bass: 'electric-bass-finger', strings: 'string-ensemble-1', brass: 'brass-section', choir: 'choir-aahs', flute: 'flute', marimba: 'marimba',
  bell: 'glockenspiel', musicbox: 'music-box',
};

/** A recorded `guitar` with `drive` at or over the threshold plays the distorted recording instead (and the drive is not applied again). */
export const GUITAR_DRIVE_RECORDING = 'distortion-guitar';
export const GUITAR_DRIVE_THRESHOLD = 0.5;

/** Under `sound: 'recorded'`, the recorded kit a synth kit plays (lofi and chip stay synthesised). */
export const KIT_TO_RECORDED: Readonly<Partial<Record<KitName, string>>> = { acoustic: 'standard', '808': 'tr-808', classic: 'standard' };

/** Short forms people write for a recording, read as that recording without a warning. */
export const RECORDED_ALIASES: Readonly<Record<string, string>> = {
  'grand-piano': 'acoustic-grand-piano', 'nylon-guitar': 'acoustic-guitar-nylon', 'steel-guitar': 'acoustic-guitar-steel',
  'clean-guitar': 'electric-guitar-clean', 'jazz-guitar': 'electric-guitar-jazz', 'muted-guitar': 'electric-guitar-muted',
  'finger-bass': 'electric-bass-finger', 'pick-bass': 'electric-bass-pick', 'double-bass': 'contrabass', harp: 'orchestral-harp',
  sax: 'alto-sax', 'string-ensemble': 'string-ensemble-1',
};

const GM_SET = new Set(GM_NAMES);
const SPELLINGS = [...GM_NAMES, ...Object.keys(RECORDED_ALIASES)];

/** A GM program name exactly as the catalogue writes it. */
export function isCatalogName(name: string): boolean { return GM_SET.has(name); }

/** The recording a written name means (a catalogue name or a silent alias), or null. */
export function catalogName(name: string): string | null {
  return GM_SET.has(name) ? name : Object.hasOwn(RECORDED_ALIASES, name) ? RECORDED_ALIASES[name]! : null;
}

/** The nearest recording to a misspelt name, for a did-you-mean, or null. */
export function suggestCatalog(name: string): string | null {
  const guess = suggestName(name, SPELLINGS);
  return guess === null ? null : catalogName(guess);
}

export type RecordingFamily = 'keyboard' | 'guitar' | 'bass' | 'strings' | 'wind' | 'brass' | 'other';

/** The family of a recording, by its GM program: what its loudness is matched against, and how `sounds list` groups it. */
export function recordingFamily(name: string): RecordingFamily {
  const p = GM_NAMES.indexOf(name);
  if (p < 0) return 'other';
  if (p < 24) return 'keyboard';
  if (p < 32) return 'guitar';
  if (p < 40) return 'bass';
  if (p < 56) return 'strings';
  if (p < 64) return 'brass';
  if (p < 80) return 'wind';
  return 'other';
}

/** A note's 0–1 velocity (the notation's, after its seeded jitter) as the MIDI velocity a recording is played at. */
export function VELOCITY_CURVE(v: number): number {
  return Math.max(1, Math.min(127, Math.round(1 + 126 * Math.max(0, Math.min(1, v)) ** 1.2)));
}

/** The GM key each drum name plays on a recorded kit. */
export const DRUM_KEYS: Readonly<Record<string, number>> = { kick: 36, snare: 38, hat: 42, openhat: 46, clap: 39, rim: 37, tom: 45, crash: 49, shaker: 70, sleigh: 83 };

/** Kits whose bank lays a drum on another key: the orchestra kit plays timpani on 41–53, its hi-hats sit on 27 / 29, its cymbal on 59. */
const KIT_KEYS: Readonly<Record<string, Readonly<Record<string, number>>>> = { orchestra: { hat: 27, openhat: 29, crash: 59 } };

/** The MIDI key a drum kind strikes in a recorded kit. */
export function drumKey(kit: string, kind: string): number {
  const own = Object.hasOwn(KIT_KEYS, kit) ? KIT_KEYS[kit]! : null;
  return own && Object.hasOwn(own, kind) ? own[kind]! : DRUM_KEYS[kind]!;
}
