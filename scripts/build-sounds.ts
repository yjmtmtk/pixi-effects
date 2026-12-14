// Builds the `pixi-effects-sounds` package: GeneralUser GS 2.0.3 cut into one SF3 per General MIDI program and per drum kit
// (Ogg Vorbis q4), and catalog.json with each file's size, key range and the gain that matches its loudness to the synth voice it stands for.
//
//   npm run build:sounds -- [--out sounds] [--only acoustic-grand-piano,standard] [--quality 4]
//
// Needs ffmpeg (libvorbis). PE_SOUNDS_SOURCE=<a .sf2/.sf3> uses that file instead of downloading (the tests use a tiny bank).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import * as spessasynth from 'spessasynth_core';
import { AudioFiles, BasicSoundBank, SoundBankLoader, type BasicPreset } from 'spessasynth_core';
import { DRUM_KEYS, GM_NAMES, drumKey, RECORDED_KITS, SHARED_TO_RECORDED, recordingFamily, type RecordingFamily } from '../src/audio/music/catalog';
import { VOICES, setSampleRate, type Bus, type InstrumentName } from '../src/audio/music/instruments';
import { hitKit } from '../src/audio/music/kits';
import { rng } from '../src/audio/music/render';
import { measureLoudness } from '../src/audio/loudness';
import { RecordedTrack } from '../src/audio/music/recorded';

const SOURCE_URL = 'https://github.com/mrbumpy409/GeneralUser-GS/raw/97049183643d5fc5a9322a69c5b09efb667c6c3a/GeneralUser-GS.sf2';
const SOURCE_SHA256 = '9575028c7a1f589f5770fccc8cff2734566af40cd26ed836944e9a5152688cfe';
const SR = 48000;
/** Where ffmpeg reads and writes one sample at a time. */
const scratch = mkdtempSync(join(tmpdir(), 'pe-sounds-build-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
const FAMILY_REFERENCE: Record<RecordingFamily, InstrumentName> = { keyboard: 'piano', guitar: 'guitar', bass: 'bass', strings: 'strings', wind: 'flute', brass: 'brass', other: 'piano' };

interface Entry { file: string; program: number; bytes: number; gain: number }
interface Catalog {
  version: string;
  source: { name: 'GeneralUser GS'; version: '2.0.3'; sha256: string };
  instruments: Record<string, Entry & { family: string; low: number; high: number }>;
  kits: Record<string, Entry>;
}

const arg = (name: string, fallback: string): string => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : fallback; };
const root = resolve(__dirname, '..');
const out = resolve(root, arg('out', 'sounds'));
const quality = arg('quality', '4');
const only = arg('only', '') ? new Set(arg('only', '').split(',')) : null;

/** The source SoundFont's bytes: PE_SOUNDS_SOURCE, else the pinned GeneralUser GS (downloaded once into .cache, its hash checked). */
async function source(): Promise<{ bytes: Uint8Array; sha256: string }> {
  const given = process.env.PE_SOUNDS_SOURCE;
  if (given) { const bytes = new Uint8Array(readFileSync(given)); return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') }; }
  const cached = join(root, '.cache/GeneralUser-GS.sf2');
  if (!existsSync(cached)) {
    mkdirSync(dirname(cached), { recursive: true });
    const res = await fetch(SOURCE_URL);
    if (!res.ok) throw new Error(`could not download ${SOURCE_URL}: HTTP ${res.status}`);
    writeFileSync(cached, new Uint8Array(await res.arrayBuffer()));
  }
  const bytes = new Uint8Array(readFileSync(cached));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== SOURCE_SHA256) throw new Error(`${cached}: sha256 ${sha256}, expected ${SOURCE_SHA256} (delete it to download again)`);
  return { bytes, sha256 };
}

const findPreset = (bank: BasicSoundBank, program: number, kit: boolean): BasicPreset | undefined =>
  bank.presets.find(p => (kit ? p.isGMGSDrum : !p.isGMGSDrum && p.bankMSB === 0 && p.bankLSB === 0) && p.program === program);

/** The keys a preset's zones cover (an absent range is the whole keyboard). */
function keyRange(p: BasicPreset): { low: number; high: number } {
  let low = 127, high = 0;
  const lo = (r: { min: number; max: number }) => (r.min < 0 ? 0 : r.min), hi = (r: { min: number; max: number }) => (r.max < 0 ? 127 : r.max);
  for (const pz of p.zones) for (const iz of pz.instrument.zones) {
    const a = Math.max(lo(pz.keyRange), lo(iz.keyRange)), b = Math.min(hi(pz.keyRange), hi(iz.keyRange));
    if (a <= b) { low = Math.min(low, a); high = Math.max(high, b); }
  }
  return low <= high ? { low, high } : { low: 0, high: 127 };
}

/** The keys a preset has a sample on. */
function coveredKeys(p: BasicPreset): Set<number> {
  const keys = new Set<number>();
  const lo = (r: { min: number; max: number }) => (r.min < 0 ? 0 : r.min), hi = (r: { min: number; max: number }) => (r.max < 0 ? 127 : r.max);
  for (const pz of p.zones) for (const iz of pz.instrument.zones) {
    for (let k = Math.max(lo(pz.keyRange), lo(iz.keyRange)); k <= Math.min(hi(pz.keyRange), hi(iz.keyRange)); k++) keys.add(k);
  }
  return keys;
}

/** One preset alone, every sample compressed to Ogg Vorbis, as SF3 bytes. */
function cut(bytes: Uint8Array, program: number, kit: boolean): Uint8Array | null {
  const bank = SoundBankLoader.fromArrayBuffer(bytes.slice().buffer);
  const preset = findPreset(bank, program, kit);
  if (!preset) return null;
  const all = new Map<number, Set<number>>();
  const vels = new Set<number>(); for (let v = 1; v < 128; v++) vels.add(v);
  for (let k = 0; k < 128; k++) all.set(k, vels);
  bank.trim(new Map([[preset, all]]));
  for (const s of bank.samples) {
    if (s.sampleRate === 0 || s.sampleLength < 2 || AudioFiles.isCompressed(s.getRawData())) continue;   // already Ogg (an SF3 source): kept as it is
    const pcm = s.getAudioData();
    // through files, not pipes: fed through stdin, ffmpeg sometimes waited for ever on a sample (the first full builds hung there)
    const raw = join(scratch, 'in.f32'), ogg = join(scratch, 'out.ogg');
    writeFileSync(raw, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    execFileSync('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-f', 'f32le', '-ar', String(s.sampleRate), '-ac', '1', '-i', raw,
      '-c:a', 'libvorbis', '-q:a', quality, '-fflags', '+bitexact', '-flags:a', '+bitexact', '-f', 'ogg', ogg], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 120_000 });
    s.setRawData(new Uint8Array(readFileSync(ogg)), s.sampleLength);
  }
  return new Uint8Array(bank.writeSF3());
}

