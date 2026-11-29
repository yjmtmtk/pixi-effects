# Image streaming: photos load near their turn, over a memory budget

Date: 2026-11-29. Status: design approved in conversation (approach A); written for the builder.

## Why

`movie.init({ assets })` loads every asset at once (`src/core/AssetLoader.ts` `loadAssetBundle` → `Assets.loadBundle`) and nothing is ever released until `destroy()`. A film of 200 photos needs more than 2 GB of textures, though only one or a few photos are on screen at any moment. A film whose photos are shown **one after another** must work without the author doing anything. A film that shows all of them **at once** cannot be helped and stays as it is (the owner's words: "一度に出るならしょうがない").

## Goals

- An image asset shown by image layers that are on screen at different times is decoded shortly before its first layer is on screen and released after its last layer is off screen, when the movie's images would not fit in a budget.
- Under the budget, nothing changes: every image is loaded at init and kept, as today.
- Every picture is the same as today: snapshot, seek forward / backward / by jumps, export, thumbnails, contact sheet, `inspect`, `pick`. Export and seek wait for an image they need, so a missing texture is never drawn.
- Live playback does not stall on a photo it could have seen coming: images are fetched, decoded and uploaded to the GPU a few seconds ahead.
- The author writes nothing new. One optional movie option tunes the budget.
- The tools say what happened (see "check").

## Non-goals

- Many photos on screen at the same time: they all stay loaded (a warning says the budget is exceeded by what is on screen at once, see below).
- Decoding at display size / downscaling large photos.
- Video, audio and glTF textures (video already decodes frame by frame; out of scope).

## Anti-goals (a failure even if it works)

- A picture that differs from today's in any path (export, seek, playback, thumbnail).
- A film under the budget that behaves, loads or times differently from today.
- A new key the author must know for the 200-photo case to work.
- A silent fallback: when streaming is off for a reason the author might not expect, `check` says why.

## Constraints

- Time is deterministic: a frame is a function of the script and the time (docs/philosophy.md). Streaming changes only when memory is used, never what is drawn.
- Every per-frame preparation already goes through one path: `Movie._awaitVideoFrames(t)` (`src/core/Movie.ts:814`), called by seek (`_goto`), playback (`play` → `_goto`, a frame is skipped while one is in flight), export, thumbnails. Streaming hooks into that path; it adds no second one.
- Shared vocabulary, one-line common case, did-you-mean warnings for a misspelt option (memory: AI-friendly as it grows).
- Breaking changes are allowed (sole user), but none is needed here.

## Approaches considered

- **A. Automatic, with a memory budget (chosen).** Streaming turns on by itself only when the estimated memory of all images is over a budget; under it, today's behaviour. Chosen because the 200-photo film works with nothing written, and every smaller film is untouched.
- B. Opt-in per asset or per movie (`load: 'lazy'`). Same machinery, but only works when the author knows to write it; without it the original failure remains.
- C. Always stream, no budget. One code path, but every existing film would start loading during playback and could hitch; the change reaches every film.

## The design

### 0. Sources: a Blob, a File, a blob URL (added 2026-11-29, the owner's go)

A web app that makes a video from files the user picked (pixi-express) cannot pass them today: PixiJS picks the image loader by a data URL's MIME or the URL's extension, and our audio / video loaders by the extension, so a `blob:` URL (no extension) is refused. The app's workaround preloads every texture itself and relies on `Assets.get(name)` being what an image layer reads, which defeats streaming and breaks silently if the loading changes.

- `AssetSpec.src` is `string | Blob` (a `File` is a Blob): `assets: [{ name: 'p1', src: file }]`. The library makes any object URL it needs and the app manages nothing: an object URL for a sound, a video or a non-photo picture is revoked at `destroy()`; a photo kept in PixiJS's cache under the budget keeps its object URL like any `src` (page code may `Assets.unload` / `Assets.load` it by name, and another movie may show the same texture), until a rebuild lets the photo go when no movie shows it (final review item 7: nothing loads from the URL then).
- The kind (image / sound / video) comes from the name when it says (data URL MIME, extension), otherwise from the content's MIME: a Blob's `type`, or for a `blob:` URL or a URL without a known extension, the MIME of what a fetch returns. No new key (`type: 'image'`) is added: the kind can always be read, and one key less is one thing less to know.
- A photo (any raster picture MIME: png / jpeg / webp / avif / gif / bmp / heic / heif / jxl / tiff …; not svg+xml or ktx2) given any of these ways streams like a photo with a file name (ruling 2026-11-29: Safari users pick HEIC files; a browser that cannot decode one stops init with the photo sentence). An animated gif shows its first frame. A streamed photo given as a Blob is loaded again from that Blob (a picked File refers to the file on disk; it is not a copy in memory).
- A MIME the library cannot use stops init with one sentence naming the asset, the MIME and the formats it takes.
- Images, sounds and videos all take these sources.

### 1. Init: sizes, not pictures (only over the budget)

- At init, image assets are told apart from audio / video ones by their extension (as the loaders already do).
- Each image is decoded once to read its width and height, then the decoded picture is dropped (exact, including EXIF orientation, because it uses the same decode as the real load). Estimated bytes = width × height × 4.
- Sum over the image assets. If the sum is at or under the budget, load everything as today (the decoded pictures of this pass may be kept as the real load, so a film under the budget is not decoded twice — builder's call how).
- If over: streaming is on for the **streamable** assets (below); the rest are loaded and kept as today.
- `loadprogress` stage `assets` still counts one tick per asset.
- Budget: movie option `imageMemory` in MB (`movie.init({ imageMemory: 512 })`). A misspelling gets the usual did-you-mean via `warnUnknownOptions`.
- **The default depends on the device (the owner's decision, 2026-11-29); a number the author writes is used on every device.** Desktop 1024 MB; phone / tablet 384 MB (the mobile number is to be confirmed on a real iPhone before release; the builder may change it with that measurement). A phone limits a tab's memory far below a desktop (iOS Safari reloads the page), while lowering the desktop default would make films that work today start streaming. The budget changes only when memory is used, never the picture, so a device-dependent default keeps determinism.
- Device class: mobile when `navigator.userAgentData?.mobile` is true, or the user agent names iPhone / iPad / Android, or (iPadOS posing as a Mac) the platform is Mac with `navigator.maxTouchPoints > 1`. A wrong guess costs memory or an early release, never a picture.
- The budget in use is readable as `movie.imageMemory` (MB, read-only; `null` before init) and `check` prints it.
- `check` runs on a desktop, so it also says what a phone would do with the default: `images: 200 (2.3 GB if all loaded); at 1024 MB (desktop default) 200 stream; at 384 MB (phone default) 200 stream`; when the author wrote a number, only that number. When only the phone default would stream, it says so in one line (the film is under the desktop budget, so nothing else changes on desktop).

### 2. Which assets stream

An image asset streams only if **all** its uses can be placed in time:

- every layer that names it is an `image` layer (also as a mask: an image mask layer has a lifespan like any layer);
- no layer of it sits inside a composition with its own clock (time remap, `speed`, loop: anything for which `collectVideoSequences` records a clock), because the window is then not a plain interval of movie time — such an asset is kept loaded;
- it is not named as a luma transition map (`LumaWipe` reads `Assets.get` lazily at `apply`; those names are known in the spec after `expandTransitions`).

Everything else is kept loaded (pinned). A photo that no layer shows is NOT loaded whole while streaming is on (ruling 2026-11-29, for apps that list every photo the user picked and show some of them): it stays in the streamer, measured, and is loaded only if a layer, a luma map or `ctx.texture` asks for it; `Assets.get` of it gives nothing, as for any streamed photo. Under the budget every asset is in PixiJS's cache as today. Each pinned-because-of-a-reason is remembered for `check`.

**Where streamed textures live (my call).** A streamed asset's textures are owned by the movie's streamer, outside PixiJS's page-wide `Assets` cache: its name is not added to the `pixi-effects` bundle, so `Assets.get(name)` gives nothing for it, and two movies on one page never destroy each other's textures (today they share by alias and URL; a streamed photo used by two movies on one page is then decoded twice, a rare case accepted for safety). The documented ways to reach a picture (an image layer, `ctx.texture`) keep working; raw `Assets.get` of a streamed name is not promised, and the docs sentence says so. The budget is per movie.

`scene2d` `ctx.texture(name)` is synchronous and called in `setup` (`src/sequences/Scene2D.ts:126,382`). For a streamed asset it pins the asset: it returns a Texture at once, starts the load, and the scene2d layer's `awaitFrameAt` waits for the loads it started, so its first frame is drawn with the real picture. (Builder: confirm that swapping a Texture's source in PixiJS 8 updates sprites that hold it; otherwise return the loaded texture by awaiting in a step before `setup` that resolves the names a setup may ask for — the builder chooses the mechanism, the rule "a scene2d asset is pinned and its first frame waits" stands.)

### 3. Windows and the manager

- One `ImageStreamer` per movie, keyed by asset name; it survives `rebuild` / `setVars` (the textures are the assets', not the layers'). It is torn down by `destroy()`.
- After `bindTimeline`, each streamed asset gets a list of intervals in movie seconds: each image layer's `[absoluteStart, absoluteStart + duration]` (and its mask's). Rebuilt on every rebuild.
- **On screen means the lifespan, nothing else (the owner's decision, 2026-11-29).** An image layer without `duration` lives until its parent ends (`Image.ts`), so a slideshow written with `at` and fade-outs but no `duration` keeps every photo on screen to the end and does not stream. Alpha and keyframes are not analysed. Instead, the over-budget warning and `check` name the layers that last to their parent's end because they have no `duration`, and say that giving them one lets their photos load only around their turn.
- In `_awaitVideoFrames(t)`, before the layers are awaited:
  - **needed** = assets with an interval containing t: loaded and awaited (export and seek therefore wait);
  - **ahead** = assets with an interval starting in (t, t + lead]: loads started, not awaited (default lead 3 s, builder may tune; in export, `ahead` may be awaited lazily as `needed` later — no difference to the picture);
  - then release, least recently needed first, assets that are neither needed nor ahead, until the resident total is under the budget. **The resident total counts every image the movie holds, kept-loaded ones included (my call):** `imageMemory` is then the honest ceiling of the movie's image memory, except when what is on screen at once is more. When kept-loaded images alone fill most of the budget, streamed photos are simply not cached after their turn; `check` shows the kept-loaded total so this is visible. Recently used assets stay while they fit, so scrubbing back and forth does not reload.
- If **needed** alone is over the budget, they are all loaded anyway and one warning says so, once per movie: `pixi-effects: 38 photos on screen at 12.4 s plus 2 kept loaded (a luma map: wipe; read by scene2d: bg) need 2.1 GB, over imageMemory 1024 MB: they are all kept loaded; show fewer at once or set imageMemory to 2151 MB` (it names the time, the size and the option; the kept-loaded photos are counted apart, and the advice to give a layer a duration is only for the photos on screen).
- A load is: fetch (the browser's cache; no copy of the file is kept), decode, upload to the GPU **during the prefetch**, not at first draw (so the upload does not land on a playback frame).
- A release: every sprite showing it gets `Texture.EMPTY` (it is off screen anyway), the texture and its GPU memory are destroyed, the asset can be loaded again by name.
- An image layer that is given its texture again re-applies its `scaleMode` (`src/sequences/Image.ts` keeps the asset's original mode per source; the new source must get the same treatment).
- `intrinsicWidth` / `intrinsicHeight` come from step 1's sizes, so layout at build time does not need the picture.

### 4. Paths that draw frames other than the current one

`contactSheet`, `onionSkin`, `review`, `snapshot(frame)` seek through `_awaitVideoFrames` and wait for their images like any seek. The images of the current frame are never released while another frame is being drawn (they join **needed** for the duration of the call), so putting the canvas back needs no reload.

`thumbnail(frame)` is different (my call): it promises to draw and put back within one task, and `_goto` waits on it, so it must not fetch. When its frame needs a streamed photo that is not resident, it returns `null` (the API already allows "cannot be made right now"), starts that load as **ahead** (under the same rule as any ahead load: it may release what is neither needed at the playhead, pinned nor being prepared, and it is skipped when it still does not fit), so the current frame is never released and `imageMemory` stays the ceiling. The Controller shows no preview for that hover; the next hover of the same moment finds it loaded. No new `thumbnailsOff` reason.

### 5. check

`check` adds one line when streaming is on: how many images stream, their total if all were loaded, the most the frames need loaded at once and when (from the plan: the largest sum of the photos on screen together, the pinned ones and the images held whole; init fills the budget, so what was resident says nothing of the frames; when it is above the budget it is the least `imageMemory` that holds every frame, and the line says to write it), and the pinned ones with their reason (`kept loaded: map "wipe" (a luma map), "bg" (inside a composition with speed)`). Under the budget it says nothing new.

### 6. Docs

One sentence where assets are documented (the docs are generated: `npm run build:ai`): images over `imageMemory` (default 1024 MB on a desktop, 384 MB on a phone or tablet) load near their turn and are released after; photos on screen together all stay loaded. The option goes in the API list. SKILL.md only if it is a fact an AI cannot guess (probably the option name; builder's call).

### 7. Test film

`tests/films/media-image-streaming.html` + `.test.ts` (Media group, COVERAGE.md updated), with generated images (small canvases encoded as PNG blobs) and a tiny `imageMemory` so streaming is on:

- every frame's pixels equal the same film with a large budget (seek forward, backward, jumps), and its export equals its snapshots;
- the resident count never exceeds what the budget allows plus the needed set;
- playback at 30 fps draws each frame as its snapshot (as `determinism-playback-vs-seek`) — no missing picture at a photo's first frame;
- an asset under a time-remapped composition, a luma map and a scene2d `ctx.texture` are kept loaded, and `check` names them;
- photos on screen together over the budget: drawn, one warning;
- `setVars` keeps the resident textures (no reload);
- under the budget: no streaming, no new line from `check`, no warning (`noFalseWarnings` covers this);
- photos without `duration` over the budget: the warning names them and says to give them a `duration`;
- `thumbnail` of a moment whose photo is not resident returns `null` and releases nothing; asked again after the load, it returns the picture;
- two movies on one page with the same asset name and URL, both streaming: neither loses its picture when the other releases;
- the device default: a desktop user agent gives 1024, an iPhone, an Android phone and an iPad posing as a Mac give 384, a written number wins on both (unit test of the device-class function).

### 8. `rebuild({ assets })` (added 2026-11-29, the owner's go)

An app that lets the user add or remove photos makes a new `Movie` each time today, keeping the loaded textures itself to be fast (10 photos in 18 ms in pixi-express): that keeps every photo in memory and defeats streaming. `movie.rebuild({ assets, composition })` takes the whole new asset list: unchanged assets (same name, same `src`; a Blob by identity) are kept, added ones load off stage while the movie plays, removed ones are released after the swap; the budget is counted again and streaming turns on when the new total is over it. The report says what was added and removed. (Changing the movie's `duration` in a rebuild is a separate change, designed after this one.)

## Left to the builder

- The module layout (`src/core/ImageStreamer.ts` or inside `AssetLoader.ts`).
- How step 1 reads sizes without decoding twice under the budget.
- The exact lead time, and whether export awaits `ahead`.
- The scene2d texture mechanism (section 2), within the stated rule.
- The warning and `check` wording, within what they must name.
