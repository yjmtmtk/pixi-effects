# Native render: a video file without Chrome or mediabunny

Status: design, 2026-12-15. The owner asked for it ("WGSLのshaderレイヤーをまず導入し … そのあと、レンダリングネイティブ機能を開発。GLSLは利用できないことを予め説明") and handed the how to me ("オススメで進めて"). The `wgsl` shader layer it depends on is in 1.9.0.

## Intent

`pixi-effects render page.html -o out.mp4` today starts a private headless Chrome, runs the page and lets mediabunny (WebCodecs) encode in the page. That needs Chrome, which is heavy, stalls in containers, and ties a server render to a browser. The 2026-12-01/02 spike (now `~/Desktop/yjm/git/pixi-server`, `docs/handoff.md`) showed the other way works: PixiJS on Dawn (WebGPU in Node), frames piped into ffmpeg. It even ran a 105-layer pixi-effects composition in Node (30 s 1080p in 7.5 s on a Mac, 37 s on CPU-only lavapipe in Docker).

The goal is the same command with `--native`: the **same page**, rendered by Node + Dawn + ffmpeg, no Chrome, no mediabunny.

## Goals

- `pixi-effects render page.html --native -o out.mp4` writes an mp4 (H.264 + AAC) of exactly `duration × frameRate` frames from an unchanged page made from the template.
- What it draws is the movie's own drawing: the same `Movie`, timeline, layers and filters, on PixiJS's WebGPU renderer. No second implementation of any layer.
- What it cannot draw stops the render **before the first frame** with a sentence that names the layer and the way out (a `glsl` shader: write it as `wgsl`). Never a silent blank or a half-file.
- Deterministic: the same page twice gives the same frames (byte-identical raw frames on one machine).
- Close to the Chrome render: the test films' frames within a small tolerance of Chrome's export (text is rasterised by Skia, not Chrome, so not pixel-identical).
- Works on macOS (Metal) and Linux with Vulkan: a GPU, or Mesa 25+ lavapipe on a CPU-only box (Dawn refuses older Mesa).
- Sound in the first release: a page with music, sfx or audio assets renders with its sound (most real pages have it).

## Non-goals

