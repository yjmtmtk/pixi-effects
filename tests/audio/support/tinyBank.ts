// The tiny recorded bank of tests/audio/assets/tiny-bank/sounds served to `fetch` under mem://sounds/, and the real player.
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as spessasynth from 'spessasynth_core';
import { useSpessasynth } from '../../../src/audio/music/player';
import { loadRecordings, clearRecordingCache, type Recordings } from '../../../src/audio/music/sounds';

export const TINY_BASE = 'mem://sounds/';
const dir = resolve(__dirname, '../assets/tiny-bank/sounds');

/** Serves the tiny bank to fetch (every request is recorded in the returned list); call the returned restore() afterwards. */
export function serveTinyBank(): { requests: string[]; restore: () => void } {
  const requests: string[] = [];
  const real = globalThis.fetch;
  clearRecordingCache();
  globalThis.fetch = (async (url: string | URL) => {
    const u = String(url); requests.push(u);
    const file = join(dir, u.slice(TINY_BASE.length));
    if (!u.startsWith(TINY_BASE) || !existsSync(file)) return new Response('not found', { status: 404, statusText: 'Not Found' });
    return new Response(readFileSync(file));
  }) as typeof fetch;
  useSpessasynth(spessasynth);
  return { requests, restore: () => { globalThis.fetch = real; } };
}

/** The tiny bank's recordings (piano and the standard kit), loaded. */
export async function tinyRecordings(names = ['acoustic-grand-piano', 'standard']): Promise<Recordings> {
  const s = serveTinyBank();
  try { return await loadRecordings(names, TINY_BASE); } finally { s.restore(); }
}

/**
 * Serves, under `base` (default: the pixi-effects-sounds CDN), a catalogue in which every recording of the real one plays the tiny bank's
 * piano (instruments) or standard kit (kits), over every key: enough to build any score offline (the recipes test). Returns restore().
 */
export function serveTinyBankAsEverything(base: string, names: { instruments: readonly string[]; kits: Readonly<Record<string, number>> }): () => void {
  const real = globalThis.fetch;
  clearRecordingCache();
  const tinyCatalog = JSON.parse(readFileSync(join(dir, 'catalog.json'), 'utf8'));
  const piano = tinyCatalog.instruments['acoustic-grand-piano'], kit = tinyCatalog.kits.standard;
  const catalog = {
    version: tinyCatalog.version, source: tinyCatalog.source,
    instruments: Object.fromEntries(names.instruments.map(n => [n, { ...piano, low: 0, high: 127 }])),
    kits: Object.fromEntries(Object.keys(names.kits).map(n => [n, kit])),
  };
  globalThis.fetch = (async (url: string | URL) => {
    const u = String(url);
    if (u === `${base}catalog.json`) return new Response(JSON.stringify(catalog));
    const file = join(dir, u.slice(base.length));
    if (!u.startsWith(base) || !existsSync(file)) return new Response('not found', { status: 404, statusText: 'Not Found' });
    return new Response(readFileSync(file));
  }) as typeof fetch;
  useSpessasynth(spessasynth);
  return () => { globalThis.fetch = real; };
}
