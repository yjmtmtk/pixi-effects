# Recorded instruments for `music` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a `music` score can play recorded General MIDI instruments (one switch `sound: 'recorded'`, or catalogue names per track), downloaded per instrument from a new `pixi-effects-sounds` package, while every score written today renders the same samples.

**Architecture:** the catalogue (names, map from synth names, kits) is data in `src/audio/music/catalog.ts`. Resolving marks each track and drum section with the recording it plays. Before the synchronous renderer runs, the loader fetches the needed SF3 files and `spessasynth_core`; the renderer draws the same notes (same `rnd` draws) and, for a recorded track, renders them through `spessasynth_core` into the scratch bus, after which the existing effect chain and mix run unchanged. A build script makes the sounds package from GeneralUser GS 2.0.3.

**Tech Stack:** TypeScript, vitest, tsup, `spessasynth_core` 4.4.x (Apache-2.0), ffmpeg (libvorbis) for the build script only, GitHub Actions trusted publishing.

**Spec:** `docs/superpowers/specs/2026-12-14-recorded-instruments-design.md` (read it first). Spike scripts that already work: `.superpowers/recorded-instruments-spike/` (`sf.mjs` events → SMF → render, `sizes.mjs` SF3 compression per preset, `trim.mjs`, `quality.mjs`, `ours.ts` render our synth in Node with vite-node).

## Global Constraints

- The API is frozen at 1.0: additive only. A score with no `sound: 'recorded'` and no catalogue name renders bit-identical samples to 1.7.0 and imports nothing new.
- `sound` defaults to `'synth'`. Values: `'synth' | 'recorded'`, on `music` and on a track.
- Catalogue: the 128 GM programs in lowercase kebab case and 8 kits: `standard`, `room`, `power`, `electronic`, `tr-808`, `jazz`, `brush`, `orchestra`.
- Sound files: npm package `pixi-effects-sounds`, one SF3 per instrument and per kit, Ogg Vorbis q4, plus `catalog.json`; default base URL `https://cdn.jsdelivr.net/npm/pixi-effects-sounds@<SOUNDS_VERSION>/`, pinned.
- A recording that fails to load stops init with a sentence (which file, from where, what to do); never a silent fallback.
- Determinism: bit-identical within one engine (run to run, playback vs export); across Chrome/WebKit/Firefox within a tolerance no looser than today's synth measures.
- Licence: GeneralUser GS v2.0 text and credit ship in the sounds package. npm `min-release-age` is respected, never bypassed.
- Docs, code and commits in English; every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Nothing is pushed, tagged or published without the owner's go (Task 10).
- Version: 1.8.0. `docs/api-surface.txt` regenerated with `node scripts/api-surface.mjs --write`; docs generated with `npm run build:ai`.

## Review Focus

1. A recording that cannot load (offline, wrong `sounds` folder, a typo in the folder, CDN down) → init stops and the message names the file, the URL and `pixi-effects sounds fetch` / `init({ sounds })`. Test in Task 6.
2. Notes outside an instrument's recorded key range (a `violin` at `c2`, `transpose: -24`) → one warning when the score is read, naming the track and the range; no silent missing notes. Test in Task 2.
3. `loop: true` (and a layer longer than the score) with recorded tracks → every repeat plays the recorded notes, not only the first. Test in Task 5.
4. A recorded track with `sidechain` under a recorded kit's kick → it ducks at the recorded kicks (the kick list includes them). Test in Task 5.
5. Two movies on one page, or `setVars` rebuilding, with the same instruments → each file is fetched once per base URL; destroying one movie does not break the other's music. Test in Task 6.

---

### Task 1: The catalogue (names, map, kits)

**Files:**
- Create: `src/audio/music/catalog.ts`
- Test: `tests/audio/musicCatalog.test.ts`