interface Hit { key: number; at: number; len: number; vel: number }
/** Notes played through a bank (no reverb or chorus: the score's own effects come after), as a stereo bus. */
/** The phrase through the recording, played the way a score plays it (RecordedTrack: velocity curve, kits ring out). */
async function playRecorded(sf3: Uint8Array, program: number, kit: boolean, hits: Hit[], seconds: number): Promise<Bus> {
  await BasicSoundBank.ready;
  const bank = SoundBankLoader.fromArrayBuffer(sf3.slice().buffer);
  const n = Math.round(seconds * SR), bus: Bus = { L: new Float32Array(n), R: new Float32Array(n) };
  const track = new RecordedTrack(spessasynth, { bank, program, kit, gain: 1, low: 0, high: 127 }, SR);
  for (const h of hits) track.note(h.key, Math.round(h.at * SR), Math.round(h.len * SR), h.vel);
  track.renderInto(bus);
  return bus;
}

const lufs = (b: Bus): number => measureLoudness([b.L, b.R], SR).integratedLufs ?? -70;

/** The same phrase through the reference synth voice (or the synth acoustic kit). */
function playSynth(ref: InstrumentName | 'kit', hits: Hit[], seconds: number, kinds: string[] = []): Bus {
  setSampleRate(SR);
  const n = Math.round(seconds * SR), bus: Bus = { L: new Float32Array(n), R: new Float32Array(n) };
  const rnd = rng(1);
  hits.forEach((h, i) => {
    if (ref === 'kit') hitKit('acoustic', kinds[i] as never, h.vel, bus, Math.round(h.at * SR), rnd);
    else VOICES[ref](h.key, h.len, h.vel, bus, Math.round(h.at * SR), rnd, {});
  });
  return bus;
}

