# Recorded instruments for `music` (sampled sound banks next to the synthesiser)

Design (a project). The owner chose the approach on 2026-12-14 ("両方できるCでいこう") after two listening tests the same day.

## Intent

The owner finds the music an AI writes with `music` weak and asked whether the synthesiser or the composing is to blame. Two blind
listening tests answered it (scratch work, not in the repository):

1. Solo piano and string ensemble, a human score (Satie, Pachelbel) and a score a fresh agent wrote from the docs, each played by our
   synthesiser and by a free General MIDI SoundFont (GeneralUser GS 2.0.3 through `spessasynth_core`), loudness matched. Only our
   piano was "cheap" (with both scores); our strings, the SoundFont and both kinds of score were all "ordinary", not told apart.
2. One pop arrangement (piano melody and chords, bass, a clean and a distorted guitar, an acoustic kit): the recorded version is
   "clearly better". The owner also said the synthesiser must stay.

So the instruments are the bottleneck, not the composing. Goal: a score can play real recorded instruments, chosen per score or per
track, downloading only what it uses, while everything written today sounds exactly as it does now.

## Goals

- A score can use recordings two ways (approach C below): one switch for the whole score, `sound: 'recorded'`, which moves the
  instruments it already names (`piano`, `guitar`, `bass`, `strings`, the kits) onto recordings; and recorded instruments named
  directly on a track (`inst: 'acoustic-guitar-nylon'`), which are recorded wherever they appear.
- Nothing changes without one of those: a score with neither renders the same samples as 1.7.0, and its page loads nothing new.
- Only what is used is downloaded: one small file per instrument (0.04–0.6 MB, measured below), and the player library
  (`spessasynth_core`, about 0.26 MB gzipped) only when a score uses a recording.
- `pixi-effects sounds list` shows the catalogue with sizes; `pixi-effects sounds fetch <page.html>` saves what a page needs next to it,
  so `check`, `render` and the page work offline and do not depend on the CDN at render time.
- Deterministic: the same score and the same sounds version give the same samples, in playback and in the export, every run.
- A recorded track takes the track options it has today (`vol` and its points, `pan`, `drive`, `crush`, `tone`, `resonance`, `chorus`,
  `delay`, `sidechain`, `reverb`, `strum`, `legato`, `transpose`, `arp`, velocity marks) and they sound the same way: they run on the
  track's sound after the instrument, as now.
- It stays easy for an AI: GM names the models already know, did-you-mean warnings when the score is read, and the `check` read-back
  says which recording (or the synthesiser) each track used and how much it downloads.

## Non-goals (now)

- A high-quality tier. Measured: the same source at three Vorbis qualities is 0.33 / 0.49 / 0.71 MB for the pop song's five instruments
  (3.0 MB uncompressed), so tiers of one source buy little. A real high tier is a better source for a few instruments (a multi-velocity
  grand piano such as Salamander, CC-BY), with the export using it while playback uses the light one. Phase 2, its own design.
- Your own SoundFont files, MIDI import or export, the GS variations beyond the GM set (GeneralUser GS has 287 presets; v1 offers the
  128 GM programs and the drum kits).
- Changing the default: `sound` defaults to `'synth'` (the API is frozen at 1.0: additive only).

## Anti-goals (a failure even if it works)

- A movie that uses no recording changes in any way: its samples, its bundle, its loading, its warnings.
- A recording that fails to load and the movie plays on with the synthesiser or silence as if all were well. Like an unloadable audio
  asset today, init stops with a sentence that says which file, from where, and what to do (`sounds fetch`, the `sounds` option).
- An existing video that changes because the sound files changed: the files are versioned and pinned.
- A score that needs the network to render, with no way to work offline.

## Constraints and facts

- **Licence.** GeneralUser GS v2.0: free to use for music, private or commercial, and free to modify and repackage; its samples allow
  commercial use. Ship its licence text and credit in the sounds package. `spessasynth_core` is Apache-2.0 (4.4.16 measured).
