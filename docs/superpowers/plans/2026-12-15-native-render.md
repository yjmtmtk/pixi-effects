# Native Render (phase 1, 1.10.0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `pixi-effects render page.html --native -o out.mp4` renders an unchanged template page to an mp4 (H.264 + AAC), or a wav / ogg, with Node + Dawn + ffmpeg: no Chrome, no mediabunny encoding.

**Architecture:** The page's classic and module scripts run in Node behind a small browser shim (Dawn as `navigator.gpu`, `@napi-rs/canvas` for 2D, images and fonts, our own `OfflineAudioContext`, a `fetch` that reads files). Its import-map specifiers are rewritten to the packages installed beside pixi-effects. Once `window.__ready`, the tool asks the movie for its export plan (`movie._exportPlan`, the same range / motion blur / scale / sound rules `movie.render()` uses), draws each frame with `movie._drawExportFrame` (or `_exposeFrame` into a recording 2D context for motion blur), reads the GPU texture back and pipes raw frames to one `ffmpeg`.

**Tech Stack:** Node ≥ 22, PixiJS 8.23 (WebGPU renderer), `webgpu` 0.6.2 (Dawn), `@napi-rs/canvas` 1.2.1, the `ffmpeg` binary (libx264, aac, libopus), vitest.

**Spec:** `docs/superpowers/specs/2026-12-15-native-render-design.md` (read it before Task 1; it is the authority).

## Global Constraints

- `pixi-effects` gains **no runtime dependency**: `webgpu` and `@napi-rs/canvas` are devDependencies (exact `0.6.2` and `1.2.1`) and are imported only by `ai/tools/native/*`; a user installs them (`npm i -D pixi-effects pixi.js webgpu @napi-rs/canvas`).
- The library (`src/`) gets no `if (native)` and no public API change: only the internal `Movie._exportPlan` (`@internal`), and guards a browser global should always have had. `docs/api-surface.txt` must not change (internal members are not listed): `node scripts/api-surface.mjs --check` exits 0.
- One page, one vocabulary: native renders the same HTML file Chrome renders. Never a second composition format.
- Native writes `mp4` (H.264 `yuv420p`, bt709 tagged, `+faststart`), `wav` (`pcm_s16le`) and `ogg` (libopus). Every other format, `--webgl`, `--chrome`, `--all-stops`, a `--video-codec` other than `avc`/`h264`, an `--audio-codec` other than `aac` (mp4) / `opus` (ogg) / `pcm-s16` (wav) is refused at argument time with one sentence that says the option is Chrome's.
- Exactly `round(duration × frameRate)` frames, `[from, to)` for a range, as `movie.render()`.
- Audio bitrate per `--quality` = mediabunny's AAC rule, pinned: very-low 96 k, low 96 k, medium 128 k, high 192 k, very-high 192 k (opus: the same factor on 64 k: compute with `new Quality(q)._toAudioBitrate('opus')` from the installed mediabunny once and pin the five numbers in the test).
- Video `--quality` → libx264 CRF: very-low 32, low 28, medium 23, high 18, very-high 14; `-preset medium`; `--video-bitrate B` → `-b:v B -maxrate B -bufsize 2B` instead of a CRF. Keyframe every 2 s: `-g round(2 × fps)`.
- Refusals before the first frame, exit 1, no file, these sentences verbatim (the layer's name filled in, `(unnamed)` when it has none):
  - glsl: `native rendering has no WebGL: the shader layer "<name>" is GLSL; write it as wgsl (fn mainImage(fragCoord: vec2f) -> vec4f) to render it natively`
  - video: `native rendering cannot decode video yet: the video layer "<name>" needs Chrome (render without --native)`
  - missing package: `native rendering needs <pkgs> installed beside pixi-effects: npm i -D <pkgs>` (and for ffmpeg: `native rendering needs ffmpeg on the PATH (macOS: brew install ffmpeg; Debian/Ubuntu: apt install ffmpeg)`)
- Version warning, once, verbatim: `this page pins pixi-effects <pinned>; it is drawn with <installed> (native rendering uses the installed packages)`.
- Font warning, once per family: `native rendering has no font file for "<family>": it falls back to a system font; give the font as an asset with a src`.
- Result line = Chrome's line + ` · native (Dawn <adapter description or vendor/architecture>)`.
- Code style: the repository's (JS tools are plain ESM `.mjs`, comments are full sentences in English, docs in English). Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Asset URLs the page writes in every browser form**: `./a.png`, `a.png?x=1#y`, `/img/a.png` (root-relative: the root is `findRoot(pageDir)`, as Chrome's server root, or `--root`), `data:` and `blob:` URLs, `https:` URLs. Expected: each loads exactly what Chrome loads. Test in Task 5 (`fetch` cases) and Task 9 (`native-layers` uses a root-relative and a query asset).
2. **A page that fails in each way a page can**: a module that throws at top level, an `init` that rejects, a page that never sets `__ready`, a classic script that throws. Expected: the page's own sentence (`init failed: …` / `uncaught: …`) or the `__ready` timeout sentence, exit 1, no `.part` file left, no hang. Test in Task 8.
3. **The process ends**: Dawn and ffmpeg handles keep Node alive. Expected: the CLI exits with its code within a second of finishing, success or failure; ffmpeg is killed on failure. Test in Task 8 (spawned CLI with a wall-clock bound).
4. **`--var` / `--size` rebuild before frames**: the rebuild runs and the refusal walk applies to the rebuilt composition too. Expected: a `--var` that switches a layer to a glsl shader is refused. Test in Task 8.
5. **A page that imports a package not installed** (e.g. its import map lists `pixi-filters`, the page uses a pixi-filters filter, and it is not in node_modules). Expected: the `npm i -D` sentence naming that package, before the first frame. Test in Task 4 (resolver) and Task 8 (CLI, with an injected resolver).

