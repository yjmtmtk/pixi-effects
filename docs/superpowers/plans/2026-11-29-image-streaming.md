# Image streaming Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Assets may be a Blob, a File or a blob URL, and `rebuild({ assets })` changes them in place; and a movie whose photos are on screen at different times holds only the photos near the playhead in memory once all of them would exceed `imageMemory`; under that budget nothing changes.

**Architecture:** A per-movie `ImageStreamer` owns the photo textures, outside PixiJS's page-wide `Assets` cache. Each photo asset has ONE stable `Texture` per movie whose `source` is swapped between the real picture and a 1×1 transparent placeholder (the texture keeps its `orig`, so sizes, bounds and `width` keyframes never change). A pure `ImagePlan` built from the bound sequence tree says when each asset is on screen; `Movie._awaitVideoFrames(t)` — the one per-frame path shared by seek, playback, export and thumbnails — calls `streamer.prepare(t)` before the layers are awaited.

**Tech Stack:** TypeScript, PixiJS 8.23 (`ImageSource`, `Texture`, `loadImageBitmap`), vitest (happy-dom for units, `tests/films` for real Chrome).

**Spec:** `docs/superpowers/specs/2026-11-29-image-streaming-design.md` (read it first; this plan adds the decisions it leaves to the builder).

## Global Constraints

- A frame is a function of the script and the time: no path (snapshot, seek forward / backward / jump, export, playback, thumbnail, contact sheet, `inspect`, `pick`) may draw a different picture because of streaming.
- Under the budget a film loads, times and behaves as today; `Assets.get(name)` keeps working for every asset then.
- Movie option `imageMemory`: MB, a number > 0 (fractions allowed: films use `0.05`); written → used on every device. Default: desktop `1024`, phone / tablet `384`.
- Mobile when `navigator.userAgentData?.mobile === true`, or the user agent matches `/iPhone|iPad|iPod|Android/`, or `navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1`.
- Estimated bytes of a photo = width × height × 4.
- Lead (prefetch) = 3 s of movie time.
- `movie.imageMemory`: MB in use, read-only, `null` before init. Listed in `docs/api-surface.txt` (regenerate with `node scripts/api-surface.mjs`; `tests/docs/ApiSurface.test.ts` checks it).
- Warnings are one sentence that says what to write, prefixed `pixi-effects: `; `tests/tools/noFalseWarnings.test.ts` must stay green (no warning under the budget).
- Repo text in English; plain words, the house style of the existing comments.
- Commit per task with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Do not push, tag or publish.

## Decisions this plan adds to the spec (the builder's calls, made here)

1. **Photo formats only; the kind from the name, else from the MIME.** An asset is a *photo* (may stream) when its kind is one of png / jpeg / webp / avif / gif / bmp: read from a data URL's MIME or the path's extension (query and hash stripped: `.png .jpg .jpeg .webp .avif .gif .bmp`); for a Blob / File from its `type`; for a `blob:` URL or a URL with no known extension, from the MIME of the fetched content (spec §0). Other images (SVG, KTX2, `@2x` names) load through the `Assets` bundle as today and are kept loaded (reason `not a photo format`); when such an image, a sound or a video comes as a Blob or a nameless URL, the library makes an object URL (revoked at `destroy()`) and names the PixiJS parser explicitly (the `parser` field of an `Assets` entry in 8.23; for sounds and videos our own loaders take the Blob directly).
2. **Init without a double decode.** Photos load in parallel (6 at a time) through the streamer's own loader, adding up their bytes. While the total stays ≤ budget the textures are kept; at the end, under the budget, each one is also put in `Assets.cache` under its name (`Assets.get` works as today) and no streaming happens. Once the total passes the budget, no more photos are loaded: the rest are only *measured* (decode, read the size, close), the already-loaded ones stay resident in the streamer (they count against the budget and are evicted like any other), and streaming is on.
3. **The loader mirrors PixiJS.** `loadPhoto(url)` = `loadImageBitmap(url)` (exported by pixi.js) → `new ImageSource({ resource, alphaMode: 'premultiply-alpha-on-upload', resolution: getResolutionOfUrl(url) })` — the options of `node_modules/pixi.js/lib/assets/loader/parsers/textures/loadTextures.mjs` lines 60–75; read them and copy any further defaults. Measuring uses the same `loadImageBitmap` and `close()`s it, so EXIF orientation and sizes match.
4. **Who reaches the streamer.** `CompositionShape.images?: ImageStreamer` (set on the root shape in `_construct`, like `renderer`). `ImageSequence` takes its texture from it; `scene2d`'s `ctx.texture(name)` and `LumaWipe` (at construction, through `createFilter(spec, ctx)`) *pin* it. An asset that, after the first build, nothing took from the streamer is loaded through `Assets.load({ alias, src })` (page code may `Assets.get` it) and dropped from the streamer.
5. **Pins load before the first frame:** `prepare(t)` first awaits every pin still loading.
6. **The playhead's frame is protected:** `prepare(t, protectAt)` never evicts an asset needed at `protectAt` (Movie passes the playhead's time), so `thumbnail`, `contactSheet`, `onionSkin`, `review` put the canvas back without a reload.
7. **Ahead loads** start only when they fit under the budget after evicting what may be evicted; otherwise they are skipped (the frame that needs them waits).
8. **GPU upload during the prefetch:** after a load the streamer calls `renderer.texture.initSource(source)` (GPU) / the WebGL equivalent in `GlTextureSystem` (find the method that uploads a source without drawing; if there is none, bind it once) so the upload does not land on a playback frame.

