# API Reference

- [`Movie`](#movie) — composition runtime: init, playback, render
- [`Controller`](#controller) — drop-in player UI overlay
- [`pixi-effects/3d`](#pixi-effects3d) — 3D scenes drawn by PixiJS 3D (the main 3D engine)

For DSL types (composition spec, layers, filters, keyframes, expressions), see [DSL reference](./dsl.md).

---

## `Movie`

Imported from `pixi-effects`.

```ts
import { Movie } from 'pixi-effects';

const movie = new Movie();
await movie.init({ /* ... */ });
movie.play();
```

### Constructor

```ts
new Movie()
```

No arguments. State is fully populated by `init()`.

### `movie.init(options): Promise<void>`

Loads assets, builds the composition tree, mixes audio, and renders frame 0.

```ts
interface MovieOptions {
  width?:      number;              // canvas pixels  (default: the composition's width, else 1920; written in both places and different: this one wins, and it is said)
  height?:     number;              // canvas pixels  (default 1080)
  duration?:   number;              // seconds         (default: the composition's duration, else 10)
  frameRate?:  number;              // fps             (default 30)
  background?: string;              // CSS color hex   (default '#000000')
  canvas?:     HTMLCanvasElement;   // existing canvas to render into; otherwise PixiJS creates one
  assets?:     AssetSpec[];         // [{ name, src }]: src is a URL (data: and blob: too) or a Blob / File (see DSL reference: Assets)
  composition?: CompositionSpec;    // root composition (see DSL reference)
  vars?:       Record<string, number | string>;   // named values the composition reads: a number as a name in an expression, any as {name} in a string (see Variables)
  loop?:       boolean;             // start with movie.loop on: playing goes back to the start at the end (default false, like a <video>)
  loudness?:   number | false;      // the whole mix at this many LUFS (-16 is usual for web video): one gain, up or down, and a look-ahead limiter keeping the true peak at -1 dBTP or under (a click over a quiet bed is pulled down; more than 10 dB of limiting is out of reach and `check` names it); false / left out: the mix as the layers make it (check says when it is quiet)
  poster?:     number;              // seconds: the frame shown before play (negative: from the end), see movie.poster
  motionBlur?: boolean | number | { samples?: number; shutter?: number };   // blur for render() / snapshot() / contactSheet(), not live playback; see Motion blur
  loader?:     HTMLElement | string | false;   // the page's loader (see pixi-effects/loader.css): shows how far init is (a bar, "BUILDING LAYERS 62%"), faded out when ready, stopped if init fails; default: a .pe-loader next to the canvas
  imageMemory?: number;             // MB of decoded photos kept at once (default 1024 on a desktop, 384 on a phone or tablet); when twice the photos are over it (held whole they count twice), photos load near their turn (see DSL reference: Assets)
  imageMaxSize?: number;            // the most pixels on a photo's long side (a whole number, 16 or more; default none): a larger photo is decoded smaller and drawn at its own size; with it the photos are the movie's own, never in Assets (see DSL reference: Assets)
  sounds?:     string;              // where the recorded instruments of music come from: a folder or URL holding catalog.json, gm/ and kits/ ('./sounds/', made by `npx pixi-effects sounds fetch <page.html>`, for a page that works offline); default the pixi-effects-sounds package on jsDelivr (see DSL reference: music, Recorded instruments)
  keepAwake?:  boolean;             // keep the screen on while the movie plays or exports (default true: the browser's Screen Wake Lock; a phone dims and locks the screen for a canvas otherwise); false never asks; nothing happens where the browser has no Screen Wake Lock
}
```

Resolves once the composition is ready and the first frame has been rendered. Emits the `ready` event.

### `movie.play(): void`

Starts the requestAnimationFrame loop that drives `gotoFrame()` per tick. If `currentFrame >= totalFrames`, restarts from 0.

If audio sources exist, schedules them on the AudioContext at the appropriate offsets.

### `movie.pause(): void`

Stops the rAF loop and any playing audio. Emits `'pause'` only when the previous state was playing (so calling `pause()` on an already-paused movie is a no-op for listeners).

### `movie.gotoFrame(frame): Promise<void>`

```ts
gotoFrame(frame: number): Promise<void>
```

Seeks to a specific frame. Pauses if currently playing? **No** — does not change `isPlaying`. Updates `timeline.time()`, awaits any video frame readiness, renders, and emits `'frame'`.

A seek to the frame already on screen does nothing; to draw it again (something the page reads changed), `await movie.redraw()`.

### `movie.playUntil(seconds?): Promise<boolean>`

Play, and pause exactly at `seconds` (the frame `round(seconds × frameRate)`). **A frame drawn while playing is the picture `snapshot(frame)` gives** (within one renderer, pixel for pixel: pinned by `tests/films/determinism-playback-vs-seek`); which frames a playing movie draws is not promised (it may draw the start frame again). It resolves `true` when the playhead has landed there; `false` when something else ended it first (a `pause()`, a seek, a newer `playUntil()`) or when there is nothing to play toward (a time at or before the playhead: it also pauses the movie where it is; a movie that is not ready). A time at or past the end lands on the last frame; with no time at all it plays to the end, says `ended`, and resolves `true`. An ordinary `play()` is not affected. It is the one move a presentation (`pixi-effects/present`) is built on; it is also the way to "play the intro, then wait": `await movie.playUntil(4.5)`.

### `movie.peek(fn): Promise<T>`

Look around and put the movie back: pauses, runs `fn` (seek, take pictures with `snapshot()`; the seeks made inside are not reported as `seeking` / `seeked`), then puts the playhead (or the poster) back where it was, whatever `fn` did, and returns what `fn` returned. `stopImages()` and `inspectStops()` (`pixi-effects/present`) are made with it.

### Movie variables and rebuilding: `vars`, `setVars()`, `resize()`, `rebuild()`

Variables are declared in `init({ vars: { title: 'NORD', shift: 0 } })` and read by the composition (see [Variables](dsl.md#variables)). Changing one builds the composition again: the new one is built off the stage first and swapped in when it is whole, at the same frame; a failure leaves the old one in place.

```ts
movie.vars                                         // the current values (a copy)
await movie.setVars({ shift: 40 });                // the declared names only (others: ignored with a did-you-mean); the same values: nothing happens
await movie.resize(1080, 1920);                    // the movie's size; W / H / GW / GH follow. Beats a width / height the composition names
await movie.rebuild({ composition, vars, width, height, duration, assets });   // the general form: any of these; `composition` replaces the whole spec (your layout function, called again)
// all three resolve to a report, and fire 'rebuilt' with it:
interface RebuildReport { reason: 'vars' | 'resize' | 'rebuild'; ms: number; audio: 'reused' | 'mixed' | 'none'; frame: number; playing: boolean; unchanged?: true; assets?: { added: string[]; removed: string[] } }
```

- The new composition is built while the old one goes on; at the swap the movie keeps doing what it is doing at that moment: the same frame, playing or paused (a `pause()`, a seek or a `play()` you made during the build is kept), the poster if it was shown. A playing movie whose sound is unchanged (`audio: 'reused'`) is not stopped at all: the frame clock and the sound go on and only the picture is swapped, so rebuilds in a row (a pointer) do not hold the playhead back. When the sound changed, the movie stops and plays on from the same frame with the new sound. A `playUntil()` in flight ends. The canvas changes size at the swap, not before. A `render()` or `peek()` in flight is not interrupted: the swap waits for it.
- The sound is mixed only when it changed: `audio: 'reused'` means the same mix as before (the mix is the slow part, 0.6 to 0.8 s for a film; the rest takes about 20 ms). A time remap (`warp` / `sourceMap`) turns the cache off.
- Calls that arrive during a rebuild are joined: at most one rebuild runs and one waits, with the latest values. Safe to call from `pointermove` or `scroll`: a rebuild that leaves the sound alone takes tens of milliseconds (11 to 42 ms on four gallery pieces), one that mixes the sound again 0.6 to 0.8 s, so a slider that changes the sound will lag behind the hand.
- A rebuild builds every layer again, **except a `scene3d` or `scene2d` layer that did not change**: one with a `name`, the same `setup` function, the same size and options keeps its scene, so `setup` does not run again and a model is not loaded again. `update` is the new composition's own and runs on the kept scene. A layer with no `name`, another size or another `setup`, or `reuse: false` is built again (the old one is destroyed once, when the swap is done; a rebuild that fails leaves the old one untouched). Put what must follow a variable in `update` or in keyframes, not in `setup`; a `setup` that reads `movie.vars` needs `reuse: false`. A model still loads again when the composition changes (`rebuild({ composition })` with a new `setup` function).
- **The length can change too, by the size's rule.** `rebuild({ duration: 24 })` sets it, and from then on it is written, like `init({ duration })`. Without it, a length nobody wrote (no `duration` in `init`) follows the new composition's own `duration`: a layout function that returns `{ duration: photos.length * 3, … }` just works with `rebuild({ assets, composition })`; a new composition with no `duration` (or one that is not a number above 0) leaves the length as it is. A written length stays, and a new composition whose `duration` differs is said once (so is a `rebuild({ duration })` whose composition says another length: the duration given wins). Everything that follows the length follows it at the swap: `totalFrames`, a time counted back from the end (`at: -1`), the stops (one past the new end is dropped and said), the poster (counted again from the one `init` was given), the player's bar. A length change with sound mixes it again (`audio: 'mixed'`). A playhead past the new end lands on the last frame (`report.frame` is still the frame it was at); a playing movie then ends there, with `pause` and `ended` (a looping one goes on from 0).
- A rebuild that fails (a bad expression, a missing asset, a size that is not pixels, a duration that is not a length in seconds) rejects, emits `error` with `where: 'rebuild'`, and the movie goes on with what it had. A `destroy()` during a rebuild ends it the same way.
- **`assets` is the whole new list**, as in `movie.init({ assets })`: an app that lets the user add and remove photos rebuilds instead of making a new `Movie`. An asset with the same name and the same `src` (`===`; a Blob or a File by identity: pass the same objects again) is kept as it is loaded. An added one loads while the old composition plays (while the photos stream, an added photo is only measured then, and loads at its turn); a removed one is let go after the swap. A changed `src` is a removal and an addition. `report.assets` names them (a replaced asset is in both); it is there only when you passed `assets`.
  - The photos' budget is counted again with the new list. When twice the new list is over `imageMemory`, the photos start to stream, and the photos that were in `Assets` leave it; a rebuild never stops them streaming.
  - Until the swap, the composition on stage keeps the old assets, and so does `Assets.get(name)`: the page's names move at the swap. `ctx.texture(name)` in the new tree's setup sees the new list.
  - A composition that still names a removed asset fails as at init: the old composition and its assets stay.
  - A rebuild that removes or replaces an asset, or makes the photos start to stream, builds every scene2d and scene3d layer again (their `setup` runs again). A replaced sound is mixed again.
- To follow a window: observe a CSS-sized box around the canvas, not the canvas itself (the movie sets the canvas's pixel size): `new ResizeObserver(() => movie.resize(Math.round(box.clientWidth * devicePixelRatio), Math.round(box.clientHeight * devicePixelRatio))).observe(box)` (the `liquid-layout` recipe).

### `movie.snapshot(frame?, options?): Promise<Blob | string>`

```ts
snapshot(frame?: number, options?: { scale?: number; type?: 'image/png' | 'image/jpeg'; quality?: number; as?: 'blob' | 'dataURL' | 'imageData'; motionBlur?: MotionBlurSpec }): Promise<Blob | string | ImageData>
```

A picture of one frame: **the canvas only** (the player bar is not in it). Seeks to `frame` (default: the current frame) and stays there. `as: 'dataURL'` returns a `data:` URL string, `as: 'imageData'` the pixels as an `ImageData` (to measure or compare; `quality` is the JPEG quality, 0 to 1), handy when a script can only return text. Use it to look at what you built.

### `movie.thumbnail(frame, options?): Promise<HTMLCanvasElement | null>`

```ts
thumbnail(frame: number, options?: { width?: number; scale?: number }): Promise<HTMLCanvasElement | null>   // width default 160 px
movie.thumbnailsOff   // null, 'video' or 'variables'
```

A small picture of any frame, made **without moving the playhead or changing what is on the canvas**, also while the movie plays (a seek-bar preview): the scene is put on that moment, drawn, copied and put back inside one task, so the browser never shows the in-between. It is the picture `snapshot()` gives at that size, without motion blur. It gives `null` when it cannot be made right now (a seek, a render or another thumbnail is running; ask again), when a photo of that frame or of the playhead's frame is not loaded yet (while the photos stream: it starts loading it, so the next ask finds it), and always when `movie.thumbnailsOff` is set: `'video'` for a movie with a video layer (the footage would have to seek twice), `'variables'` for a movie that declares variables. The player bar uses it for `thumbnails: true`.

### `movie.contactSheet(options?): Promise<Blob | string>`

```ts
contactSheet(options?: {
  frames?: number[]; times?: number[]; count?: number;   // which frames: explicit, in seconds, or `count` evenly spread (default 6)
  columns?: number;                                       // default 3
  cellWidth?: number;                                     // picture width in px, default 480
  as?: 'blob' | 'dataURL';
  motionBlur?: MotionBlurSpec;                            // see Motion blur
}): Promise<Blob | string>
```

Many frames on **one** PNG, each labelled `frame N · T s`. The cheapest way to check a whole animation by eye (include the middle of every transition and the last second). Restores the current frame afterwards.

### `measureText(text, style?): { width, height, lines }` and `splitText(text, style?, options?): TextPiece[]`

Text layout helpers, exported from `pixi-effects`. They measure with the renderer's own font metrics (the same numbers a text layer with that `style` has), so a layout built from them matches what is drawn. `style` is a text layer's `style` with numbers (no expressions). A web font must be loaded first.

```ts
measureText('Hello', { fontSize: 72 });                       // { width: 187.4, height: 81.3, lines: 1 }

interface SplitOptions { by?: 'chars' | 'words' | 'lines'; x?: number; y?: number; align?: 'left' | 'center' | 'right'; vertical?: boolean }
interface TextPiece { text: string; x: number; y: number; width: number; index: number; line: number; cx?: number; cy?: number; rotation?: number }   // cx / cy / rotation: vertical text only
splitText('Hello world', style, { by: 'words', x: 640, y: 300, align: 'center' });
// → [{ text: 'Hello', x, y, width, index: 0, line: 0 }, { text: 'world', ... }]
```

`x` is the line's left edge, or its centre / right edge with `align` (each line of a `\n` text is aligned on its own width); `y` is the top of the first line, and further lines go down by the line height. **Vertical writing (`vertical: true`, tategaki):** characters go down a column and a new line is a new column to the LEFT; `x` is the RIGHT edge of the first column, `y` the top of a column (`align: 'center'` / `'right'` put `y` at its middle / bottom). Each piece also has `cx` / `cy` (the centre of its cell, with 、。 moved to the upper right and small kana a little up and right) and `rotation` (90 for the long vowel mark, dashes, waves, leaders and brackets, which lie turned in vertical text): put a text layer with `anchorX: 0.5, anchorY: 0.5` at `cx` / `cy` with `rotation: p.rotation`, or call `animateText(..., { vertical: true })`, which does it. Latin letters and digits stay upright, one per cell (no tate-chu-yoko), and a line is only cut at `\n` (no kinsoku). Only `by: 'chars'` has a vertical form. Whitespace takes its room but is not returned as a piece. Use one text layer per piece with the same `style` and the default top-left anchor: `{ type: 'text', text: p.text, style, initial: { x: p.x, y: p.y } }`. Kerning is kept (a piece's x is the measured width of everything before it).

### `movie.inspect(frame?, options?): Promise<InspectReport>`

Where every layer is drawn at `frame`, as JSON — for checking layout without eyes. Seeks there and stays there. `options.layers`: `'visible'` (default, only layers drawn at this frame), `'all'`, or `'none'` (just `summary` and `issues`). Faint layers (alpha < 0.3) are not reported, and neither is text WHILE a geometry keyframe (x, y, scale, rotation …) runs on it: once it has settled it is (a title that rises is reported when it stops). `check` looks at the first and last frame, scene edges, and one frame every 0.25 s, so a fault that lasts less than that between samples can go unseen; the layout issues are `text layer "X" is cut off by the canvas edge: …` and `text layer "X" is entirely outside the canvas (…)`.

```ts
interface InspectReport {
  frame: number; time: number; canvas: { width: number; height: number };
  summary: { layers: number; visible: number };
  issues: string[];              // text off the canvas / cut by an edge / empty / overlapping other text / partly hidden by an opaque shape or image drawn over it / struck through by a thin line drawn over it / on a vertical (9:16) canvas, standing where a feed lays its buttons and captions (outside about x 40–680, y 160–1050 of 720×1280, scaled; a review item in `check`) — read this first
  layers: Array<{
    path: string;                // names (or type#index) from the root, joined by '/'
    name?: string; type: string; threeD: boolean;
    visible: boolean;            // alive at this frame, not hidden by an ancestor, alpha > 0
    alpha: number;               // its own (and its null parents')
    opacity: number;             // alpha with every group above it: what the eye gets
    bounds: { x: number; y: number; width: number; height: number } | null;   // canvas pixels; null inside a threeD layer
    onCanvas: 'full' | 'partial' | 'none' | null;
    text?: string;               // text layers: the words drawn now (a typewriter: what has been typed)
    fontPx?: number;             // text layers outside threeD: the font size as drawn, in canvas pixels (the set size times every scale above it)
  }>;
}
```

### `movie.pick(x, y, options?): PickHit | null`, `movie.pickAll(x, y, options?): PickHit[]`, `movie.canvasPoint(event): [x, y]`

What is under a point of the canvas, at the frame that is on screen: the layer on top (`pick`), or every layer under the point, the top first (`pickAll`). `x`, `y` are canvas pixels (the movie's own `width` × `height`); `canvasPoint(event)` makes them from a pointer event (`clientX` / `clientY`) when the canvas is shown larger or smaller than its own size: `movie.pick(...movie.canvasPoint(event))`. It reads the frame as the last draw left it, so after `await movie.snapshot(frame)` or any seek it answers for that frame; it takes no time and has no clock.

```ts
interface PickHit {
  name?: string; path: string; type: string;     // path: as in inspect(), names or type#index joined by '/'
  kind: 'flat' | 'card' | 'scene2d' | 'scene3d';   // a 2D layer, a threeD layer (its projected card), a scene2d / scene3d layer
  point: { x: number; y: number };               // the point asked about
  local?: { x: number; y: number };              // a flat layer: the point in the layer's own pixels
  via?: { path: string; object: string };        // the layer is shown on a mesh of a `scene3d` layer (layerTexture) and the point is on that mesh: the scene3d layer and the object it came through
  scene2d?: { object: string; node: unknown; point: [number, number];                                // a scene2d layer: the top object of its scene under the point (its label)
             grab: () => { move: (x, y) => { point, delta } } };                                      // drag it: delta in the node's parent's pixels
  scene3d?: { object: string; point: [number, number, number]; distance: number; node?: unknown;       // a scene3d layer: what the ray met first
              grab?: (plane?) => { move: (x, y) => { point, delta } | null } };                        // drag it: see below
}
// options: { only?: string[], ignore?: string[], alpha?: number }   layer names or paths; alpha: see below
```

The hit is the layer that was drawn at the point, not the group it is in: a card made of a `composition` with a face and a label gives the face (`name: 'face0'`, `path: 'card0/face0'`), and a layer with no name of its own gives no `name` at all. To know which group was hit, read the first segment of the path (`hit.path.split('/')[0]`); `only: ['card0']` asks only about the group (a group's name stands for everything in it).

A `scene3d` layer covers its whole picture, but only what its ray meets is a hit: elsewhere the layers below are hit (a title, the background). `only` / `ignore` entries are layer names or paths, and a group's name (a nested composition) stands for everything in it: a card and its label are one target as `only: ['card']`.

How a layer is asked: a flat layer by its own shape (a rotated one by its rotated rectangle, a shape by its outline: a circle is hit inside the circle, not at the corners of its box), text, images and video by their box (or by their picture with `alpha`); a `threeD` layer by its projected quad (the card seen from behind is hit too; a `threeD` composition is one card: what is inside it is not asked); a `scene3d` layer by a ray through its camera (with `followCamera` the composition's camera), skipping invisible objects: `hit.scene3d.object` is the name of the object it met (its label, or its nearest labelled ancestor's) and `node` the live PixiJS 3D node; a `scene2d` layer by its objects (empty space falls through to the layer below). A layer not alive at the frame, at alpha 0, hidden by a parent, or outside its mask is not hit; a group (a nested composition without `threeD`) is not a target, the layers in it are. **`{ alpha }` looks at the picture, not the box**: `movie.pick(x, y, { alpha: 0.1 })` leaves out a pixel of an image, a video, a `canvas` layer or the letters of a `text` layer (the gap between letters, the hole of an O: a text layer is its glyphs, drawn again once per text and style with PixiJS's own generator; measured 2026-10-17: it agrees with the picture on over 95 % of the points of three texts, the rest are antialiased edges) whose alpha is at or below 0.1 (a transparent corner of a logo, the clear part of a circle drawn on a canvas); without it the box is the picture and nothing is read. Shapes are always hit by their outline, text and `shader` layers by their box (a shader's WebGL picture cannot be read back safely). A picture that cannot be read (an image from another origin: load it with `crossorigin="anonymous"` or from the same site) stays a hit, with one warning. What is not here: touch with several fingers.

**Dragging an object of a `scene3d` layer**: `hit.scene3d.grab(plane)` fixes a plane through the point that was taken (`'screen'` facing the camera, the default; `'floor'` horizontal; `'wall'` with z constant; or a normal `[x, y, z]`), and `grab.move(x, y)` takes the pointer in canvas pixels and gives where its ray meets that plane (`point`) and how far that is from the point taken (`delta`; `null` where the ray never meets the plane: a floor seen edge-on). Move the object by `delta`, from where it was when it was taken, and it follows the pointer exactly. The ray is the layer's own camera's (with `followCamera`, the composition's). The layer's `update` should read where the object is from the page's own state, and the page calls `await movie.redraw()` to draw the frame again while the movie is paused (recipe `drag-3d`).

### `movie.project(target): { x, y } | null`

Where `target` is on the canvas in the frame on screen, in canvas pixels (the space `movie.pick` takes): `'planets/Mars'` is an object of a `scene3d` or `scene2d` layer (a name its `setup` returned in `objects`, or a node's label / `name`), `'title'` a layer's anchor point (a path through nested compositions, or a name found anywhere when it is unique). null while it is behind the camera or its layer is not on screen; an unknown name throws with the names there are. It is what a layer's `follow` uses every frame (see the DSL reference, `follow`), and what `check --do "click planets/Mars"` clicks.

```ts
await movie.gotoFrame(90);
const p = movie.project('planets/Mars');        // { x: 812.4, y: 301.7 } or null
```

### `movie.redraw(): Promise<void>`

Draws the frame on screen again, quietly (no `seeking` / `seeked`). For a paused movie when something outside it that a layer reads has changed, such as a `scene3d` layer whose `update` reads the page's own state. A playing movie needs no call: the next frame draws it.

Hover is `movie.hover` (below); drag and drop of a flat layer is the recipe `drag-drop`.

### `movie.hover(options?): () => void`

Which layer the pointer is over, as two callbacks, built on `pick`: `onEnter(hit)` when the layer under the pointer (or, in a `scene3d` or `scene2d` layer, the object: `hit.scene3d.object`, `hit.scene2d.object`) changes to another, `onLeave(hit)` for the one it left, also when the pointer leaves the picture or the returned function is called. While the pointer rests inside the picture it is asked again on every frame, so a picture that moves under a still pointer is followed (the runner leaves, the cursor changes) with no pointer event in between. Options: `only` / `ignore` as for `pick`, `cursor` (`true` is `'pointer'`, or any CSS cursor: shown while something is hovered, put back otherwise). Returns the function that stops it. Pointer events cover a mouse, a pen and a finger (a touch is "entered" when it lands and "left" when it lifts). It is a page-side tool: an exported video has no pointer. A handler that throws is said once and does not stop the next hover.

```ts
const stop = movie.hover({ ignore: ['background'], cursor: true, onEnter: (hit) => glow(hit.name), onLeave: (hit) => unglow(hit.name) });
```

### `movie.inspectAudio(options?): AudioReport`

The soundtrack as numbers — for checking sound without listening. Every sound is also measured on its own, so overlaps do not blur it. `options.window`: seconds per row of `windows` (default 0.1).

```ts
interface AudioReport {
  duration: number; sampleRate: number;
  peakDb: number; peakAt: number;          // the mix before limiting; > 0 dBFS means it was limited
  sources: Array<{
    layer: string; source: string;         // 'layer "hit"', 'sfx "hit"' | 'asset "bgm"' | 'video "clip"'
    start: number; end: number;            // movie time
    peakDb: number;                        // the MIX while it plays
    sound: { length: number; peakDb: number; loudestAt: number; brightnessHz: number };   // the sound alone
    belowMixDb?: number;                   // how far below the loudest sample of the mix (itself included) around its own loudest moment it is; short sfx more than 12 dB under get ONE note, "buried", naming the worst
  }>;
  windows: Array<{ t: number; rmsDb: number; peakDb: number; brightnessHz: number }>;
  issues: string[];                        // limited mix, inaudible layer, sfx cut off by the end, no audio — read first
}
```

### `inspectSound(pcm, options?): SoundReport`

The same measurement for the sound of ANY file (not only a movie's mix): decode it to PCM (an `AudioBuffer` works) and ask. The numbers are the ones `movie.inspectAudio()` gives for the same samples, so `check` and `pixi-effects sound` agree. `options.window`: seconds per row of `windows` (default 0.1).

```ts
import { inspectSound } from 'pixi-effects';
// pcm: { numberOfChannels, sampleRate, length, getChannelData(ch): Float32Array }
interface SoundReport {
  duration: number; sampleRate: number; channels: number;
  peakDb: number;                                  // the loudest sample, dBFS
  loudness: { integratedLufs: number | null;       // ITU-R BS.1770; null for a sound under 0.4 s or with nothing above −70 LUFS
              truePeakDb: number; clippedSamples: number; silences: Array<{ start: number; end: number }> };   // runs of 1 s or more where every channel stays below −60 dBFS, in seconds
  windows: Array<{ t: number; rmsDb: number }>;    // the level over time
  notes: string[];                                 // quiet or loud for web video, little headroom, silent stretches (`the mix is silent from X s to Y s (N s)`, at most 3, then `and N more silent stretch(es)`)
  start: number | null;                            // seconds of silence (under −45 dBFS) before it starts: a sound effect placed on a beat sounds that much late; null: silent
  hits: number[] | null;                           // a sound of 10 s or less: the starts of its separate hits (a generated "single tap" can hold five); null for longer
  grid: { bpm: number; firstBeat: number; periodicity: number } | null;   // 3 s or more: the beat grid, as `audioEnvelope`'s `grid`
}
```

The command line wraps it: `pixi-effects sound <file>` (see `docs/media.md`). The page of that command loads it from `dist/sound.js`, a build of this function with no PixiJS in it.

`render()` encodes this same mix: AAC in mp4 / mov (the encoder delay is trimmed with an edit list), Opus in webm / mkv.

### `movie.render(options?): Promise<Blob>`

Renders the entire timeline to a single video file. Pauses playback first. **The file has exactly `duration × frameRate` frames** (a 10 s movie at 30 fps is 300 frames and 10.000 s: frames 0 to 299; the moment `duration` itself is not a frame, it belongs to the next one), and a `range: [a, b]` is the frames from `a` up to, not including, `b` (`[1, 2]` is 30 frames at 30 fps). So a clip made to loop has no repeated frame at its seam. `movie.totalFrames` is that number, and `movie.seek` / `gotoFrame` may still go to the end moment (frame `totalFrames`) to look at it.

```ts
interface RenderOptions {
  format?: 'mp4' | 'mov' | 'webm' | 'mkv' | 'wav' | 'ogg';   // default 'mp4'; wav / ogg: ONLY the movie's sound (an error when it has none)
  video?: {
    codec?:   string;   // 'avc' (H.264) | 'hevc' | 'vp9' | 'av1' | 'vp8'; default per format (mp4/mov→avc, webm→vp9, mkv→vp9)
    bitrate?: 'very-low' | 'low' | 'medium' | 'high' | 'very-high' | number | string;   // default 'high'; or bits a second: 8_000_000, '8M', '800k'
    hardware?: 'no-preference' | 'prefer-hardware' | 'prefer-software';   // where to encode (default 'no-preference')
    keyFrameInterval?: number;   // seconds between keyframes (default 2): shorter seeks faster, a bigger file
  };
  audio?: {
    codec?:   string;   // default per format (mp4/mov→aac, webm/mkv/ogg→opus, wav→pcm-s16)
    bitrate?: 'very-low' | 'low' | 'medium' | 'high' | 'very-high' | number | string;   // default 'high' (not for wav: it is not compressed)
  };
  motionBlur?: boolean | number | { samples?: number; shutter?: number };   // overrides movie.init's; false turns it off
}
```

**How fast Chrome's export starts.** At a quality word (the default `'high'`) an mp4 or mov is encoded in H.264 at a constant quality, and on a Mac Chrome's hardware encoder takes about 4 s to start that mode, once per browser. `render()` starts it at its first line, with one tiny frame, while mediabunny loads, and `pixi-effects render` starts it as the page opens; the export's own encoder begins once that one is closed, so the two never run side by side. The file is the same, it only begins sooner (measured on an M1 Pro: a 15 s 720p page 10.7 s → 8.3 s with `pixi-effects render`; a `render()` in the page about 0.7 s sooner). Where that mode is not offered (Safari, some Chromium builds) nothing changes. A bitrate in bits a second (`bitrate: 3_000_000`, `--video-bitrate 3M`) does not use that mode: it starts at once and encodes each frame faster (the same 15 s page in 3.4 s at 2.8 Mbps, the bitrate `'high'` stands for at 720p). The number is a target the encoder aims at, not a quality: a quiet or simple picture can take fewer bits, a busy one may look worse than at a quality word, and on the two pages measured the files were larger (1.75 MB → 3.9 MB; 263 KB → 383 KB). For the usual export keep the quality word; give bits a second when speed matters more than the size of the file.

#### Motion blur

`movie.init({ motionBlur })` (or the same option on a single `render()`, `snapshot()` or `contactSheet()` call) exposes each frame the way a film camera does: the frame is drawn `samples` times at moments spread over the shutter interval around its time, and the pictures are averaged. Fast motion smears along its path; a still picture is unchanged. `true` is 8 samples at a 180° shutter, a number is the sample count (2–64), `{ samples, shutter }` sets both (`shutter` is the fraction of a frame the shutter stays open, above 0 and up to 1; `0.5` is the film look, `1` blurs more). `false` turns it off for one call.

- It applies to what is **made**: the exported file, snapshots, contact sheets (so `pixi-effects check` and `inspect`-style reviews show what the file will have). Live playback is not blurred.
- Cost: a render takes about `samples` times as long (video layers are decoded once per sample). Eight samples is enough for most motion; raise it for very fast or large movement, where fewer samples show as separate ghost images instead of a smear.
- After a blurred snapshot, contact sheet or render the playhead and the stage are on an exact frame again, not a sample.
- `pixi-effects render --motion-blur 8 [--shutter 0.5]` sets it for one file.

**Video codec:** unless you name `video.codec`, the usual one for the format is used (mp4 / mov: `avc`; webm: `vp9`); if this browser cannot encode it, the next that works is used and a warning says so. A codec you name is never swapped: it is used, or the error names the one that would work (`"av1" ... "avc" would work: render({ format: 'mp4', video: { codec: 'avc' } })`). `hevc` and `av1` make smaller files at the same quality but play in fewer places than `avc`; `hardware: 'prefer-hardware'` asks the GPU's encoder (`pixi-effects render --hardware prefer-hardware` from a script).

**Sound only:** `render({ format: 'wav' })` (16-bit PCM, no loss) or `render({ format: 'ogg' })` (Opus) writes the movie's mixed sound without drawing a frame: a tune written as `music` becomes an audio file. `range` cuts it like a video. `pixi-effects render page.html -o mix.wav` does the same from a script. `mp3` and `flac` are not offered: browsers cannot encode them.

**Audio codec fallback:** unless you name `audio.codec`, the first codec this browser can actually encode is used (mp4: `aac`, then `opus`, `mp3`, `flac`; webm: `opus`, `vorbis`). Chrome on Linux has no AAC encoder, so there an mp4 with sound carries Opus and a warning says so (before, the export failed with a message about encoder configurations). A codec you name is never swapped: if it cannot be encoded the error says which one would work.

Returns a `Blob` whose `type` is the container's MIME (e.g. `video/mp4`). Emits `'renderprogress'` (`progress` 0 to 1) once per encoded frame.

The renderer also forces a keyframe every ~2 seconds so the resulting file scrubs efficiently in standard players.

#### Rendering without Chrome (`--native`, experimental)

`pixi-effects render page.html --native -o out.mp4` writes the file with no browser: the page's scripts run in Node, PixiJS draws with WebGPU through Dawn (the `webgpu` package), 2D drawing, images and fonts go through the napi canvas (`@napi-rs/canvas`), and ffmpeg encodes (H.264 / AAC in mp4; `-o mix.wav` or `mix.ogg` for the sound only). The page is the same page: the frames, `--range`, `--motion-blur`, `--var`, `--size`, `--quality` and the mix (`loudness` included) are planned by the library exactly as for Chrome's export.

- **What it needs**, installed in the page's folder: `npm i -D pixi-effects pixi.js webgpu @napi-rs/canvas` (plus `pixi-filters` or `@pixi/3d` when the page uses them; `npx pixi-effects` then runs that copy), and `ffmpeg` on the PATH. The page's modules are found as the browser finds them: a CDN line of the import map is the installed package of that name (a version that differs from the page's pin is said), a line or a `src` pointing at the page's own files is that file (for the library's own imports too, as in the browser: one copy of each package), and `import.meta.url` is the module's address under the page's folder. macOS works as it is (Metal); Linux needs a GPU with Vulkan, or Mesa 25 or later (lavapipe) on a machine without one. When something is missing, the command says the one line that installs it.
- **On Linux** (tested on Debian trixie in Docker: Mesa 25 lavapipe, no GPU, ffmpeg): install `mesa-vulkan-drivers libvulkan1 ffmpeg`, and fonts for the text the pages name without a font file: `fonts-liberation` (Liberation Sans has Arial's widths: PixiJS's default font is Arial, and without it a wider face changes the layout) and `fonts-noto-cjk` for Japanese, Chinese and Korean. The test films there differ from Chrome's export on a Mac by 0.01–1.5/255 on average (the text, in those faces, the most). On a machine without a GPU every frame is drawn by the CPU: the 3 s 720p test film with text, a filter, a mask and a 2.5D card took 6–10 s in Docker on an M1 Pro (10 cores; Metal on the same Mac: about 1.5 s). Dawn prints two lines there, `Warning: maxDynamic…PerPipelineLayout artificially reduced …`, about lavapipe's limits: they are harmless. Two options make such a machine faster, at a small cost: `--no-antialias` draws the movie's canvas without antialiasing (edges are harder; the rest of the picture is the same; what is drawn into a texture first, a 2.5D card or a matte, keeps its own; a page that brings its own pixi.js instead of the import map's is drawn as it is) and `--x264-preset WORD` sets libx264's speed (`ultrafast` … `veryslow`, default `medium`; `veryfast` keeps files about as small on a few cores). The same test film, medians of six runs on a busy shared Mac: 5.9 s as it is, 4.5 s with `--no-antialias`, 4.0 s with both (`--x264-preset veryfast`). Without them a render is exactly what it was. `--hardware prefer-hardware` is VideoToolbox, macOS only.
- **A page from its URL:** `pixi-effects render https://example.com/dir/page.html --native` renders the page a site serves, as the same page from disk renders. The page and the files it asks for on its own site (its modules, images, video, sound, JSON, fonts) are downloaded into a temporary folder the first time it asks for them, and removed when the command ends; relative and root-relative addresses mean what they mean on the site (after redirects, from the final address), and the import map's CDN lines are the installed packages, as for a page on disk. The address must answer with the page's own HTML: a page behind a login, or a share or preview page that wraps it, is not the page (the command says so). `--query` joins the address's own query; `--root` is for a page on disk. A raw-file address (raw.githubusercontent.com, jsDelivr's `/gh/`) answers an HTML file as plain text: it is taken when it begins as a page does. A file the site does not have is said with its address and status, and `--timeout` bounds the downloads too. The page runs in Node, not in a browser's sandbox: its modules get no `node:` module and no `file:` URL (they are refused, as a browser refuses them), but its code still runs with your rights, so render pages you trust, or render in a container that holds no secrets. Only `render --native` takes a URL (`check`, `view` and the Chrome render serve a folder).
- **What it cannot draw** (it stops before the first frame, naming the layer): a `shader` written in GLSL (`glsl` / `fragment`): there is no WebGL in Node, write it as `wgsl`.
- **Video layers** are decoded by ffmpeg (since 1.11; under `--native` ffmpeg stands in for mediabunny: the name `mediabunny` and a mediabunny URL given to `useMediabunny()` both get the stand-in). They draw what Chrome's export draws: the frame that starts at or before the layer's time, by the file's own timestamps (`loop`, `speed`, `time` keyframes, a video as a mask, its sound in the mix); a phone video's rotation is not applied, as Chrome's export does not apply it. Colours are read by the matrix the file names; a file that names none is read as BT.709, as Chrome reads most (Chrome reads some standard-definition files, 640 × 360 on the machine measured, as BT.601: a few values then differ). A 10-bit HDR video (HLG, PQ) is read without tone mapping, so its colours come out stronger than Chrome's export, which maps them to the canvas's colours (an HLG test clip: about 7/255 apart on average). Each video is copied once to a temporary folder for ffmpeg, removed when the command ends. A 20 s 1080p page with a 1080p video renders in about 12 s on an M1 Pro (Chrome's export: 11 s).
- **Close to Chrome's, not identical:** text is rasterised by Skia in the napi canvas, so a frame differs from Chrome's export by about 1/255 on average (measured 0.9–1.3/255 on a test film with text, 0.4–0.9/255 on one with video layers, 0.01–0.5/255 on films without). Twice the same page gives the same frames.
- **Encoding: libx264, or the Mac's hardware encoder.** By default ffmpeg's libx264 encodes the picture: twice the same page gives the same file, on any machine with the same ffmpeg. `--hardware prefer-hardware` gives it to `h264_videotoolbox` instead (on a Mac; before drawing, one frame is encoded to see that it works here, and the command stops and says so when it does not): each `--quality` is the VideoToolbox constant quality whose SSIM matched libx264's, which needs Apple silicon (an Intel Mac takes `--video-bitrate` in bits a second, a bitrate). On an M1 Pro, on four pages from 3 s 720p to 28 s 1080p, it used 30–50 % less CPU time and 35–50 % less memory, rendered as fast or slightly faster, and wrote files 3–64 % larger; the frames were the same twice on the same Mac, the bytes not (and another Mac or macOS may encode differently).
- **Speed and load, against Chrome's export** (the same four pages, M1 Pro): native starts in about 1–3 s where Chrome's took 7–10 s when this was measured (most of it Chrome's hardware encoder starting, which the export now begins early: see "How fast Chrome's export starts"; with `--hardware prefer-software` Chrome's export of a 15 s 720p page took 3.8 s instead of 11 s, its file 2.7 times larger at the same SSIM; on a clip of moving colour bars its SSIM was lower, 0.992 against 0.999), so short videos finish several times sooner (a 3 s page: 1.3 s against 7.7 s); a 28 s 1080p page took about 12 s natively and 16 s in Chrome. At `--quality high` the two came out alike, each measured against a 200 Mbps render of its own: SSIM 0.9985–0.9990 for Chrome's export and for native (libx264 or VideoToolbox), native's libx264 file the smallest. Natively libx264 keeps about 4 cores busy (Chrome's export, with its hardware encoder, under 1), and the whole run peaked at 0.4–1.7 GB of memory (Chrome's: 1.2–1.7 GB).
- **Even sides:** H.264 holds only even widths and heights, so a movie with an odd side (321 × 181) stops before the first frame, saying the even `--size` to use (`--scale` rounds the smaller picture even); Chrome's export writes such a picture as VP9 instead, with a warning.
- **The page runs as a Node program, with your rights** (Chrome's render keeps it in a browser): render natively only pages you trust.
- `check`, `view`, the PDF of a presentation, `--all-stops`, `--webgl`, webm and mov stay Chrome's: use the command without `--native` for them.

#### Where the encoder comes from: `useMediabunny(source)`

Writing a file (and decoding a `video` layer) is done by [mediabunny](https://mediabunny.dev/), about 180 KB gzipped. It is **fetched the first time something needs it**: the first `render()` (or the download button), or a movie with a `video` asset at `init`. A page that only plays never fetches it and needs no import map entry for it, so a published movie can leave the `"mediabunny"` line out.

With nothing said, the bare name `'mediabunny'` is imported, which a bundler (it becomes a chunk of its own) or the page's import map resolves. `useMediabunny()` says where it comes from instead; call it before the first export or `init` with a video:

```ts
import { useMediabunny } from 'pixi-effects';
useMediabunny('https://cdn.jsdelivr.net/npm/mediabunny@1.61.3/+esm');   // a URL to import(): a page with no import map entry for it
useMediabunny(() => import('mediabunny'));                              // a function that returns the module: your own copy, a chunk
import * as mb from 'mediabunny'; useMediabunny(mb);                      // the module itself: ready, nothing is fetched later
```

When it cannot be loaded, `render()` (or `init` with a video) rejects with `could not load mediabunny from …`, saying what to add; the next call tries again.

#### Where the recorded instruments' player comes from: `useSpessasynth(source)`

A score with [recorded instruments](dsl.md#music-written-as-text-music) (`sound: 'recorded'`, or an instrument such as `cello`) plays them with [spessasynth_core](https://github.com/spessasus/spessasynth_core) (Apache-2.0), fetched at `init` the first time a score uses a recording; a synthesised score never fetches it and needs no import map entry. With nothing said the bare name `'spessasynth_core'` is imported (the template maps it to `https://cdn.jsdelivr.net/npm/spessasynth_core@4.4.16/+esm`); `useSpessasynth()` takes a URL, a function that returns the module, or the module itself, as `useMediabunny()` does. The recordings themselves come from `init({ sounds })` or the `pixi-effects-sounds` package on jsDelivr. When either cannot be loaded, `init` rejects with a sentence that names the URL and the way out (`npx pixi-effects sounds fetch <page.html>` saves the recordings next to the page).

### Poster time: `movie.init({ poster })`, `movie.poster`, `movie.posterImage()`

A movie can say which moment stands for it before it plays, the way `<video poster>` names a picture, except that here it is a **time**, so the picture comes from the same data and needs no separate image file:

```js
await movie.init({ /* … */ poster: 9.5 });          // seconds; a negative value counts back from the end (-2 = two seconds before the end)
movie.poster;                                       // 9.5, or null
movie.posterFrame;                                  // 285 at 30 fps, or null
const blob = await movie.posterImage();             // the picture at that time (frame 0 if there is no poster); { as: 'dataURL', type: 'image/jpeg', scale: 0.5 } like snapshot()
```

- Once the movie is ready the **canvas shows the poster frame**, while the playhead stays at frame 0 (`currentFrame` is 0, the player shows 0:00). The first `play()` or `gotoFrame()` replaces it, and **play starts from 0**.
- `posterImage()` leaves the movie as it was: still showing the poster, or back at the frame it was at. `contactSheet()` does the same.
- A time past the end is clamped to the last frame, and something that is not a number is ignored; both warn.
- `pixi-effects check` writes the poster as `poster.jpg`.

### `movie.timelineData(): TimelineData` and `movie.timelineChart(options?): string`

The whole movie as rows on a time axis, for a person to read at a glance. `timelineData()` is the data: `{ duration, rows, transitions }`, a row per layer with `name`, `type`, `depth` (1 inside a composition), absolute `start` / `end` in seconds, `keys` (when each keyframe starts) and, for a family of generated layers, `parts` (one span per layer). Layers of one type whose names differ only by numbers (`ring10-0`, `ring9-1`, `pop-3` …), four or more, become ONE row (`ring#-# ×19`), so a movie with 700 generated layers is a screenful. `timelineChart({ title })` returns one self-contained HTML page (an inline SVG, no scripts): bars coloured by type, ◆ at each keyframe start, a shaded band per transition, a tooltip per bar. `pixi-effects check` writes it next to the contact sheet as `timeline.html`.

`movie.timelineSvg()` is the chart alone (one `<svg>`, geometry in `data-*` attributes, each row `<g class="row" data-start>`): `pixi-effects view` puts a playhead on it and turns a click into a seek.

### `ease(name): (p: number) => number`

The function behind an ease name (`ease('power2.out')(0.5)`, `ease('spring.bouncy')`, `ease('cubic-bezier(.4, 0, .2, 1)')`), for a preset or a check of your own. A name nobody knows warns once and runs as `'none'`, as an omitted ease does.

### `random(seed): () => number` and `rand(seed): number`

Seeded randomness for plain JS (a `canvas`, `scene2d` or `scene3d` layer, a loop that builds layers): the same seed gives the same numbers in every load, seek and export, which `Math.random` does not (a free box that calls it is warned). `const r = random(7); r(); r()` is a repeatable stream in [0, 1); `rand(seed)` is one number in [0, 1) for a seed (`rand(i)` per piece, `rand(i + 0.5)` for its second value). Draw the numbers before the layer or in `setup`, then read them in `update`; a piece that respawns takes `rand(i * 1000 + cycle)` so each cycle is new and still repeatable. In expressions (`'W/2 + rand(3) * 200'`) the same `rand(seed)` and `noise(x, seed)` exist.

```ts
import { random, rand } from 'pixi-effects';
const r = random(42);
const stars = Array.from({ length: 400 }, () => ({ x: r() * 1280, y: r() * 720, speed: 40 + r() * 80 }));
```

### `movie.destroy(opts?: { releaseAssets?: boolean }): Promise<void>`

Pauses playback, destroys the underlying PIXI Application, releases audio buffers and AudioContext, and marks the instance unusable. What the movie loaded into PixiJS's `Assets` stays there (page code may `Assets.load(name)` it again; a photo given as a Blob keeps its object URL). With **`releaseAssets: true`** every asset of the movie that no other live movie of the page holds leaves `Assets` and is destroyed, and the object URLs the library made for its Blobs and Files are revoked, so those Blobs can be collected (an app that makes a 4K export after its player: pass it when the export is done). What the page loaded through `Assets` itself, before `init`, stays; another movie that shows the same assets keeps them.

### Events

```ts
movie.on(event, fn): this
movie.off(event, fn): this
```

| Event       | Payload                                           | Fired                                                 |
| ----------- | ------------------------------------------------- | ----------------------------------------------------- |
| `'ready'`   | none                                              | once, after `init()` resolves                         |
| `'frame'`   | `{ frame: number; totalFrames: number }`          | every `gotoFrame` (so once per playback frame too)    |
| `'play'`    | none                                              | when `play()` actually transitions from paused        |
| `'pause'`   | none                                              | when `pause()` actually transitions from playing      |
| `'renderprogress'`| `{ progress: number; frame: number; totalFrames: number }` | during `render()`, once per encoded frame; `progress` 0 to 1 |
| `'loadprogress'` | `{ stage: 'assets' \| 'build' \| 'sound' \| 'frames'; loaded: number; total: number; progress: number }` | during `init()`, after each asset and each layer built, once the sound is mixed; `progress` is 0 to 1 for the whole init. The page's `.pe-loader` already shows it; `movie.loadStages` gives the milliseconds per stage afterwards |
| `'seeking'` / `'seeked'` | `{ frame, totalFrames }` (the frame it lands on; a seek overtaken by a newer one while its photos loaded says the frame it was asked for, then the newer one says its own) | a `gotoFrame()` to another frame starts / has finished. NOT emitted for playback ticks, `render()`, `snapshot()` or `contactSheet()` |
| `'ended'`   | none                                              | playback ran off the end (after `'pause'`); pausing by hand does not emit it |
| `'volumechange'` | `{ volume: number; muted: boolean }`         | `volume` or `muted` really changed (clamping counts) |
| `'loopchange'` | `{ loop: boolean }`                            | `movie.loop` really changed (the first value from `init({ loop })` is not a change) |
| `'error'`   | `{ where: 'init' \| 'render' \| 'playback' \| 'rebuild'; message: string; error: unknown }` | `init()` / `render()` / a rebuild failed (the call still rejects), or a frame failed during playback |
| `'rebuilt'` | `RebuildReport` (see above) | a `setVars()` / `resize()` / `rebuild()` built the composition again (not for a call that changed nothing) |

The names are the ones an HTML5 `<video>` uses, so a player written for `<video>` ports over.

`progress` is `0..100` (rounded integer percent).

### Public properties

| Property         | Type      | Notes                                                   |
| ---------------- | --------- | ------------------------------------------------------- |
| `isPlaying`      | boolean   | true while the rAF loop is active                       |
| `currentFrame`   | number    | 0-based current frame                                   |
| `totalFrames`    | number    | `Math.round(duration * frameRate)`                      |
| `frameRate`      | number    | from `init`                                             |
| `duration`       | number    | seconds                                                 |
| `width`, `height`| number    | canvas pixels                                           |
| `background`     | string    | CSS color                                               |
| `volume`         | number    | 0..1 getter/setter; immediate. Setter clamps and applies to active audio |
| `muted`          | boolean   | getter/setter; immediate                                |
| `loop`           | boolean   | getter/setter, default `false`. When true, an ordinary `play()` that reaches the end goes back to the start and plays on: no `ended`, no `pause` / `play` events at the wrap, the sound starts again (a short gap). `playUntil()` and `render()` ignore it. Say `loopchange` when it changes |
| `app`            | `pixi.js Application \| null` | PIXI Application instance (advanced/escape hatch) |
| `timeline`       | `Timeline \| null`              | the movie's timeline (advanced): `time(t)`, `duration()`, `segments()` |
| `vars`           | `Record<string, number \| string>` | the current variable values (a copy) |
| `stops`          | `Stop[]`  | the composition's stops: named times (see Presentations); empty for an ordinary movie |
| `imageMaxSize`   | `number \| null` | the most pixels on a photo's long side (`init({ imageMaxSize })`), null when not set; null before init and after `destroy()` |
| `imageMemory`    | `number \| null` | the MB of decoded photos the movie keeps at once (`init({ imageMemory })`, else the device's default); null before init and after `destroy()` |

### Presentations: `stops` and `pixi-effects/present`

A composition can say where a presentation pauses: `composition: { stops: [...] }`. A stop is a time in seconds or `{ at, page?, notes?, advance?, pdf? }`; a stop with `page` (a name, or `true`) begins a page, the others are steps of it; with no `page` anywhere each stop is a page; the first stop always begins one. A negative `at` counts back from the end; two stops on one frame are one; a stop outside the movie is ignored with a warning. `movie.play()` ignores the stops and plays to the end; the `Controller`'s play button, Space and a click on the picture play to the next stop and pause there (see `pauseAtStops`). `pdf: true` marks the stop whose picture stands for its page in a PDF (and in the page overview); `pdf: false` keeps a stop's picture out of the PDF (a last stop that is mid-exit, a step you do not want on paper). Without flags a page is pictured by its last stop.

```ts
import { next, prev, gotoStop, gotoPage, onStop, stopIndex, pageIndex, pageCount, currentStop } from 'pixi-effects/present';

movie.stops                    // (the core) Stop[]: { index, at, frame, page: string | null, pageIndex, pageStart, notes?, advance?, pdf? }
await next(movie);             // play to the next stop and pause exactly on its frame; pressed again while playing, skip to that stop at once;
                               // after the last stop play to the end. Resolves when it has landed (or stopped for another reason).
await prev(movie);             // jump back to the previous stop at once (no reverse playback); from the first stop, to the start
await gotoStop(movie, i);      // 0-based
await gotoPage(movie, n);      // 0-based: the first stop of page n
stopIndex(movie) / pageIndex(movie) / pageCount(movie) / currentStop(movie)      // where the playhead is (-1 / null before the first stop)
const off = onStop(movie, ({ index, stop, pageIndex }) => …);                    // a stop was landed on; off() stops listening
```

The presentation side is a separate entry, `pixi-effects/present`, built on the core's public API only (an import map line: `"pixi-effects/present": ".../dist/present.js"`). The core knows `stops` (named times) and two general moves it is made of: `movie.playUntil(seconds)` and `movie.peek(fn)` (below). An ordinary `movie.play()` ignores the stops. `onStop` listeners belong to the `pixi-effects/present` module the page imported: the `Controller` loads `present.js` from beside itself, so map `"pixi-effects/present"` to the same folder as `Controller.js`, or a Controller landing will not reach your `onStop`.


`deck({ pages, transition? })` (from `pixi-effects/present`) builds such a movie from pages (see the DSL reference). The **`Controller`** plays it stop to stop (below).

> **Deprecated: `Presenter` is removed in 2.0.** It still works in every 1.x release, as documented here; a new page should use the `Controller`, and `presentButton: false` hides the Controller's Present button that starts a Presenter.

**`Presenter`** (also `pixi-effects/present`) is the fullscreen player for it:

```ts
import { Presenter } from 'pixi-effects/present';
const presenter = new Presenter(movie, { canvas });     // instead of Controller; await presenter.start() to go fullscreen and play to the first stop
```

| Option | Default | Notes |
| ------ | ------- | ----- |
| `canvas` | required | |
| `keyboard` | `true` | **next**: → ↓ Space Enter PageDown · **back**: ← ↑ Backspace PageUp · Home (first page) · End (last stop) · a page number then Enter · **G** the page overview · **P** the presenter view · B or `.` black screen · W or `,` white screen · F fullscreen · `?` / H the list of keys · Esc closes / leaves |
| `clickToAdvance` | `true` | a click or tap on the picture is next |
| `swipe` | `true` | a swipe to the left is next, to the right is back |
| `indicator` | `true` | a page counter (`3 / 8`), the page name and a progress line along the bottom; they fade out when nothing happens, and the pointer hides with them |
| `autoAdvance` | `true` | a stop with `advance: seconds` moves on by itself |
| `loop` | `false` | run off the end: go back to the start and play again |
| `accent` | white | the progress line's colour |
| `onExit` | none | Escape with nothing left to close, or fullscreen left |

**The page overview (`G`)** is a grid of every page with its picture, the current page marked: arrows choose, Enter or a click goes there, `G` or Esc closes. **The presenter view (`P`)** opens a second window for the speaker: the picture that is on screen (live), the picture of the next stop, the notes of the page, a timer (with reset), the page counter and Back / Next buttons; the keys work there too. Both use a picture of every stop that `start()` makes **before** the audience sees anything (behind a "Preparing…" cover; taking them moves the playhead through the stops and back, so it must not happen on screen); `presenter.ensureThumbs()` makes them on demand (an overview opened before that does it on the spot, with a flicker). A browser needs a click or key press to open a popup: `P` is one; if it is blocked a warning says so.

`presenter.start()`, `presenter.openPresenterView()`, `presenter.closePresenterView()`, `presenter.next()`, `presenter.prev()`, `presenter.setCover('black' \| 'white' \| 'off')`, `presenter.exit()`, `presenter.destroy()`. It uses the canvas's positioned parent, or wraps the canvas like `Controller` does. A movie with stops shown through a **`Controller`** gets a mark per stop on the seek bar and a Present button (`presentButton: false` leaves the marks only) that hands the page to a `Presenter` (fullscreen, keys, click and swipe move through the stops; Esc gives the bar back); the button goes with `Presenter` in 2.0.

### `inspectStops(movie, options?)`

Is the picture at each stop still changing? Each stop is compared with the picture `lookback` frames before it (default 3); when more than `tolerance` (default 0.004, a share of the pixels) differs, the audience, the page overview and a PDF would see a half-finished animation. Returns `{ stops: [{ index, page, at, frame, moving, settled }], issues: string[] }`; each issue names the stop and the page and says what to do (move the stop to after the animation has ended, or flag a settled stop of the page `pdf: true`). Leaves the playhead where it was. `pixi-effects check` runs it for any page with `stops` (it loads the page's own `pixi-effects/present`; add that line to the import map).

### Pictures of the stops and the deck as a PDF: `stopImages(movie)`, `exportPDF(movie)`

```ts
import { stopImages, exportPDF } from 'pixi-effects/present';
const pages = await stopImages(movie, { as: 'dataURL', type: 'image/jpeg', scale: 0.25 });   // one picture per PAGE: its last stop, fully built
// [{ stop, pageIndex, image }, …]; { which: 'stops' } is one per stop, { pick: 'first' } the first stop of each page; onImage(img) is called as each one is ready
const pdf = await exportPDF(movie, { title: 'My talk' });                                    // a Blob: one PDF page per page of the deck (JPEG at the canvas size)
```

Both pause the movie and leave the playhead where it was; a movie with no stops returns an empty list / throws (a PDF needs pages). The picture of a page is, in order: its last stop flagged `pdf: true`, else its last (with `pick: 'first'`, first) stop that is not `pdf: false`; a page whose stops are all `pdf: false` is left out of a PDF (a page list still shows it by its last stop); `which: 'stops'` makes a page of every stop that is not `pdf: false`. `exportPDF` options: `which`, `pick`, `scale`, `quality` (JPEG, default 0.92), `title`, `motionBlur`, `onImage`. A transparent background comes out black in a JPEG: give the movie a `background`. From a script, `npx pixi-effects render my-talk.html -o my-talk.pdf` (add `--all-stops` for a page per stop).

### Audio-reactive: `audioEnvelope()`, `react()`, `bpmEnvelope()`

Make things follow the sound, deterministically (playback, seeking and export agree): analyse the sound **before** `movie.init`, then bake what it does into keyframes.

```ts
import { audioEnvelope, bpmEnvelope, react } from 'pixi-effects';

const env = await audioEnvelope('music.mp3', { frameRate: 30 });      // a URL, Blob / File, ArrayBuffer or AudioBuffer
// env.series.level / bass / mid / treble: one value per frame, 0–1 on a log (perceptual) scale, measured against the loudest of them
// env.beats: times of the beats (seconds); env.bpm: the tempo (null with too few beats); env.at(time, 'bass')
// env.grid: { bpm, firstBeat, periodicity }: beats fall at firstBeat + k × 60 / bpm (null: silence, under 3 s, or no beat)
await movie.init({ /* … */ composition: { layers: [
  { type: 'shape', shape: 'circle', radius: 120, initial: { x: 640, y: 360 },
    keyframes: react(env, { duration: 12, props: { scale: { base: 1, amount: 0.4, band: 'bass', attack: 0.02, release: 0.2 } } }) },
  { type: 'audio', asset: 'music', loop: true },
] } });
```

| `audioEnvelope(source, options)` | |
| --- | --- |
| `frameRate` | one value per video frame: use the movie's (default 30) |
| `bands` | `{ name: [fromHz, toHz] }`. Default `{ bass: [20, 150], mid: [150, 2000], treble: [2000, 10000] }`; give your own for a spectrum (24 log-spaced bands) and the beat detector looks in `bass` (set `beatBand` if you have no such band) |
| `beatSensitivity` | above 1 finds more beats, below 1 fewer |
| `bpm` | the tempo, when you know it (from the music's source): `grid` uses it and only finds where the beats fall |

**`env.grid`** is the beat grid measured over the whole file: the tempo to a few hundredths of a BPM, `firstBeat` (in [0, one beat)) within about 10 ms on click tracks, and `periodicity` (0–1; above about 0.4 is a steady beat). Use it to put cuts and hits on the beat: `const beat = k => env.grid.firstBeat + k * 60 / env.grid.bpm`. Off-beat hi-hats and strums, which often outweigh the kick, do not pull it half a beat off (the bass below 160 Hz decides); a dense eighth-note pattern reads as its tempo, not two thirds of it. `env.beats` are the onsets heard in `beatBand`, one by one (a fill or a missing kick shows there, not in the grid); `env.bpm` is the grid's measured tempo. Null for silence, a sound under about 3 s, or a steady tone or drone; steady white noise as loud as the kick hides it. About 1.3 s for a 3-minute track. `musicEnvelope` and `bpmEnvelope` give the exact grid of their tempo (`firstBeat: 0`; a `music` whose tempo changes has none).

`react(env, options)` returns keyframes (one linear step per frame): `{ at?, duration, props, audioOffset?, loop?, samplesPerSecond? }`. Each prop is `{ base, amount, band?, beats?, decay?, attack?, release?, invert?, curve? }`: the value is `base + amount × level`. `band` picks a series (default `level`); `beats: true` follows the beats instead (a jump to full on each, falling off with `decay` seconds); `attack` / `release` smooth the rise and fall in seconds like a level meter (a quick rise and a slow fall bounces); `curve` above 1 lets only the loud parts move it. `audioOffset` is where in the sound the layer's start is (a layer that begins 2 s after the music: `audioOffset: 2`); `loop: true` for a looping music layer. It refuses to bake more than 4000 steps (lower `samplesPerSecond`; default the envelope's frame rate).

`bpmEnvelope(120, { duration, frameRate })` is a stand-in with no audio file: a kick on every beat (`bass`), a snare on 2 and 4 (`mid`), hats on the eighths (`treble`), exactly on the tempo. Use it to try an idea, or to make visuals that match sound effects you place on the same tempo. The analysis is the same code the check tool trusts: pure and deterministic.

### `musicEnvelope()`

```ts
import { musicEnvelope } from 'pixi-effects';
const music = { bpm: 96, tracks: [{ inst: 'bass', notes: 'c2:2 g1:2' }], drums: { kick: 'x...x...' } };       // the same object the audio layer plays
const env = await musicEnvelope(music, { frameRate: 30 });                                                     // BEFORE movie.init; async: the synthesiser is its own chunk
```

The [audio-reactive](#audio-reactive-audioenvelope-react-bpmenvelope) envelope of an audio layer's [`music`](dsl.md#music-written-as-text-music): it renders the score and analyses that very sound, so `env.series` (`level`, `bass`, `mid`, `treble`, or your `bands`) follows the notes. `env.beats` are exact (the kick hits, or every beat when the score has no kick) and `env.bpm` is the starting tempo. Options are `audioEnvelope`'s (`frameRate`, `bands`, `beatBand`, `beatSensitivity`), and `sounds` (where recorded instruments come from, as in `movie.init({ sounds })`: they are fetched first). Throws, saying why, when the score cannot play (for example no `bpm`). The envelope covers the music and its tail; when the layer starts at `at`, pass `at` to `react()`.

### `musicEvents()`

```ts
import { musicEvents } from 'pixi-effects';
const ev = await musicEvents(music);                    // the same object the audio layer plays; BEFORE movie.init, async like musicEnvelope()
ev.tracks[0].notes[0];                                  // { beat: 0, time: 0, duration: 4, seconds: 2, bar: 1, beatInBar: 1, name: 'Am7', chord: true, midi: [57, 60, 64, 67], velocity: 0.8 }
ev.drums[0];                                            // { kind: 'kick', hits: [{ beat, time, bar, beatInBar, velocity }, ...] }
```

What a [`music`](dsl.md#music-written-as-text-music) score plays, as data: every note and chord with its `beat` and `time` (seconds from the start of the music, the tempo map applied: add the audio layer's `at` for movie time; swing and humanize are not applied), `duration`, `bar` and `beatInBar` (from `meter`, default 4), the audible `midi` pitches (`transpose` is in), the `name` **as the score wrote it** (a transposed score still says `Am7` while `midi` sounds a tone higher: caption from `midi` if you transpose), and every drum hit with the pattern repeated out. Also `bpm`, `meter`, `beats`, `bars`, `seconds` and per track `beats` / `bars`, `sound` (`'synth'` or `'recorded'`) and `recording` (the General MIDI name it plays, or null). Use it to make the picture follow the score: light the keys of the chord that sounds, caption its name, flash on the snare. A score that cannot play throws with the reason; warnings are logged as for the layer.

### `musicBuffer()`

```ts
import { musicBuffer } from 'pixi-effects';
const buffer = await musicBuffer(music, { sampleRate: 44100, duration?, loop?, sounds? });           // an AudioBuffer (stereo)
const src = audioContext.createBufferSource(); src.buffer = buffer; src.connect(audioContext.destination); src.start();
```

The sound of [`music`](dsl.md#music-written-as-text-music) as a Web Audio buffer, for a page that plays tunes without a movie (a jingle on a button, your own player). `duration` (seconds) cuts it or, with `loop: true`, repeats it up to that length; the default is the music's length plus its tail. Warnings are printed like for an audio layer; it throws, saying why, when the score cannot play. Async: the synthesiser is its own chunk, and recorded instruments are fetched first (from `sounds`, a folder or URL as in `movie.init({ sounds })`, else jsDelivr).

### `movie.toggleMute(): boolean`

Flips `muted` and returns the new value.

---

## Building your own player

`Controller` is one optional player; everything it does is public on the movie, so a player of your own is plain HTML + CSS + a few handlers:

```js
const el = id => document.getElementById(id);
movie.on('ready', () => { el('seek').max = movie.totalFrames; });
movie.on('rebuilt', () => { el('seek').max = movie.totalFrames; });   // a rebuild may change the length
movie.on('frame', ({ frame }) => { el('seek').value = frame; el('time').textContent = (frame / movie.frameRate).toFixed(1) + ' s'; });
movie.on('play',  () => { el('play').textContent = '❚❚'; });
movie.on('pause', () => { el('play').textContent = '▶'; });
movie.on('ended', () => { el('play').textContent = '↻'; });                 // play() at the end starts again from 0
movie.on('volumechange', ({ volume, muted }) => { el('vol').value = muted ? 0 : volume; });
el('play').onclick = () => (movie.isPlaying ? movie.pause() : movie.play());
el('seek').oninput = e => movie.gotoFrame(+e.target.value);
```

What you have: `play()`, `pause()`, `gotoFrame(frame)`, `volume`, `muted` / `toggleMute()`; the state `currentFrame`, `totalFrames`, `frameRate`, `duration`, `isPlaying`, `isReady`, `loadStages` (milliseconds `init()` spent in `assets` / `build` / `sound` / `frames`), `audioBlocked` (true while the browser keeps the movie's sound silent until a tap: show "tap for sound"; a tap or key press that arrives while `play()` is pending, or the next `play()` made from a tap, starts it); the events above; `render()` for a download button; `snapshot()` for a thumbnail; `timelineData()` / `timelineSvg()` for a timeline like `pixi-effects view`'s. Keep the movie's `canvas` wherever your layout wants it (the page's CSS sizes it). To only change how `Controller` looks, see **Theme** below.

## `Controller`

Imported from `pixi-effects/controller`. A narrow player (a 9:16 piece embedded small, a card) keeps its bar inside the picture: below about 300 px wide the time gives way, below 230 px the loop button, below 190 px the download button and the volume slider; play, the seek bar, mute and fullscreen always stay.

```ts
import { Controller } from 'pixi-effects/controller';

const ctrl = new Controller(movie, { canvas });
// later:
ctrl.destroy();
```

A YouTube-style overlay anchored to the canvas:

```
[▶] [🔉━━━] 0:00 / 0:08 ··· [⬇] [⛶]
└── play   └── volume   └── time     └── export   └── fullscreen
```

The bar auto-hides 2.5s after pointer activity stops (in both playing and paused state) and reappears on pointer move. Clicking the download icon opens a popover with format/quality selectors and a `Download` confirm button. Fullscreen scales the canvas + bar to the viewport.

### Constructor

```ts
new Controller(movie: Movie, options: ControllerOptions)

interface ControllerOptions {
  canvas: HTMLCanvasElement;          // required
  exportButton?: boolean;             // default true; false hides ⬇ + popover
  keyboard?: boolean;                 // default true
  presentButton?: boolean;            // default true: a movie with stops gets a Present button (marks on the seek bar are always shown)
  loopButton?: boolean;               // default true: a loop button next to the volume (and the L key) that flips movie.loop
  thumbnails?: boolean;               // default false: a small picture of the frame under the pointer above the seek bar (movie.thumbnail()); off by itself with video footage or variables
  pauseAtStops?: boolean;             // default true: with stops, play / Space / click on the picture play to the next stop and pause; false plays straight through
  clickToPlay?: boolean;              // default true: a click / tap on the picture plays / pauses (like <video>); false leaves the canvas alone
  className?: string;                 // default 'movie-controller'
  theme?: ControllerTheme;            // colours / thickness / font of the bar, see Theme
}
```

Mounting strategy:

- If `canvas.parentElement` already has a non-static `position`, the controller is appended directly into it.
- Otherwise the canvas is wrapped in a `<div class="movie-controller-wrap">` (with `position: relative`). The wrapper is removed on `destroy()`.

### Theme: change the colours of the bar

The bar is blue by default. Every colour and the track thickness are CSS custom properties with the old values as defaults, so there are two ways to change them:

```js
new Controller(movie, { canvas, theme: { accent: '#ff4d6d', foreground: '#ffe9a8', trackHeight: 5 } });   // in code
controller.setTheme({ accent: '#7bd88f' });          // later, live; only the keys you give change
controller.setTheme({ accent: null });               // null = back to the default
```
```css
:root { --mc-accent: #ff4d6d; }                      /* or in your page CSS: the canvas's parent, or :root */
```

| `theme` key | CSS property | What | Default |
|---|---|---|---|
| `accent` | `--mc-accent` | progress bar, its thumb, focus rings, the export button | `#007AFF` |
| `foreground` | `--mc-fg` | icons, the time, the volume slider | `#fff` |
| `track` | `--mc-track` | the unfilled part of the progress / volume bars | `rgba(255,255,255,0.25)` |
| `barBackground` | `--mc-bar-bg` | the background behind the buttons (any CSS background, e.g. a gradient) | black fading to transparent upward |
| `trackHeight` | `--mc-track-height` | thickness of the progress bar (a number is px) | `3px` |
| `font` | `--mc-font` | `font-family` of the bar | system UI font |

A misspelt key warns with the valid ones. To restyle more than the theme covers, set the `--mc-*` custom properties (or override the `.movie-controller` classes) in your own CSS.

### `controller.destroy(): void`

Idempotent. Removes:

- the controller bar DOM
- all listeners (Movie events, document keydown/pointerdown/fullscreenchange, wrapper pointermove/mouseleave)
- the auto-hide timer
- the wrapper, if it was created here
- the injected stylesheet (ref-counted across multiple controllers)

If the controller still owns `document.fullscreenElement`, it calls `exitFullscreen()`.

### Export popover

Format options: **MP4**, **WebM**, **MOV** (mp4 ↔ avc/aac, webm ↔ vp9/opus, mov ↔ avc/aac).

Quality options: **Low**, **Medium**, **High** (default), **Very High**.

These map directly to `Movie.render()`'s `format` and `video.bitrate` / `audio.bitrate` parameters. Selection persists for the lifetime of the controller instance (no localStorage).

The download is triggered by an in-page `<a download>` click, so the file lands in the browser's default download location with a name like `movie-{YYYYMMDD-HHMMSS}.{ext}`.

### Keyboard shortcuts

Active when `keyboard: true` and the key target is not `<input>`/`<textarea>`/`<select>`/contenteditable.

| Key         | Action                                              |
| ----------- | --------------------------------------------------- |
| `Space`     | play / pause                                        |
| `←` / `→`   | step ±1 frame                                       |
| `↑` / `↓`   | volume ±5% (clears mute when increasing past zero)  |
| `M`         | toggle mute                                         |
| `L`         | toggle loop (`movie.loop`)                          |
| `Shift+E`   | export with current settings (skips the popover)    |
| `F`         | toggle fullscreen                                   |
| `Esc`       | close the export popover or exit fullscreen (browser) |

## `pixi-effects/3d`

```ts
import { register3D, scene3d, layerTexture, loadModel, fitCamera } from 'pixi-effects/3d';
import { Mesh3D, Model3D, DirectionalLight } from '@pixi/3d';
```

**Install:** `npm i @pixi/3d` (it needs `pixi.js` 8.23.0 or later). `@pixi/3d` is a peer dependency marked optional — a page that never imports `pixi-effects/3d` does not load it. On a page with an import map: `"pixi-effects/3d"`, `"@pixi/3d": "https://cdn.jsdelivr.net/npm/@pixi/3d@0.1.0/dist/pixijs-3d.min.mjs"` and `"@pixi/3d/extras": "https://cdn.jsdelivr.net/npm/@pixi/3d@0.1.0/dist/pixijs-3d-extras.min.mjs"` (the template has them). **Import it before `movie.init`.** The layer is described in [DSL: scene3d](./dsl.md#scene3d).

### `register3D(): void`

Registers the `scene3d` layer type (explicit, so a bundler cannot drop it; calling it again is fine) and turns off the self-updating of `Model3D` and `AnimationPlayer` (`defaultOptions.autoUpdate = false`): a video draws from the time. Warns once when PixiJS is older than 8.23.

### `scene3d(spec: Scene3DLayerSpec): LayerSpec`

Typing helper: takes a typed scene3d spec and returns it as a core `LayerSpec`.

### `layerTexture(ctx, name, options?): Promise<LayerTexture>`

In a scene3d layer's `setup`: the 2D layer `name` (a composition listed before the scene3d layer) shown on a mesh. Returns `{ material, texture, width, height, destroy }`; options `resolution`, `transparent`. See [DSL: scene3d](./dsl.md#a-2d-layer-on-a-mesh-layertexture).

### `loadModel(url, options?): Promise<LoadedModel>`

Loads a glTF / GLB as a PixiJS 3D `Model3D`: `{ object, model, animations, size(), fit(n), pose(t), variants, variant, setVariant(name) }`; options `animation` (a name, an index, `false`), `speed`, `offset`, `loop`, `variant` (a colourway to start in). `variants` are the file's colourways (glTF `KHR_materials_variants`), `variant` the one shown (`null`: the file's own colours), `setVariant(name | null)` switches (it swaps materials only: call it from `update(t)` or a click). A name that is not there throws with the names there are. Compressed files: Meshopt loads offline; KTX2 textures need nothing on the page (`loadModel` registers the loader for a texture with only a KTX2 image; one with a PNG / JPEG beside it is drawn from that, as before); Draco's decoder loads from www.gstatic.com, and when it cannot `loadModel` says what to do (`setDracoDecoderPath` from `@pixi/3d`, or export without Draco).

### `fitCamera(ctx, object, options?): void`

Puts the layer's camera where the whole of `object` fits; options `direction` (default `[0.45, 0.3, 1]`), `margin` (default 1.1).

### Exported types

```ts
import type { Scene3DContext, Scene3DSetupResult, Scene3DLayerSpec, LayerTexture, LayerTextureOptions, LoadedModel, LoadModelOptions, FitCameraOptions } from 'pixi-effects/3d';
```
