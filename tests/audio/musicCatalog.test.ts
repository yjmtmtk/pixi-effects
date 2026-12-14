import { describe, it, expect } from 'vitest';
import {
  GM_NAMES, RECORDED_KITS, SHARED_TO_RECORDED, KIT_TO_RECORDED, GUITAR_DRIVE_RECORDING, GUITAR_DRIVE_THRESHOLD,
  isCatalogName, catalogName, suggestCatalog, recordingFamily, VELOCITY_CURVE, drumKey,
} from '../../src/audio/music/catalog';

describe('the catalogue of recorded instruments', () => {
  it('names the 128 General MIDI programs in lowercase kebab case, once each', () => {
    expect(GM_NAMES).toHaveLength(128);
    for (const n of GM_NAMES) expect(n).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(new Set(GM_NAMES).size).toBe(128);
  });

  it('puts each name at its GM program number', () => {
    const at: Record<number, string> = {
      0: 'acoustic-grand-piano', 4: 'electric-piano-1', 10: 'music-box', 12: 'marimba', 14: 'tubular-bells', 16: 'drawbar-organ',
      24: 'acoustic-guitar-nylon', 27: 'electric-guitar-clean', 29: 'overdriven-guitar', 30: 'distortion-guitar', 33: 'electric-bass-finger',
      40: 'violin', 42: 'cello', 48: 'string-ensemble-1', 52: 'choir-aahs', 56: 'trumpet', 61: 'brass-section', 65: 'alto-sax', 73: 'flute', 127: 'gunshot',
    };
    for (const [i, n] of Object.entries(at)) expect(GM_NAMES[Number(i)]).toBe(n);
  });

  it('has the eight recorded kits on their GS drum programs', () => {
    expect(RECORDED_KITS).toEqual({ standard: 0, room: 8, power: 16, electronic: 24, 'tr-808': 25, jazz: 32, brush: 40, orchestra: 48 });
  });

  it('maps the shared synth names to recordings that exist, and leaves the synthesisers alone', () => {
    for (const v of Object.values(SHARED_TO_RECORDED)) expect(GM_NAMES).toContain(v);
    expect(SHARED_TO_RECORDED.piano).toBe('acoustic-grand-piano');
    expect(SHARED_TO_RECORDED.guitar).toBe('electric-guitar-clean');
    for (const synth of ['pad', 'lead', 'saw', 'supersaw', 'square', 'sub', '808'] as const) expect(SHARED_TO_RECORDED[synth]).toBeUndefined();
    expect(GM_NAMES).toContain(GUITAR_DRIVE_RECORDING);
    expect(GUITAR_DRIVE_THRESHOLD).toBe(0.5);
    expect(KIT_TO_RECORDED).toEqual({ acoustic: 'standard', '808': 'tr-808', classic: 'standard' });
  });

  it('reads catalogue names and silent aliases, and nothing else', () => {
    expect(catalogName('grand-piano')).toBe('acoustic-grand-piano');
    expect(catalogName('violin')).toBe('violin');
    expect(catalogName('sax')).toBe('alto-sax');
    expect(catalogName('supersaw')).toBeNull();
    expect(catalogName('epiano')).toBeNull();
    expect(isCatalogName('cello')).toBe(true);
    expect(isCatalogName('grand-piano')).toBe(false);
  });

  it('suggests the nearest name for a misspelling, and sorts names into families', () => {
    expect(suggestCatalog('accoustic-guitar-nylon')).toBe('acoustic-guitar-nylon');
    expect(recordingFamily('cello')).toBe('strings');
    expect(recordingFamily('acoustic-grand-piano')).toBe('keyboard');
    expect(recordingFamily('electric-bass-finger')).toBe('bass');
    expect(recordingFamily('trumpet')).toBe('brass');
    expect(recordingFamily('flute')).toBe('wind');
    expect(recordingFamily('gunshot')).toBe('other');
  });

  it('the shared names play these recordings (bell is the glockenspiel the docs call it; the rest as designed)', () => {
    expect(SHARED_TO_RECORDED).toEqual({
      piano: 'acoustic-grand-piano', keys: 'electric-piano-1', organ: 'drawbar-organ', pluck: 'acoustic-guitar-nylon', guitar: 'electric-guitar-clean',
      bass: 'electric-bass-finger', strings: 'string-ensemble-1', brass: 'brass-section', choir: 'choir-aahs', flute: 'flute', marimba: 'marimba',
      bell: 'glockenspiel', musicbox: 'music-box',
    });
    expect([GUITAR_DRIVE_RECORDING, GUITAR_DRIVE_THRESHOLD]).toEqual(['distortion-guitar', 0.5]);
    expect(KIT_TO_RECORDED).toEqual({ acoustic: 'standard', '808': 'tr-808', classic: 'standard' });
    expect([1, 0.5, 0].map(VELOCITY_CURVE)).toEqual([127, Math.round(1 + 126 * 0.5 ** 1.2), 1]);
  });

  it('a name that is a property of every object is not a recording', () => {
    for (const n of ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty']) expect(catalogName(n)).toBeNull();
  });

  it('each drum name plays the key its kit keeps it on (the orchestra kit has its hi-hat at 27 / 29 and its cymbal at 59)', () => {
    expect(['hat', 'openhat', 'crash', 'tom', 'kick'].map(k => drumKey('orchestra', k))).toEqual([27, 29, 59, 45, 36]);
    for (const kit of Object.keys(RECORDED_KITS).filter(k => k !== 'orchestra')) expect(['hat', 'openhat', 'crash'].map(k => drumKey(kit, k))).toEqual([42, 46, 49]);
  });
});
