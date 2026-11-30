# 1.6: what a photo app on a phone still needs (wake lock, scene3d textures, smaller decodes, destroy that lets go)

Design (a project: four small features). The owner chose the approaches on 2026-11-30 ("A", then "オススメでGO").

## Intent

The owner's app pixi-express makes movies from the user's photos, on phones too. 1.5.0 made 200 photos stream on an iPhone; the app
still works around four things:

1. The screen dims and locks while a movie plays (a canvas is not a `<video>`, so the browser does not keep the screen on).
2. Its 3D gallery cannot reach streamed photos: scene3d's `setup` has no `ctx.texture`, so the app sets a huge `imageMemory` for the 3D
   movie and every photo loads whole (40 photos of 12 MP: about 3.7 GB counted twice; phones run out).
3. Even reachable, 40 photos on screen at once are 40 × 46.5 MB on the GPU: a phone cannot hold them at full size, though a 3D card or
   a 1080p frame shows far fewer pixels than a 12 MP photo has.
4. After `movie.destroy()` (a 4K export, then the player again) the photos stay in PixiJS's `Assets`, and the object URLs the library made
   for the Blobs keep the Blobs (tens to 200 MB each time); the app calls `Assets.unload` itself.

Goal: each of these is one line (or nothing) in the app. Anti-goals: a picture that changes when the option is not used; a 1.x API
that breaks (the API is frozen at 1.0: everything here is additive, the defaults keep today's behaviour except the wake lock, which only
keeps the screen on).

## Approaches (chosen in the conversation)

- **Wake lock:** A, in the library (the movie holds the lock while it plays), with an option to turn it off; B, documented for the page,
  was rejected (every app would write the same code).
- **scene3d photos:** `ctx.texture(name)` as in scene2d (a pin, kept loaded for the movie). It halves the 3D gallery (a pinned photo
  streams: its bitmap is closed), and is the same word an author already knows.
- **Smaller decodes:** one cap for the movie, `init({ imageMaxSize })`, off by default; a per-asset size was rejected for now (one
  number is what an app knows: its output size).
- **destroy:** an option, `destroy({ releaseAssets: true })`; making it the default was rejected (1.x says a destroyed movie leaves
  `Assets` as it was, so page code can load a name again).

## Design

### 1. `init({ keepAwake })` — the screen stays on while the movie plays or exports

- Default `true`. While `movie.isPlaying`, or while `render()` (an export) runs, the movie holds `navigator.wakeLock.request('screen')`;
  it lets go on pause, at the end, when the export finishes, and in `destroy()`. The browser drops the lock when the tab is hidden:
  when the page is visible again and the movie still plays (or exports), it asks again.
- No API (an old browser, a page not in a secure context) or a refusal (`NotAllowedError`, low battery): nothing is said, nothing
  fails (the movie plays as before). `keepAwake: false`: never asked. Anything else than a boolean stops `init` with a sentence, like
  every option.
- One lock per movie; two movies playing hold two (the browser keeps the screen on while any is held).

### 2. scene3d `ctx.texture(name)`

- `setup(ctx)` of a scene3d layer gets `ctx.texture(name)`: the texture of the movie asset `name`, exactly as scene2d's: a picture held
  whole gives its texture; a streamed photo is pinned (`'read by scene3d'`, kept loaded for the whole movie, counted against
  `imageMemory`) and its texture is the streamer's stable one; first asked in `update` is said once and that frame waits for it
  (scene2d's `late` path); an unknown name throws with the names there are.
- The texture is a PixiJS `Texture`; PixiJS 3D materials take it (`material.baseColorTexture = ctx.texture('p1')` or the material's own
  field: the builder checks the @pixi/3d API and writes the one-line example the docs show).
- A kept (reused) scene keeps its pins, as scene2d's does. The docs line "Setup code in a scene3d … has no `ctx.texture`" changes to
  canvas and shader only.

### 3. `init({ imageMaxSize })` — photos decoded at most that many pixels on their long side

- A number of pixels (above 0, at least 16), or left out (today: full size). A photo whose long side is larger is decoded smaller, its
  aspect kept (rounded to whole pixels). Its **size stays the photo's own**: the texture's source gets the resolution decoded / original
  (`< 1`), so `texture.width` is the original width and an image layer's box, `scale: 'cover'`, keyframed widths, masks and picks are
  as before; only sharpness changes. The budget counts what is decoded (4 bytes a decoded pixel).
- Photos only (raster pictures the budget counts); svg, ktx2 and `@2x` pictures are untouched.
- **With a cap, the photos are the movie's own** (decided after the builder check; my call, see below): each is decoded by this movie at
  its cap and held by its streamer, never taken from `Assets` nor put there, whatever the budget. Under the budget they all stay
  resident (loaded at init, as now); over it they stream as in 1.5. As for streamed photos, `Assets.get(name)` of a photo gives nothing
  (an image layer, a luma map, `ctx.texture` reach it), its decoded picture is closed once it is on the GPU, and it counts once.
  Under the budget, a photo added by a rebuild is decoded during the rebuild (at its turn only when it does not fit), so the first frame
  that shows it does not wait: pixi-express adds photos this way.
  The rule holds as soon as a cap is written, even when no photo is larger than it (one rule, not "when a photo was made smaller"): a
  canvas or shader layer's setup code cannot read the photos through `Assets` then, as while they stream (documented).
  Why: `Assets` holds one texture per URL, so a photo shared between two movies with different caps would come out at the other
  movie's size (a 4K export after a capped player would reuse the small decodes and be soft; the reverse brings full-size photos back to
  the phone). Two movies of the same photos with caps decode them twice; without a cap nothing changes (the cache wins, as in 1.5).