---

### Task 1: The export plan, shared by `render()` and native; the GLSL note in the docs

**Files:**
- Modify: `src/core/Renderer.ts` (extract the plan from `exportFrames` and `exportAudioOnly`)
- Modify: `src/core/Movie.ts` (add `_exportPlan`)
- Modify: `docs/dsl.md` (shader section: the native note)
- Test: `tests/core/exportPlan.test.ts`

**Interfaces:**
- Produces: `planExport(movie, options: RenderOptions): ExportPlan` in `src/core/Renderer.ts`, and `Movie._exportPlan(options?: RenderOptions): ExportPlan` (`@internal`), where
  `ExportPlan = { range: ResolvedRange; motionBlur: ResolvedMotionBlur | null; scale: number; bitrate: unknown; audio: AudioBuffer | null; format: string }`.
  `range` = `resolveRange(...)` exactly as now; `motionBlur` = `eff.motionBlur` resolved, else `movie.motionBlur`, else `null` (draft gives none); `scale` and `bitrate` = `resolveRenderOptions`; `audio` = `movie.audioBuffer` sliced by `sliceAudio` when `range.partial` (same fades); `format` = `options.format ?? 'mp4'`.

- [ ] **Step 1: Write the failing test** `tests/core/exportPlan.test.ts` (node environment, a plain object standing in for the movie: `{ frameRate: 30, totalFrames: 120, duration: 4, audioBuffer: null, motionBlur: null, timelineData: () => ({ rows: [{ name: 'intro', depth: 0, start: 1, end: 2.5 }] }) }`):
  - `planExport(m, {}).range` → `{ fromFrame: 0, toFrame: 120, partial: false }` (toMatchObject).
  - `planExport(m, { range: [1, 2.5] }).range` → `{ fromFrame: 30, toFrame: 75, partial: true }`.
  - `planExport(m, { scene: 'intro' }).range` → `{ fromFrame: 30, toFrame: 75 }`.
  - `planExport(m, { draft: true })` → `scale: 0.5`, `motionBlur: null` even when `m.motionBlur` is set.
  - `planExport({ ...m, motionBlur: { samples: 4, shutter: 0.5 } }, {}).motionBlur` → `{ samples: 4 }` (toMatchObject).
  - `planExport(m, { motionBlur: { samples: 8 } }).motionBlur.samples` → `8`.
- [ ] **Step 2: Run it**: `npx vitest run tests/core/exportPlan.test.ts` → FAIL (`planExport` is not exported).
- [ ] **Step 3: Implement** `planExport` and make `exportFrames` and `exportAudioOnly` read `range`, `mb`, `eff.scale`, `eff.bitrate` and the sliced `audio` from it (no behaviour change). Add `Movie._exportPlan(options: RenderOptions = {}): ExportPlan` returning `planExport(this, options)`, with an `@internal` JSDoc line saying the native renderer uses it.
- [ ] **Step 4: Run** the new test → PASS; then `npx vitest run tests/core tests/films/export-frames.test.ts tests/films/export-range.test.ts` → PASS (the export films need Chrome and a fresh `npm run build`).
- [ ] **Step 5: Docs**: in `docs/dsl.md`, the shader section, after the WGSL rules, add one paragraph: "Native rendering (`pixi-effects render --native`, no Chrome) has no WebGL: a `glsl` (or `fragment`) shader cannot be drawn there and stops the render with a sentence; a `wgsl` shader can. Write `wgsl` when the video will be rendered natively."
- [ ] **Step 6: Commit**: `git add src/core/Renderer.ts src/core/Movie.ts tests/core/exportPlan.test.ts docs/dsl.md && git commit -m "refactor(render): the export plan as its own function (movie._exportPlan), for the native renderer; dsl: glsl is not drawn natively"`

### Task 2: Native dependencies, found or asked for