**Interfaces:**
- Produces:
  - `GM_NAMES: readonly string[]` (128, index = GM program 0–127, e.g. `GM_NAMES[0] === 'acoustic-grand-piano'`, `[24] 'acoustic-guitar-nylon'`, `[27] 'electric-guitar-clean'`, `[29] 'overdriven-guitar'`, `[30] 'distortion-guitar'`, `[33] 'electric-bass-finger'`, `[48] 'string-ensemble-1'`, `[52] 'choir-aahs'`, `[61] 'brass-section'`, `[73] 'flute'`, `[12] 'marimba'`, `[10] 'music-box'`, `[14] 'tubular-bells'`, `[16] 'drawbar-organ'`, `[4] 'electric-piano-1'`).
  - `RECORDED_KITS: Record<string, number>` (kit name → GS drum program: `standard 0, room 8, power 16, electronic 24, 'tr-808' 25, jazz 32, brush 40, orchestra 48`).
  - `SHARED_TO_RECORDED: Partial<Record<InstrumentName, string>>` — the spec's table (`piano → acoustic-grand-piano`, `keys → electric-piano-1`, `organ → drawbar-organ`, `pluck → acoustic-guitar-nylon`, `guitar → electric-guitar-clean`, `bass → electric-bass-finger`, `strings → string-ensemble-1`, `brass → brass-section`, `choir → choir-aahs`, `flute → flute`, `marimba → marimba`, `bell → tubular-bells`, `musicbox → music-box`); `pad, lead, saw, supersaw, square, sub, 808` absent (they stay synth).
  - `GUITAR_DRIVE_RECORDING = 'distortion-guitar'`, `GUITAR_DRIVE_THRESHOLD = 0.5` (both revisited in Task 9).
  - `KIT_TO_RECORDED: Partial<Record<KitName, string>>` = `{ acoustic: 'standard', '808': 'tr-808', classic: 'standard' }` (`lofi`, `chip` absent).
  - `RECORDED_ALIASES: Record<string, string>` (silent: `grand-piano`, `piano-grand`, `nylon-guitar`, `steel-guitar`, `clean-guitar`, `finger-bass`, `pick-bass`, `fretless-bass`, `sax` → `alto-sax`, `string-ensemble` → `string-ensemble-1`, `epiano` is NOT here: it stays the synth alias for `keys`).
  - `isCatalogName(name: string): boolean`; `catalogName(name: string): string | null` (exact or silent alias); `suggestCatalog(name: string): string | null` (nearest, for did-you-mean); `recordingFamily(name: string): 'keyboard' | 'guitar' | 'bass' | 'strings' | 'wind' | 'brass' | 'other'` (by GM program ranges 0–23 keyboard, 24–31 guitar, 32–39 bass, 40–55 strings, 56–63 brass, 64–79 wind, rest other).

- [ ] **Step 1: Write the failing tests** in `tests/audio/musicCatalog.test.ts`: `GM_NAMES.length === 128` and every name matches `/^[a-z0-9]+(-[a-z0-9]+)*$/` and is unique; the program indexes listed above; `Object.keys(RECORDED_KITS)` equals the 8 kit names; every `SHARED_TO_RECORDED` value is in `GM_NAMES`; `catalogName('grand-piano') === 'acoustic-grand-piano'`, `catalogName('violin') === 'violin'`, `catalogName('supersaw') === null`; `suggestCatalog('accoustic-guitar-nylon') === 'acoustic-guitar-nylon'`; `recordingFamily('cello') === 'strings'`.
- [ ] **Step 2: Run** `npx vitest run tests/audio/musicCatalog.test.ts` — expected FAIL (module missing).
- [ ] **Step 3: Implement** `src/audio/music/catalog.ts` (data and the four functions; `suggestCatalog` uses the existing `suggestName` helper that `resolve.ts` imports).
- [ ] **Step 4: Run** the test — expected PASS.
- [ ] **Step 5: Commit** `feat(music): the catalogue of recorded instruments and kits`.

### Task 2: Resolving `sound` and catalogue names

