// Recorded instruments (1.8): the files of `pixi-effects-sounds`, fetched the first time a score uses a recording, with the player
// (`./player`). A score that uses none fetches nothing and never imports the player.
import type * as Spessasynth from 'spessasynth_core';
import { loadPlayer } from './player';
import { midiToNote } from './notation';
import type { ResolvedMusic } from './resolve';

/** The version of `pixi-effects-sounds` this release reads (bumped with the other pins at a release). */
export const SOUNDS_VERSION = '1.0.0';
/** Where the recordings come from unless `init({ sounds })` says otherwise. */
export const DEFAULT_SOUNDS = `https://cdn.jsdelivr.net/npm/pixi-effects-sounds@${SOUNDS_VERSION}/`;

interface CatalogEntry { file: string; program: number; bytes: number; gain: number; low?: number; high?: number }
interface SoundsCatalog { version: string; instruments: Record<string, CatalogEntry>; kits: Record<string, CatalogEntry> }

/** One recording, ready to play. */
export interface RecordingEntry {
  bank: Spessasynth.BasicSoundBank;
  program: number;
  kit: boolean;
  /** Matches its loudness to the synth voice it stands for. */
  gain: number;
  /** The keys it has samples for. */
  low: number;
  high: number;
}
/** The recordings a score asked for. */
export interface Recordings {
  /** The `pixi-effects-sounds` version they came from (part of the render cache key). */
  version: string;
  /** The folder or URL they came from (with a closing `/`). */
  base: string;
  /** The size of each file in bytes, by name (what the page downloads: `check` reads it back). */
  sizes: Record<string, number>;
  get(name: string): RecordingEntry;
}

const catalogs = new Map<string, Promise<SoundsCatalog>>();
const entries = new Map<string, Promise<RecordingEntry>>();

/** Forgets what was fetched (tests). */
export function clearRecordingCache(): void { catalogs.clear(); entries.clear(); }

const HOW_FILES = 'Recorded instruments are downloaded when a score uses them: check the network, or save them next to the page with '
  + '`npx pixi-effects sounds fetch <page.html>` and pass init({ sounds: \'./sounds/\' }).';

async function fetchOk(url: string, name: string): Promise<Response> {
  let res: Response;
  try { res = await fetch(url); } catch (e) { throw new Error(`pixi-effects: could not load the recording "${name}" from ${url} (${e instanceof Error ? e.message : String(e)}). ${HOW_FILES}`, { cause: e }); }
  if (!res.ok) throw new Error(`pixi-effects: could not load the recording "${name}" from ${url} (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}). ${HOW_FILES}`);
  return res;
}

/** A cached promise that is forgotten when it fails, so the next call tries again. */
function once<T>(cache: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
  let p = cache.get(key);
  if (!p) {
    p = make();
    cache.set(key, p);
    const mine = p;
    p.catch(() => { if (cache.get(key) === mine) cache.delete(key); });
  }
  return p;
}

/**
 * Fetches the player and the recordings `names` (catalogue names of instruments and kits) from `base` (a folder or URL that holds
 * `catalog.json`, `gm/` and `kits/`), each file once per base. Rejects with a sentence when one cannot load. An empty list loads nothing.
 */
export async function loadRecordings(names: string[], base: string = DEFAULT_SOUNDS): Promise<Recordings> {
  if (names.length === 0) return { version: '', base: '', sizes: {}, get: (name) => { throw new Error(`pixi-effects: the recording "${name}" was not loaded`); } };
  const root = base.endsWith('/') ? base : `${base}/`;
  const player = await loadPlayer();
  const catalog = await once(catalogs, root, async () => (await (await fetchOk(`${root}catalog.json`, names[0]!)).json()) as SoundsCatalog);
  const got = new Map<string, RecordingEntry>();
  const sizes: Record<string, number> = {};
  await Promise.all(names.map(async (name) => {
    const kit = Object.prototype.hasOwnProperty.call(catalog.kits, name);
    const e = kit ? catalog.kits[name] : catalog.instruments[name];
    if (e) sizes[name] = e.bytes;
    if (!e) throw new Error(`pixi-effects: the recording "${name}" is not in pixi-effects-sounds ${catalog.version} (from ${root}catalog.json). ${HOW_FILES}`);
    got.set(name, await once(entries, root + name, async () => {
      const bytes = await (await fetchOk(root + e.file, name)).arrayBuffer();
      return { bank: player.SoundBankLoader.fromArrayBuffer(bytes), program: e.program, kit, gain: e.gain, low: e.low ?? 0, high: e.high ?? 127 };
    }));
  }));
  return {
    version: catalog.version, base: root, sizes,
    get: (name) => { const r = got.get(name); if (!r) throw new Error(`pixi-effects: the recording "${name}" was not loaded`); return r; },
  };
}

/** One warning per recorded track that plays notes outside its recording's keys (they would be silent). */
export function checkRanges(m: ResolvedMusic, rec: Recordings, warn: (message: string) => void): void {
  m.tracks.forEach((t, i) => {
    if (!t.recording) return;
    const { low, high } = rec.get(t.recording);
    let lo = Infinity, hi = -Infinity;
    for (const e of t.events) for (const n of e.midi) { const k = n + t.transpose; if (k < low || k > high) { lo = Math.min(lo, k); hi = Math.max(hi, k); } }
    if (lo === Infinity) return;
    const span = lo === hi ? `the note ${midiToNote(lo)} (${lo}) goes` : `notes from ${midiToNote(lo)} (${lo}) to ${midiToNote(hi)} (${hi}) go`;
    warn(`pixi-effects: music track ${i + 1} (${t.recording}): ${span} outside the recording's range ${midiToNote(low)}–${midiToNote(high)} (${low}–${high}); they are silent`);
  });
}