**Files:**
- Modify: `package.json`, `package-lock.json` (devDependencies `webgpu` 0.6.2, `@napi-rs/canvas` 1.2.1, exact)
- Create: `ai/tools/native/deps.mjs`
- Test: `tests/tools/native/deps.test.ts`

**Interfaces:**
- Produces: `findNativeDeps({ importer = (spec) => import(spec), ffmpegVersion = () => <spawnSync ffmpeg -version>, extra = [] } = {}): Promise<{ ok: boolean; problems: string[]; webgpu?: module; canvas?: module }>`; `extra` = more package names the page needs (from Task 4). `problems` holds the Global Constraints sentences: one `npm i -D` sentence listing every missing package together, and the ffmpeg sentence.

- [ ] **Step 1: Install**: `npm i -D --save-exact webgpu@0.6.2 @napi-rs/canvas@1.2.1` (do not bypass the npm min-release-age setting; if it refuses, stop and report).
- [ ] **Step 2: Write the failing test** with injected `importer` / `ffmpegVersion`:
  - all present → `{ ok: true, problems: [] }`.
  - `importer` rejecting `webgpu` and `@napi-rs/canvas` with `ERR_MODULE_NOT_FOUND` → one problem, exactly `native rendering needs webgpu, @napi-rs/canvas installed beside pixi-effects: npm i -D webgpu @napi-rs/canvas`.
  - `extra: ['pixi-filters']` missing too → the same sentence with `webgpu, @napi-rs/canvas, pixi-filters`.
  - `ffmpegVersion` returning `null` → the ffmpeg sentence.
  - a package that exists but throws another error on import → its own message, not the install line.
- [ ] **Step 3: Run** → FAIL (module missing). **Step 4: Implement** `deps.mjs`. **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** `feat(native): find webgpu, @napi-rs/canvas and ffmpeg, or name the install line`.

### Task 3: Web Audio for Node (`audio.mjs`)

**Files:**
- Create: `ai/tools/native/audio.mjs`
- Test: `tests/tools/native/audio.test.ts`