**Files:**
- Modify: `src/audio/music/resolve.ts` (OPTION_KEYS, TRACK_KEYS, `ResolvedTrack`, `ResolvedDrums`, `ResolvedMusic`, the track and kit loops, `INSTRUMENT_ALIASES`, `KIT_ALIASES`, `musicKey`), `src/audio/music/events.ts` (`MusicTrackEvents`, `MusicSummary`), `src/types.ts` (the `MusicOptions` / track types: `sound?: 'synth' | 'recorded'`, `inst` widened to `InstrumentName | string`)
- Test: `tests/audio/music.test.ts`, `tests/audio/musicEvents.test.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `ResolvedTrack.recording: string | null` (catalogue name the track plays, or null = synth) and `ResolvedTrack.inst: InstrumentName | null` (null only when `recording` is set and the name has no synth voice).
  - `ResolvedTrack.recordingNote: string | null` (read-back text, e.g. `"distortion-guitar (drive chose it)"`).
  - `ResolvedDrums.recordedKit: string | null`.
  - `ResolvedMusic.sound: 'synth' | 'recorded'`.
  - `musicRecordings(m: ResolvedMusic): string[]` — sorted unique catalogue names (instruments and kits) the score needs; `[]` for a synth-only score. Exported from `src/audio/music/index.ts`.
  - `musicKey(m, length, loop, soundsVersion?: string)` — unchanged output when `musicRecordings(m)` is empty; otherwise includes the recordings and `soundsVersion`.
  - `MusicTrackEvents.sound: 'synth' | 'recorded'` and `.recording: string | null`; `MusicSummary.tracks[].recording: string | null`, `MusicSummary.drums[].recordedKit: string | null`, `MusicSummary.recordings: string[]`.

Rules (from the spec): shared names follow the track's `sound`, else the score's; a catalogue name or silent alias is recorded wherever written; `guitar` under `'recorded'` with `drive >= GUITAR_DRIVE_THRESHOLD` plays `GUITAR_DRIVE_RECORDING` and its `drive` becomes 0 (read-back note says so); a shared name with no recording under `'recorded'` stays synth (read-back says `synth`); kit names in `RECORDED_KITS` are recorded wherever written, existing kits map through `KIT_TO_RECORDED` under `'recorded'`; `glide`, `attack`, `release`, `ring` on a recorded track warn once and are ignored; words that become catalogue names are removed from `INSTRUMENT_ALIASES` / `KIT_ALIASES` (`violin`, `viola`, `cello`, `trumpet`, `trombone`, `tuba`, `recorder`, `piccolo`, `shakuhachi`, `music-box`, `standard`, `electronic`, `tr-808`, `jazz`, …: every alias key that `catalogName` accepts). Key-range check: the per-instrument range lives in the sounds catalogue (Task 3), so resolving only checks pitches against the GM-wide 0–127; the range warning is emitted by the loader once the catalogue is known (Task 4).

- [ ] **Step 1: Write the failing tests** (in `tests/audio/music.test.ts`, a new `describe('recorded instruments: resolving')`):
  - `resolveMusic({ bpm: 100, tracks: [{ inst: 'piano', notes: 'c4' }] })` → `tracks[0].recording === null`, `musicRecordings(m)` `[]`, and `musicKey` equal to the value computed by the 1.7.0 code for the same score (hard-code the string from running it before the change).
  - `sound: 'recorded'` with `piano`, `supersaw`, `guitar` (drive 0.7), kit `acoustic` → recordings `acoustic-grand-piano`, `null` (synth), `distortion-guitar` with `drive === 0`, `recordedKit === 'standard'`; `musicRecordings` `['acoustic-grand-piano', 'distortion-guitar', 'standard']`.
  - track `{ inst: 'cello', notes: 'c3' }` with no `sound` → `recording === 'cello'`, no warning (today it warned); `kit: 'jazz'` → `recordedKit === 'jazz'`, no warning.
  - track override: `sound: 'recorded'` score, track `{ inst: 'piano', sound: 'synth' }` → `recording === null`.
  - `sound: 'live'` → one warning naming `'synth'` and `'recorded'`, synth used.
  - `{ inst: 'violin', glide: 0.05 }` → one warning that `glide` is ignored on a recording.
  - `{ inst: 'accoustic-guitar-nylon' }` → warning with `did you mean "acoustic-guitar-nylon"`, track skipped.
  - `musicEvents` reports `sound` and `recording` per track; `summarizeMusic(m).recordings` equals `musicRecordings(m)`.
- [ ] **Step 2: Run** `npx vitest run tests/audio/music.test.ts tests/audio/musicEvents.test.ts` — expected FAIL on the new cases only.
- [ ] **Step 3: Implement** in `resolve.ts` and `events.ts` (types in `src/types.ts`).
- [ ] **Step 4: Run** `npm run test:fast` — expected PASS, every existing music test unchanged.
- [ ] **Step 5: Commit** `feat(music): sound: 'recorded' and catalogue names in the score`.

### Task 3: The sounds package and its build

**Files:**
- Create: `sounds/package.json` (`"name": "pixi-effects-sounds"`, `"version": "1.0.0"`, `"license": "SEE LICENSE IN LICENSE"`, `"files": ["gm", "kits", "catalog.json", "LICENSE", "README.md"]`, repository pointing at this repo's `sounds/` directory), `sounds/README.md` (what it is, credit, how pixi-effects uses it), `sounds/LICENSE` (GeneralUser GS v2.0 licence text verbatim, plus a line that the packaging is by pixi-effects), `scripts/build-sounds.ts`, `tests/audio/assets/tiny-bank/` (the test bank, committed, see Step 4), `.gitignore` entries `sounds/gm/`, `sounds/kits/`, `sounds/catalog.json`, `.cache/`
- Modify: `package.json` (devDependency `spessasynth_core` for the build and tests; script `"build:sounds": "vite-node scripts/build-sounds.ts"`)
- Test: `tests/audio/buildSounds.test.ts`

**Interfaces:**
- Consumes: Task 1 (`GM_NAMES`, `RECORDED_KITS`, `SHARED_TO_RECORDED`, `recordingFamily`), `measureLoudness` from `src/audio/loudness.ts`, `resolveMusic`/`renderMusic` from `src/audio/music`.
- Produces: files `gm/<name>.sf3`, `kits/<name>.sf3` and `catalog.json` with this shape (later tasks read it):

```ts
interface SoundsCatalog {
  version: string;                         // the package version
  source: { name: 'GeneralUser GS'; version: '2.0.3'; sha256: string };
  instruments: Record<string, { file: string; program: number; family: string; bytes: number; low: number; high: number; gain: number }>;
  kits: Record<string, { file: string; program: number; bytes: number; gain: number }>;
}
```

  `low`/`high` = the MIDI key range the preset's zones cover; `gain` = linear factor applied to the recording before the effect chain.
- CLI: `vite-node scripts/build-sounds.ts [--out sounds] [--only name,name] [--quality 4]`.

Build steps the script does: download `GeneralUser-GS.sf2` from `https://github.com/mrbumpy409/GeneralUser-GS/raw/<pinned commit>/GeneralUser-GS.sf2` into `.cache/` (reuse when present), check its sha256 against the constant in the script (fail with the expected and got hashes); for each GM program and kit: load the bank, `trim` it to that one preset (program/bank 0, kits bank 128), compress every sample with `ffmpeg -c:a libvorbis -q:a 4` (as `.superpowers/recorded-instruments-spike/sizes.mjs`), `writeSF3()`; measure `gain`: render a fixed phrase (for an instrument: `c` `e` `g` in three octaves inside its range at velocity 0.8, 0.5 s each; for a kit: kick, snare, hat, crash) through the bank and through the reference synth voice (the shared name mapped to it, else the family reference from the spec: keyboard `piano`, guitar `guitar`, bass `bass`, strings `strings`, wind `flute`, brass `brass`, other `piano`; kits against the synth `acoustic` kit), integrated loudness by `measureLoudness`, `gain = 10 ** ((synthLufs - recordedLufs) / 20)`, rounded to 4 decimals.