- **Measured in the spike (2026-12-14, q4 Ogg Vorbis, SF3):** whole bank 32.0 MB as SF2, 7.6 MB as SF3. Per instrument: grand piano
  0.30, tine electric piano 0.14, standard kit 0.60, 808/909 kit 0.46, finger bass 0.09, nylon / clean / distortion guitar
  0.09 / 0.10 / 0.17, slow strings 0.42, violin 0.22, brass section 0.14, alto sax 0.11, flute 0.15, choir 0.15, marimba 0.04, organ 0.04.
  The pop song's bank trimmed to what it plays: 0.49 MB, 5 presets, 35 samples. Rendering 43.7 s of it took 0.6 s in Node. The SF3
  plays at the same loudness as the SF2 (−16.3 LUFS on the Satie test).
- `spessasynth_core` is pure JavaScript, runs in Node and the browser, renders offline into Float32Arrays, decodes SF3 (Vorbis) itself,
  and can trim a bank to the programs and keys a song uses. Minified it is 0.81 MB, 0.26 MB gzipped.
- The music renderer (`src/audio/music/render.ts`) is synchronous: a generator that renders each track's notes into a scratch bus
  through `VOICES[inst](midi, seconds, velocity, bus, startSample, rnd, voice)`, then runs the track's effect chain, then mixes; drums
  render into their own bus; a reverb and a tanh master with peak/RMS normalisation end it. It runs in the audio layer
  (`src/sequences/Audio.ts`), `musicBuffer`, `musicEnvelope`; `musicEvents` only resolves.
- npm's `min-release-age` setting is respected, never bypassed. jsDelivr serves any npm package's files.

## Approaches

How a score says "recorded" (the owner picked C):

- **A. One switch for the score**, `sound: 'recorded'`: the names it already uses move to the nearest recording. One word improves any
  score and the AI's habits stay; but the score does not show which recording plays, and there is no recorded instrument outside the
  20 names.
- **B. Own names for recordings** (`inst: 'acoustic-grand-piano'`): explicit, mixes freely per track; but `piano` and `grand-piano`
  side by side confuse an AI, and today's scores need rewriting.
- **C. Both** (chosen): the switch moves the shared names; a catalogue name is recorded wherever it is written. "Make it all real" and
  "only this track" are both one word; a confusable name gets a did-you-mean.

Where the sounds live (my call; the owner did not object when it was proposed): a **separate npm package served by jsDelivr**, one file
per instrument. Rejected: inside the `pixi-effects` package (every install carries 8 MB nobody asked for); our own server (hosting to
run, nothing gained over jsDelivr).

Quality tiers (my call): one tier now (GeneralUser GS at q4, the quality the owner heard); a high tier later from a better source, as
above.

## Design

### 1. The score

- `music.sound`: `'synth'` (default) or `'recorded'`. A track may also say `sound: 'synth'` or `sound: 'recorded'` to override the
  score's for a shared name. Any other value warns with the two words and keeps the default.
- **Catalogue names** are the 128 General MIDI programs in lowercase kebab case (`acoustic-grand-piano`, `electric-piano-1`,
  `acoustic-guitar-nylon`, `electric-guitar-clean`, `distortion-guitar`, `electric-bass-finger`, `string-ensemble-1`, `violin`, `cello`,
  `trumpet`, `alto-sax`, `choir-aahs`, …). A catalogue name always plays the recording. Common short forms people write
  (`grand-piano`, `nylon-guitar`, `finger-bass`, `sax`) are aliases or did-you-mean suggestions; the builder decides which are accepted
  silently and which only suggest.
- **Shared names** exist in both lists (`flute`, `marimba`, …) or map to a recording: under `'synth'` they are the synthesiser, under
  `'recorded'` they are the mapped recording. Proposed map, to be settled by the owner listening (see "Left to the builder"):

  | synth name | recording under `sound: 'recorded'` |
  |---|---|
  | `piano` | `acoustic-grand-piano` |
  | `keys` | `electric-piano-1` |
  | `organ` | `drawbar-organ` |
  | `pluck` | `acoustic-guitar-nylon` |
  | `guitar` | `electric-guitar-clean`; with `drive` ≥ 0.5, `overdriven-guitar` or `distortion-guitar` (decided by ear) |
  | `bass` | `electric-bass-finger` |
  | `strings` | `string-ensemble-1` |
  | `brass` | `brass-section` |
  | `choir` | `choir-aahs` |
  | `flute`, `marimba` | the GM program of the same name |
  | `bell`, `musicbox` | `glockenspiel` / `music-box` (glockenspiel: what the docs call `bell`; chosen 2026-12-14) |
  | `pad`, `lead`, `saw`, `supersaw`, `square`, `sub`, `808` | stay the synthesiser (they are synthesisers); the read-back says so |