**Interfaces:**
- Produces:
  - `class NodeAudioBuffer { constructor({ numberOfChannels, length, sampleRate }); numberOfChannels; length; sampleRate; duration; getChannelData(c); copyToChannel(src, c, start = 0); copyFromChannel(dst, c, start = 0) }`
  - `class NodeOfflineAudioContext { constructor(channels | { numberOfChannels, length, sampleRate }, length?, sampleRate?); sampleRate; length; destination; currentTime = 0; createBuffer(ch, len, rate); createBufferSource(); createGain(); decodeAudioData(arrayBuffer); startRendering(): Promise<NodeAudioBuffer> }`
  - source node: `buffer`, `loop`, `playbackRate.value` (1), `connect(node) → node`, `disconnect()`, `start(when = 0, offset = 0)`, `stop(when)`.
  - gain node: `gain` AudioParam with `value`, `setValueAtTime(v, t)`, `linearRampToValueAtTime(v, t)` (Web Audio semantics: a ramp runs from the previous event's time and value to its own), `connect(node) → node`.
  - `class NodeAudioContext` (never plays): `sampleRate` 48000, `state 'suspended'`, `resume/suspend/close` resolve, `currentTime 0`, `destination`, `createBuffer`, `createBufferSource`, `createGain`, `decodeAudioData`.
  - `decodeWithFfmpeg(bytes: Uint8Array, sampleRate: number): Promise<NodeAudioBuffer>`: `ffmpeg -i pipe:0 -f f32le -ac 2 -ar <rate> pipe:1`; a file ffmpeg cannot read rejects with `Error('EncodingError: …')` as browsers name it.
- Rendering rules: a source starting at `when` writes from sample `round(when × rate)`; a buffer at another rate is read with linear interpolation; `offset` skips seconds of the buffer; `loop` repeats the whole buffer; `stop(t)` ends at sample `round(t × rate)`; the gain is evaluated per sample; outputs sum into the destination; mono buffers play on both channels.

- [ ] **Step 1: Failing tests** (`ffmpeg` needed only by the decode case: `it.skipIf(!ffmpeg)`):
  - a constant 0.5 buffer of 1 s started at 0.25 s in a 2 s context at 1000 Hz: samples 0–249 are 0, 250–1249 are 0.5, 1250–1999 are 0.
  - gain `setValueAtTime(0, 0)` then `linearRampToValueAtTime(1, 1)` on a constant 1 buffer at 1000 Hz: sample 500 ≈ 0.5 (±1e-3), sample 1000 = 1.
  - `start(0, 0.5)` on a ramp buffer `[0..999]/1000` at 1000 Hz: sample 0 = 0.5.
  - `loop` on a 0.1 s buffer for 0.35 s: samples 100–199 equal samples 0–99.
  - `stop(0.5)`: sample 500 onwards is 0.
  - a 500 Hz buffer in a 1000 Hz context: its length doubles, linear interpolation between neighbours.
  - **the library's own mixer on it**: set `globalThis.OfflineAudioContext = NodeOfflineAudioContext`, import `mixdown` from `src/core/AudioMixer.ts` and mix one file sound with `initialVolume: 0.5` and one volume keyframe: the rendered samples equal the hand-computed ones (±1e-6).
  - `decodeWithFfmpeg(readFileSync('tests/films/assets/bgm.mp3'), 48000)`: 2 channels, sampleRate 48000, length within 0.05 s of `ffprobe`'s duration × 48000.
  - `decodeWithFfmpeg(Uint8Array.of(1, 2, 3), 48000)` rejects with a message starting `EncodingError`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(native): an OfflineAudioContext for Node, enough for the library's own mix, decoding by ffmpeg`.

### Task 4: The page in Node (`page.mjs`)

**Files:**
- Create: `ai/tools/native/page.mjs`
- Test: `tests/tools/native/page.test.ts`

**Interfaces:**
- Produces:
  - `readPage(html: string): { title: string; classicScripts: string[]; importMap: Record<string,string>; moduleScripts: Array<{ code?: string; src?: string }>; canvases: Array<{ id: string; width: number; height: number }>; stylesheets: string[]; inlineStyles: string[] }` (in document order; `<script>` with `src` and no `type` is a classic script read from disk by the caller).
  - `pinnedVersions(importMap): { 'pixi-effects'?: string; 'pixi.js'?: string }` from `@x.y.z` in the URLs.
  - `rewriteSpecifiers(code: string, map: Record<string,string>, resolve: (spec) => string | null): { code: string; missing: string[] }`: every static `import … from 'x'`, `import 'x'`, `export … from 'x'` and `import('x')` whose `x` is a key of the map (or a path under a key ending in `/`) becomes `resolve(x)`; `pixi-effects/controller` becomes the stub URL; a key `resolve` returns `null` for goes in `missing` (package names, deduplicated). Relative specifiers stay.
  - `resolveInstalled(spec): string | null`: `import.meta.resolve(spec)` from `page.mjs` itself (so the page gets the same `pixi.js` instance as the shim and the library), `null` on `ERR_MODULE_NOT_FOUND`.
  - `CONTROLLER_STUB`: a `data:text/javascript,` module exporting a `Controller` class whose constructor and every method do nothing (a Proxy over a no-op).
  - `writeEntry(pageFile, code, index): string`: writes `.<page>.native-<pid>-<index>.mjs` beside the page (so relative imports and `import.meta.url` resolve) and returns its path; the caller deletes it.

- [ ] **Step 1: Failing tests**, on `skills/pixi-effects/template.html` read from disk:
  - `readPage`: 1 classic script containing `window.__logs = []`, the import map with 10 keys, 1 inline module script containing `new Movie()`, canvas `{ id: 'stage', width: 1280, height: 720 }`, the loader.css stylesheet.
  - `pinnedVersions` → `{ 'pixi-effects': '<the version in package.json>', 'pixi.js': '8.23.0' }`.
  - `rewriteSpecifiers` on `import { Movie } from 'pixi-effects';\nimport { Controller } from 'pixi-effects/controller';\nconst m = await import('pixi-filters');\nimport x from './local.js';` with `resolve = s => 'file:///x/' + s`: the first becomes `'file:///x/pixi-effects'`, the second the stub URL, the third `import('file:///x/pixi-filters')`, the fourth unchanged.
  - with `resolve` returning `null` for `pixi-filters` → `missing: ['pixi-filters']`.
  - a specifier inside a string or a comment (`"see 'pixi-effects' docs"`) is not rewritten.
  - `resolveInstalled('pixi.js')` is a `file:` URL inside this repository's `node_modules`; `resolveInstalled('no-such-package-xyz')` is `null`; `resolveInstalled('pixi-effects')` is this repository's `dist/index.js` (package self-reference).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** (an HTML scan for `<script>`, `<link>`, `<style>`, `<canvas>`, `<title>` tags is enough; no HTML parser dependency). **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(native): read a page and point its import map at the installed packages`.

### Task 5: The browser shim (`shim.mjs`)

**Files:**
- Create: `ai/tools/native/shim.mjs` (start from `~/Desktop/yjm/git/pixi-server/container/shim.mjs` and the pixi-effects additions recorded in the 2026-12-01 spike: `window = globalThis`, `createImageBitmap` via napi `loadImage`; read both before writing)
- Test: `tests/tools/native/shim.test.ts` (`describe.skipIf(!dawn)` where `dawn` = `webgpu` importable and an adapter found)

**Interfaces:**
- Consumes: Task 3's classes, Task 2's modules.
- Produces: `installShim({ webgpu, canvas, pixi, pageFile, root, query = '', canvases = [] }): Promise<{ makeCanvas(w?, h?); adapterLabel: string; readCanvasTexture(renderer): Promise<{ data: Uint8Array; width; height; format: 'rgba' | 'bgra' }> }>`; installs once per process (a second call with another page throws `native shim already installed`).
  Globals: `window` (= globalThis) with `__logs` untouched (the page's own script sets it), `devicePixelRatio = 1`, `location` (the page's `file:` URL + `?query`), `addEventListener` / `removeEventListener` / `dispatchEvent` (error events are dispatched to listeners: the template's `uncaught:` handler works), `document` (`getElementById` returns the canvas for an id in `canvases`, created at its width/height; `createElement('canvas')` a shim canvas, other tags a no-op element; `querySelector` / `querySelectorAll` → null / []; `fonts` = a FontFaceSet with `add`, `delete`, `load` (resolves), `check` (true), `ready` (resolved), `forEach`, `status 'loaded'`; `body`, `head`, `title`), `navigator` (`gpu` = Dawn with the fallback-adapter retry, `userAgent 'node'`, no `wakeLock`), `requestAnimationFrame` / `cancelAnimationFrame` (setTimeout 16 ms), `createImageBitmap(blob | canvas | image | ImageData, opts)` → a napi canvas with `close()`, honouring `resizeWidth` / `resizeHeight`, `Image`, `ImageData`, `Path2D`, `HTMLCanvasElement`, `OffscreenCanvas` (a napi canvas with `convertToBlob`), `FontFace` (`load()` registers the bytes with `GlobalFonts.register(buffer, family)`; a `url(...)` source is fetched with the shim's `fetch`), `fetch` (relative and root-relative URLs resolved against `location` / `root`; `file:` read from disk into a `Response`; `data:`, `blob:` and `http(s):` passed to Node's `fetch`), `URL.createObjectURL` / `revokeObjectURL` (Node's), `AudioContext` / `webkitAudioContext` = `NodeAudioContext`, `OfflineAudioContext` / `webkitOfflineAudioContext` = `NodeOfflineAudioContext`, `AudioBuffer` = `NodeAudioBuffer`. `DOMAdapter.set(...)` with `getBaseUrl` = the page's folder URL. `GPUQueue.prototype.copyExternalImageToTexture` patched for napi sources (from the spike).
  `adapterLabel`: the adapter's `description`, else `<vendor> <architecture>`, plus ` (software)` when `isFallbackAdapter`.
  `registerPageFonts(stylesheets: string[], inlineStyles: string[]): Promise<string[]>` (exported): fetches each stylesheet that is not the pixi-effects loader.css (and each inline `<style>`), registers every `@font-face { font-family; src: url() }` with `GlobalFonts`, returns warnings for the ones it could not fetch.

- [ ] **Step 1: Failing tests** (pixi from this repository's `node_modules`):
  - after `installShim`, `new Application().init({ canvas: document.getElementById('stage'), width: 64, height: 32, background: '#ff0000', preference: 'webgpu' })`, `renderer.render(stage)`, `readCanvasTexture` → 64×32, pixel (10, 10) is red (format-aware), and `renderer.type` is WebGPU.
  - a `Sprite` from `Assets.load('<a 4×4 PNG data: URL of solid #00ff00>')` drawn at 0,0 scaled to 64×32 → pixel (10, 10) green.
  - a `Text` 'Hi' drawn white on black → some pixels in its box are above 200 (text rasterised).
  - `fetch('./assets/bgm.mp3')` with `pageFile` = `tests/films/x.html` → ok, bytes = the file's; `fetch('/tests/films/assets/bgm.mp3')` with `root` = the repository → the same bytes; `fetch('./missing.png')` → `ok: false`, status 404.
  - `new FontFace('PeTest', 'url(<a font file in node_modules or the repo>)').load()` then `GlobalFonts.has('PeTest')` → true.
  - `await new OfflineAudioContext(2, 48000, 48000).startRendering()` → length 48000 (the globals are the Node ones).
  - a second `installShim` with another page throws `native shim already installed`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(native): the browser shim a page needs in Node (Dawn, napi canvas, fonts, fetch, Web Audio)`.

### Task 6: The encoder (`encode.mjs`)

**Files:**
- Create: `ai/tools/native/encode.mjs`
- Test: `tests/tools/native/encode.test.ts`

**Interfaces:**
- Produces:
  - `ffmpegArgs({ format, width, height, frameRate, pixFmt: 'rgba' | 'bgra', scale = 1, quality = 'high', videoBitrate = null, audioFile = null, sampleRate = 48000, frames, out }): string[]` (pure).
    mp4: `-f rawvideo -pix_fmt <pixFmt> -s WxH -r <fps> -i pipe:0` [`-f f32le -ar <rate> -ac 2 -i <audioFile>`] `-vf scale=<w>:<h>:out_color_matrix=bt709:out_range=tv,format=yuv420p` (the `<w>:<h>` only when `scale < 1`: `max(2, round(width × scale / 2) × 2)`, as the library's even-side rule), `-c:v libx264 -preset medium -crf <CRF>` or the bitrate triple, `-g <round(2 × fps)>`, `-colorspace bt709 -color_primaries bt709 -color_trc bt709`, `-c:a aac -b:a <bitrate>` when audio, `-frames:v <frames>`, `-movflags +faststart -y <out>`.
    wav: audio input only, `-c:a pcm_s16le`. ogg: `-c:a libopus -b:a <bitrate>`.
  - `audioBitrate(codec: 'aac' | 'opus', quality): number` (the pinned table).
  - `writeAudioFile(buffer: AudioBuffer-like, file): void`: interleaved f32le.
  - `spawnEncoder(args): { write(buf: Uint8Array): Promise<void>; finish(): Promise<void>; kill(): void }`: backpressure respected; a dead ffmpeg rejects `write` with its last 500 bytes of stderr.

- [ ] **Step 1: Failing tests**:
  - `ffmpegArgs({ format: 'mp4', width: 1280, height: 720, frameRate: 30, pixFmt: 'bgra', frames: 90, out: 'o.mp4' })` contains `-crf 18`, `-g 60`, `-frames:v 90`, `-pix_fmt bgra`, no `-c:a`.
  - `scale: 0.5` on 1281×721 → `scale=640:360:…` (even sides).
  - `quality: 'low'` → `-crf 28`; `videoBitrate: '8M'` → `-b:v 8M -maxrate 8M -bufsize 16M` and no `-crf`.
  - `audioFile: 'a.f32'` → `-c:a aac -b:a 192000`; `quality: 'medium'` → `128000`.
  - `audioBitrate('opus', 'high')` = the pinned number.
  - real ffmpeg (skipIf none): 10 frames of solid blue 64×32 `rgba` written through `spawnEncoder`, then `ffprobe -count_frames` → 10 frames, 64×32, h264, yuv420p; decoding frame 5 gives blue within 3/255.
  - real ffmpeg: 1 s of a 440 Hz f32 stereo `writeAudioFile` + 30 frames at 30 fps → an audio stream of aac, 48000 Hz, duration 1.0 ± 0.05 s.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(native): ffmpeg encoding of raw frames and the mix (mp4, wav, ogg)`.

### Task 7: Frames (`frames.mjs`)

**Files:**
- Create: `ai/tools/native/frames.mjs`
- Test: `tests/tools/native/frames.test.ts`

**Interfaces:**
- Consumes: `movie._exportPlan` (Task 1), `readCanvasTexture`-style read-back (Task 5).
- Produces:
  - `blendInto(out: Uint8Array, sample: Uint8Array, alpha: number): void`: per byte `out = round(sample × alpha + out × (1 − alpha))`, as a 2D canvas `drawImage` with `globalAlpha` composes an opaque picture.
  - `makeReader(renderer): { enqueue(): Pending; finish(p: Pending): Promise<{ data: Uint8Array; format: 'rgba' | 'bgra' }>; destroy() }` (the spike's two-deep read-back, rows unpadded).
  - `blurTarget(renderer, reader)`: an object with `width`, `height` and `getContext('2d')` returning a recorder: `clearRect` resets, `globalAlpha` is remembered, `drawImage(stage)` enqueues a read-back with the current alpha; `result()` awaits them in order and folds them with `blendInto` (the first replaces). Passed as `target` to `movie._exposeFrame(frame, plan.motionBlur, target, false, true)`.
  - `drawFrames(movie, plan, onFrame: (pixels: Uint8Array, format, index) => Promise<void>, progress?: (done, total) => void): Promise<void>`: stops `movie.app.ticker` (and restarts it in `finally`), then for frame in `[plan.range.fromFrame, plan.range.toFrame)`: motion blur → `_exposeFrame` into `blurTarget` then `result()`; else `_drawExportFrame(frame)` and the two-deep reader; frames handed to `onFrame` in order.

- [ ] **Step 1: Failing tests**:
  - `blendInto` with out = 0, sample = 200, alpha = 1 → 200; then sample 100, alpha 0.5 → 150; then sample 0, alpha 1/3 → 100.
  - (skipIf no Dawn, uses the shim and the built `dist/`) a movie made in the test (`new Movie().init({ canvas, width: 64, height: 32, duration: 1, frameRate: 10, keepAwake: false, loader: false, composition: { layers: [a white rect moving x from 0 to 64 over 1 s] } })`): `drawFrames` gives 10 frames; frame 0's white pixels are left of frame 9's; `plan` with `motionBlur: { samples: 4 }` gives frames whose moving edge has grey pixels (between 30 and 225) that the unblurred frames lack.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(native): draw the export frames and read them back (motion blur as the library averages it)`.

### Task 8: `render --native` (the command)

**Files:**
- Create: `ai/tools/native/refuse.mjs`, `ai/tools/native/run.mjs`
- Modify: `ai/tools/render.mjs` (`--native` in SPEC and `parseRenderArgs`; the CLI branch imports `./native/run.mjs` only when `--native`)
- Test: `tests/tools/native/refuse.test.ts`, `tests/tools/native/run.test.ts`, `tests/tools/render.test.ts` (argument cases added)

**Interfaces:**
- Consumes: Tasks 2–7.
- Produces:
  - `refusals(composition): string[]`: a deep walk of the composition object (every array and plain object, components included); a layer with `type` in `video | movie | clip | footage` gives the video sentence; a layer with `type` in `shader | glsl | fragment` (or no `type`) and a `glsl` or `fragment` key gives the glsl sentence. Names from `name`.
  - `runNativeRender(opts, log, progress): Promise<result>` with the same result shape `runRender` returns (`page, file, logs, problems, duration, frames, width, height, frameRate, bytes, length, seconds`) plus `adapter`.
    Order: deps (Task 2) → read page (Task 4) → missing packages from `rewriteSpecifiers` (into the deps sentence) → version warning → `installShim` → `registerPageFonts` → wrap `Movie.prototype.init` and `Movie.prototype.rebuild` (imported from the resolved `pixi-effects`) so that `refusals(options.composition)` non-empty throws `new Error(<the sentences joined by '; '>)` before the original runs → run classic scripts (`vm.runInThisContext`) and the module entry → wait for `__ready` / an `init`/`uncaught`/`unhandled` log / the 60 s readiness limit / `--timeout` (Chrome's rules and sentences, reused from `render.mjs`) → `--var` / `--size` through `applyToPage` with a `cdp` whose `eval(expr)` is an indirect `eval` → font warnings for text style families `GlobalFonts` lacks (generic families excepted) → `plan = movie._exportPlan(<the same options renderScript builds>)` → `ffmpegArgs` → `drawFrames` piping into `spawnEncoder` → `.part` renamed to the output.
    The CLI branch calls `process.exit(code)` after printing (Dawn keeps Node alive).
  - `parseRenderArgs`: `--native` sets `o.native = true`; with it, the refusals listed in Global Constraints throw `UsageError('render: <option> is for the Chrome render: native writes mp4, wav and ogg')` (wording per option, one sentence each).

- [ ] **Step 1: Failing tests**:
  - `refusals`: a glsl shader named `sky` → the glsl sentence with `"sky"`; a `fragment` one unnamed → `"(unnamed)"`; a `wgsl` shader → none; a `video` layer inside a component definition → the video sentence; `type: 'clip'` → the video sentence.
  - `parseRenderArgs(['p.html', '--native', '-o', 'a.webm'])` → UsageError naming webm; `--native --webgl` → UsageError; `--native -o a.wav` → ok, format wav; `--native --scale 0.5 --range 1:2 --motion-blur 4` → ok.
  - `run.test.ts` (skipIf no Dawn or no ffmpeg; spawns `node ai/tools/render.mjs --native` with a 120 s wall-clock bound, pages written into a temp folder inside `tests/films/` and deleted after):
    - the template page with its import map pointed at `../../dist/…` (as `tests/films` pages do) → exit 0, the file exists, `pictureFrames` → 180 frames (6 s × 30), stdout's result line contains `· native (Dawn `.
    - a page whose module throws `new Error('boom')` at top level → exit 1, stderr contains `boom`, no output file and no `.part`.
    - a page with a glsl shader layer named `sky` → exit 1, stderr contains the glsl sentence, no file, and it exits before any frame (the progress line never printed).
    - a page with a `--var` that turns a layer into a glsl shader (`{ type: '{kind}', … }` with `vars: { kind: 'shape' }`, `--var kind=shader` and a glsl key) → refused with the glsl sentence.
    - a page whose import map lists `left-pad-not-installed` and imports it → exit 1, stderr contains `npm i -D left-pad-not-installed`.
    - a page that never sets `__ready` with `--timeout 10` → exit 1 within 15 s, the `__ready` sentence.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS; also `npx vitest run tests/tools/render.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(native): render --native, the page drawn in Node and encoded by ffmpeg`.

### Task 9: Native films (against Chrome) and determinism

**Files:**
- Create: `tests/films/native-layers.html`, `tests/films/native-scenes.html`, `tests/films/native-sound.html`, `tests/films/native.test.ts`, `tests/films/support/native.ts`
- Modify: `tests/films/COVERAGE.md` (group 16 **Native**), `package.json` (`"test:native": "vitest run tests/tools/native tests/films/native.test.ts"`)

**Interfaces:**
- Produces: `tests/films/support/native.ts`: `nativeEnabled` (films enabled + Dawn adapter + ffmpeg), `renderNative(name, args = []): Promise<string>` (spawns the CLI, returns the mp4 path in a temp folder), `chromeFile(name, opts)` (writes `withFilm(...).render(opts)` to a temp file), `frameAt(file, index): Promise<Buffer>` (`ffmpeg -vf select=eq(n\,K) -frames:v 1 -f rawvideo -pix_fmt rgb24`), `diff(a, b): { mean: number; over: number }` (mean absolute difference in /255, share of pixel values off by more than 40/255), `framemd5(file): Promise<string>`, `loudness(file): Promise<{ integrated: number; seconds: number }>` (`ffmpeg -af ebur128`).
- Films (1280×720, 30 fps, 3 s each, no network: every asset local or a `data:` URL; import maps at `../../dist/…` like the other films):
  - `native-layers`: shapes (rect, circle, gradient, a draw-on path), text (Latin and Japanese), an image asset given root-relative (`/tests/films/assets/<a PNG committed with the film>`) and one with a query string, a nested composition with a crossfade transition, a named filter (blur), a mask, a 2.5D card under a camera.
  - `native-scenes`: a `scene2d` layer, a `scene3d` layer (`register3D()`), a `canvas` layer, a `wgsl` shader layer.
  - `native-sound`: `music` (synth), an `sfx`, the `bgm.mp3` asset as an audio layer with a volume keyframe, `loudness: -16`.
- [ ] **Step 1: Write the films and the failing tests** (`describe.skipIf(!nativeEnabled)`):
  - per film: the native file has exactly 90 frames; frames 0, 45 and 89 compared with Chrome's export of the same film: `mean ≤ 3/255` and `over ≤ 0.02`.
  - `native-sound`: integrated loudness of native and Chrome files within 0.5 LU of each other and of −16; the native audio length within 60 ms of the picture.
  - determinism: `native-layers` and `native-scenes` rendered twice natively → equal `framemd5`.
  - `--range 1:2` on `native-layers` → 30 frames, frame 0 equals (diff mean ≤ 0.5/255) the full render's frame 30; `--motion-blur 4` → 90 frames that differ from the unblurred ones where the picture moves.
- [ ] **Step 2: Run** `npm run test:native` → the films' tests FAIL only where the measured numbers break the bounds, or pass. **Do not loosen a bound before finding the cause** (superpowers:systematic-debugging): a missing shim piece or a colour-space step is a bug, not a tolerance. A bound that must move (text is rasterised by Skia, not Chrome) is moved per film to the measured value rounded up, with the measured numbers written into COVERAGE.md and the plan's ledger as a ruling.
- [ ] **Step 3: Record** speed (frames per second, init time) for each film on this Mac in COVERAGE.md's group 16 row (measured, not gated).
- [ ] **Step 4: Commit** `test(native): films rendered natively match Chrome's export within a tolerance, twice the same, with their sound`.

### Task 10: Documents and the release notes

**Files:**
- Modify: `docs/api.md` (the render section, beside `--motion-blur` and "Sound only"; the `help render` text comes from it and from `render.mjs`'s SPEC), `docs/development.md`, `CHANGELOG.md` (Unreleased), `skills/pixi-effects/SKILL.md` (one line), generated files (`npm run build:ai`)
- Test: the existing doc tests (`npx vitest run tests/docs`)

- [ ] **Step 1**: the render docs: a "Rendering without Chrome (`--native`, experimental)" subsection: the command; what it needs (`npm i -D pixi-effects pixi.js webgpu @napi-rs/canvas`, plus `pixi-filters` / `@pixi/3d` when the page uses them, and `ffmpeg`; Linux needs a GPU with Vulkan or Mesa 25+ lavapipe); what it writes (mp4, wav, ogg); what it cannot draw (glsl / fragment shaders: write wgsl; video layers: until a later release); that `check`, `view`, PDF and the other containers stay Chrome's; that text is rasterised by Skia, so a native file is close to Chrome's but not pixel-identical.
- [ ] **Step 2**: `SKILL.md`: one line under the render command: "`render --native` renders without Chrome (experimental; no glsl shaders, no video layers: `help render`)". `docs/development.md`: `npm run test:native` (needs the devDependencies and ffmpeg). `CHANGELOG.md` Unreleased: the feature, marked experimental, and `movie._exportPlan` not mentioned (internal).
- [ ] **Step 3**: `npm run build:ai`; `npx vitest run tests/docs` → PASS; `node scripts/api-surface.mjs --check` → exit 0.
- [ ] **Step 4: Commit** `docs(native): render --native, what it needs and what it cannot draw`.

---

Self-review notes (kept for the executor): every spec goal maps to a task (command: 8; same drawing: 1, 7; stops: 8; determinism: 9; close to Chrome: 9; macOS + Linux: documented in 10, Linux not tested here; sound: 3, 6, 9). Left to the builder per the spec: the Node adapter details (Task 5 starts from the spike's), the read-back method (Task 7 starts from the spike's `copyTextureToBuffer`), the tolerance numbers (Task 9, from measurement, with the rule above).