## Review Focus

1. **A `width` / `height` / `scale: 'cover'` keyframe on a streamed photo that was released and loaded again** — the box must be the same as with the photo always loaded (the stable texture keeps `orig`). Pinned by Task 5 case `sizes after reload`.
2. **Scrubbing back and forth across a photo boundary while playing** (the Controller's seek bar) — no blank frame and no reload loop. Pinned by Task 5 case `scrub`.
3. **The same photo used by two layers at different times, and as a mask** — released only after the last use; the mask still cuts. Pinned by Task 5 case `shared and mask`.
4. **`setVars` while playing on a streaming film** — the frame after the rebuild has its photo, nothing reloads that was resident. Pinned by Task 5 case `setVars`.
5. **A photo that fails to load mid-playback (404 after init)** — the same sentence an init failure gives today, through `_emitError('playback', …)`, and the frame is not drawn with the placeholder silently in export (export fails). Pinned by Task 5 case `lost photo`.

---

### Task 1: The budget and what a photo is

**Files:**
- Create: `src/core/imageBudget.ts`
- Test: `tests/core/imageBudget.test.ts`

**Interfaces:**
- Produces:
  - `type DeviceClass = 'desktop' | 'mobile'`
  - `deviceClass(nav?: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> & { userAgentData?: { mobile?: boolean } }): DeviceClass` (default `globalThis.navigator`; no navigator → `'desktop'`)
  - `DEFAULT_IMAGE_MEMORY: Record<DeviceClass, number>` = `{ desktop: 1024, mobile: 384 }`
  - `resolveImageMemory(option: unknown, nav?): { mb: number; from: 'written' | DeviceClass }` — throws `pixi-effects: movie.init(): imageMemory is megabytes, a number above 0 (imageMemory: 512), got <JSON>` for anything else but `undefined`
  - `type AssetKind = 'photo' | 'image' | 'sound' | 'video'`
  - `kindFromName(src: string): AssetKind | null` — data URL MIME or extension; `null` for `blob:` URLs and unknown extensions (decision 1)
  - `kindFromMime(mime: string): AssetKind | null` — `image/(png|jpeg|webp|avif|gif|bmp)` → photo, other `image/*` → image, `audio/*` (and `application/ogg`) → sound, `video/*` → video
  - `unknownKindMessage(name: string, mime: string): string` = `pixi-effects: asset "<name>": could not tell what kind of file it is (MIME "<mime>"); use a picture (png, jpg, webp, avif, gif, bmp, svg), a sound (${AUDIO_FORMATS}) or a video (mp4, webm, mov, mkv)` (`AUDIO_FORMATS` from `src/core/AssetLoader.ts`; move it here and re-export if that avoids a cycle)
  - `photoBytes(w: number, h: number): number` = `w * h * 4`
  - `MB = 1024 * 1024`

- [ ] **Step 1: Write the failing tests** — `deviceClass`: a desktop Chrome UA → `'desktop'`; an iPhone Safari UA, an Android Chrome UA, `{ userAgentData: { mobile: true } }` → `'mobile'`; `platform 'MacIntel'` with `maxTouchPoints 5` → `'mobile'`, with `0` → `'desktop'`. `resolveImageMemory(undefined, iphone)` → `{ mb: 384, from: 'mobile' }`; `(undefined, desktop)` → `{ mb: 1024, from: 'desktop' }`; `(512, iphone)` → `{ mb: 512, from: 'written' }`; `(0.05, desktop)` → `0.05`; `0`, `-1`, `'1GB'`, `NaN` throw the sentence above. `kindFromName`: photo for `a.JPG`, `p/b.webp?v=2`, `c.png#x`, `data:image/jpeg;base64,…`; image for `d.svg`, `data:image/svg+xml,…`, `e.ktx2`; sound for `m.ogg`; video for `v.mp4`; `null` for `blob:http://x/1`, `/api/photo/7`, `f.json`. `kindFromMime`: `image/jpeg` → photo, `image/svg+xml` → image, `audio/mpeg` → sound, `application/ogg` → sound, `video/mp4` → video, `application/octet-stream` and `''` → `null`.
- [ ] **Step 2: Run** `npx vitest run tests/core/imageBudget.test.ts` — expected FAIL (module not found).
- [ ] **Step 3: Implement** `src/core/imageBudget.ts` with the signatures above.
- [ ] **Step 4: Run** the same command — expected PASS.
- [ ] **Step 5: Commit** `feat(images): the imageMemory budget per device and what counts as a photo`

### Task 2: When each photo is on screen (the plan)

**Files:**
- Create: `src/core/imagePlan.ts`
- Test: `tests/core/imagePlan.test.ts`

**Interfaces:**
- Consumes: `Sequence` (`src/sequences/Base.ts`: `spec`, `absoluteStart`, `duration`, `maskSequence`, `_children`), `localClock()` of compositions (`src/sequences/Composition.ts:75`) — walk the tree exactly as `collectVideoSequences` (`src/core/Movie.ts:1523`) does.
- Produces:
  - `interface ImageUse { asset: string; layer: string; start: number; end: number; clocked: boolean; noDuration: boolean }`
  - `collectImageUses(root: Sequence): ImageUse[]` — one per `type: 'image'` sequence (masks included); `clocked` when any ancestor composition has a `localClock()`; `noDuration` when the layer's spec has no `duration`; `layer` = the layer's name or `describeLayer(spec)` (`src/core/lint.ts`).
  - `type PinReason = 'inside a composition with its own time' | 'a luma map' | 'read by scene2d' | 'not a photo format'`
  - `interface ImagePlan { intervals: Map<string, Array<[number, number]>>; pinned: Map<string, PinReason>; noDuration: Map<string, string[]> /* asset → layer names */; neededAt(t: number): Set<string>; aheadOf(t: number, lead: number): Set<string> }`
  - `planImages(uses: ImageUse[], extraPins?: Map<string, PinReason>): ImagePlan` — an asset with any `clocked` use is pinned with that reason and has no intervals; `neededAt` = assets with an interval `[s, e]` where `s ≤ t ≤ e`; `aheadOf` = assets with `t < s ≤ t + lead` not in `neededAt(t)`; pinned assets are in neither.

- [ ] **Step 1: Write the failing tests** with plain fake sequence objects (no PixiJS): two photos `a` at [0,2], `b` at [2,4] → `neededAt(1)` = {a}, `neededAt(2)` = {a,b}, `aheadOf(0.5, 3)` = {b}, `aheadOf(1.5, 0.4)` = {}; one asset used by two layers [0,1] and [5,6] → two intervals, `neededAt(3)` empty; a mask image sequence contributes its interval; an image under a composition whose `localClock()` returns a function → pinned `'inside a composition with its own time'`, not in `neededAt`; `extraPins` `{ w: 'a luma map' }` → pinned; a layer without `duration` → listed in `noDuration` under its asset.
- [ ] **Step 2: Run** `npx vitest run tests/core/imagePlan.test.ts` — FAIL.
- [ ] **Step 3: Implement** `src/core/imagePlan.ts` (intervals sorted; queries are linear scans — 200 assets is small).
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(images): a plan of when each photo is on screen`

### Task 3: The streamer

**Files:**
- Create: `src/core/ImageStreamer.ts`
- Test: `tests/core/ImageStreamer.test.ts`

**Interfaces:**
- Consumes: `ImagePlan` (Task 2), `photoBytes`, `MB` (Task 1).
- Produces:
  - `interface TextureOps<T, S> { makeTexture(w: number, h: number, placeholder: S): T; setSource(tex: T, src: S): void; load(url: string): Promise<S>; measure(url: string): Promise<{ width: number; height: number }>; upload(src: S): void; destroySource(src: S): void; placeholder(): S }` — the streamer is generic so units use fakes; `pixiTextureOps(renderer: Renderer): TextureOps<Texture, TextureSource>` lives in the same file (decisions 3, 8; `makeTexture` builds `new Texture({ source: placeholder, frame: new Rectangle(0, 0, w, h), orig: new Rectangle(0, 0, w, h) })` — verify in Task 5 that a sprite's `width` setter uses `orig`).
  - `class ImageStreamer<T = Texture, S = TextureSource>`:
    - `constructor(ops: TextureOps<T, S>, budgetBytes: number, opts: { lead?: number /* 3 */; warn?: (s: string) => void /* console.warn */; budgetMB: number })`
    - `add(name: string, url: string, size: { width: number; height: number }, loaded?: S): void` — `loaded` = a source from the init pass (resident).
    - `has(name: string): boolean`; `size(name): { width: number; height: number }`
    - `texture(name: string): T` — the stable texture (placeholder source when not resident); marks the asset *taken*.
    - `pin(name: string, reason: PinReason): T` — `texture()` + never evicted + load started; `prepare` awaits it.
    - `setPlan(plan: ImagePlan): void` — the plan's `pinned` become pins.
    - `prepare(t: number, protectAt?: number): Promise<void>` — order: await pending pins → load (await) `neededAt(t)` → evict LRU (by last time needed) among assets not pinned, not in `neededAt(t)`, not in `neededAt(protectAt)`, not in `aheadOf(t, lead)`, until resident ≤ budget → start `aheadOf(t, lead)` loads that fit (decision 7), not awaited. Concurrent requests for one asset share one promise. A load that rejects rejects `prepare` with `pixi-effects: image asset "<name>" (<url>) could not be loaded: <reason>`.
    - `residentAt(t: number): boolean` — every asset `neededAt(t)` (and every pin) is resident; used by `thumbnail`.
    - `startAhead(t: number): void` — start loads for `neededAt(t)` without awaiting (the thumbnail's miss).
    - `untaken(): string[]` — assets no `texture()` / `pin()` asked for (decision 4); `drop(name): void` destroys and forgets one.
    - `get stats(): { budgetMB: number; totalBytes: number; residentBytes: number; residentCount: number; peakBytes: number; peakAt: number | null; streamed: number; pinned: Array<{ name: string; reason: PinReason }>; loads: number }`
    - `destroy(): void` — destroys every real source.
    - The over-budget warning (spec §3), once per streamer, when the bytes of `neededAt(t)` plus pins exceed the budget: `pixi-effects: <n> images are on screen at once at <t> s (<size>), over imageMemory <mb> MB: they are all kept loaded` and, when any of them has `noDuration` layers, ` — <k> of them last to their parent's end because their layers have no duration (<first 3 layer names>…): give them a duration and they load only around their turn`. `<size>` in MB below 1 GB, GB with one decimal above.

- [ ] **Step 1: Write the failing tests** with fake ops (sources are `{ id, bytes }` objects; `load` resolves on a manual trigger; count calls): budget of 2 photos (each 100×100 → 40 000 bytes, budget 80 000) and photos a [0,1], b [1,2], c [2,3], d [3,4]: `prepare(0.5)` → a resident, b started ahead (b, c, d are within the 3 s lead; only b fits); `prepare(2.5)` → c resident, a evicted first (least recently needed), then b evicted so that d (ahead) fits: resident {c, d}; `prepare(0.5)` again → a reloaded (`loads` grows by 1); with `protectAt = 2.5` at `prepare(3.5)`, c is not evicted; pins never evicted and awaited before needed loads; two `prepare` at once load each asset once; four photos all at [0,4] over the budget → all loaded, warning printed once with "4 images are on screen at once at 0 s" and, with `noDuration` layers, the duration hint; `residentAt` false before load, true after; a rejected load → `prepare` rejects with the sentence; `destroy` calls `destroySource` for every resident source; `texture(name)` returns the same object every time and its source is the placeholder when not resident; `stats.peakBytes` is the max of `residentBytes` seen.
- [ ] **Step 2: Run** `npx vitest run tests/core/ImageStreamer.test.ts` — FAIL.
- [ ] **Step 3: Implement** `src/core/ImageStreamer.ts`.
- [ ] **Step 4: Run** — PASS. Also `npm run test:fast` — PASS (nothing else changed yet).
- [ ] **Step 5: Commit** `feat(images): a per-movie streamer that keeps only the photos near the playhead`

### Task 4: Loading at init, the option, destroy

**Files:**
- Modify: `src/core/AssetLoader.ts:85-92` (`loadAssetBundle`)
- Modify: `src/core/Movie.ts` — `MovieOptions` (line 46), `warnUnknownOptions` list (line 409), init around line 482–486, getters (near line 351), `destroy()` (line 1431)
- Modify: `src/types.ts` (`CompositionShape.images?`)
- Test: `tests/films/media-image-streaming.html`, `tests/films/media-image-streaming.test.ts` (created here, cases added in Task 5)

**Interfaces:**
- Consumes: Tasks 1 and 3.
- Produces:
  - `loadAssets(assets: AssetSpec[], audioContext: AudioContext, budget: { mb: number }, ops: TextureOps<Texture, TextureSource>, onProgress?: (fraction: number) => void): Promise<{ streamer: ImageStreamer | null; totalBytes: number }>` replacing `loadAssetBundle` (update its callers): non-photos go through the `'pixi-effects'` bundle as today; photos follow decision 2. Under the budget: `streamer` is `null`, every photo is in `Assets.cache` under its name. Over: `streamer` holds every photo, none is in `Assets.cache`.
  - `MovieOptions.imageMemory?: number` with a doc comment (the spec's sentence and the device defaults).
  - `get imageMemory(): number | null` on `Movie`.
  - `/** @internal */ get imageStats(): (ImageStreamer['stats'] & { from: 'written' | DeviceClass; streaming: boolean }) | null` — under the budget `{ streaming: false, totalBytes, budgetMB, from, … zeros }`.
  - The `assets` stage of `loadprogress` still ticks once per asset (a measured photo is a tick).
  - `AssetSpec.src: string | Blob` (`src/types.ts:56`; grep every reader of an asset's `src` — loaders, lint, the tools — and make each take a Blob).
  - `resolveSource(spec: AssetSpec): Promise<{ kind: AssetKind; url: string; blob: Blob | null }>` in `src/core/AssetLoader.ts` (decision 1): a string with a known name → no fetch; a Blob → its `type`; otherwise fetch once and read the response's MIME (keep the fetched Blob as `blob` for this load; do not keep it for a URL that is not `blob:` — the browser cache serves a reload). Unknown → throw `unknownKindMessage`. Photos load from `blob` when there is one (`createImageBitmap(blob)`, the same options as decision 3), else from `url`. A streamed photo keeps its Blob (from a Blob / File / `blob:` URL) to load again.
  - Object URLs the library made are revoked in `destroy()`.

- [ ] **Step 1: Write the film and its first failing cases.** `media-image-streaming.html` (pattern of `tests/films/media-image-size.html`): query `n` photos (default 12), each a 64×64 PNG data URI of a distinct flat colour (`hsl(i*30, 80%, 50%)`), one image layer per photo at `at: i * 0.5, duration: 0.5`, full canvas (`scale: 'cover'`), 320 × 180, 30 fps, duration `n * 0.5`; `?mem=` → `imageMemory`; exposes `window.colourAt(frame)` (the snapshot's centre pixel), `window.stats()` (`movie.imageStats`), `window.__logs`. Cases: (a) without `mem` (desktop default): `stats().streaming === false`, `movie.imageMemory === 1024`, `Assets.get('p0')` is a texture (expose `window.hasAsset(name)`), logs empty; (b) `mem=0.05` (≈ 3 photos): `streaming === true`, `movie.imageMemory === 0.05`, `hasAsset('p0') === false`, logs empty. (c) `?src=blob` gives each photo as a `Blob` (`image/png`), `?src=bloburl` as `URL.createObjectURL(blob)`, `?src=file` as `new File([blob], 'photo')` (no extension): every frame's `colourAt` equals the data-URI film, with and without `mem=0.05`, and with `mem=0.05` `stats().streaming === true`. (d) `?sound=bloburl` adds the film's existing test sound (`tests/films/media/`) as a blob URL: `movie.audioBuffer` has its duration. (e) `?src=junk` gives one asset as `new Blob(['x'], { type: 'application/octet-stream' })`: init rejects with `could not tell what kind of file it is (MIME "application/octet-stream")`.
- [ ] **Step 2: Run** `npm run build && npx vitest run tests/films/media-image-streaming.test.ts` — FAIL.
- [ ] **Step 3: Implement** `loadAssets`, the option (validation from Task 1; a misspelling caught by the existing `warnUnknownOptions`), `rootShape.images = streamer` in `_construct`, the getters, `streamer.destroy()` in `destroy()`. `_awaitVideoFrames` is not touched yet.
- [ ] **Step 4: Run** the film test — PASS; `npm run test:fast` — PASS; `npx vitest run tests/films/media-image-size.test.ts tests/films/determinism.test.ts` — PASS (under-budget path unchanged).
- [ ] **Step 5: Commit** `feat(images): photos load up to imageMemory at init; over it they are measured and streamed`

### Task 5: Layers take their photos from the streamer; every frame path prepares

**Files:**
- Modify: `src/sequences/Image.ts:20-37` (`build`), plus `destroy`
- Modify: `src/core/Movie.ts` — `_awaitVideoFrames` (line 814), init after `bindTimeline` (line 491), `_doRebuild` swap (around line 703), `thumbnail` (line 902)
- Modify: `src/sequences/Scene2D.ts:126,382` (`ctx.texture`)
- Modify: `src/filters/index.ts:58` (`createFilter(spec, ctx?)`), `src/filters/LumaWipe.ts` (pin at construction), `src/sequences/Base.ts` `buildFilters` (pass `{ images: this.root.images }`)
- Test: `tests/films/media-image-streaming.test.ts`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces: no new exports; `createFilter(spec: FilterSpec, ctx?: { images?: ImageStreamer }): NamedFilter`.

Behaviour:
- `ImageSequence.build`: when `this.root.images?.has(asset)` → `texture = images.texture(asset)`, `intrinsicWidth/Height = images.size(asset)`; the `scaleMode` logic (`ORIGINAL_SCALE_MODE`) runs on the real source each time the texture's source changes to a non-placeholder one (listen to the texture's `update` event; remove the listener in `destroy`). Never write `scaleMode` on the placeholder.
- Init and every rebuild swap: `images.setPlan(planImages(collectImageUses(root), extraPins))`, where `extraPins` are what `pin()` collected; after the first build, `untaken()` assets are loaded with `Assets.load({ alias, src })` and `drop()`ped (decision 4).
- `_awaitVideoFrames(t)`: first `await this._images?.prepare(t, this._timeOf(this._currentFrame))`.
- `thumbnail`: before `_thumbRun` is set, if `this._images && !this._images.residentAt(this._timeOf(frame))` → `this._images.startAhead(t)`; return `null`.
- `scene2d` `ctx.texture(name)`: a streamer asset → `images.pin(name, 'read by scene2d')`; otherwise as today.
- `LumaWipe` with a non-built-in map: in its constructor, when `ctx.images?.has(map)` → `this._pinned = ctx.images.pin(map, 'a luma map')`; `apply` uses `_pinned` before `Assets.get`.

- [ ] **Step 1: Write the failing cases** in `media-image-streaming.test.ts` (each compares against the same film with no `mem`, i.e. everything loaded):
  - `every frame`: for frames 0…last, `colourAt(f)` with `mem=0.05` equals without `mem` — forward, then backward, then the order `[17, 2, 40, 2, 0, last]`.
  - `export`: `movie.render()` frames (use the `export-frames` film's way of reading frames back) equal the snapshots with `mem=0.05`.
  - `playback`: the `determinism-playback-vs-seek` way (every frame drawn while playing is the snapshot of that frame) with `mem=0.05`.
  - `resident bound`: after each seek, `stats().residentBytes <= 0.05 * MB` or the warning was printed; `stats().peakBytes` ≤ the budget plus one photo.
  - `sizes after reload` (Review Focus 1): `?sizes=1` gives photo 0 the keyframe `width: 200 → 100` and photo 1 `scale: 'cover'`; seek to the end then back: `inspect` bounds equal those without `mem`.
  - `scrub` (Review Focus 2): play, and while playing `gotoFrame` 10 times alternating across the boundary of photos 3 / 4 at 50 ms; after `pause`, every frame `colourAt` still equals the reference and `stats().loads` ≤ 2 × n.
  - `shared and mask` (Review Focus 3): `?shared=1` uses `p0` again at the end and as a mask of photo 5; frames equal the reference; `p0` is reloaded at most once.
  - `setVars` (Review Focus 4): a film var `{ tint }` used by photo 2; play to frame 20, `setVars`; the frame after equals the reference with that var; `stats().loads` did not grow for the resident photos.
  - `lost photo` (Review Focus 5): `?lost=1` makes photo 8's src a URL the page's fetch hook answers 404 after init (`window.__fail404 = true`); `render()` rejects with a message containing `image asset "p8"`; seeking there in playback emits `error` with stage `playback`.
  - `pins`: `?pins=1` adds a composition with `speed: 0.5` holding `p1`, a `transition: { kind: 'luma', map: 'p2' }` between two layers, and a `scene2d` whose setup draws `ctx.texture('p3')`; their frames equal the reference; `stats().pinned` lists `p1` `inside a composition with its own time`, `p2` `a luma map`, `p3` `read by scene2d`.
  - `together over the budget`: `?together=1` puts 6 photos at [0, n·0.5]; frames equal the reference; one warning containing `on screen at once` and `imageMemory 0.05 MB`.
  - `no duration`: `?noduration=1` drops `duration` from every layer; the warning contains `give them a duration`.
  - `thumbnail`: at frame 0, `thumbnail(last)` → `null`, the canvas still shows frame 0's colour, after `await` of 1 s `thumbnail(last)` → a canvas whose centre is the last photo's colour.
  - `two movies`: `?twin=1` makes a second movie on the page with the same assets and `mem`; seek A to the end and B to the start, then both to the middle: both match the reference.
- [ ] **Step 2: Run** `npm run build && npx vitest run tests/films/media-image-streaming.test.ts` — the new cases FAIL.
- [ ] **Step 3: Implement** the behaviour above.
- [ ] **Step 4: Run** the film test — PASS; `PE_BACKEND=webgl npx vitest run tests/films/media-image-streaming.test.ts` — PASS; `npm run test:changed` — PASS.
- [ ] **Step 5: Commit** `feat(images): image layers, luma maps and scene2d take photos from the streamer; every frame path prepares them`

### Task 6: `rebuild({ assets })` — add, remove and replace assets without making a new Movie

Spec §8. Today an app that adds or removes a photo makes a new `Movie` and keeps the textures itself, which defeats streaming.

**Files:**
- Modify: `src/core/Movie.ts` — `RebuildOptions` (line 140), `RebuildReport` (line 148), `_doRebuild` (line 657), `warnUnknownOptions` of `rebuild()` if it has one
- Modify: `src/core/AssetLoader.ts` (a function that loads only the added assets into the movie's existing state)
- Modify: `src/core/ImageStreamer.ts` (`add` after init; `drop` of a removed asset)
- Test: `tests/films/media-image-streaming.test.ts` (+ the html)

**Interfaces:**
- Consumes: Tasks 3–5 (`loadAssets` state, `ImageStreamer.add` / `drop`, `resolveSource`).
- Produces:
  - `RebuildOptions.assets?: AssetSpec[]` — the WHOLE new list (declarative, like `composition`). An asset is *the same* when its name and `src` are the same (`===`; a Blob by identity); otherwise it is removed and/or added.
  - `RebuildReport.assets?: { added: string[]; removed: string[] }` — present only when `assets` was given.
  - `async loadAddedAssets(added: AssetSpec[], state): Promise<void>` / `releaseAssets(removed: string[], state): void` in `AssetLoader.ts`, where `state` is what `loadAssets` returned plus what it needs to go on (name it `AssetState`; `loadAssets` returns it).

Behaviour:
- Added assets load before `_construct`, off stage, while the old composition plays (the rebuild path already builds off stage). Removed ones are released only after the swap (the old tree may show them until then): a streamed photo is `drop`ped; a photo in `Assets.cache` (under the budget) is removed from the cache and its texture destroyed; a sound / video asset this movie loaded is unloaded. An object URL the library made for it is revoked.
- The budget is re-counted with the new list. Streaming off and the new total over the budget → streaming turns on: the photos in `Assets.cache` move into a new streamer as resident (removed from the cache, `add(name, url, size, source)`), and `rootShape.images` is set for the new tree. Streaming on and the total falls under the budget → it stays on (nothing visible changes; fewer cases).
- A composition that names a removed asset fails the rebuild with the same error an unknown asset gives at init today; the old composition keeps playing (the rebuild path's existing failure handling).
- A sound asset added or removed makes the sound mix again (`_mixSound` already decides `'mixed'`).

- [ ] **Step 1: Write the failing cases** (the film gets `window.rebuildWith(nPhotos, opts)` that calls `movie.rebuild({ assets, composition })` for the first `nPhotos` photos):
  - `add`: a 12-photo film, `rebuildWith(15)` → every frame equals a film initialised with 15 photos (`?n=15`); `report.assets.added` = `['p12', 'p13', 'p14']`, `removed` = `[]`.
  - `remove`: `rebuildWith(9)` → `removed` = `['p9', 'p10', 'p11']`; under the budget `hasAsset('p9') === false`; with `mem=0.05` `stats()` no longer counts them.
  - `replace`: same name `p0`, a different colour's data URI → frame 0 shows the new colour; `added` and `removed` both contain `p0`.
  - `cross the budget`: `?n=2&mem=0.15` (under), `rebuildWith(12)` → `stats().streaming === true`, every frame equals the reference, `hasAsset('p0') === false`.
  - `while playing`: `play()`, `rebuildWith(15)` → `isPlaying` stays true, no `error` event, logs empty.
  - `removed but named`: `rebuild({ assets: first 11, composition: still naming p11 })` rejects; the old composition still draws frame 0 as before.
  - `blob identity`: `?src=blob`, `rebuildWith(12)` with the same Blob objects → `added` and `removed` are empty and `stats().loads` does not grow.
- [ ] **Step 2: Run** `npm run build && npx vitest run tests/films/media-image-streaming.test.ts` — the new cases FAIL.
- [ ] **Step 3: Implement** the behaviour above.
- [ ] **Step 4: Run** the film test — PASS; `npx vitest run tests/films/variables.test.ts tests/core` and the existing rebuild tests (`grep -l "rebuild(" tests -r`) — PASS.
- [ ] **Step 5: Commit** `feat(rebuild): rebuild({ assets }) adds, removes and replaces assets in place`

### Task 7: check, docs, coverage

**Files:**
- Modify: `ai/tools/check.mjs` (read `movie.imageStats` next to `loadStages`, line 524; print next to the `loading` line, line 972)
- Modify: `docs/dsl.md` (the Assets section, line 1116), `docs/api.md` (the movie state list, line 546; `thumbnail`, line 119: a streamed photo not loaded yet gives `null`; `rebuild()`: `assets` is the whole new list, `report.assets`), `docs/api-surface.txt` (regenerated), `tests/films/COVERAGE.md` (Media group: the new film), `CHANGELOG.md` (Unreleased)
- Test: a case in `tests/films/media-image-streaming.test.ts` that runs `node ai/tools/pixi-effects.mjs check tests/films/media-image-streaming.html?mem=0.05` (see how `tests/films/check-motion.test.ts` runs check) and one without `mem`.

`check` lines (only these):
- streaming on: `  images    12 photos, 192 KB if all loaded · imageMemory 0.05 MB (written): 12 stream, at most 150 KB at once (at 2.5 s) · kept loaded: p1 (inside a composition with its own time)` — sizes formatted as `loadStages`' neighbours do; the `kept loaded` part only when there are pins.
- streaming off, budget not written, total above the phone default: `  images    600 MB of photos: under this desktop's 1024 MB; on a phone (384 MB) they load near their turn`.
- otherwise: no line.

- [ ] **Step 1: Write the failing check cases** — with `mem=0.05` the output contains `images    12 photos` and `12 stream`; without `mem` it contains no `images` line.
- [ ] **Step 2: Run** them — FAIL.
- [ ] **Step 3: Implement** the check lines; write the docs: in `docs/dsl.md` Assets, first a sentence that `src` may be a URL, a data URL, a `blob:` URL, or a Blob / File the user picked (`{ name: 'p1', src: file }`, the kind read from its MIME); then one paragraph — photos (png, jpg, webp, avif, gif, bmp) over `imageMemory` (1024 MB on a desktop, 384 MB on a phone or tablet, or the number you write) load near their turn and are released after; photos on screen together all stay loaded; a layer without `duration` is on screen to its parent's end; `Assets.get` of such a photo gives nothing (use an image layer or `ctx.texture`). Run `node scripts/api-surface.mjs` and `npm run build:ai`.
- [ ] **Step 4: Run** the check cases, `npx vitest run tests/docs tests/tools/noFalseWarnings.test.ts` — PASS; `npm run test:webgl` — PASS.
- [ ] **Step 5: Commit** `feat(check): the images line; docs for imageMemory`

### Task 8: The phone default on a real phone (the owner)

Not code. Before a release: open a 200-photo film (12 MP JPEGs) on a real iPhone with `imageMemory` 384 and 512, play it through, and see whether Safari reloads the tab. Keep 384 or change `DEFAULT_IMAGE_MEMORY.mobile` (Task 1) to what held, in the same commit as the CHANGELOG line. The release itself waits for the owner's go, as always.