- **Names that only warn today get their meaning (the owner agreed, 2026-12-14).** Words that are kit or instrument suggestions in
  `resolve.ts` today (`kit: 'jazz'`, `'standard'`, `'electronic'`, `'tr-808'`; `inst: 'violin'`, `'cello'`, `'trumpet'`, `'music-box'`,
  …) warn and play something else or nothing; afterwards a word that is a catalogue name plays that recording. Only scores that already
  warn change; a score without warnings changes in nothing. The did-you-mean tables are rebuilt around the new names.
- **Drums.** Recorded kits get catalogue names: `standard`, `room`, `power`, `electronic`, `tr-808`, `jazz`, `brush`, `orchestra`
  (GeneralUser GS's kits). Under `sound: 'recorded'` the existing kits map: `acoustic` → `standard`, `808` → `tr-808`, `classic` →
  `standard` or `electronic` (by ear); `lofi` and `chip` stay synthesised. A recorded kit plays the same ten drum names (kick, snare,
  hat, openhat, clap, rim, tom, crash, shaker, sleigh) on their GM keys.
- Track options that do not apply to a recording warn once when the score is read and are ignored: `glide` (a recording does not
  slide in v1), `width` (square only, as today), `attack` / `release` / `ring` unless the builder finds a faithful mapping.

### 2. Rendering

- A recorded track is rendered into the same scratch bus a synth track uses, then runs the same effect chain and mix code, unchanged.
  Concretely: one `spessasynth_core` processor per recorded track (drums: one for the recorded kits), its own reverb and chorus off,
  the program (or kit) set, notes started and stopped at the exact sample the synthesiser would have used (the same tempo map, swing,
  humanize, strum and legato), processed in blocks split at note boundaries.
- The random stream (`rnd`) is drawn exactly as today for the timing and velocity of every note, whichever voice plays it. A synth
  voice also draws from it for its own detail (noise, drift), so a synth track that comes after a track turned recorded keeps its notes
  where they were but not every sample of its detail (ruled in the implementation: a stream per track would change every existing score).
  A synth-only score renders exactly as before.
- Velocity: the notation's 0–1 (with the same seeded jitter) maps to MIDI 1–127 by a curve chosen by ear.
- **Level of a recording (my call).** The catalogue build measures every instrument (a fixed test phrase across its range, loudness
  in LUFS) and stores a gain per instrument in `catalog.json`, in the pinned sounds package (a later change is a new sounds version,
  so a pinned video never moves). Reference: a recording mapped from a shared name is matched to that synth voice at the same `vol`,
  so switching `sound` keeps the balance of a score and of a score that mixes recorded and synth tracks; a catalogue-only name is
  matched to its family's reference (keyboards to `piano`, guitars to `guitar`, basses to `bass`, strings to `strings`, winds to
  `flute`, brass to `brass`, the rest to `piano`). `vol` is the track's gain as today (not CC7). The gain is applied before the
  effect chain, so `drive` and `crush` meet the level they meet today.
- **`guitar` with `drive` under `'recorded'` (my call, checked by ear):** `drive` ≥ 0.5 picks the distorted recording and is then not
  applied again (the read-back says "distortion-guitar (drive used to choose it)"); below 0.5 the clean recording plays and `drive`
  runs as an effect, as on any track. The listening session compares this with "clean recording + our drive" before it is final.
- Master: the reverb and the tanh master with its normalisation stay as they are, so a recorded score sits at the same level as a
  synthesised one (−6 dBFS peak at `volume: 1`).