- How: the photo is decoded at full size first (its own size, orientation applied, as today's measuring does: no header parsing, which
  would have to know HEIC, AVIF, JXL and EXIF), then `createImageBitmap(full, { resizeWidth, resizeHeight, resizeQuality: 'high' })`,
  and the full bitmap is closed at once. Where the browser ignores the resize (the bitmap comes back full size), the full bitmap is drawn
  into a canvas of the smaller size (`imageSmoothingQuality: 'high'`) and a bitmap is made of that. A URL is fetched to a Blob first (as
  `loadImageBitmap` does).
- The full decode is a moment of the photo's full size (46.5 MB for 12 MP): capped decodes run at most two at a time, and a load in
  flight counts its full size against the budget until it is capped, so the cap does not bring back the phone's reload in another place
  (1.5's measuring decoded six at once: WebKit reached about 650 MB during init).
- `movie.imageMaxSize` reads it (`null` when not set). `check` names it in its `images` line when it is set. The same browser draws the
  same picture every time (deterministic); two browsers may resample a hair differently (documented).
- `rebuild` keeps the movie's `imageMaxSize` (not a rebuild option: non-goal).

### 4. `destroy({ releaseAssets: true })`

- After the teardown, every asset this movie loaded that no other live movie of the page holds is let go (photos with a cap are the
  movie's own already: they go with its streamer, and the Blobs are only referenced by the page once the movie is dropped): a photo or picture in
  `Assets` is unloaded and destroyed (`letGo`), a sound, video or other file this library put in `Assets` is unloaded (`unloadOther`), and
  each object URL the library made (for a Blob, a File) is revoked, so the Blob can be collected. What the page loaded through `Assets`
  itself, before init, stays. A movie that shares an asset with another live movie leaves that asset to it.
- Without the option, as today (1.x: `Assets` keeps what the movie loaded; a Blob photo keeps its object URL).
- `destroy(opts)` with an unknown key warns (did-you-mean), like every options object.

## Docs and checks

`docs/api.md` (init options, `destroy(opts)`, `imageMaxSize` in the readable table), `docs/dsl.md` (scene3d ctx, Assets: imageMaxSize
and the scene3d pin), `docs/api-surface.txt`, cheatsheet + SKILL.md (one line each where they speak of photos and 3D), CHANGELOG, llms.

## Tests

A test film or unit per point, each watched red first: the wake lock asked on play and export and let go on pause / end / destroy, asked
again on visible, silent without the API, off with `keepAwake: false` (a stub `navigator.wakeLock`); scene3d `ctx.texture` of a
streamed photo (pinned, drawn, late warning) and of a picture held whole, on both backends; `imageMaxSize`: a 64 × 32 photo capped to
16 gives a 16 × 8 decode with `texture.width` 64, the same layer boxes and inspect bounds as uncapped, the budget counting the decoded
bytes, the canvas fallback when the browser ignores the resize (stubbed), whole and streamed, svg untouched; `destroy({ releaseAssets })`
unloads what only this movie held, revokes the URLs it made (a fetch of one fails), leaves another live movie's and the page's own.

## Calls made after the builder check

- A movie with `imageMaxSize` holds its photos itself (above). Weighed against: sharing decodes by URL and cap in a cache of the
  library's own (only movies of the same cap would gain, and `Assets` names are one per page, so two caps would still collide on
  `Assets.get(name)`; it can be added later without an API change), and using what `Assets` already holds (rejected: a 4K export after a
  capped player would be soft, a picture changed by an option the export did not write).
- Whether pixi-express's player and export are alive at once no longer matters for the picture (each decodes at its own cap); it
  matters for memory (both hold their photos): the docs advise destroying the player, or `releaseAssets`, before a large export.

## Left to the builder

Private names; where the wake-lock code lives (a small module the Movie calls); the exact @pixi/3d material field for the example; the
order of the four in the plan (each ships alone: four tasks).