async function main(): Promise<void> {
  const src = await source();
  const pkg = JSON.parse(readFileSync(join(root, 'sounds/package.json'), 'utf8')) as { version: string };
  const catalog: Catalog = { version: pkg.version, source: { name: 'GeneralUser GS', version: '2.0.3', sha256: src.sha256 }, instruments: {}, kits: {} };
  const reverse = new Map(Object.entries(SHARED_TO_RECORDED).map(([k, v]) => [v, k as InstrumentName]));
  // a whole build starts from empty folders, so a recording renamed or dropped since the last build does not ship again
  if (!only) for (const dir of ['gm', 'kits']) rmSync(join(out, dir), { recursive: true, force: true });
  mkdirSync(join(out, 'gm'), { recursive: true }); mkdirSync(join(out, 'kits'), { recursive: true });
  for (const [program, name] of GM_NAMES.entries()) {
    if (only && !only.has(name)) continue;
    const sf3 = cut(src.bytes, program, false);
    if (!sf3) { console.warn(`no preset for ${name} (program ${program}) in the source: skipped`); continue; }
    const bank = SoundBankLoader.fromArrayBuffer(sf3.slice().buffer);
    const { low, high } = keyRange(findPreset(bank, program, false)!);
    const center = Math.max(low + 12, Math.min(high - 12, 60));
    const keys = [-12, 0, 12].flatMap(o => [0, 4, 7].map(i => center + o + i)).filter(k => k >= low && k <= high && k >= 24 && k <= 96);
    const hits = keys.map((key, i) => ({ key, at: i * 0.5, len: 0.45, vel: 0.8 }));
    const seconds = hits.length * 0.5 + 1.5;
    const ref = reverse.get(name) ?? FAMILY_REFERENCE[recordingFamily(name)];
    const synthBus = playSynth(ref, hits, seconds), recBus = await playRecorded(sf3, program, false, hits, seconds);
    const gain = Math.round(10 ** ((lufs(synthBus) - lufs(recBus)) / 20) * 1e4) / 1e4;
    const file = `gm/${name}.sf3`;
    writeFileSync(join(out, file), sf3);
    catalog.instruments[name] = { file, program, family: recordingFamily(name), bytes: sf3.length, low, high, gain };
    console.log(`${file}  ${(sf3.length / 1e6).toFixed(2)} MB  keys ${low}-${high}  gain ${gain}`);
  }
  for (const [name, program] of Object.entries(RECORDED_KITS)) {
    if (only && !only.has(name)) continue;
    const sf3 = cut(src.bytes, program, true);
    if (!sf3) { console.warn(`no drum kit ${name} (program ${program}) in the source: skipped`); continue; }
    // every drum a score can name must strike a sample of this kit (the orchestra kit keeps its hi-hats and cymbal on other keys)
    const covered = coveredKeys(findPreset(SoundBankLoader.fromArrayBuffer(sf3.slice().buffer), program, true)!);
    const silent = Object.keys(DRUM_KEYS).filter(kind => !covered.has(drumKey(name, kind)));
    if (silent.length) throw new Error(`kits/${name}: no sample on the key of ${silent.map(k => `${k} (${drumKey(name, k)})`).join(', ')}: map it in catalog.ts (KIT_KEYS)`);
    const kinds = ['kick', 'snare', 'hat', 'crash', 'kick', 'snare', 'hat', 'snare'];
    const hits = kinds.map((k, i) => ({ key: drumKey(name, k), at: i * 0.5, len: 0.25, vel: 0.8 }));
    const seconds = hits.length * 0.5 + 2;
    const gain = Math.round(10 ** ((lufs(playSynth('kit', hits, seconds, kinds)) - lufs(await playRecorded(sf3, program, true, hits, seconds))) / 20) * 1e4) / 1e4;
    const file = `kits/${name}.sf3`;
    writeFileSync(join(out, file), sf3);
    catalog.kits[name] = { file, program, bytes: sf3.length, gain };
    console.log(`${file}  ${(sf3.length / 1e6).toFixed(2)} MB  gain ${gain}`);
  }
  writeFileSync(join(out, 'catalog.json'), JSON.stringify(catalog, null, 1) + '\n');
  const total = [...Object.values(catalog.instruments), ...Object.values(catalog.kits)].reduce((s, e) => s + e.bytes, 0);
  console.log(`${Object.keys(catalog.instruments).length} instruments, ${Object.keys(catalog.kits).length} kits, ${(total / 1e6).toFixed(1)} MB in ${out}`);
}

main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