- Loading: the renderer stays synchronous. Resolving the score yields the list of banks it needs; the audio layer, `musicBuffer` and
  `musicEnvelope` load and decode them (and import `spessasynth_core`) before they render. `musicEvents` loads nothing; it reports each
  track's sound. A score that needs no bank never imports the player.
- `musicKey` (the cache key of a rendered score) includes the sounds version and the resolved recording of every track.

### 3. The sound files

- A separate npm package, **`pixi-effects-sounds`** (the owner chose it, 2026-12-14; the name was free on npm), versioned on its own and pinned by each pixi-effects release like the
  other CDN pins. Layout: one SF3 per catalogue instrument and per kit, plus `catalog.json` (name, family, GM program or kit, bytes,
  key range) that both the library and `sounds list` read. Licence text and credits for GeneralUser GS inside.
- Built by a script in this repository from GeneralUser GS 2.0.3: each preset trimmed out alone and its samples compressed to Ogg
  Vorbis q4 (the spike's quality), written as SF3. The source SoundFont is not committed; the script downloads it, checks its hash and
  builds the package.
- Where the library reads them: by default the pinned jsDelivr URL; a movie option names a folder or URL instead (proposed
  `init({ sounds: './sounds/' })`), which is what `sounds fetch` tells the author to add.

### 4. Tools and the read-back

- `pixi-effects sounds list [word]`: the catalogue by family with sizes; a word filters (`sounds list guitar`).
- `pixi-effects sounds fetch <page.html | names…> [--out dir]`: works out what a page's scores need (or takes names), downloads those
  files from the pinned package and prints the line to add to the page.
- `check`: the music block names, per track, the recording it plays or "synth", the kit, and the total download; unknown names are
  warned when the score is read, with a suggestion.
- Docs: the `music` section of `docs/dsl.md` (the switch, the catalogue, the map, the kits, offline use), `docs/api.md` (the option,
  `musicEvents` field), one line in the quickstart or cheatsheet (the SKILL stays slim), `help instruments`; a recipe that uses
  recordings next to the synth ones; CHANGELOG; the API surface file.

### 5. Tests (in the order of cost)

- Units: resolving (catalogue names, shared names under both sounds, track override, kits, warnings and suggestions, ignored options);
  every existing music test unchanged; a synth-only score renders the same samples as before (hash).
- The renderer with a small test bank in the repository (a few presets, tiny): a recorded track runs the effect chain, sidechain and
  `vol` points; the same score twice gives the same samples.
- Films: a recorded score plays and exports (sound present, level in range); determinism of the export; a local `sounds` folder
  works with no network; a missing file stops init with the sentence.
- **What "the same samples" means (my call):** bit-identical within one engine (run to run, playback against export, Node against
  Node), which is the determinism promise; across Chrome, WebKit and Firefox, within a tolerance (`Math.sin` / `exp` / `tanh` may
  differ in the last bits between engines, for today's synth as well). The builder measures today's synth across engines first and
  sets the recorded tolerance no looser than that; no fork of `spessasynth_core` for bit-identity.
- Size: the main bundle does not grow and does not contain the player.

## Left to the builder

- The exact catalogue (names, aliases, families) generated from GeneralUser GS and GM; which aliases are silent.
- The velocity curve, and the details of sample-accurate scheduling in `spessasynth_core`.
- How the player module is found (an import map entry like mediabunny, bundlers, and an override function in the style of
  `useMediabunny`), and its name.
- How `sounds fetch` reads a page's scores (through the browser the tools already use, or a lighter route).
- Release mechanics: pin bumps, and the sounds package's own tag workflow. The owner wants Claude to do as much as possible: the
  first publish of `pixi-effects-sounds` (trusted publishing can only be set up on a package that exists) is done by Claude from the
  machine's npm login if npm allows it without a one-time password, otherwise by the owner; then `npm trust github` for it (the owner
  ran this for `pixi-effects`) and a tag workflow like `publish.yml`. The sounds package is on npm and jsDelivr before the pixi-effects
  release that pins it.
- Listening sessions with the owner for the shared-name map, the guitar `drive` threshold and the kit map (the owner approves by ear;
  the builder prepares A/B pages like the 2026-12-14 ones).
- Version: additive, a minor release (1.8.0).