- [ ] **Step 1: Write the failing test** `tests/audio/buildSounds.test.ts` (skipped when `ffmpeg` is not on PATH, `it.skipIf`): run the build with `--only acoustic-grand-piano,standard --out <tmp>` against the committed tiny bank via `PE_SOUNDS_SOURCE=<tests/audio/assets/tiny-bank/source.sf2>` (the script reads that env var instead of downloading, and skips the hash check when it is set) → `catalog.json` parses to the shape above; `gm/acoustic-grand-piano.sf3` exists and starts with `RIFF` and contains `sfbk`; `instruments['acoustic-grand-piano'].gain` is finite and between 0.05 and 20; `kits.standard.program === 0`; running it twice gives identical bytes.
- [ ] **Step 2: Run** `npx vitest run tests/audio/buildSounds.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** `scripts/build-sounds.ts` and the `sounds/` files.
- [ ] **Step 4: Make the tiny test bank:** from GeneralUser GS, keep program 0 (piano) and drum program 0 (standard kit) trimmed to keys 36–84 and the drum keys of the ten drum names; write `tests/audio/assets/tiny-bank/source.sf2` (keep it under 1.5 MB; GeneralUser GS's licence allows redistribution), and run the build with `--only acoustic-grand-piano,standard --out tests/audio/assets/tiny-bank/sounds` to commit a ready `sounds/` tree for the renderer tests. Add a `README.md` there saying how it was made.
- [ ] **Step 5: Run** the test — expected PASS. Run the full build once locally (`npm run build:sounds`) and record the total size and the five largest files in the commit message (expected near 7.6 MB in all).
- [ ] **Step 6: Commit** `feat(sounds): the pixi-effects-sounds package and its build from GeneralUser GS`.

### Task 4: Loading recordings and the player module

**Files:**
- Create: `src/audio/music/sounds.ts`
- Modify: `src/index.ts` (export `useSpessasynth`, type `SpessasynthSource`), `src/audio/music/sounds.ts` itself holds `export const SOUNDS_VERSION = '1.0.0'` (bumped by the release routine like the other pins; add it to the pin list in `scripts/post-publish-check.mjs`), `tsup.config.ts` (`spessasynth_core` external), `package.json` (`spessasynth_core` moves to `dependencies`, like `mediabunny`)
- Test: `tests/audio/musicSounds.test.ts`

**Interfaces:**
- Consumes: Task 2 (`musicRecordings`), Task 3 (`SoundsCatalog`, files).
- Produces:
  - `useSpessasynth(from: SpessasynthSource): void` — same contract and wording style as `useMediabunny` (module, URL, or function returning the module; bare `'spessasynth_core'` import by default).
  - `DEFAULT_SOUNDS = \`https://cdn.jsdelivr.net/npm/pixi-effects-sounds@${SOUNDS_VERSION}/\``.
  - `loadRecordings(names: string[], base: string = DEFAULT_SOUNDS, warn?: (m: string) => void): Promise<Recordings>` where `Recordings = { version: string; get(name: string): { bank: unknown /* BasicSoundBank */; program: number; kit: boolean; gain: number; low: number; high: number } }`. Fetches `catalog.json` once per base and each file once per base (a module-level cache keyed by base + name; a failed fetch is not cached). `names` empty → resolves without importing the player.
  - `loadedPlayer(): unknown` — the `spessasynth_core` module once `loadRecordings` has loaded it (throws if called before).
  - `checkRanges(m: ResolvedMusic, rec: Recordings, warn): void` — one warning per recorded track with pitches outside `low..high`: `pixi-effects: music track N (violin): notes below g3 (55) are outside the recording's range g3–c7; they are silent` (exact format: track index and name, the lowest/highest offending note name, the range as note names).
  - Errors (thrown, init stops): `pixi-effects: could not load the recording "<name>" from <url> (<reason>). Recorded instruments are downloaded when a score uses them: check the network, or save them next to the page with \`npx pixi-effects sounds fetch <page.html>\` and pass init({ sounds: './sounds/' }).` and, for a name missing from the catalogue, `… "<name>" is not in pixi-effects-sounds <version>`.

