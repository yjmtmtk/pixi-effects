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
