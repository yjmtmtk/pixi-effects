// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as spessasynth from 'spessasynth_core';
import { loadRecordings, checkRanges, DEFAULT_SOUNDS, SOUNDS_VERSION, clearRecordingCache } from '../../src/audio/music/sounds';
import { useSpessasynth, loadedPlayer } from '../../src/audio/music/player';
import { resolveMusic } from '../../src/audio/music/resolve';

const dir = resolve(__dirname, 'assets/tiny-bank/sounds');
const BASE = 'mem://sounds/';
let requests: string[] = [];
let realFetch: typeof fetch;
let playerLoads = 0;

beforeEach(() => {
  requests = []; playerLoads = 0;
  clearRecordingCache();
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL) => {
    const u = String(url); requests.push(u);
    const file = join(dir, u.slice(BASE.length));
    if (!u.startsWith(BASE) || !existsSync(file)) return new Response('not found', { status: 404, statusText: 'Not Found' });
    return new Response(readFileSync(file));
  }) as typeof fetch;
  useSpessasynth(async () => { playerLoads++; return spessasynth; });
});
afterEach(() => { globalThis.fetch = realFetch; });

describe('loading recorded instruments', () => {
  it('points at the pinned package on jsDelivr by default', () => {
    expect(DEFAULT_SOUNDS).toBe(`https://cdn.jsdelivr.net/npm/pixi-effects-sounds@${SOUNDS_VERSION}/`);
  });

  it('loads nothing, not even the player, for a score without recordings', async () => {
    await loadRecordings([], BASE);
    expect(requests).toEqual([]);
    expect(playerLoads).toBe(0);
  });

  it('fetches the catalogue once and each file once, even when asked twice at once', async () => {
    const [a, b] = await Promise.all([loadRecordings(['acoustic-grand-piano', 'standard'], BASE), loadRecordings(['standard'], BASE)]);
    expect(requests.filter(r => r.endsWith('catalog.json'))).toHaveLength(1);
    expect(requests.filter(r => r.endsWith('kits/standard.sf3'))).toHaveLength(1);
    expect(requests.filter(r => r.endsWith('gm/acoustic-grand-piano.sf3'))).toHaveLength(1);
    expect(a.get('standard').kit).toBe(true);
    expect(a.get('acoustic-grand-piano')).toMatchObject({ kit: false, program: 0, low: 36, high: 84 });
    expect(b.get('standard').gain).toBeGreaterThan(0);
    expect(a.version).toBe('1.0.0');
    expect(loadedPlayer()).toBe(spessasynth);
  });

  it('a file that cannot load stops with a sentence that says which, from where, and what to do; the next call tries again', async () => {
    const err = await loadRecordings(['cello'], BASE).catch((e: Error) => e);
    expect(String(err)).toMatch(/"cello" is not in pixi-effects-sounds 1\.0\.0/);
    const missing = await loadRecordings(['acoustic-grand-piano'], 'mem://nowhere/').catch((e: Error) => e);
    expect(String(missing)).toMatch(/could not load the catalogue of recorded instruments from mem:\/\/nowhere\/catalog\.json \(HTTP 404/);
    expect(String(missing)).toMatch(/npx pixi-effects sounds fetch/);
    expect(String(missing)).toMatch(/init\(\{ sounds: '\.\/sounds\/' \}\)/);
    const before = requests.length;
    await loadRecordings(['acoustic-grand-piano'], 'mem://nowhere/').catch(() => {});
    expect(requests.length).toBeGreaterThan(before);
  });

  it('warns once per track about notes outside a recording\'s range', async () => {
    const rec = await loadRecordings(['acoustic-grand-piano'], BASE);
    const m = resolveMusic({ bpm: 100, tracks: [{ inst: 'grand-piano', notes: 'c1 c4 c7 d7' }] }, 'x')!;
    const w: string[] = [];
    checkRanges(m, rec, msg => w.push(msg));
    expect(w).toEqual(['pixi-effects: music track 1 (acoustic-grand-piano): notes from c1 (24) to d7 (98) go outside the recording\'s range c2–c6 (36–84); they are silent']);
  });

  it('a server that answers a wrong folder with a web page (200 HTML) stops with the same kind of sentence', async () => {
    const html = new Response('<!DOCTYPE html><html><body>app</body></html>', { headers: { 'content-type': 'text/html' } });
    globalThis.fetch = (async () => html.clone()) as typeof fetch;
    const cat = await loadRecordings(['acoustic-grand-piano'], 'mem://spa/').catch((e: Error) => e);
    expect(String(cat)).toMatch(/mem:\/\/spa\/catalog\.json is not the catalogue of recorded instruments \(the server answered with something else/);
    expect(String(cat)).toMatch(/sounds fetch/);
    clearRecordingCache();
    const catalog = readFileSync(join(dir, 'catalog.json'));
    globalThis.fetch = (async (u: string | URL) => (String(u).endsWith('catalog.json') ? new Response(catalog) : html.clone())) as typeof fetch;
    const file = await loadRecordings(['acoustic-grand-piano'], 'mem://spa/').catch((e: Error) => e);
    expect(String(file)).toMatch(/mem:\/\/spa\/gm\/acoustic-grand-piano\.sf3 is not a recording \(the server answered with something else/);
    expect(String(file)).toMatch(/init\(\{ sounds: '\.\/sounds\/' \}\)/);
  });

  it('the same version from two folders renders under two cache keys (two folders may hold different files)', async () => {
    const serve = globalThis.fetch;
    globalThis.fetch = (async (u: string | URL) => serve(String(u).replace('mem://other/', BASE))) as typeof fetch;
    const a = await loadRecordings(['standard'], BASE), b = await loadRecordings(['standard'], 'mem://other/');
    expect(a.version).toBe(b.version);
    expect(a.key).not.toBe(b.key);
    expect(a.key).toContain('1.0.0');
  });

  it('a catalogue whose files point anywhere but gm/ or kits/ is refused', async () => {
    const bad = JSON.parse(readFileSync(join(dir, 'catalog.json'), 'utf8'));
    bad.instruments['acoustic-grand-piano'].file = '../../elsewhere.sf3';
    globalThis.fetch = (async () => new Response(JSON.stringify(bad))) as typeof fetch;
    const err = await loadRecordings(['acoustic-grand-piano'], 'mem://bad/').catch((e: Error) => e);
    expect(String(err)).toMatch(/mem:\/\/bad\/catalog\.json is not the catalogue of recorded instruments/);
  });
});