- [ ] **Step 1: Write the failing tests** (`tests/audio/musicSounds.test.ts`, node environment, `fetch` served from `tests/audio/assets/tiny-bank/sounds` by a stub): `loadRecordings([])` does not import the player (spy on the module source); loading `['acoustic-grand-piano','standard']` fetches `catalog.json` once and each file once even when called twice concurrently; `get('standard').kit === true`; a 404 rejects with the sentence above containing the URL and `sounds fetch`; after a failure a second call fetches again; `checkRanges` warns with the exact format for a note below `low`.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement** `src/audio/music/sounds.ts` (pattern: `src/core/mediabunny.ts`).
- [ ] **Step 4: Run** `npx vitest run tests/audio/musicSounds.test.ts` and `npm run build` — expected PASS, `dist/index.js` does not contain the string `spessasynth` except in the bare import specifier (check with `grep -c`), and its size is within 2 KB of 1.7.0's (`git stash`-free: compare with `npm pack pixi-effects@1.7.0 --dry-run` sizes or the jsDelivr file).
- [ ] **Step 5: Commit** `feat(music): load recorded instruments on demand (useSpessasynth, sounds base URL)`.

### Task 5: Rendering recorded tracks and kits

**Files:**
- Create: `src/audio/music/recorded.ts`
- Modify: `src/audio/music/render.ts` (`renderMusic`, `renderMusicAsync`, `renderMusicSteps` take an optional `recordings?: Recordings`; the track loop and the drum loop)
- Test: `tests/audio/musicRecorded.test.ts`