- `check`, `view`, the player, interaction, PDF and webm/mov/mkv output stay Chrome's. Native renders mp4 (and wav/ogg sound-only, which is cheap once the mix exists) only.
- No pixel match with Chrome, no WebGL path in Node, no Windows support claimed (untested).
- No server, queue or container image here (that is pixi-server's job; it can call this command).
- Agent sandboxes are not a target (my call): they usually have no npm and Mesa older than 25, so Dawn would not start; AGENTS.md, CHAT.md and the skill keep their sandbox advice. Revisit if a sandbox with Mesa 25+ and npm turns up.
- No speed target (my call): the numbers are measured and reported (Mac and lavapipe), not gated.
- `glsl` shader layers in native: never (Dawn has no WebGL). The docs say so up front.

## Anti-goals

- **A second composition format** (a `.mjs` only native understands): one page, one vocabulary (docs/philosophy.md).
- **Heavy dependencies in the core**: `pixi-effects` gains no runtime dependency. Dawn (`webgpu`), `@napi-rs/canvas` and an `ffmpeg` binary are needed only by `--native` and are asked for by name when missing.
- **Silently different output**: a page native cannot render as Chrome would (a font it cannot find, a layer type it cannot draw) says so; a font fallback is a warning, a layer it cannot draw is an error.

## Approaches considered

1. **Run the page in Node with a small browser shim (chosen).** Read the HTML, take its module script(s) and import map, rewrite the import-map URLs to the locally installed packages (`pixi-effects`, `pixi.js`, `@pixi/3d`, `spessasynth_core` …), give the script a minimal `window` / `document` whose canvas is PixiJS's Node adapter, run it, wait for `window.__ready`, then draw each frame with the movie's export path and pipe the pixels to ffmpeg. Trade-off: a shim is a long tail of small browser facts; mitigated by a fixed supported subset and a sentence for everything else. It is what the spike proved.
2. **A native-only composition module.** No DOM to fake, but two formats, and every page an AI already writes would need rewriting. Rejected (anti-goal).
3. **A browser-like runtime with WebGPU (Deno).** Deno has WebGPU but no Canvas 2D, fonts or WebCodecs: the same shim problem plus a second runtime. Rejected.

Sub-choices (my calls):
- **Encoder: the `ffmpeg` binary** (libx264, yuv420p, AAC), as pixi-server and cut-studio do. `@mediabunny/server` was tried in the spike and its hardware auto-pick broke on CPU boxes; the owner preferred plain ffmpeg.
- **Audio: a small `OfflineAudioContext` for Node, in our code.** The mix uses only `createBuffer`, `createBufferSource` (`buffer`, `start(when, offset)`), `createGain` (`setValueAtTime`, `linearRampToValueAtTime`) and `startRendering` (`src/core/AudioMixer.ts`); `decodeAudioData` is ffmpeg decoding to f32 at the context's rate. About 150 lines, no native audio dependency. (Rejected: `node-web-audio-api`, a native addon for a subset this small.) Music (synth and `spessasynth_core`) is plain JS already.
- **Video layers: the second release**, decoded by ffmpeg per clip (cut-studio `engine/clip.mjs` shows the shape), behind the same `VideoFrame`-free texture path. Phase 1 stops on a video layer with a sentence.

## Design

### Command

`pixi-effects render page.html --native [-o out.mp4] [the existing options that apply]`. The options that do not apply natively (`--chrome`, webm/mov/mkv/pdf, `--keep-open` …) are refused with a sentence. `--native` prints the same result line as today (file, frames, size, quality) plus `native (Dawn <adapter>)`.

### Pieces (Node-only, under `ai/tools/native/`, not in `dist/`)

- `deps.mjs`: finds `webgpu`, `@napi-rs/canvas` and `ffmpeg`; when one is missing, exits 2 with the install line (`npm i -D webgpu @napi-rs/canvas`, and how to get ffmpeg). No postinstall, no download of our own.
- `shim.mjs`: the globals a page needs and nothing more: `window` (= globalThis, `__logs`, `devicePixelRatio = 1`), `document.getElementById` / `createElement('canvas')` / `fonts`, `navigator.gpu` (Dawn), `requestAnimationFrame` (never runs: the ticker is stopped), `createImageBitmap` / `Image` (napi canvas), `FontFace` (napi `GlobalFonts`), `fetch` for file URLs, `OfflineAudioContext` / `AudioContext` (audio.mjs). PixiJS gets `DOMAdapter.set(<a Node adapter>)`. Started from the spike's shim (pixi-server / cut-studio `engine/shim.mjs`, read before writing).
- `page.mjs`: reads the HTML; takes the import map and the inline `type="module"` scripts (an external `src` module script is read from disk); rewrites every import specifier the map names to a local file URL of the installed package of that name (see Versions), and `pixi-effects/controller` to a stub whose `Controller` does nothing; writes the result next to the page as a temporary `.mjs` (so relative `import`s and asset paths resolve) and imports it. Waits for `window.__ready` (the template's contract) or the `init failed` log, with the same time limit `render` has.
- `frames.mjs`: stops the ticker, then for each frame `movie._drawExportFrame(i)` (the page's `motionBlur` included, as `exportFrames` does it) and a GPU read-back of the canvas texture into a reused buffer, written to ffmpeg's stdin as raw RGBA (backpressure respected). Antialias stays on, as in Chrome (`Movie.init`'s `antialias: true`, unchanged; no option, no flag: it costs 1.6–2× on lavapipe, which is accepted while there is no speed target).
- `audio.mjs` (in the first release, since `Movie.init` makes an `AudioContext`, decodes sound assets and mixes music and sfx before the first frame): the `OfflineAudioContext` subset above, and an `AudioContext` that only decodes and never plays; `decodeAudioData` via `ffmpeg -f f32le -ac 2 -ar <rate>`. The movie's own mixer (`AudioMixer.ts`, `normalizeMix`) runs unchanged on it, so loudness, limiter and fades are the library's.
- `encode.mjs`: one ffmpeg: raw video on stdin, the mix as a temporary f32 file, `-c:v libx264 -pix_fmt yuv420p` with the `--quality` ladder mapped to CRF, `-c:a aac -b:a` as today, `-r` exact, `+faststart`. Exactly `duration × frameRate` frames (checked by the existing `probe --expect`).

### Versions (my call)

The page is drawn by the `pixi-effects` that runs the command and by the `pixi.js`, `pixi-filters`, `@pixi/3d` and `spessasynth_core` installed beside it (resolved from that `pixi-effects`). Node cannot import the page's CDN URLs, and downloading pinned files would be a package manager of our own. When the page pins a different `pixi-effects` (or `pixi.js`) version than the one drawing it, the render warns once and names both ("this page pins pixi-effects 1.9.0; it is drawn with 1.10.0"), and goes on: the API is semver-stable. A package the page imports that is not installed stops before the first frame with the `npm i` line. `npx pixi-effects render --native` in a folder with no `node_modules` stops the same way: native needs `npm i -D pixi-effects pixi.js webgpu @napi-rs/canvas` (plus `pixi-filters` / `@pixi/3d` when the page uses them) and an `ffmpeg` on the PATH; `deps.mjs` prints that line.

### Assets by URL (my call)

As in the browser: a relative path is read from disk beside the page; an `https` URL (image, sound, font, Google Fonts CSS) is fetched with Node's `fetch`. A render is as reproducible as its URLs, exactly as in Chrome. Offline, an unreachable URL is the same `init failed` sentence the page gives in a browser.

### What stops before the first frame

Checked from the built movie, all at once, one sentence each, exit 1, no file:
- a `glsl` (or `fragment`) shader layer: "native rendering has no WebGL: write this shader as wgsl (fn mainImage(fragCoord: vec2f) -> vec4f)";
- a video layer (until the second release);
- a page that never sets `__ready`, or throws: its own `init failed` sentence;
- a package the page imports that is not installed: the `npm i` line.

Warnings that do not stop: a font family the page uses that native has no file for (named, with "give it as an asset with a src"); a CSS-only effect on the page (ignored: it is not the movie).

### Fonts

A font given to the movie by URL (an asset or `FontFace`) is registered with `GlobalFonts` from its file. A family named only in page CSS (`<link>` to Google Fonts) is fetched from the CSS's `@font-face` URLs when online; offline it warns and falls back. System fonts: whatever napi canvas finds (Noto CJK documented for Linux).

### Where the library changes

Small and generic, no `if (native)`: the antialias option, the ticker stop already used by render, and any place that reaches for a browser global without a guard gets the guard it should have had (found by the test films). The public API does not change.

## Testing

- **Native test films**: a `native` group in `tests/films/` that renders the existing films (shapes, text, images, compositions, transitions, filters, masks, 2.5D, scene2d, scene3d, canvas, wgsl, music, sfx, audio asset) natively and compares sampled frames with the Chrome export within a tolerance (mean and share of pixels off), and the sound by loudness and length. Skipped with a sentence when Dawn or ffmpeg is missing.
- **Determinism**: each film rendered twice natively gives identical raw frames.
- **Stops**: a glsl page and a video page stop before a file exists, with their sentences.
- **Units**: page.mjs (import-map rewrite, script extraction), audio.mjs against hand-computed mixes, encode argument building.
- CI: Linux runner with Mesa lavapipe if available; otherwise the native group runs locally and in `release:check` on the Mac.

## Docs

- `docs/dsl.md` shader section and the render docs: "native rendering (`render --native`) has no WebGL: a `glsl` shader cannot be drawn there; write `wgsl`." Written in the first release, before anything else.
- The render help and `help render`: `--native`, what it needs, what it cannot do (the list above), and that `check` stays in Chrome.

## Phases

1. Page in Node, frames, sound (`audio.mjs`, the library's mix, AAC; wav/ogg sound-only), ffmpeg, the stops, the docs, the native films. (The big one.)
2. Video layers decoded by ffmpeg.

Each phase is its own plan and its own minor release (1.10.0, then 1.11.0), marked experimental in the docs until the films have held for a release.

## Left to the builder

- The exact Node adapter for PixiJS (the spike's, or PixiJS's own if one fits).
- Read-back method (copyTextureToBuffer vs `renderer.extract`): the faster one that is exact.
- Tolerance numbers for the native-vs-Chrome comparison, set from the first measurements and written into COVERAGE.md.

## Phase 2: video layers (1.11.0)

The owner's call after 1.10.0: native rendering without `video` layers is not usable. Phase 2 makes them draw.

**Approach: a stand-in for the `mediabunny` module, the library unchanged.** The library loads a video asset only through mediabunny (`src/core/AssetLoader.ts`: `Input`, `BlobSource`, `ALL_FORMATS`, the primary video and audio tracks, `Conversion` to a WAV for the sound, `VideoSampleSink`) and draws a frame with `drawImage(frame, 0, 0)` on a 2D canvas (`src/sequences/Video.ts`, frames held by `src/core/FrameCache.ts`). Under `--native` the module hooks answer the bare name `mediabunny`, from any importer (the library's own `import('mediabunny')` included), with `ai/tools/native/mediabunny.mjs`, which does those same few things with ffmpeg and ffprobe. FrameCache, time remap, loop, reverse play, masks and the video's sound are the library's code, as in Chrome. (Rejected: a native code path inside the library, which would split the one player into two; decoding to the output frame rate as cut-studio does, which picks other frames than Chrome.)

What the stand-in keeps from Chrome's behaviour, measured on 2026-12-15 with probe files:
- **Frame times are the file's own**: the frames' presentation times (ffprobe's packet pts of the video stream, sorted), not shifted to start at 0; a frame covers until the next one starts. A layer at time t draws the last frame that starts at or before t; before the first frame nothing new is drawn (the canvas keeps what it had).
- **The coded picture, not rotated**: Chrome draws a phone video's frames without its rotation (a 90° file shows sideways), so ffmpeg decodes with `-noautorotate`. Non-square pixels are scaled to the display size, as a `VideoFrame`'s `displayWidth` is.
- A frame is a napi canvas with `displayWidth`, `displayHeight`, `allocationSize()` and `close()`; ffmpeg writes RGBA.

Decoding: `samples(start)` is one ffmpeg process from the frame that covers `start` (a fast seek to the last key frame at or before its time, `-copyts`, `-noautorotate`, `-an`, `-fps_mode passthrough`, the frames before it dropped by their times, raw RGBA on a pipe), read frame by frame; each frame is known by its own presentation time (showinfo's pts on stderr, matched to the probed list), never by counting, so an open GOP's leading frames and a frame the decoder drops do not shift the others, and a seek that lands after the frame starts one key frame earlier. Packets an edit list cuts (ffprobe's flag D) are decoded but not shown: they are not frames. Closing the generator ends the process. `getSample(t)` is a process that gives that one frame. Every process is tracked and ended when the run ends (done, failed, or Ctrl-C). The video's sound is ffmpeg to a float WAV, which the native `decodeAudioData` reads. Every video (a Blob) is written once to the run's temporary folder, where ffmpeg can seek in it; the folder is removed when the run ends, and when the process exits.

`mediabunny`'s `Output` exists (the library checks for it) and says, if used, that native rendering writes the file with ffmpeg.

What still stops: `glsl` shaders only. A video whose track ffprobe finds no video stream in stops with the library's own sentence ("video track cannot be decoded").

Tests: unit tests of the stand-in against ffmpeg's own decode of generated files (a start in the middle gives the same bytes as reading from the start; times, before-the-first-frame, rotation kept, the process ends when the generator is closed); a native film with video layers (24 fps file in a 30 fps movie; loop; `speed`; reverse by `time` keyframes; a video as a mask; the video's sound) compared with Chrome's export within the films' bounds, with the frame-timing check, twice the same.