**Interfaces:**
- Consumes: Task 2 (`ResolvedTrack.recording`, `ResolvedDrums.recordedKit`), Task 4 (`Recordings`, the loaded player module via a `loadedPlayer()` accessor exported from `sounds.ts`).
- Produces:
  - `renderMusic(m, sampleRate, length, loop = false, recordings?: Recordings)` and the same extra parameter on `renderMusicAsync` (after `loop`, before `pace`). Without `recordings` and with a score that needs none, behaviour and samples are unchanged. A score that needs recordings and gets none throws `pixi-effects: this score uses recorded instruments (<names>); load them first`.
  - `class RecordedTrack { constructor(player, entry, sampleRate, kit: boolean); note(midi: number, startSample: number, lengthSamples: number, velocity: number): void; renderInto(bus: Bus): void }` in `recorded.ts`: collects notes, then renders them with one `SpessaSynthProcessor` (reverb and chorus off, `autoAllocateVoices`, program or drum kit on channel 0 / 9), calling `noteOn`/`noteOff` at the exact sample by processing in blocks split at event boundaries (block ≤ 128 samples), and adds `gain ×` the result into the bus.
  - `VELOCITY_CURVE(v: number): number` — MIDI 1–127 from 0–1; start with `Math.round(1 + 126 * v ** 1.2)` (Task 9 may change the exponent).

In `renderMusicSteps`: for a track with `recording`, every note computes `t0`, `vel`, `lenSec`, strum and swing exactly as now (same `rnd()` calls in the same order), then calls `RecordedTrack.note(...)` instead of `inst(...)`; after the loop `renderInto(scratch)`; the effect chain, sidechain deferral and `mixTrack` follow unchanged. For drum sections with `recordedKit`, hits go to one `RecordedTrack` per kit (GM keys: kick 36, snare 38, hat 42, openhat 46, clap 39, rim 37, tom 45, crash 49, shaker 70, sleigh 83), kick times are pushed to `kicks` as now, and the result is added to the drum bus before `drumVol`. `glide` is already 0 for recorded tracks (Task 2).

- [ ] **Step 1: Write the failing tests** (`tests/audio/musicRecorded.test.ts`, using the tiny bank from disk through `loadRecordings` with a file `fetch` stub):
  - a synth-only score: `renderMusic(m, 48000, len)` equals the 1.7.0 output (sha256 of the Float32 bytes, hard-coded from a run before the change, for one score with drums, swing, sidechain and `vol` points).
  - the same recorded score rendered twice → identical samples.
  - `rnd` alignment: a score with a synth `bass` track and a `piano` track; switching only the piano to `sound: 'recorded'` leaves the bass's contribution identical (render the bass alone by giving the piano `vol: 0` in both, compare).
  - a recorded `piano` with `pan: -1` → right channel energy < 1% of left; with `vol: [[0, 0], [8, 1]]` → first beat RMS < 10% of beat 7's.
  - Review Focus 3: `loop: true`, length = 3 × the score → RMS of each repeat within 1 dB of the first.
  - Review Focus 4: recorded kit `standard` with a kick on every beat and a recorded `string-ensemble-1` track with `sidechain: 0.8` → level 20 ms after each kick at least 6 dB below the level 20 ms before it.
  - a recorded score without `recordings` → throws the sentence above.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement** `recorded.ts` and the render changes.
- [ ] **Step 4: Run** `npx vitest run tests/audio` — expected PASS, all existing music tests unchanged.
- [ ] **Step 5: Commit** `feat(music): render recorded tracks and kits through the same effect chain`.

### Task 6: Wiring into the movie, musicBuffer and musicEnvelope

**Files:**
- Modify: `src/sequences/Audio.ts` (music branch: `musicRecordings` → `loadRecordings(names, movie sounds base)` → `checkRanges` → pass to `renderMusic*`; `musicKey` gets `rec.version`), `src/core/Movie.ts` (`MovieOptions.sounds?: string` next to `imageMemory`: `init({ sounds })`, a base URL or folder resolved against `document.baseURI`), `src/audio/musicBuffer.ts` and `src/audio/musicEnvelope.ts` (options gain `sounds?: string`; load before render), `src/types.ts`
- Create: `tests/films/music-recorded.html`, `tests/films/music-recorded.test.ts`, film assets reuse `tests/audio/assets/tiny-bank/sounds`
- Test: the film, plus `tests/audio/musicBuffer.test.ts`

**Interfaces:**
- Consumes: Tasks 4–5.
- Produces: `init({ sounds })` (documented in Task 8); `musicBuffer(music, { sampleRate?, duration?, loop?, sounds? })`; `musicEnvelope(music, { …, sounds? })`.

The film page: a score with `sound: 'recorded'` (piano, bass, clean guitar, kit `standard`) whose instruments exist in the tiny bank, `init({ sounds: '../audio/assets/tiny-bank/sounds/' })`, and the importmap entry `"spessasynth_core": "/node_modules/spessasynth_core/dist/index.js"` (the films are served from the repository root).

- [ ] **Step 1: Write the failing film tests** (`tests/films/music-recorded.test.ts`, style of `music-range.test.ts`):
  - ready with no warnings; the exported wav has sound in every bar the score plays (peak > 0.01 per bar); integrated loudness within 2 LU of the same score with `sound: 'synth'` (the gains of Task 3 keep the balance).
  - two loads export identical wav bytes.
  - no network: the film works with request interception that fails every non-localhost request.
  - Review Focus 1: the same page with `sounds: './missing/'` → init rejects and the logged error contains `could not load the recording`, the URL and `sounds fetch`; no audio is exported.
  - Review Focus 5: a page with two movies using the same instruments → each `.sf3` requested once (count requests); destroying the first movie, the second still exports sound.
- [ ] **Step 2: Run** `npm run build && npx vitest run tests/films/music-recorded.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** the wiring.
- [ ] **Step 4: Run** the film and `npm run test:fast` — expected PASS. Then measure cross-engine: `node scripts/browsers.mjs` extended with this film's audio (sha256 per engine and the largest sample difference); record today's synth difference on `music-range` and assert the recorded film's difference is no larger (the tolerance from the spec).
- [ ] **Step 5: Commit** `feat(music): recorded instruments in movies, musicBuffer and musicEnvelope (init({ sounds }))`.

### Task 7: Tools: `sounds list`, `sounds fetch`, and the `check` read-back

**Files:**
- Create: `ai/tools/sounds.mjs`
- Modify: `ai/tools/pixi-effects.mjs` (`TOOLS.sounds = 'sounds.mjs'`, usage line `sounds list [word] | sounds fetch <page.html | names…> [--out dir]   recorded instruments for music`), `ai/tools/check.mjs` (music block: per track ` recorded acoustic-grand-piano` / ` synth`, the `recordingNote`, kits, and one line `downloads  <n> recordings, <MB> MB from <base>` when there are any), `ai/tools/lookup.mjs` (`help instruments` points at `sounds list`)
- Test: `tests/tools/sounds.test.ts`, `tests/tools/check.test.ts` (or the file holding the music read-back tests)

**Interfaces:**
- Consumes: Task 1 (`GM_NAMES`, `RECORDED_KITS`), Task 3 (`catalog.json`), Task 2 (`MusicSummary.recordings`), check's existing `serve` and page-loading code.
- Produces:
  - `sounds list [word]`: reads `catalog.json` from the pinned CDN (or `--from <dir>`), prints families with name and size, `word` filters by substring; ends with the total.
  - `sounds fetch <page.html>`: loads the page with check's machinery, collects `summary.recordings` of every music layer, downloads `catalog.json` and those files into `<page dir>/sounds/` (or `--out`), prints the files with sizes and the exact line `init({ sounds: './sounds/' })`; `sounds fetch name name…` does the same without a page. Unknown names: exit 1 with did-you-mean.

- [ ] **Step 1: Write the failing tests:** `sounds list --from tests/audio/assets/tiny-bank/sounds piano` prints `acoustic-grand-piano` with its size and a total line; `sounds fetch acoustic-grand-piano --from tests/audio/assets/tiny-bank/sounds --out <tmp>` writes `catalog.json` and `gm/acoustic-grand-piano.sf3` and prints `init({ sounds: './sounds/' })`; `sounds fetch accoustic-grand-piano` exits 1 with `did you mean "acoustic-grand-piano"`; `check` on `tests/films/music-recorded.html` prints `recorded acoustic-grand-piano` and a `downloads` line.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run tests/tools` — expected PASS.
- [ ] **Step 5: Commit** `feat(tools): sounds list / sounds fetch and recordings in the check read-back`.

### Task 8: Docs, recipe, API surface, CHANGELOG

**Files:**
- Modify: `docs/dsl.md` (the `music` section: `sound`, catalogue names, the shared-name table, recorded kits, ignored options, offline use with `sounds fetch` and `init({ sounds })`, sizes), `docs/api.md` (`init({ sounds })`, `useSpessasynth`, `musicBuffer`/`musicEnvelope` `sounds`, `musicEvents` `sound`/`recording`), `skills/pixi-effects/reference/cheatsheet.md` (one line), `skills/pixi-effects/template.html` and `ai/chat-template.html` (importmap entry `"spessasynth_core": "https://cdn.jsdelivr.net/npm/spessasynth_core@<exact version>/+esm"`), the recipes source that holds `music-pop` (add `music-pop-recorded`: the same arrangement as the spike's `pop.json` with `sound: 'recorded'`), `CHANGELOG.md` (`## Unreleased`), `docs/api-surface.txt`, `llms-full.txt`
- Test: the existing doc tests (`npm run test:fast` covers api-surface and recipes)

- [ ] **Step 1: Write** the docs and recipe.
- [ ] **Step 2: Run** `node scripts/api-surface.mjs --write && npm run build:ai && npm run test:fast` — expected PASS; `node ai/tools/pixi-effects.mjs recipe music-pop-recorded` prints the recipe and `node ai/tools/pixi-effects.mjs check` on a page made from it reports no warnings.
- [ ] **Step 3: Commit** `docs: recorded instruments (sound: 'recorded', catalogue, sounds fetch)`.

### Task 9: Listening session with the owner (checkpoint)

**Files:**
- Create (not committed): `.superpowers/recorded-instruments-listen/` pages like the 2026-12-14 ones.
- Modify after the owner's answers: `src/audio/music/catalog.ts` (`SHARED_TO_RECORDED`, `GUITAR_DRIVE_*`, `KIT_TO_RECORDED`), `src/audio/music/recorded.ts` (`VELOCITY_CURVE`), and the tests that pin them.

- [ ] **Step 1: Build blind A/B pages** (loudness matched, answers behind a button) for: each shared name (synth vs its recording, one phrase each); `guitar` with `drive: 0.7` as `distortion-guitar` vs `overdriven-guitar` vs `electric-guitar-clean` + our drive; `classic` kit → `standard` vs `electronic`; `bell` → `tubular-bells` vs `glockenspiel`; velocity exponent 1.0 / 1.2 / 1.6 on a piano phrase with `,` and `!` marks; the pop recipe synth vs recorded.
- [ ] **Step 2: Stop and ask the owner** to listen; apply the choices, update the tests that pin the map, run `npm run test:changed`, commit `feat(music): the recorded map as chosen by ear`.

### Task 10: Publish (needs the owner's go)

- [ ] **Step 1:** `npm run release:check -- --full` on the finished branch — expected all green.
- [ ] **Step 2: Ask the owner for the go** to publish `pixi-effects-sounds` 1.0.0 and release pixi-effects 1.8.0 (push, tags, npm).
- [ ] **Step 3: First publish of the sounds package:** `npm run build:sounds` then `cd sounds && npm publish --access public` from this machine's npm login (yjmtmtk). If npm asks for a one-time password, stop and ask the owner to run that one command.
- [ ] **Step 4:** ask the owner to run `npm trust github pixi-effects-sounds --repo yjmtmtk/pixi-effects --file publish-sounds.yml` if Claude cannot; add `.github/workflows/publish-sounds.yml` (on tags `sounds-v*`: build with ffmpeg, check the tag equals `sounds/package.json` version, `npm publish --ignore-scripts` from `sounds/`, the same shape as `publish.yml`).
- [ ] **Step 5:** wait until `https://cdn.jsdelivr.net/npm/pixi-effects-sounds@1.0.0/catalog.json` and two `.sf3` files answer 200; then the usual 1.8.0 routine (`project_release-by-tag` memory: bump commit, release:check, tag `v1.8.0` push, Actions publish, CDN poll, `post-publish:check`, push main, `gh release create`), with a post-publish check that loads one recording from the CDN.
