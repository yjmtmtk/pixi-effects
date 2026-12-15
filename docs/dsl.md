# DSL Reference

This document describes the declarative composition spec that you pass to `Movie.init({ composition })`. Every shape is exported as a TypeScript type from `pixi-effects` for editor autocomplete.

- [Composition](#composition)
- [Layers](#layers)
- [3D layers & camera](#3d-layers--camera)
- [Assets](#assets)
- [Keyframes](#keyframes)
- [Expressions](#expressions)
- [Filters](#filters)

---

## Composition

A composition is a tree node that has a width, a height, a duration, and a list of child layers. The root composition is what you pass to `Movie.init({ composition })`. Nested compositions appear inside a parent as a `{ type: 'composition' }` sequence.

```ts
interface CompositionSpec {
  width?: number;        // pixels; defaults to Movie width
  height?: number;       // pixels; defaults to Movie height
  duration?: number;     // seconds; defaults to Movie duration
  layers?: LayerSpec[];
  // (also: name, at, initial, keyframes, filters — same as LayerCommon below)
}
```

Children of a nested composition use that composition's local coordinate system. `W`/`H` in the [scope](#expressions) refer to the **immediate parent**; `GW`/`GH` always refer to the root.

---

## Layers

Every sequence shares this base shape:

```ts
interface LayerCommon {
  name?: string;            // optional id, used for cross-references and debugging
  at?: number;              // start time in seconds, measured from the start of the PARENT composition (default 0)
  duration?: number;        // seconds; defaults to the parent's duration
  initial?: Props;          // properties applied before any keyframes evaluate
  keyframes?: Keyframe[];
  filters?: FilterSpec[];
}
```

### Timing at a glance

| What | Measured from |
|---|---|
| a sequence's `at` | the start of its **parent composition** (the root composition starts at 0) |
| a **keyframe's** `at` | the start of **its own sequence** (After Effects style): `at: 0` = the moment the layer appears. **Negative = back from the sequence's end** (`-0.5` = 0.5 s before it ends) |
| a transition's `at` | the start of the **parent composition** (like a sequence's `at`) |
| `audio` volume keyframes | the start of their own sequence (same rule as every other keyframe) |

### Anchors and origins

| Layer | Where `x, y` land by default | To change it |
|---|---|---|
| `shape` rect / circle / ellipse | the **centre** of the shape | `anchorX` / `anchorY` (0–1). A bar growing from its base: `anchorY: 1`; left to right: `anchorX: 0` |
| `shape` line / polygon / path | the centre of the shape's bounds | `pivotX` / `pivotY` (in the shape's own canvas coordinates): the point that sits at `x, y` and that rotation / scale turn about. **`anchorX` / `anchorY` do nothing on these.** A `path` whose `d` is already written in canvas coordinates takes no `x` / `y` at all (they would move its centre to that point); to move it, change the coordinates or wrap it in a composition. |
| `text`, `image`, `video` | the **top-left** corner | `anchorX` / `anchorY: 0.5` to centre |
| `composition` | its top-left corner | `pivotX` / `pivotY` = the point that sits at `x, y` and that rotation / scale turn about |

Shape geometry (`width height radius anchorX …`) may be written at the top level or in `initial`; the top level wins. `rotation`, `skew*` and `rotationX/Y` are in **degrees**; a positive `rotation` turns **clockwise** on the screen (+x toward +y, like CSS `rotate()`), about the anchor (a composition: about `pivotX` / `pivotY`, scale first and then rotation). **`skewX` / `skewY` are PixiJS's, not CSS's shear:** they turn an axis about the layer's anchor (the anchored point stays), so `skewX: 40` tilts the layer's vertical edges by 40° and shortens them to `cos 40°` of their length (a CSS `skewX(40deg)` or After Effects' skew keeps the height and moves the bottom by `h · tan 40°`). A point (x, y) of the layer, measured from its anchor, lands at `(x cos β + y sin α, x sin β + y cos α)` for `skewX: α`, `skewY: β`. Pinned by `tests/films/geometry-skew`.

A layer is **not removed** when its lifespan `[at, at + duration)` ends: it is only hidden, and it keeps its last animated values. Outside the lifespan it is invisible. **z-order is array order** (later = on top). Build scenes by giving layers `at` / `duration` and stacking them; a full-screen background rect in each scene hides what is below it.

`Props` is `Record<string, number | string>`. String values are evaluated as [expressions](#expressions) unless the prop is a textual one (e.g. `fill`, `fontFamily`).

### `text`

Renders a [PIXI.Text](https://pixijs.com/8.x/guides/components/scene-objects/text/text). Animatable position, rotation, scale, opacity and `fill`. `style` accepts any PixiJS `TextStyle` field and is applied once at build time (an outline `stroke: { color, width }` is **round-joined** unless you give `join`: PixiJS's own default, `miter`, grows spikes on the sharp corners of W, V, A, k; the stroke is centred on the glyph edge, so half its width covers the fill: keep `width` to about a tenth of `fontSize`, or put a second, stroked copy of the text under the plain one for a thick outline) — notably `fontSize fontFamily fontWeight fill letterSpacing lineHeight align wordWrap wordWrapWidth stroke dropShadow padding` (numbers may be expressions). A `dropShadow` glow is clipped unless `padding` is at least twice its `blur`. Text content can change over time (see *Changing text* below): a `{value}` placeholder prints an animatable number (counters), a keyframe `set: { text: '…' }` swaps the string, and `visibleChars` types it out. Multi-line text is centre-aligned unless `style.align` says otherwise. In expressions `w` / `h` are the size of the styled text, so `x: '-w'` places it just off the left edge.

```ts
{
  type: 'text',
  text: 'hello',
  initial: { x: 'GW/2', y: 'GH/2', anchorX: 0.5, anchorY: 0.5 },
  keyframes: [
    { at: 0, from: { alpha: 0 }, to: { alpha: 1 }, duration: 0.5 },
  ],
  style: {
    fontSize: 'GW * 0.05',     // expression OK
    fill: '#ffffff',           // verbatim string
    fontWeight: 'bold',
    fontFamily: 'Inter',
  },
}
```

**Wrapping and fonts for Japanese, Chinese and Korean.** `wordWrap: true` breaks a line at spaces. Japanese and Chinese have none: with `wordWrap` alone a long line does not wrap and runs off the canvas, and `breakWords: true` makes it break between any two characters, so a line can end with one to three characters alone (an orphan) and split a word or phrase in the middle. **There are no line-start rules (kinsoku) in horizontal wrapping:** with `breakWords` a line may START with `、`, `。` or a small kana such as `ゃ` (pinned by `tests/films/text-japanese-wrap`; vertical `splitText` has none either). For a clean break write the line break yourself (`'あの日言えなかった言葉が、\n風に溶けていく'`, after a comma or a particle) and size the font so each line fits; `check` lists a line that is cut by the canvas edge, but it does not judge an ugly break, so look at the sheet. (Korean writes spaces between words, so `wordWrap` breaks there; a very long word still needs `breakWords`.) No font is bundled: the machine's own fonts are used, and a font that lacks the script's characters is replaced for those characters by whatever the machine has, so the look differs from machine to machine. For a result that looks the same everywhere, load a web font that covers the script (for example Noto Sans JP, Noto Sans KR for Hangul, Noto Sans SC) and `await document.fonts.load('40px "Noto Sans KR"')` before `movie.init` (see pitfall 103); give the family in `style.fontFamily`.

**Right-to-left and complex scripts (measured in trials).** With a font that covers the script the text is shaped correctly: Arabic letters connect and read right to left, Hebrew reads right to left, Thai and Devanagari marks stack. The direction follows the first strong letter of the line; place it with `anchorX: 1` and `style.align: 'right'`. Three traps: (1) marks that hang below the font's box can be cut off (the dots of an Arabic ي turn "في" into "فى"): give the layer `style.padding` (30 at a size of 120), and `check` cannot see it, so look at the picture; (2) `splitText` and `animateText` place words and letters from left to right, so an Arabic line comes out in reverse order, and `by: 'chars'` breaks the connected forms: split the line by words yourself and place each word at the right edge minus `measureText` of the logical text up to that word; (3) `visibleChars` shapes each prefix alone, so the last letter can show in its isolated form until the next one arrives: uncovering the whole line with a mask whose width grows keeps the connected forms.

The text's `fill` is also animatable via keyframes (under the `to`/`from`/`set` keys, not under `style`). Set `colorSpace` for perceptual interpolation:

```ts
{
  type: 'text', text: 'COLORSPACE',
  colorSpace: 'oklch',
  style: { fill: '#ff0000', fontSize: 48, fontWeight: 'bold' },
  keyframes: [
    { at: 1, to: { fill: '#00ff00' }, duration: 2, ease: 'sine.inOut' },
  ],
}
```

#### Changing text: `set: { text }` and `visibleChars`

A keyframe `set: { text: 'Two' }` swaps the string at that time (layer-local `at`, undone when you seek back; a string cannot be tweened, so `to` / `from` with `text` warn). A countdown is one layer:

```ts
{ type: 'text', text: '3', duration: 4, style: { fontSize: 150 }, initial: { x: 'GW/2', y: 'GH/2', anchorX: 0.5, anchorY: 0.5 },
  keyframes: [{ at: 1, set: { text: '2' } }, { at: 2, set: { text: '1' } }, { at: 3, set: { text: 'Go!' } }] }
```

`visibleChars` is a number that shows only the first N characters (counted as you see them: an emoji is one): a typewriter. `initial: { visibleChars: 0 }` and a keyframe `to: { visibleChars: 30 }, duration: 2.4, ease: 'none'` types 30 characters over 2.4 s (it starts at 0 as soon as it is animated). Use a left-aligned layer (`anchorX: 0`, `style.align: 'left'`) so the text grows to the right instead of re-centring each letter; the layer's `w` / `h` are those of the whole text. `set: { text }` and `visibleChars` combine (swap the string, `set: { visibleChars: 0 }`, type it again), and so does a `{value}` placeholder in the string.

#### Counters (`{value}`)

A text layer has one animatable number, `value`, printed wherever the text contains `{value}`. Animate it with the normal keyframes (any ease, `from`/`to`/`set`, `repeat`):

```ts
{
  type: 'text', text: '{value} users', format: { decimals: 0, grouping: true },   // → "2,480 users"
  initial: { value: 0 },
  keyframes: [{ at: 1, to: { value: 2480 }, duration: 1.2, ease: 'power3.out' }],
  style: { fontSize: 72, fill: '#fff' }, ...
}
```

`resolution` (1 to 8, default the renderer's own) draws the text at that many times the pixels: text is drawn once at its own size and then stretched by its parents, so text inside a group scaled up to 3x is soft unless it has `resolution: 3`. `format`: `decimals` (default 0), thousands `grouping` (default false) and `pad` (zero-pad the whole part to that many digits: `pad: 2` gives `05`, so a clock is `text: '18:42:{value}'` with `format: { pad: 2 }`) and `time` (print the value, in SECONDS, as a clock: `'hh:mm:ss'`, `'h:mm:ss'`, `'hh:mm'`, `'mm:ss'` or `'m:ss'`; the seconds are cut, not rounded, and the hours do not wrap, so a day clock keeps the value inside 0–86399 with `mod`: `{ value: 15000 }` with `format: { time: 'hh:mm' }` is `04:10`). Put prefixes and suffixes in the text (`'${value}'`, `'{value}%'`). If `value` is animated but the text has no `{value}`, a warning says so.

**Colour inside one text layer: `spans`.** Instead of `text`, write an array of strings (drawn in the layer's own `style`) and `{ text, fill, … }` objects; they are shown one after the other, and `\n` inside a span starts a new line:

```ts
{ type: 'text', name: 'code', style: { fontFamily: 'Menlo', fontSize: 30, fill: '#e8f5e8', align: 'left' },
  spans: [{ text: 'type', fill: '#7fa07f' }, ': ', { text: "'text'", fill: '#ffd166', fontWeight: '700' }, ',\n  at: 0.5'],
  initial: { x: 120, y: 200 } }
```

A span may change `fill`, `fontWeight`, `fontStyle`, `fontVariant`, `letterSpacing` and `dropShadow`; a size, a font, `lineHeight`, `align` or a `stroke` belongs to the layer's `style` (one outline per layer: a stroke shifts a piece by half its width; a span that sets one of these is warned about once and the key is ignored; `style.wordWrap` and `style.leading` do not apply either: the lines are the `\n` of the spans). `style.align` places the lines on the width of the block (`'left'`, `'center'` — the default, as for every text — or `'right'`). At build time the layer becomes a group (a composition) of ordinary text layers, one per piece of a line, named `<name>.0`, `<name>.1` …, each at the x it has when the pieces are measured one after the other (the same measuring as `splitText`), so `inspect`, the timeline chart (pixi-effects view) and `check` see them. The group carries the layer's `name`, `at`, `duration`, `initial` (`anchorX` / `anchorY` are numbers, 0.5 centres the whole block, and cannot be keyframed), `keyframes` (`x`, `y`, `alpha`, `scale`, `rotation`, …), `filters`, `mask` and `blendMode`. A **typewriter** works over all the spans: `initial: { visibleChars: 0 }` and a keyframe `to: { visibleChars: N }` count every character in order, the newline included. `fill`, `text`, `value`, `fillGradient`, `format` and `colorSpace` do not apply to a group (a warning says so): use a separate text layer, or put the colour in a span. Measuring needs the font loaded (`await document.fonts.load('30px "Name"')` for a web font), as for `splitText`; the size and spacing in `style` may be numbers, expressions (`'GH * 0.05'`) or declared variables: they are resolved before the pieces are measured, and a missing `fontSize` is measured as the text layer's own default (Arial, 36).

### `image`

Renders a [PIXI.Sprite](https://pixijs.com/8.x/guides/components/scene-objects/sprite/sprite) from a registered asset. Intrinsic `w`/`h` come from the loaded texture. `scaleMode: 'nearest'` draws the pixels as hard squares when the picture is scaled up (pixel art, a sprite drawn small and shown big); the default `'linear'` smooths. It belongs to the asset: every layer that shows it gets it.

```ts
{
  type: 'image',
  asset: 'logo',
  initial: { x: 'GW/2 - w/2', y: 'GH/2 - h/2' },
}
```

`tint` is animatable via keyframes. Optionally set `colorSpace` to interpolate the tint perceptually:

```ts
{
  type: 'image', asset: 'logo',
  colorSpace: 'oklch',                 // smooth hue sweep instead of muddy sRGB
  initial: { tint: '#ff0000' },
  keyframes: [
    { at: 1, to: { tint: '#00ff00' }, duration: 2, ease: 'sine.inOut' },
  ],
}
```

### `video`

Renders a video. Intrinsic `w`/`h` come from the video's natural size. `currentTime` is driven by the timeline (so seeking the Movie scrubs the video).

```ts
{
  type: 'video',
  asset: 'green',
  loop?: false,           // loop back to start when finished (default false)
  audio?: true,           // route audio track into the mix (default true)
  volume?: 1,             // initial volume 0..1 (animatable via volume keyframes)
  speed?: 1,              // playback speed: 2 = twice as fast, 0.5 = slow motion, negative = backward (see [Time](#time-speed-and-time))
  initial: { x: 0, y: 0, scale: 'cover' },
}
```

Use `scale: 'cover'` or `scale: 'contain'` (these resolve via the [scope](#expressions)) to fit the video to the parent composition.

### `null` and `parent`

A `null` layer draws nothing; it only moves. Any layer can name it as its `parent`, and is then drawn **inside** it: the null's position, rotation, scale, skew and alpha carry the layer along. Use it to move, turn, scale or fade a group at once, to turn something about a point (a planet and its moon, a clock hand, a hinged arm), or to build a rig.

```js
{ type: 'null', name: 'planet', initial: { x: 640, y: 360 },
  keyframes: [{ at: 0, to: { rotation: 360 }, duration: 8, ease: 'none' }] },
{ type: 'shape', shape: 'circle', radius: 20, parent: 'planet', initial: { x: 200, y: 0, fill: '#ffffff' } },   // circles the point (640, 360)
```

- A child's `x` / `y` are measured **from the null's origin** (not from the composition's corner): with the null at (640, 360), a child at `x: 200` is drawn at 840. Rotation turns the child about the null's origin; give the null `pivotX` / `pivotY` to turn about another point.
- Nulls **chain**: a null may have a null as its `parent` (shoulder → elbow → hand). A cycle is reported and broken.
- The children are **drawn where the null stands in the list** (stack order), together, not where each is listed: to put another layer between two children, split them across two nulls. A child's own `at` / `duration` still apply, in composition time.
- The null lives for the whole composition unless it has `at` / `duration`; when it is not alive its children are not drawn.
- A **mask** on a child shares the child's space, so it follows the null as well.
- Only `null` layers can be parents (not shapes, text or images), and a `threeD` layer or a camera cannot have a parent. These cases, an unknown name and a cycle are each warned about, and the layer is drawn without a parent.

### `follow`: a layer next to an object of a scene

`follow: 'planets/Mars'` carries a 2D layer (a text, a shape, an image, a composition, a null with its children) to where an object is on screen, **every frame**: an object of a `scene3d`, `three` or `scene2d` layer (a name its `setup` returned in `objects`, or the label / `name` of any node in it: a part of a glTF model), or another layer (`follow: 'title'`: its anchor point). The layer's own `x` / `y` (in `initial` and keyframes) become an **offset from that point**, in px; the rest of it (alpha, scale, keyframes, masks, `parent`) works as usual.

```js
{ type: 'scene3d', name: 'planets', setup: …, update: … },                       // its setup returns { objects: { Mars: mars, … } }
{ type: 'text', text: 'Mars', follow: 'planets/Mars',
  initial: { x: 18, y: -14, anchorX: 0, anchorY: 1, fontSize: 18, fill: '#ffffff' } },   // 18 px right of and 14 px above the planet's centre
```

- The target is `'<layer>/<object>'` or `'<layer>'`. `<layer>` is a name, or a path through nested compositions (`'system/planets/Mars'`); a name is also found anywhere in the movie when only one layer has it. A name nobody has is warned with the names there are (did you mean).
- It is placed after every layer has been set for the frame (the scene layers' `update(t)`, `followCamera`), so it is exactly where the object is drawn, in playback, a seek and an export. While the object is **behind the camera**, or the followed layer is **not on screen** (before its `at`, after its end, hidden), the follower is hidden.
- `movie.project('planets/Mars')` returns the same point (`{ x, y }` in canvas pixels, or null), for your own code; `check --do "click planets/Mars"` clicks there.
- Not yet: a `threeD` layer cannot follow, and a layer inside a `threeD` card cannot follow or be followed (the card is projected after the layers are placed); both are warned. There is no 3D offset: for a point on a model (the tip of a wing), add a named node there in `setup` and follow it.
- Write the offset, not the place: `initial: { x: 640, y: 360 }` on a follower puts it 640 px right of the object (an offset larger than the composition is warned).

### `audio`

Audio-only sequence. No visual. Volume is animatable via keyframes.

```ts
{
  type: 'audio',
  asset: 'bgm',
  loop?: false,
  volume: 0,
  keyframes: [
    { at: 0,  to: { volume: 0.6 }, duration: 1 },     // fade in
    { at: -1, to: { volume: 0 },   duration: 1 },     // fade out (negative `at` = relative to end)
  ],
}
```

`speed` (audio **files** only) plays the file faster, slower or backward; the pitch follows, like a tape. It does not apply to `sfx` / `music` (an sfx has `pitch`, in semitones). To change the speed over time animate `time` (see [Time](#time-speed-and-time)).

Audio is mixed during `Movie.init()` and during `Movie.render()`. Volume keyframes interpolate linearly.

**The loudness of the whole mix: `movie.init({ loudness: -16 })`** (reached within 0.15 LU when it is reachable; the loudness of the FILE after lossy encoding is within about 1 LU and its true peak about 1 dB lower than the mix's: AAC measured −2.1 dBTP and Opus −1.6 for a mix at −1.0; an mp4's sound track is padded to a whole AAC frame, about 28 ms longer than the movie). Layers make whatever level their `volume` gives (a few `sfx` at volume 0.15 mix to about -40 LUFS, far quieter than web video's -14 to -16). `loudness` is a target for the finished mix in LUFS (ITU-R BS.1770): one gain, up or down, and a look-ahead limiter that takes a click or a hit on top of a quiet bed down so that no peak passes -1 dBTP (true peak), the same for playback and export. A mix whose peaks are within 10 dB of what the limiter can take reaches the target (`check` says where the limiter worked hardest and which sounds play there when it took 3 dB or more off); a click 30 dB over its bed is out of reach and stops short (the note says `the mix could not reach -16 LUFS: it stopped at -19.4 LUFS because …`; it is never quieter than the plain gain would make it), and `check` / `inspectAudio()` name the moment and the sounds that make it, with the fix (lower that sound, or ask for less). **Raising a `sfx` over music is safe:** the limiter keeps the peak, so give an accent the volume the `buried` note suggests (an accent over music needs 2 to 3). `false` or no option leaves the mix as the layers make it; `check` then says when it is quiet (found in a trial of nine films with sound: eight were -22 to -26 LUFS and only one was raised).

#### Sound effects without files: `sfx`

```ts
{ type: 'audio', sfx: 'swoosh', at: 2 }                                          // a preset at its own length
{ type: 'audio', sfx: { preset: 'hit', pitch: -3, brightness: -0.5 }, at: 4 }    // lower and darker
{ type: 'audio', sfx: 'riser', at: 3, duration: 1.5, volume: 0.7 }              // duration IS the sound's length (stretched)
{ type: 'audio', at: 6, duration: 0.3,                                          // a custom sound
  sfx: { voices: [{ wave: 'square', freq: [1600, 200], filter: { type: 'lowpass', freq: 3000 }, envelope: 'fall' }] } }
```

The sound is synthesised from data at init (no asset, no network), deterministic, and the same mix in playback and in the exported file (encoded there: AAC / Opus are lossy). `at` is where it starts; `volume` and volume keyframes work as for files; `loop` is not available (one layer per hit). Knobs: `pitch` (semitones, ±24), `brightness` (−1 dark … 1 bright), `seed` (another take of the random parts). `volume: 1` is the preset's standard level, peaking at −12 … −18 dBFS depending on the preset; the finished mix is soft-limited above 0.9 with a warning naming the layers. A custom sound has up to 16 `voices`: `wave` (`sine` `triangle` `square` `saw` `noise`), `freq` (Hz or `[from, to]`), `filter` (`{ type: 'lowpass' | 'highpass' | 'bandpass', freq, q }`), `envelope` (`fall` `bell` `swell` `hold`), `pan`, `from` / `to` (part of the sound, 0–1), `gain`; its default length is 0.5 s.

| Preset | Default length | Loudest at | Brightness | Use for |
|---|---|---|---|---|
| `click` | 0.04 s | start | ≈ 12780 Hz | UI click, tick |
| `pop` | 0.12 s | start | ≈ 390 Hz | an element appearing |
| `swoosh` | 0.5 s | 0.16 s | ≈ 3070 Hz | transitions, fly-pasts (moves left → right) |
| `swipe` | 0.22 s | start | ≈ 13190 Hz | quick UI swipe |
| `hit` | 0.7 s | start | ≈ 150 Hz | impact, slam |
| `riser` | 1 s | its end | ≈ 11850 Hz | build-up into a hit |
| `chime` | 1.4 s | start | ≈ 1400 Hz | success, reveal |
| `beep` | 0.16 s | flat | ≈ 1030 Hz | countdown, alert |
| `coin` | 0.4 s | 0.07 s | ≈ 1870 Hz | reward, collect |
| `glitch` | 0.35 s | 0.22 s | ≈ 3970 Hz | digital error |
| `typewriter` | 0.06 s | start | ≈ 3260 Hz | one key (vary `seed` per key) |

Brightness is the spectral centroid that `movie.inspectAudio()` reports (`sound.brightnessHz`), at 48 kHz with no knobs.

#### Music written as text: `music`

A tune with no audio file: notes, chords and drum patterns written as strings, played by a small built-in synthesiser. Deterministic (same score, same sound, in playback and in the exported file); the synthesiser is its own chunk, loaded only when a movie uses it.

```ts
{ type: 'audio', at: 0.5, volume: 0.8, music: {
    bpm: 118, reverb: 0.25, kit: 'acoustic',
    tracks: [
      { inst: 'piano',    vol: 0.7, notes: 'Am:4 F:4 C:4 G:4' },
      { inst: 'bass',     vol: 0.85, step: 0.5, notes: 'a1 a1 a1 a1 a1 a1 a1 a1 | f1 f1 f1 f1 f1 f1 f1 f1 | c2 c2 c2 c2 c2 c2 c2 c2 | g1 g1 g1 g1 g1 g1 g1 g1' },
      { inst: 'supersaw', vol: 0.35, sidechain: 0.6, notes: 'Am:4 F:4 C:4 G:4' },
      { inst: 'saw',      vol: [[0, 0], [8, 0.6]], delay: 0.3, glide: 0.03, notes: 'e5:1 d5:0.5 c5:0.5 e5:2 | c5:1 a4:1 e5:2 | g5:1 e5:0.5 d5:0.5 c5:2 | d5:3 b4:1' },
    ],
    drums: [{ from: 4, kick: 'x...x...x...x...', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.xo' }],
} }
```

**Choose the style first.** Before writing notes, decide what the film calls for (from the brief, the pictures, the audience), then take that style's tempo, mode, harmony, groove, kit and instruments. Without a style an AI writes the same soft seventh chords at 90–110 bpm every time. Starting points (change them freely):

| Style | bpm | Key / harmony | Groove and kit | Instruments and effects |
|---|---|---|---|---|
| Pop / upbeat promo | 110–128 | major, or minor i–VI–III–VII (`Am F C G`) | four on the floor or a back-beat; `classic` / `acoustic` | `piano`, `bass`, `supersaw` with `sidechain`, a `saw` lead with `delay` |
| Rock | 120–150 | E or A minor, power chords (`E5@2 G5@2 A5@2`) | `acoustic`, crash on section starts | two `guitar`s with `drive: 0.7` panned −0.6 / 0.6, `bass` with a little `drive` |
| House / EDM | 120–128 | minor, four chords a phrase | kick every beat, offbeat open hat, clap on 2 and 4; `classic` | `piano` stabs, `supersaw` with `sidechain: 0.8`, offbeat `bass`, `tone` points for a build |
| Techno (acid) | 124–132 | one chord or none, phrygian (`f gb ab`) | layers entering every 8 bars, a breakdown | a `saw` line with `resonance`, `glide` and moving `tone`, `supersaw` stabs with `delay` |
| Trap / hip-hop | 130–150 half-time | harmonic minor (`Cm Ab Fm G`) | `kit: '808'`, `grid: 8` for 32nd hat rolls, clap on beat 3 | `808` with `glide` and `drive`, `bell` or `piano` melody, a `choir` pad |
| Lo-fi | 70–90, `swing: 0.15–0.2` | ninth chords | `kit: 'lofi'` | `piano` or `keys` with `crush: 0.3`, `tone: 0.55`, `chorus`; `sub` |
| Cinematic / trailer | 60–90, a ritardando into the hit | minor with a major V (`Dm Bb Gm A`) | toms building (`acoustic`), a crash on the hit | staccato `strings` (`legato: 0.4`), `brass` and `choir` swelling with `vol` points, an `808` boom |
| Orchestral | 90–120 | minor or major, triads | timpani (`tom`), cymbals | `strings` ostinato, `brass` melody, `choir`, `flute` |
| Funk | 95–110, a little `swing` | dominant ninths (`E9 A9`) | syncopated 16ths, ghost notes (`,`); `acoustic` | 16th `bass`, `organ` stabs, `guitar` chank with `chorus`, `brass` riff |
| Blues | 80–110, `grid: 3` | 12 bars of dominant sevenths | shuffle hats `x.xx.xx.xx.x`; `acoustic` | boogie `bass`, `organ`, `guitar` with `drive: 0.4` |
| Chiptune / game | 140–170, `humanize: 0` | major, fast arpeggios | `kit: 'chip'` | `square` (`width` 0.25 / 0.125) for lead and `arp`, `square` bass |
| Ambient | 50–70, no drums | lydian or open fifths, no progression | — | slow `strings` / `choir` (`attack` 3+), `piano` with a long `delay`, `bell`, `reverb` 0.5+ |
| Waltz / lullaby | 3/4 (`meter: 3`) | major | none or soft | `flute` or `musicbox` tune, `piano` oom-pa-pa, soft `strings` |
| Corporate / tech explainer | 100–120 | major add9 / sus2 | light: `rim`, `shaker`, `clap` | `marimba` or `pluck` pattern with `delay`, `piano`, a soft `supersaw` pad |

**Layer.** `at` starts it, `volume` (and volume keyframes) scale it. `duration` defaults to the music's length plus its reverb tail (`tail`, 2.5 s), but never past the end of the composition (the music then ends with the movie, with a short fade). A shorter `duration` cuts it with a fade; a longer one is silent after the music unless **`loop: true`**, which repeats the score until the layer ends (default: the end of the composition). At `volume: 1` the music peaks at −6 dBFS (about −20 dB RMS), a bed that sits under speech and sound effects (an sfx peaks at −12 dBFS). Measured: a 4-bar tune (bell + bass + kick, a pluck and a hat on the repeat) at `volume: 0.8` reads −22 LUFS and −7.7 dBTP; web video is usually −14 to −16 LUFS, so 0.8 is not a limit: raise `volume` and watch `inspectAudio().loudness.truePeakDb`. `inspectAudio()` lists a music layer as ONE source (its start); to line a picture up with a note, take its time from [`musicEvents(music)`](api.md#musicevents) (seconds from the start of the music, the tempo map applied: add the layer's `at`), or build the bars and the score from one array so they cannot drift.

**Score** (`music`): `bpm` (a number, or `[beat, bpm]` points for a tempo change: `[[0, 96], [28, 96], [32, 60]]` slows down over beats 28–32, a ritardando), `tracks`, `drums`, `swing` (0–0.4: delays the off-beat eighths and sixteenths; 0.16 is a gentle lo-fi lilt), `reverb` (0–0.6, default 0.22), `humanize` (seconds of seeded timing jitter, default 0.012), `drumVol` (default 0.8), `grid` (drum steps per beat, default 4), `meter` (beats in a bar, default 4: it only names the bars in [`musicEvents()`](api.md#musicevents) and in the `check` read-back, playback does not use it), `transpose` (semitones, all pitched tracks), `kit` (the drum sounds: `classic`, `808`, `acoustic`, `lofi`, `chip`), `tail`, `seed`. Misspelt names warn with "did you mean". The music's length is its longest track (drums repeat up to it), so a track of rests (`'_:16'`) sets a length.

**Tracks.** `inst` is one of `keys` (electric piano), `piano` (acoustic piano), `organ` (tonewheel organ with a rotating speaker), `pluck` (acoustic guitar / harp / koto), `guitar` (electric guitar, clean; with `drive` a rock guitar), `strings` (string ensemble), `brass` (horn section), `choir` (voices singing "aah"), `flute`, `pad` (slow warm synth pad), `saw` (synth saw: leads, basses, stabs), `supersaw` (seven detuned saws: trance / EDM chords), `square` (the chip-tune pulse), `lead` (soft melodic lead), `bass` (synth bass), `sub` (pure sine bass, for a heartbeat), `808` (the trap bass: a sine that drops into its pitch, saturated), `bell` (glockenspiel), `musicbox` (a bright tine with a short ring), `marimba` (struck wooden bars; `ring` sets the length). Options: `vol` (0–1.5, default 0.8, or `[beat, level]` points joined by lines for a fade-in or a swell), `pan` (−1…1), `step` (length of a token without `:`, in beats, default 1), `strum` (seconds between the notes of a chord, 0.01 sounds natural), `legato` (0.1–1, how much of a note's length it sounds), `tone` (0–1, brightness; lower is darker, a lo-fi dulling), `reverb` (0–1, this track's share of the reverb: dry bass, wet bells), `attack` / `release` (seconds; a pad's fade in and out), `ring` (seconds a bell, musicbox or marimba rings), `transpose` (semitones for this track). Good ranges: bass / 808 c1–c3, keys / piano / pluck / guitar c2–c6, pad / strings / choir c2–c5, brass c3–c5, lead / saw / square / flute c4–c6, bell c5–c7.

**Effects** (per track, each off unless written; they run in this order): `drive` (0–1 saturation: 0.3 warm, 0.7 a rock guitar, 1 fuzz), `crush` (0–1: fewer bits and a lower rate, lo-fi or 8-bit grit), `tone` (as above; or `[beat, value]` points: a filter sweep, `[[0, 0.2], [16, 1]]` opens over four bars, the build of a drop), `resonance` (0–1: a peak at the filter's cutoff; with a moving `tone` and `glide`, the acid squelch), `chorus` (0–1: wider and shimmering), `delay` (echoes: a number 0–1 is how loud, a dotted eighth apart; or `{ beats, mix, feedback }`: `{ beats: 0.5, mix: 0.3, feedback: 0.4 }`; the distance is counted in beats, so with a tempo change the echoes stay on the beat), `sidechain` (0–1: the track dips at every kick of the drums, exactly where the kick lands with `swing` and `humanize`, and comes back: the pump of house; the drums need a kick, `drumVol: 0` keeps it silent), then `vol` and `pan`, then `reverb`. Two more change the notes: `glide` (seconds each note slides from the one before: `lead`, `bass`, `sub`, `saw`, `square`, `808`, `flute`) and `arp` (a chord is played one note at a time: `'up'`, `'down'`, `'updown'`, `'random'` at a quarter beat a note, or `{ mode, rate, octaves }`; single notes are left alone). `width` (0.05–0.5) is the pulse width of `square`: 0.125 and 0.25 are the thinner console voices.

**`notes` string.** Tokens are separated by spaces (`|` is ignored: use it for bars). The unit is the **beat** (a quarter note); count them, a 4/4 bar is 4 beats.

| Token | Meaning |
|---|---|
| `c4` `f#3` `bb2` | a note, **always lowercase** (c4 = middle C; `bb2` is B flat); `:2` after it is its length in beats (`c4:0.5` an eighth), default `step` |
| `Am7` `F#m` `Bbmaj7` `G7` `C5` `C@4` `Am7/e` | a chord, **always starting with a capital letter** (`G7` is G dominant seventh, `g7` a very high note); voiced close around octave 3 (`@4` puts the root in octave 4; `/e` puts e in the bass). Kinds: none, `m`, `5`, `aug`, `dim`, `sus2`, `sus4`, `6`, `m6`, `add9`, `madd9`, `add11`, `7`, `maj7`, `m7`, `mMaj7`, `dim7`, `m7b5`, `7sus4`, `7b9`, `7#9`, `9`, `maj9`, `m9`, `11`, `m11`, `13`, `maj13`, `m13`, `maj7#11` |
| `[c4 e4 g4]:2` | a chord written out note by note (exact voicings) |
| `_` `_:2` | a rest |
| `~` `~:1` | hold: lengthens the note before |
| `!` `,` | accent / soft, before or after the length: `c4!:1`, `c4:1,` |

**Drums.** `drums` is an object of patterns, or a list of them with `from` / `to` (beats) so a groove can start late or stop (`[{ kick: 'x...' }, { from: 8, snare: '....x...' }]`). A pattern is a string of steps: `x` hit, `o` soft hit, `.` nothing (`|` and spaces are ignored); one step is 1/`grid` of a beat, so with the default grid 4 a 16-step string is one bar of 4/4, and a longer string (32 steps) is a longer figure that repeats. **The pattern repeats by itself** from `from` to `to`: you write one bar, not eight. `from` and `to` are **beats** from the start of the music (not bars): bar 9 of a 4/4 piece is `from: 32`; leave `to` out to play to the end. Drums: `kick snare hat openhat clap rim tom crash shaker sleigh` (`sleigh` is a jingle of small bells). **Kits** change how they sound: `kit` on the score, or on one drum section (`{ from: 32, kit: 'acoustic', … }`): `classic` (the default, a clean electronic kit), `808` (the drum machine of hip-hop and trap: a long booming kick, metallic hats), `acoustic` (a real kit for rock, pop, jazz: beater click, snare wires, toms that sound like timpani at low tempi), `lofi` (the classic kit through a dusty 8-bit sampler), `chip` (a game console's noise channel).

**Recorded instruments.** `sound: 'recorded'` on the score (or on one track) plays the instruments from recordings of real ones (GeneralUser GS, a free General MIDI sound bank) instead of the synthesiser: the same notes, `vol`, `pan`, `sidechain`, effects and `reverb`. The synthesiser stays the default and is the right choice for synth styles; recordings are for piano, guitars, strings, brass and wind that should sound real. Each name maps to a recording: `piano` → `acoustic-grand-piano`, `keys` → `electric-piano-1`, `organ` → `drawbar-organ`, `pluck` → `acoustic-guitar-nylon`, `guitar` → `electric-guitar-clean` (with `drive` 0.5 or more → `distortion-guitar`, not driven again), `bass` → `electric-bass-finger`, `strings` → `string-ensemble-1`, `brass` → `brass-section`, `choir` → `choir-aahs`, `flute`, `marimba`, `bell` → `glockenspiel`, `musicbox` → `music-box`; the synth voices (`pad`, `saw`, `supersaw`, `square`, `lead`, `sub`, `808`) stay synthesised. `inst` may also be any of the 128 General MIDI names, always recorded: `cello`, `violin`, `trumpet`, `alto-sax`, `harp`, `nylon-guitar`, `vibraphone`, `koto` … (`npx pixi-effects sounds list` prints them with their sizes). Recorded kits: `kit: 'standard'`, `'room'`, `'power'`, `'electronic'`, `'tr-808'`, `'jazz'`, `'brush'`, `'orchestra'` (timpani on the kick and toms, an orchestral cymbal for the crash); with `sound: 'recorded'` the kits `acoustic` and `classic` become `standard` and `808` becomes `tr-808` (`lofi` and `chip` stay synthesised). On a recording `glide`, `attack`, `release`, `ring` and `width` do nothing (a warning says so), and a note outside the keys a recording has is silent (a warning names it; every recording covers at least c1–c7, so the warning is rare and says nothing about whether a note sounds good there: keep to the good ranges above). Only the files a score uses are downloaded, once per page, while the movie loads, and kept in memory while the page is open (a page that switches between many scores keeps every recording it used): an instrument is 10–430 KB (about 70 KB typically; the string ensembles are the largest), a kit 0.5–0.7 MB, so a pop band of piano, bass, two guitars and a kit is about 1.3 MB. They come from the `pixi-effects-sounds` package on jsDelivr, played by `spessasynth_core`, which the page's import map names (`"spessasynth_core": "https://cdn.jsdelivr.net/npm/spessasynth_core@4.4.16/+esm"`, already in the template). For a page that works offline, `npx pixi-effects sounds fetch my-video.html` saves them in `sounds/` beside it and prints the line to add: `movie.init({ sounds: './sounds/' })` (it saves what the page asks for while it loads; a recording asked for only later, by a `setVars` that changes a track, is named by hand: `npx pixi-effects sounds fetch cello`). Same score, same sound, as with the synthesiser (the same bytes in Chrome, Safari and Firefox); `check` names the recording each track plays and what the page downloads.

```ts
music: { bpm: 96, sound: 'recorded', kit: 'acoustic', tracks: [
  { inst: 'piano', notes: 'C:4 Am:4 F:4 G:4' },
  { inst: 'cello', vol: 0.6, notes: 'c3:4 a2:4 f2:4 g2:4' },          // a General MIDI name: always recorded
  { inst: 'saw', sound: 'synth', vol: 0.3, notes: '_:12 g4:2 b4:2' },   // one track can stay synthesised
], drums: { kick: 'x...x...', snare: '....x...' } }
```

**Other meters.** The notation counts beats (the quarter note is 1), so 3/4 is bars of 3 beats. 6/8 is bars of 3 beats too: a dotted quarter is `:1.5`, an eighth `:0.5`; set `grid: 2` so a drum step is an eighth note (a 6-step pattern is one bar; the same `grid: 2` gives 6 eighth steps per bar in 3/4), and leave `swing` at 0. `grid: 3` is for triplet eighths in 4/4 (a shuffle).

**Comping on named beats, and swing.** There is no "on beats 2 and 4" option: write the rests, `_:1 Dm7:0.5 _:0.5 _:1 Dm7:0.5 _:0.5` is a short chord on beats 2 and 4 of one bar. `swing` delays only notes that start on an off-beat eighth (`.5`) or sixteenth, so notes on whole beats stay straight; for a swung comp put the chords on the "and" (`_:1.5 Dm7:0.5 ...`).

**Read it back.** `check` prints a `music` block for every music layer: its length in bars per track (a track that ends early, or a bar that is short, is named), the names that start in each bar with their beat (`Am(2)`: on beat 2; no mark: on the downbeat), and where the drums play. That is how to verify a score without listening. Set `meter` for anything but 4/4, or a waltz is reported as bars of 4. [`musicEvents(music)`](api.md#musicevents) gives the same facts as data, with every note's beat, time and pitches.

**Hear it without a movie.** [`musicBuffer(music)`](api.md#musicbuffer) returns a Web Audio buffer, for a page that plays tunes without a movie.

**Seeing the music in the picture.** [`musicEnvelope(music, { frameRate })`](api.md#musicenvelope) analyses the same score into `level` / `bass` / `mid` / `treble` and exact beats for [`react()`](#react), so a title can pulse with the kick of a tune that has no file. [`musicEvents(music)`](api.md#musicevents) lists the notes themselves (which chord, which pitches, which bar), so a keyboard can light the keys that sound or a caption can name the chord.

### `composition`

Nested composition. Same shape as the root spec but with `type: 'composition'` and an explicit `width`/`height`. Children animate within the local coordinate system; the composition itself can be positioned, scaled, and rotated as a unit.

**A composition is one picture**, as a CSS element or an After Effects precomp: its `alpha`, `blendMode`, `filters` and `mask` act on what its layers drew together, never on each layer. At `alpha: 0.5` an overlap shows the top layer at half, not the layer below through it; with `blendMode: 'multiply'` the composition's picture is multiplied onto the backdrop, its children are drawn normally inside it. There is nothing to switch on (a `flatten`, `collapse` or `isolation` key warns that it is not needed). The pass that does it costs a texture only while it changes the picture: at alpha 1 with no `blendMode` the content is drawn straight onto the canvas, as before. **One exception: a composition whose layers blend with what is behind it** (a layer inside, at any depth, has a `blendMode` or a `backdropBlur` filter, and the composition itself has no `blendMode`) is not made one picture: drawn alone, a `screen` glow would have nothing to brighten. Its `alpha` goes to each layer, so a light leak keeps glowing over the scene while it fades. To fade or blend each layer on its own, give each its own `alpha` or `blendMode` (or put them in a `null` layer: a null moves its children but is not a picture). Pinned by `tests/films/composition-group`.

**`clip: true`** cuts the content to `width × height` (CSS `overflow: hidden`); `movie.pick` and the overlap test do not see what it cuts away, and the layout check reports a text that the clip cuts off or hides (unless it moves: a ticker or a carousel through the window is on purpose). By default nothing is cut: a child far outside the rectangle is still drawn, wherever it is (each child is culled on its own when it is off the canvas). A `threeD: true` composition (a card) is rendered into a texture of exactly `width × height`, so it is always clipped there; size it for soft shadows too.

```ts
{
  type: 'composition',
  width: 600, height: 120,
  initial: { x: 'GW/2 - 300', y: 'GH * 0.86' },
  keyframes: [
    { at: 2.4, from: { alpha: 0, rotation: -12 },
               to:   { alpha: 1, rotation: 0 },
               duration: 0.7, ease: 'elastic.out(1, 0.5)' },
  ],
  layers: [
    { type: 'text', text: 'inside', initial: { x: 300, y: 60, anchorX: 0.5, anchorY: 0.5 }, style: { fontSize: 28, fill: '#fff' } },
  ],
}
```

A composition's content can also **step** and **repeat**:

- **`frameRate: 8`** — the content moves on 8 pictures a second (After Effects' Posterize Time): a stop-motion, hand-drawn or "on twos" feel, while the rest of the movie stays smooth. Below the movie's frame rate (the same or more warns and does nothing). The composition's own moves (its `x`, `alpha` keyframes) and its sound are not stepped. Works with `speed` and `time` (the steps are on the screen's clock).
- **`loop: true`** — the content repeats for as long as the composition lasts: what repeats is what happens inside, up to the end of its last layer (`at + duration`) or last keyframe (repeats counted, a spring's `'auto'` length included). **`loop: { duration: 2 }`** repeats its first 2 seconds (a number alone, `loop: 2`, would read as a count: it warns). A loop that cannot repeat (the content lasts the whole composition, a keyframe measured from the end, a number not shorter than the composition) warns with what to write. Sounds inside play again each time round. A spinner, a blinking cursor, a walk cycle, a background that breathes: one cycle written once.

```js
{ type: 'composition', width: 200, height: 200, duration: 6, loop: true, frameRate: 12, layers: [
  { type: 'shape', shape: 'arc', radius: 60, startAngle: 0, endAngle: 270, initial: { x: 100, y: 100, stroke: '#ffffff', strokeWidth: 10 },
    keyframes: [{ at: 0, to: { rotation: 360 }, duration: 1 }] },          // one turn, repeated for 6 s, on 12 pictures a second
] }
```

A composition can also have its **own time**: `speed` (2 = its content plays twice as fast, 0.5 = slow motion, negative = backward) and `time` keyframes (see [Time](#time-speed-and-time)). The layers inside then write `at`, `duration` and `keyframes` in the composition's own seconds; the composition's own `at`, `duration` and keyframes stay in the outer time. A sound or `sfx` inside follows the composition's clock.

### Components: `components`, `use`, `params`

A **component** is a composition written once and placed many times, each time with its own values: a lower third for every speaker, a price tag on every product (After Effects: one precomp used in several places, with its Essential properties; React: a component and its props). Declare them in the root composition's `components`; place one anywhere with **`use`** (also inside another component).

```js
composition: {
  components: {
    lowerThird: {
      params: { name: 'Name', role: '', accent: '#e63946', indent: 0 },     // the names and their defaults: a number or a string
      width: 640, height: 110, duration: 3.5,                                // anything a composition layer has
      layers: [
        { type: 'shape', shape: 'rect', width: 8, height: 96, anchorX: 0, anchorY: 0, initial: { x: 'indent', y: 7, fill: '{accent}' } },
        { type: 'text', text: '{name}', initial: { x: '28 + indent', y: 34, anchorY: 0.5 } },
      ],
    },
  },
  layers: [
    { use: 'lowerThird', name: 'host',  at: 0.5, params: { name: 'Aiko Mori' }, initial: { x: 80, y: 560 } },
    { use: 'lowerThird', name: 'guest', at: 4.5, params: { name: 'Ben Ito', accent: '#2a9d8f' }, initial: { x: 80, y: 560 } },
  ],
}
```

- **A param is read as a [variable](#variables) is:** `{name}` in any string of the component (a text, a colour, an asset, a layer name), and a number param as a word in its expressions (`'28 + indent'`). A param the place does not give keeps its default. A param's value may itself hold a movie variable (`params: { accent: '{brand}' }`). A number param takes a number (or a number written as text, or a `{variable}` holding one); an expression such as `'W * 0.1'` is not evaluated in `params` (it warns), so compute it inside the component instead (`x: 'W * 0.1 + indent'`). A number param is a word in the component's own `initial` and `keyframes` too.
- **The place is a composition layer:** `type` may be left out (`{ use: … }` is enough). Its own keys (`name`, `at`, `duration`, `mask`, `blendMode`, `clip`, …) are put on top of the component's, and three are **added** to it: `initial` key by key (the place's `x` / `y` beside the component's `alpha: 0`), `keyframes` and `filters` after the component's (its slide-in, then the place's fade-out). The component gives the size, the time and the layers. A place has no `layers` of its own (it warns).
- A place may also be a mask (`mask: { use: 'blob' }` or `mask: { layer: { use: 'blob' }, invert: true }`). What is built is an ordinary composition per place, so `inspect`, `check`, `pick` and `follow` see every layer by its path (`'guest/name'`).
- Checked when the movie is built, each with what to write: a `use` with no such component (did you mean), a param the component does not have (did you mean, and its list), a value that is not a number or a string, a param nothing inside reads, a `{name}` in a component that is none of its params nor a movie variable, a component nothing uses, a component that uses itself. Param names follow the variable rules (reserved words are refused). Words other tools use warn with ours: `component:` / `ref:` → `use`, `props:` → `params`.

### Markers: moments by name (`markers`, `at: 'host@in'`)

A layer's `at` may name a **moment** instead of a number of seconds, so a sound or a follower stays on the beat of a part wherever the part is placed (After Effects: composition markers, seen from outside the precomp):

```js
components: { badge: { width: 360, height: 360, duration: 3, markers: { land: 0.5, leave: 2.4 }, layers: [ … ] } },
markers: { drop: 12.5 },                                         // the root's: moments of the whole movie
layers: [
  { use: 'badge', name: 'badge', at: 1 },
  { type: 'audio', sfx: 'hit', at: 'badge@land' },               // 1.5 s
  { type: 'audio', sfx: 'swoosh', at: 'badge@leave - 0.16' },    // 3.24 s
  { type: 'text', text: 'Out now', at: 'badge@end' },            // 4 s: where the badge's life ends
  { type: 'composition', name: 'scene', at: 10, layers: [ { type: 'text', text: 'DROP', at: '@drop' } ] },   // 2.5 s on the scene's clock
]
```

- **`markers: { name: seconds }`** on a composition (a component's come with every place; a place may add or move one, key by key) or on the root. Seconds of the composition's own clock; negative counts back from its end (`out: -0.5`). A name is a word (letters, digits, `_`); `start`, `mid` and `end` are taken.
- **`'name@marker'`** — a marker of the layer called `name`; **`'name@start'`, `'name@mid'`, `'name@end'`** — any layer's (a layer with no `duration` lasts to the end of its composition; an audio or video file with no `duration` has no end known before it loads: give it one). **`'@marker'`** — a marker of the composition the layer is in, or of one around it (the root's too); **`'@end'`** — the end of its own composition. **`+ 0.2` / `- 0.16`** shift it by seconds.
- A name is looked for **nearest first**: beside the layer, then inside its siblings, then around it; `'scene/host@in'` goes down by names. Two layers of one name equally near warn (the first is used): give them different names.
- The moment is brought onto the clock of the composition the layer is in, through `speed` and `time` (a marker in a slowed composition is reached later). Moments may name moments, in any order; a circle warns.
- A **keyframe's** `at` takes a moment too (`keyframes: [{ at: 'host@out', to: { alpha: 0 }, duration: 0.3 }]`): it becomes seconds from the start of its layer (a moment before the layer starts warns). So do an inline **mask**'s `at`, a **transition**'s `at` (on the clock of the composition they are in) and a presentation's **stops** (`stops: ['host@in', { at: 'outro@start', page: 'End' }]`). A preset that computes many times from its `at` (particles, animateText, wiggle, followPath, cameraPath, react) takes seconds and says so; orbit and kenBurns take a moment. Shifts add up (`'host@in + 0.2 - 0.05'`); `stagger()` keeps a moment and adds its delay (`'host@in + 0.1'`). Resolved once, after components and variables, before anything is built: `inspect` and the timeline show seconds. `check --at badge@land` (and `movie.resolveAt`, `review({ at })`) look at a marker; `--at @drop` at the root's.
- Mistakes say what to write: an unknown layer or marker (did you mean, and the markers it has), markers on a layer that is not a composition, a marker past its composition's end, a moment its composition's clock never reaches, a string that is no moment. Words other tools use (`cues`, `cuePoints`, `marks`) warn "did you mean `markers`".

### `shape`

Parametric primitive backed by PIXI v8 `Graphics`. Six kinds, discriminated by `shape`. All geometry props accept the [expression language](#expressions), so dimensions can follow the canvas:

```ts
// Centered rounded panel that fills 80% of the canvas
{
  type: 'shape', shape: 'rect',
  width: 'W * 0.8', height: 'H * 0.6', cornerRadius: 24,
  initial: {
    x: 'W/2', y: 'H/2',
    fill: '#1a2640', fillAlpha: 0.85,
    stroke: '#3a5680', strokeWidth: 2,
  },
}
```

Every primitive draws centred on its local origin (so `anchorX`/`anchorY` and `pivotX`/`pivotY` semantics line up with the other sequence types).

| `shape`   | Required props                           | Optional               |
|-----------|------------------------------------------|------------------------|
| `rect`    | `width`, `height`                        | `cornerRadius`, `trimStart`, `trimEnd` |
| `circle`  | `radius`                                 | `trimStart`, `trimEnd` |
| `ellipse` | `radiusX`, `radiusY`                     | `trimStart`, `trimEnd` |
| `arc`     | `radius`                                 | `innerRadius`, `startAngle` (0), `endAngle` (360) |
| `line`    | `from: [x,y]`, `to: [x,y]` (canvas coordinates; stroke in `initial`) | `trimStart`, `trimEnd` |
| `polygon` | `points: [[x,y], …]`                     | `open` (default false), `trimStart`, `trimEnd` |
| `path`    | `d` (SVG path data)                      | `fillRule`, `trimStart`, `trimEnd`, `morphTo`, `morph`, `morphPoints` |

**Holes (`fillRule: 'evenodd'`) on a `path`.** Several sub-paths in one `d` are each filled on their own: a donut written as two circles is a solid disc. With `fillRule: 'evenodd'` it is as in SVG: a sub-path inside another one is a hole cut out of it, a sub-path inside that hole (an island: a check mark in a phone's screen) is filled again, and sub-paths side by side are separate pieces, each filled with its own holes (the stroke goes round every piece and every hole). So a whole icon is one `d` — a cup's body with its hole, its handle and its saucer — and it is placed and scaled as one shape: `{ shape: 'path', fillRule: 'evenodd', d: 'M 0 -100 A 100 100 0 1 1 0 100 A 100 100 0 1 1 0 -100 Z M 0 -50 A 50 50 0 1 0 0 50 A 50 50 0 1 0 0 -50 Z', initial: { x: 640, y: 360, fill: '#ffcc00' } }`. Write the sub-paths in absolute coordinates (each starts with `M`); "inside" is measured on the outlines (most of a sub-path's points inside a bigger one), so sub-paths that cross each other are not a hole of each other; a **stroke is centred on the outline** (half of `strokeWidth` each side), and a path that morphs (`morphTo`) has no holes. Splitting an icon into several path layers instead is the slow road: each layer is centred on its own outline, so give them all the same `x` / `y` and `pivotX: 0, pivotY: 0` (then `x` / `y` move the `d`'s own coordinates) or put the pieces in one `d`.

**`arc`** is an arc around its local origin (the centre). Angles are in **degrees: 0° is 3 o'clock and positive is clockwise**, so a progress ring starts at `startAngle: -90` (12 o'clock) and animates `endAngle` from `-90` to `270`. With a stroke and no fill it is an open arc line (`strokeCap: 'round'` for rounded ends); with a fill it is a sector (a pie slice), and with `innerRadius` a ring segment (a donut slice). A sweep of 360° or more is a full circle; `endAngle < startAngle` sweeps counter-clockwise. `radius`, `innerRadius`, `startAngle` and `endAngle` are all animatable.

```ts
{ type: 'shape', shape: 'arc', radius: 120, startAngle: -90, endAngle: -90, strokeCap: 'round',
  initial: { x: 'GW/2', y: 'GH/2', stroke: '#ffd166', strokeWidth: 24 },
  keyframes: [{ at: 0, to: { endAngle: 270 }, duration: 2, ease: 'power3.out' }] }   // a progress ring filling clockwise from the top
```

**Draw-on (`trimStart` / `trimEnd`).** On every shape except `arc`, `trimStart` and `trimEnd` (0–1, default 0 and 1, both animatable) are the part of the outline that is stroked, as fractions of its length. Animate `trimEnd` from 0 to 1 to draw a line, border or SVG path on; animate `trimStart` after it to wipe it off the same way; animate both for a travelling dash. A rect's outline starts at its top-left and goes clockwise, a circle / ellipse's at 12 o'clock and goes clockwise, a polygon's includes its closing edge, and a path's several sub-paths count as one length in order (add **`trimEach: true`** to trim every sub-path on its own, so they all draw on at the same time: a glyph or a logo made of several strokes). **The fill is not trimmed** (the whole shape stays filled): fade `fillAlpha` in after the draw-on. Use `strokeCap: 'round'` for a friendly end. For `arc`, animate `endAngle` instead (a `trim…` on an arc warns).

```ts
{ type: 'shape', shape: 'path', d: 'M 0 50 L 45 95 L 130 0', trimEnd: 0, strokeCap: 'round', strokeJoin: 'round',
  initial: { x: 1040, y: 270, stroke: '#7bd88f', strokeWidth: 16 },
  keyframes: [{ at: 0, to: { trimEnd: 1 }, duration: 1, ease: 'power2.inOut' }] }   // a check mark drawing itself
```

**Morph (`morphTo` / `morph`).** (Two outlines with the **same number of corners** (the points of the outline as written: a line back to the start before `Z` is not a corner, but an extra point on an edge IS one), such as two quads, are paired corner to corner, the start of each outline lined up with the nearest of the other's, so every in-between picture is a straight-edged quad and no corner is rounded; `morphPoints` only matters when the corner counts differ or the outlines are curves.) A `path` can turn into another outline: give `morphTo` (SVG path data in the same canvas coordinates as `d`) and animate `morph` from 0 (the `d` outline) to 1 (the `morphTo` outline). In between it is drawn as a polygon of points half way from one to the other (`morphPoints`: 8–2048, default 128). Closed outlines are lined up (start point and direction) so they do not twist; sub-paths are paired in order, and an extra one grows from (or shrinks into) its own centre. Fill and stroke both follow, and `trimStart` / `trimEnd` walk the morphing outline. Write both outlines as `M … L … C … Z` in absolute coordinates (arcs and holes work too, but keep the same number of sub-paths on both sides).

```ts
{ type: 'shape', shape: 'path', d: 'M 640 160 C 780 160 860 260 860 360 C 860 470 770 560 640 560 C 510 560 420 470 420 360 C 420 250 500 160 640 160 Z',
  morphTo: 'M 640 130 L 700 300 L 880 300 L 735 410 L 790 590 L 640 480 L 490 590 L 545 410 L 400 300 L 580 300 Z',
  initial: { fill: '#ffd166' }, keyframes: [{ at: 0.5, to: { morph: 1 }, duration: 1.5, ease: 'power2.inOut' }] }   // a blob turns into a star
```

`strokeCap` (`'butt'`, `'round'`, `'square'`) and `strokeJoin` (`'miter'`, `'round'`, `'bevel'`) work on every shape, at the top level or in `initial`; they are not animated. Sharp corners (the apex of an M in outlined text, a thin polygon) poke out with the default `miter` join: use `'round'`.

**Style** is set on `initial` and animatable via keyframes:

| Key           | Notes                                                        |
|---------------|--------------------------------------------------------------|
| `fill`   | Hex string (`'#3399ff'`) or number (`0x3399ff`). Omit = no fill. |
| `fillAlpha`   | 0..1, default 1                                              |
| `stroke` | Hex string or number. Requires `strokeWidth > 0` to render.  |
| `strokeAlpha` | 0..1, default 1                                              |
| `strokeWidth` | Pixels. Default 0 (no stroke).                               |

Colour keys (`fill`, `stroke`) tween smoothly between hues — no snap at the end. Numeric keys (`fillAlpha` / `strokeAlpha` / `strokeWidth`) animate linearly.

#### `fillGradient`

Fill a shape with a gradient instead of `fill` (top level or in `initial`). Positions are in 0–1 of the shape's own bounds, so the gradient follows the shape's size. Colours may carry alpha, so a radial gradient from transparent to dark is a vignette. Animatable (below), on shapes and on text.

```ts
{ type: 'shape', shape: 'rect', width: 'GW', height: 'GH', initial: { x: 'GW/2', y: 'GH/2' },
  fillGradient: { stops: [[0, '#1b2a6b'], [0.6, '#7b3fe4'], [1, '#ff6a88']] } }                // linear, top → bottom
{ ..., fillGradient: { angle: 90, stops: [[0, '#00f5a0'], [1, '#00d9f5']] } }                    // left → right
{ ..., fillGradient: { type: 'radial', radius: 0.75, stops: [[0.45, 'rgba(0,0,0,0)'], [1, 'rgba(0,0,0,0.7)']] } }   // vignette
```

**Animating a gradient.** A keyframe's `set` / `from` / `to` takes a **partial** `fillGradient` (`angle`, `center`, `innerRadius`, `radius`, `stops`); what you leave out stays as it is. Numbers move linearly; the stop colours move through the layer's `colorSpace` (`'oklch'` keeps a fade vivid: in `'rgb'`, green to magenta passes through grey). The layer needs a starting `fillGradient` (top level or in `initial`), `stops` must keep the same count, and `type` cannot change (linear ↔ radial). A mistake (a mistyped key, another number of stops, `'fillGradient.angle'` or `gradientAngle` instead of `fillGradient: { angle }`) is said once, when the layer is built. A text layer takes a `fillGradient` for its letters too, **linear only** (`angle` and `stops` apply; `type`, `center`, `innerRadius` and `radius` are ignored, with a warning: use a shape for a radial gradient); the letters are re-rasterised on every change. A keyframe with only `from` runs from that gradient to the layer's own.

```ts
{ type: 'shape', shape: 'rect', width: 560, height: 420, initial: { x: 520, y: 540 }, colorSpace: 'oklch',
  fillGradient: { angle: 90, stops: [[0, '#ff2d55'], [1, '#0ea5e9']] },
  keyframes: [{ at: 0, duration: 2, to: { fillGradient: { angle: 450, stops: [[0, '#00e5ff'], [1, '#ffd60a']] } } }] }
{ type: 'text', text: 'GRADIENT', style: { fontSize: 200, fontWeight: '900' }, initial: { x: 640, y: 360, anchorX: 0.5, anchorY: 0.5 },
  fillGradient: { angle: 90, stops: [[0, '#ff2d55'], [1, '#0ea5e9']] },
  keyframes: [{ at: 0, duration: 2, to: { fillGradient: { angle: 270 } } }] }
```

| Field | Notes |
|---|---|
| `type` | `'linear'` (default) or `'radial'` |
| `stops` | at least two: `[offset 0–1, colour]` or `{ offset, color }` |
| `angle` | linear: the way the colours run, in degrees as CSS `linear-gradient`: `0` = to the top, `90` = to the right, `180` = to the bottom (default). Not the arc's convention (0° = 3 o'clock) |
| `center`, `innerRadius`, `radius` | radial: centre in 0–1 (default `[0.5, 0.5]`), inner radius (default 0), outer radius (default 0.5); an ellipse on a non-square shape |

#### `colorSpace`

Per-shape choice of how colour keyframes are interpolated. Default `'rgb'` (a straight lerp of the red, green and blue channels) is fast but classic — a red → green ramp passes through muddy olive at the midpoint. The two perceptually uniform options keep saturation through the transition:

| Value     | Behaviour                                                                                         |
|-----------|---------------------------------------------------------------------------------------------------|
| `'rgb'`   | Default. Linear sRGB lerp.                                                                        |
| `'oklab'` | Straight line in OKLab's chromaticity plane. Brighter, more chromatic midpoints.                  |
| `'oklch'` | (L, C, h) with hue along the shorter angular path. Smooth rainbow-style sweeps; ideal for hue cycling. |

```ts
{
  type: 'shape', shape: 'circle', radius: 40,
  colorSpace: 'oklch',                       // ← red → green via vibrant orange
  initial: { fill: '#ff0000' },
  keyframes: [
    { at: 1, to: { fill: '#00ff00' }, duration: 2, ease: 'sine.inOut' },
  ],
}
```

```ts
{
  type: 'shape', shape: 'circle', radius: 40,
  initial: { x: 'W/2', y: 'H/2', fill: '#ff5577' },
  keyframes: [
    { at: 1, to: { fill: '#55ddaa' }, duration: 1.0, ease: 'sine.inOut' },
    { at: 2, to: { stroke: '#fff', strokeWidth: 6 }, duration: 0.5 },
  ],
}
```

**Transforms animate normally.** `x`, `y`, `scale`, `scaleX`, `scaleY`, `rotation`, `alpha` etc. all go through the standard keyframe pipeline.

```ts
// SVG-path heart that scale-pops on entry, then beats twice
{
  type: 'shape', shape: 'path',
  d: 'M 0 -20 C -30 -50 -70 -10 0 30 C 70 -10 30 -50 0 -20 Z',
  initial: { x: 'W/2', y: 'H/2', fill: '#ff3366' },
  keyframes: [
    { at: 0,   from: { alpha: 0, scale: 0 },
               to:   { alpha: 1, scale: 1 },
               duration: 0.5, ease: 'back.out(2.5)' },
    { at: 1.5, to: { scale: 1.2 }, duration: 0.3, ease: 'power2.out' },
    { at: 1.8, to: { scale: 1.0 }, duration: 0.3, ease: 'power2.in' },
  ],
}
```

**Scalar geometry is animatable.** `width`, `height`, `cornerRadius` (rect), `radius` (circle), `radiusX` / `radiusY` (ellipse) all flow through the same per-frame redraw and can be tweened via keyframes — useful for progress bars (animate `width`), pulsing icons (animate `radius`), or shape-morph callouts. Array geometry (polygon `points`, line endpoints, path `d`) is baked at build time; use `scale` / `scaleX` / `scaleY` for those.

For rect / circle / ellipse, `anchorX` / `anchorY` (default `0.5` each; not available on line / polygon / path, which use `pivotX` / `pivotY`) control which point on the bbox sits at the local origin — `0` is left/top, `1` is right/bottom. They're animatable too. Critical for "grow from one edge" effects:

```ts
// Left-anchored progress bar — width animates 0 → W, left edge stays at x
{
  type: 'shape', shape: 'rect', width: 0, height: 18, cornerRadius: 9,
  anchorX: 0,                                  // ← left edge at x
  initial: { x: 0, y: 'H/2', fill: '#5599ff' },
  keyframes: [
    { at: 0, to: { width: 'W' }, duration: 4, ease: 'sine.inOut' },
  ],
}
```

---

### `shader`

A fragment shader as a layer: write a Shadertoy `mainImage` and it is drawn into a picture that is a layer like any other (it moves, fades, masks, filters, blends, goes into 2.5D and receives lights). Use it for what is drawn by a formula: flowing colour fields, plasma, noise, waves, patterns. Write it in **GLSL** (`glsl:`, works on every backend) or in **WGSL** (`wgsl:`, needs WebGPU; see [WGSL](#a-shader-in-wgsl) below).

```ts
{ type: 'shader', name: 'plasma',
  glsl: `
    void mainImage(out vec4 fragColor, in vec2 fragCoord) {
      vec2 uv = fragCoord / iResolution.xy;
      float v = sin(uv.x * 10.0 + iTime) + sin(uv.y * 8.0 - iTime * 1.3);
      fragColor = vec4(mix(tint, vec3(0.1, 0.0, 0.3), 0.5 + 0.25 * v), 1.0);
    }`,
  uniforms: { tint: '#ff8040', speed: 1 },                                   // declared for you: `uniform vec3 tint;` and `uniform float speed;`
  keyframes: [{ at: 0, to: { 'uniforms.speed': 3, 'uniforms.tint.2': 0.8 }, duration: 4 }] }
```

Fields: `glsl` (the GLSL) or `wgsl` (the WGSL), exactly one of them, `uniforms` (below), `width` / `height` (px, expressions allowed; default the composition's size), `resolution` (default 1; `0.5` draws a quarter of the pixels and scales up: the way out for a heavy shader), `transparent` (default `false`), and everything every layer has. `fragment` is the old name of `glsl`: it still works in 1.x, is deprecated, and goes in 2.0.

Rules:
1. **Write `mainImage`** — `void mainImage(out vec4 fragColor, in vec2 fragCoord)`, GLSL ES 3.00. `fragCoord` is in the layer's pixels, origin at the **bottom left** (Shadertoy's convention). `iResolution` (a `vec3`: width, height, 1), **`iTime`** (the layer's own seconds, from 0 at its start; inside a time-remapped composition, that composition's clock) and `iFrame` (an `int`) are declared for you, and so is every name in `uniforms`. Do not write `#version`, `precision`, `main()`, `gl_FragColor` (write the colour into `fragColor`), `texture2D` (it is `texture`), `varying` or `attribute`: each warns with what to write.
2. **`uniforms`**: a number is a `float`, 2 to 4 numbers are a `vec2` / `vec3` / `vec4`, a colour `'#rrggbb'` is a `vec3` in 0..1. Keyframes move them as `'uniforms.speed'`; a component of a vector or a colour as `'uniforms.tint.0'` (0 = x or red). A name or index that does not exist warns once with the likely name.
3. **Opaque by default**: the alpha you write is ignored. `transparent: true` uses it (the shader's colour is premultiplied by its alpha, so soft edges blend over what is behind).
4. **It is a layer, not a filter**: it cannot read what is behind it, and this version has no `iChannel` textures, `iMouse`, `iDate` or `iTimeDelta` (using one warns). One pass only: no buffers or feedback.
5. **A compile error is said in your own line numbers** (`line 2: 'x' : undeclared identifier`) and the layer is drawn as a magenta checkerboard until it is fixed, so a mistake is never a silent blank layer.
6. **The GPU cannot be stopped**: a `while` loop, or a `for` whose bound is not a constant, can hang it, so both warn. Give loops a constant bound and `break` early.
7. **Deterministic, with one caveat**: a frame is a pure function of `iTime`, `iFrame` and the uniforms, so playback, seeking and export agree. Different GPUs can round differently, so an export from another machine can differ in the last bits.
8. **Size and place**: with `width` / `height` smaller than the composition the layer's **top-left corner** sits at `initial.x` / `initial.y` (like an image; a shader layer has no anchor to set). **A mask or matte cuts the picture the shader drew over its whole size, it does not move it**: a ripple centred in the shader's own frame stays there, so to show the middle of a pattern through a disc at x = 410, put the pattern's centre at x = 410 (a `vec2` uniform: `uniforms: { centre: [410, 360] }`) or size and place the layer to match. With `resolution` below 1, `iResolution` and `fragCoord` are in the **scaled** buffer's pixels (half size at 0.5), so a pixel-unit uniform (a centre, a radius) must be multiplied by `resolution`; `fragCoord / iResolution.xy` needs no correction.
9. **Cost** (a prototype measurement at 1080p, on one machine, an Apple M1 Pro; the released layer is not re-measured): a 160×90 shader with an 8-step loop, 20 layers, cost 11 ms (WebGPU) to 17 ms (WebGL) a frame more than 20 plain rectangles; one full-size 1920×1080 layer cost about 10 ms more. Every layer pays a fixed cost (about 0.5 to 0.85 ms), so use a few big shaders rather than many small ones, and `resolution` for heavy ones. All `glsl` shader layers share **one** WebGL2 context (so there is no limit from the browser's number of contexts); a `glsl` layer needs WebGL2 (without it the build warns and draws the checkerboard). A `wgsl` layer uses no WebGL2: it is drawn by the movie's WebGPU renderer, one pass into its own texture.

#### A shader in WGSL

The same layer written in WGSL, the language of WebGPU. Everything above holds (uniforms, keyframes, `resolution`, `transparent`, masks, 2.5D, the checkerboard and your line numbers on a compile error), with these differences:

```ts
{ type: 'shader', name: 'plasma',
  wgsl: `
    fn mainImage(fragCoord: vec2f) -> vec4f {
      let uv = fragCoord / iResolution.xy;
      let v = sin(uv.x * 10.0 + iTime) + sin(uv.y * 8.0 - iTime * 1.3);
      return vec4f(mix(tint, vec3f(0.1, 0.0, 0.3), 0.5 + 0.25 * v), 1.0);
    }`,
  uniforms: { tint: '#ff8040', speed: 1 },                                   // usable as tint (a vec3f) and speed (an f32)
  keyframes: [{ at: 0, to: { 'uniforms.speed': 3, 'uniforms.tint.2': 0.8 }, duration: 4 }] }
```

1. **Write `fn mainImage(fragCoord: vec2f) -> vec4f`** and return the colour. `fragCoord` is the same as in GLSL (the layer's pixels, origin at the bottom left). `iResolution` (`vec3f`), `iTime` (`f32`), `iFrame` (`i32`) and every name in `uniforms` (a number is an `f32`, 2 to 4 numbers a `vec2f` / `vec3f` / `vec4f`, a colour a `vec3f`) are there to read. Do not write `@fragment`, `@vertex`, `@group`, `@binding`, `var<uniform>` or a declaration of those names: the layer makes them, and each warns. Your own helper functions, `const`s and structs are fine, and so are directives (`enable`, `requires`, `diagnostic`) at the top of the code. An `override` needs a value (`override STEPS: i32 = 8;`): without one it warns, and the layer is the checkerboard.
2. **It needs WebGPU.** pixi-effects draws with WebGPU where the browser has it and with WebGL where it does not; on WebGL a `wgsl` layer warns (write it as `glsl` to draw it there) and is the checkerboard. Write `glsl` when the movie must play everywhere; write `wgsl` when it is rendered where WebGPU is certain. It is drawn by the movie's own WebGPU renderer, not by a second context.
3. **Loops**: `loop { }`, `while`, a `for` with no condition, or a `for` whose bound is not a constant (a number, a `const`, an `override`, or a cast of one such as `i32(N)`) warn, as in GLSL.
4. **Names WGSL keeps**: a uniform cannot be called `mainImage`, `peShader`, `PeShader`, `pePos`, `pe_main` or `pe_vertex` (the layer uses them), nor a WGSL keyword, reserved word or type. WGSL reserves some words that GLSL lets you use: `target`, `type`, `set`, `get`, `mod`, `new`, `self`, `filter`, `module`, `common`, `final`, `null`, `ref` (and `loop`, `var`, `f32`, `vec3f`, …): a GLSL shader moved to WGSL with `uniforms: { target: … }` must rename it. Such a name warns with what was wrong and is left out.
5. Code written as GLSL under `wgsl:` (or WGSL under `glsl:`) warns and names the right key.

Native rendering (`pixi-effects render --native`, no Chrome) has no WebGL: a `glsl` (or `fragment`) shader cannot be drawn there and stops the render with a sentence; a `wgsl` shader can. Write `wgsl` when the video will be rendered natively.

### `canvas`

A picture drawn by **your own function of the time**, into a canvas of the layer's own, shown like an image at its place in the stack. Use it for what no other layer draws: an afterimage, rings that grow, a brush stroke, a waveform, a pixel sprite, a chart, a simulation. It is the escape hatch for "I want to draw this myself".

```ts
{ type: 'canvas', width: 800, height: 450, duration: 4, initial: { x: 640, y: 360, anchorX: 0.5, anchorY: 0.5 },
  params: { size: 40 },
  draw: (ctx, t, info) => {                                  // ctx: the layer's own 2D context, already cleared
    ctx.fillStyle = '#ff4f1a';
    ctx.beginPath(); ctx.arc(400 + 300 * Math.sin(t * 2), 225, info.params.size, 0, Math.PI * 2); ctx.fill();
  } }
```

It is a layer like any other: `name`, `at`, `duration`, `initial`, `keyframes`, `filters`, `mask`, `blendMode`, `parent`, `threeD`, lights, transitions, mattes, export all work on its picture.

| Key | Meaning |
|---|---|
| `draw(ctx, t, info)` | **Required.** Draws the picture at `t`, the layer's own seconds (0 when it starts). The canvas is **cleared before every call** and nothing a call sets (a fill colour, a font, a transform) survives into the next. The units are the layer's pixels. |
| `setup(info)` | Optional, may be async, called once at build: heavy preparation. Its result is `info.state`. |
| `width`, `height` | Layer size in px or an expression (`'GW / 2'`); default the composition's size; at most 8192. |
| `resolution` | 0.25 to 4 (default 1): canvas pixels per layer pixel. Text and fine lines under a zoom (a parent scaled up) need 2 or more. |
| `params` | Numbers that **keyframes can animate**: `keyframes: [{ at: 0, to: { 'params.size': 80 }, duration: 2 }]`; `draw` reads them as `info.params`. |
| `seed` | Integer (default 0) that seeds `info.random()`. |
| `scaleMode` | `'nearest'`: no smoothing when drawing images into it AND hard pixels when the layer is scaled up (pixel art), as an image's `scaleMode`. Default `'linear'`. |

`info` is `{ frame, duration, progress, width, height, resolution, frameRate, params, state, random, start, time, canvas }`: `frame` is the layer's own frame number, `progress` is `t / duration`, `params` holds the values at this time, `state` is what `setup` returned, `random()` is a **seeded** generator whose sequence starts again at every call (the same frame always draws the same numbers; for a value that must differ from frame to frame, derive it from `t`), **`start`** is where the layer starts on the movie's clock (its `at` plus the starts of the compositions around it; in `setup` just its `at`; inside a composition with a time remap, `speed` or `time`, the clock of that composition) and **`time`** is the movie's time now (`start + t`): read it for anything several layers or the sound share, instead of adding the `at` by hand (which breaks quietly when someone moves the layer). **`info.canvas(width, height)`** returns an offscreen canvas for a sprite, a mask or a scratch picture.

**Helpers you can import** (they are plain functions of their input, so they are safe in `draw`): `import { ease, noise, noise2, random, rand, samplePath } from 'pixi-effects'`. `ease('power3.out')` returns the function `x => eased x` for any ease name a keyframe takes (`back.out`, `elastic.out`, `cubic-bezier(…)`, `spring.…`), so a canvas moves like the other layers. `noise(x, seed)` and `noise2(x, y, seed)` are smooth noise in [-1, 1] (sum a few doublings of `x` and `y` for clouds and terrain); `random(seed)` is a repeatable stream and `rand(seed)` one number for a seed. `samplePath(d)` walks SVG path data by length: `.length`, `.at(u)` gives `{ x, y, angle }` (radians) a fraction `u` along, `.trim(a, b)` gives the part between two fractions as flat `[x, y, …]` pieces for `moveTo` / `lineTo` (a line that draws on, a string set along a curve, a petal that falls along a route). Build a sampler once (module scope or `setup`) and ask it every frame.

**The contract: a function of the time.** The same `t` and the same `params` must give the same pixels, in playback, in a seek and in an export. So: no `Math.random`, `Date.now`, `performance.now` or `new Date()` (a warning at build says so — it only catches a direct `Math.random()` in the draw function's own text, not one taken by reference — and `check` draws each canvas layer twice at a few moments and reports a layer whose two pictures differ), and no state that outlives a call (a cache of a pure function, same input same output, is fine: a palette per phase, a table filled on the first call; state that depends on which frames were drawn before is not). A trail is drawn from the positions of the past computed from `t`, not from the last picture. A **simulation** (a game of life, a physics sim, a growth process) is computed whole in `setup` into an array and read by `info.frame` in `draw`. **Data that several canvas layers share** (the same plant, the same city, a palette phase) belongs in module scope, computed before `movie.init` from `random(seed)` and plain functions of the time: the state `setup` returns is private to its layer, and every layer reads the same clock through `info.time`. **Sprites, masks and scratch pictures** are made in `setup` with `info.canvas(w, h)` and drawn back with `drawImage` (a word rendered once, a paper texture, a mask for `destination-in`); not with `document.createElement('canvas')`: a GPU canvas used as a source can draw a little differently the first time (measured: up to 128 of 255 over 40 000 pixels on a 1280×720 layer), which is what `info.canvas` avoids. Everything of the 2D context works (`ctx.filter`, composite operations such as `source-atop` and `destination-in`, `drawImage` of another canvas, `measureText`: in `setup`, `info.canvas(1, 1).getContext('2d')` is a context to measure with). A web font must be loaded before it is measured or drawn: `await document.fonts.load('40px "Name"')` in `setup`. A type effect that shows words through a moving texture is: draw the words (the mask) first, then `ctx.globalCompositeOperation = 'source-atop'` and the texture, which paints only where the words are.

**What it cannot do.** It cannot see or paint on what is below it in the stack (the stage is drawn by the GPU, not by a 2D context): use `filters`, a matte or a composition that holds the layers for that. **`check` does not see text drawn in a canvas**: its layout test (cut-off, off-canvas, overlap) reads the text layers only, so labels and captions you draw yourself can collide without a word; look at the contact sheet and at `--crop` enlargements. It is not audio. For a picture made by a formula on the GPU, the `shader` layer is faster. A spec that holds a `canvas` layer holds functions, so it is not pure JSON (the same standing as `scene2d`, `scene3d` and the `custom` filter). **three.js** has no layer of its own: a canvas layer can draw it (recipe `three-in-canvas`: no click, no `followCamera`); a 3D scene is a [`scene3d`](#scene3d) layer.

Mistakes are said at build time with the layer's name: no `draw`, a `draw` or `setup` that throws (the frame is a magenta checkerboard and the next frames are tried again), a bad `width` / `height` / `resolution` / `params`, an unknown key (did you mean …), a `params.name` keyframe that names nothing. A draw costs time on every frame that changes (`draw` is called once for each distinct time, so a still picture still redraws every frame of a moving movie: draw what never changes once into a canvas from `info.canvas` in `setup` and `drawImage` it): a slow `draw` slows the export in proportion, and `check` prints the usual time of one draw. The layer's `duration` defaults to its parent's length: with `at` greater than 0 and no `duration`, `info.progress` stops short of 1 when the movie ends, so give a `duration` when you draw from `progress`. `check` draws each canvas layer in a scratch canvas (so reading its pixels does not change how the real one is drawn) at four moments: one draw of each is thrown away (a browser can draw a canvas from `setup` differently the first time), then each moment is drawn twice and in two orders. It prints a `canvas` line when every layer passed (`deterministic · slowest draw 3.2 ms`), so silence is never the only sign that it ran, and a layer that is not deterministic is reported under that heading with the moments, how many channel values differ and by how much (up to N of 255).

### `scene2d`

**PixiJS 2D built by your own code**: display objects (`Graphics`, `Sprite`, `Text`, `AnimatedSprite`, `ParticleContainer`, `Mesh`, …) made in `setup` and set from the time in `update`, shown in the layer's place in the stack. Use it when the data cannot say it (160 pieces that each fly their own way, a generated pattern, a sprite sheet) and you want PixiJS's objects rather than a 2D context (`canvas`) or a formula (`shader`). It is in core `pixi-effects`: nothing to import or register. Its shape is the `scene3d` layer's.

```ts
import { Graphics } from 'pixi.js';
{ type: 'scene2d', name: 'dots', duration: 4,
  setup: ({ root, width, height }) => {                       // once: build the scene in ctx.root (the layer's pixels, 0, 0 = top-left of its box)
    const dot = new Graphics({ label: 'dot' }).circle(0, 0, 30).fill('#ff4f1a');
    root.addChild(dot);
    return { objects: { dot } };                              // keyframes reach it as scene2d.dot.<path>
  },
  update: (t, { objects, width }) => { objects.dot.position.set(width * (t / 4), 360); },   // per frame: SET everything from t
  keyframes: [{ at: 1, to: { 'scene2d.dot.alpha': 0.3 }, duration: 1 }] }
```

It is a layer like any other: `name`, `at`, `duration`, `initial` (`anchorX` / `anchorY` name a point of its box, as on a canvas layer), `keyframes`, `filters`, `mask`, `blendMode`, `parent`, `threeD`, transitions, mattes, export all work on it.

| Key | Meaning |
|---|---|
| `setup(ctx)` | **Required.** Builds the scene once (may be async: Movie.init waits). Returns `{ objects }`: the names `scene2d.<name>.<path>` keyframes reach (`root` is added). |
| `update(t, ctx)` | Per frame, `t` the layer's own seconds. Sets the scene from the time. |
| `destroy(ctx)` | Frees what you made (the root and everything under it are destroyed by the layer; textures you made are yours). |
| `width`, `height` | The layer's box in px or an expression; default the composition's size. Nothing is clipped to it (give a `mask` to clip); `anchorX` / `anchorY` name a point of it and `check` draws it for the determinism test (the layout check measures what is drawn). |
| `reuse` | Default `true`: a rebuild (`setVars`, `resize`) keeps the scene of a named layer whose `setup` function and size did not change, so `setup` runs once. `false`: setup runs at every rebuild. |

`ctx` is `{ root, renderer, width, height, objects, texture(name) }`: `root` is a PixiJS `Container` of the layer's own, `texture('photo')` is the texture of the movie asset `photo` (`init({ assets })`; an unknown name says which there are). Keyframe paths are raw PixiJS values: `scene2d.dot.rotation` is in radians (`angle` is degrees), `scene2d.dot.scale.x`, `scene2d.dot.tint`. For the PixiJS API itself, the official PixiJS skill: `npx skills add pixijs/pixijs-skills`, or https://cdn.jsdelivr.net/npm/pixi.js@8.23.0/skills/pixijs/SKILL.md (a router to topic files: Graphics, Text, AnimatedSprite, …); its ticker examples become `update(t)` here.

**The contract: a function of the time.** The same `t` must give the same picture in playback, a seek and an export, so `update` sets every object from `t` (never `x += …`), uses no `Math.random`, `Date.now`, `performance.now` or `new Date` (a warning at build says so; `random(seed)` from `pixi-effects` is repeatable: draw its numbers before the layer or in `setup`), and keeps nothing from the last call. What runs on PixiJS's ticker by itself is turned off after `setup`: an **`AnimatedSprite` left playing is posed by the layer from its time** (frame `floor(t × 60 × animationSpeed)` from its first frame, as fast as in a plain PixiJS page; its loop and per-frame times kept; one that does not loop holds its last frame, and `onComplete` / `onLoop` are not called: for any other timing pose it yourself with `gotoAndStop(frame)` in `update`: a stopped sprite is left alone), anything else with `autoUpdate` is turned off with one warning, a sprite that shows a `<video>` warns (footage is a `video` layer). A `Ticker.shared.add` of your own is not seen: don't. `check` draws each scene2d layer at four moments in two orders and names one whose same frame differs.

**Pick.** `movie.pick(x, y)` returns `kind: 'scene2d'` and `scene2d: { object, node, point, grab }` for the top object of the scene under the point, by PixiJS's own `containsPoint` (a `Graphics` by its shape, a `Sprite` or `Text` by its box) or its `hitArea`; `eventMode: 'none'`, `interactiveChildren: false`, a `hitArea` that does not hold the point (nothing inside it is hit) and a node used as a mask (never hit) are honoured as PixiJS's own events honour them; the order of a `RenderLayer` is not looked at (the tree's order is). `object` is the node's `label`, or its nearest labelled ancestor's (a node made without a label carries its kind, `'Graphics'`, which counts as no name: label a `Container` to name a group). Empty space in the box is not the layer: the point falls through to the layer below. `hit.scene2d.grab().move(x, y)` gives `{ point, delta }` in the node's parent's pixels (`node.x += delta[0]`); `check --pick X,Y` prints `world (scene2d: box)`. PixiJS's own pointer events (`node.eventMode = 'static'; node.on('pointerdown', …)`) work too in a playing page; prefer `movie.pick` (one vocabulary, testable by `check`).

Mistakes are said with the layer's name: no `setup`, a `setup` that throws (with its message), an `update` that throws (once), a keyframe path that names nothing (with the known objects), an unknown key (did you mean …). A spec that holds a `scene2d` layer holds functions, so it is not pure JSON (like `canvas` and `scene3d`). Recipe `scene2d-basics`.

## 3D layers & camera

Place any 2D layer in depth and view it through a camera — After Effects style, no three.js. Everything uses the normal `initial` / `keyframes` / expression vocabulary.

### Conventions (read this first)

| Thing | Convention |
|---|---|
| Axes | `+x` right, `+y` down, **`+z` toward the viewer** (like CSS `translateZ`). Bigger `z` = nearer = larger on screen: a flat layer at `z` is drawn `camZ / (camZ − z)` times its size, `camZ` being the camera's distance from the picture plane (about 989 for 720p at fov 40: `z = −989` is half size, `z = +495` is twice). A layer at or behind the camera plane (`z ≥ camZ`) is hidden for that frame and says so once: `layer "card" is at or behind the camera plane (z = 1000) and is hidden`. |
| Units | Positions in composition pixels. **Rotations in degrees.** |
| Rotation signs | Same as CSS: `rotationY: 30` swings the right edge away; `rotationX: 30` brings the bottom edge toward you; `rotation` is the Z axis. |
| Rotation centre | The same point 2D `rotation` uses: `anchorX/anchorY` (sprites, text, shapes) or `pivotX/pivotY` (compositions). Set `anchorX: 0.5, anchorY: 0.5` to spin about the centre. |
| Default camera | Centred, looking straight at the `z = 0` plane, which maps 1:1 to pixels. A `threeD` layer at `z = 0` looks identical to a 2D layer. |
| Camera props | `x`, `y`, `z`, `lookAtX`, `lookAtY`, `lookAtZ`, `fov` — all in `initial` / `keyframes`, never on the camera itself. |

### `threeD` layers

Add `threeD: true` to any visual layer, then use `z`, `rotationX`, `rotationY`:

```json
{
  "layers": [
    { "type": "text", "text": "tilted", "threeD": true,
      "style": { "fontSize": 64, "fill": "#ffffff" },
      "initial": { "x": "GW/2", "y": "GH/2", "anchorX": 0.5, "anchorY": 0.5, "rotationY": -35 },
      "keyframes": [{ "at": 0, "to": { "rotationY": 0 }, "duration": 1, "ease": "power2.out" }] }
  ]
}
```

`z`, `rotationX` and `rotationY` are ignored on a layer without `threeD: true` (a warning tells you). `threeD: false` layers ignore the camera and keep stack order.

### Camera

The camera is a layer: `{ "type": "camera" }`. It has no visuals. With nothing set it is the default camera.

| Prop | Meaning | Default |
|---|---|---|
| `x`, `y` | camera position | `W/2`, `H/2` |
| `z` | camera depth. **Auto:** if you never set it, it follows `fov` so the `z = 0` plane stays 1:1 | `(H/2) / tan(fov/2)` |
| `lookAtX`, `lookAtY`, `lookAtZ` | the point it looks at | `W/2`, `H/2`, `0` |
| `fov` | vertical field of view, degrees (clamped to 1–179) | 40 |
| `focus` | the plane that is **sharp**: a `threeD` layer's name (its first `z`) or a z number. Turns depth of field on (see [Depth of field](#depth-of-field)) | the `z = 0` plane |
| `aperture` | how shallow: the lens diameter in px. `0` = off. Written alone, or with `focus`, it turns depth of field on | `30` |
| `offsetX`, `offsetY`, `offsetZ`, `lookOffsetX`, `lookOffsetY`, `lookOffsetZ` | **added** to the position and to the look-at point, on top of the camera's own move. Put a handheld shake (`wiggle()`) here and it never collides with a dolly or an orbit (two tweens on the same prop overwrite each other; these are separate props) | 0 |

A flight through the scene is [`cameraPath()`](#camerapath) (a route as keyframes); a threeD layer the camera passes on purpose takes `hideBehindCamera: true` (hidden quietly when it is at or behind the camera, instead of a warning).

```json
{
  "layers": [
    { "type": "camera", "name": "cam",
      "keyframes": [
        { "at": 0, "from": { "x": "GW/2 - 260", "lookAtX": "GW/2 - 260" },
                   "to":   { "x": "GW/2 + 260", "lookAtX": "GW/2 + 260" },
          "duration": 4, "ease": "sine.inOut" }
      ] },
    { "type": "shape", "shape": "rect", "width": 300, "height": 200, "threeD": true,
      "initial": { "x": "GW/2", "y": "GH/2", "z": -400, "fill": "#3a6ea5" } },
    { "type": "shape", "shape": "rect", "width": 300, "height": 200, "threeD": true,
      "initial": { "x": "GW/2", "y": "GH/2", "z": 250, "fill": "#d96a3a" } }
  ]
}
```

Moving the camera sideways makes the near rectangle slide faster than the far one (parallax). Animating only `fov` keeps the `z = 0` plane fixed and changes how strong the perspective is (a dolly zoom):

```json
{
  "layers": [
    { "type": "camera",
      "keyframes": [{ "at": 0, "to": { "fov": 70 }, "duration": 3, "ease": "sine.inOut" }] },
    { "type": "shape", "shape": "circle", "radius": 120, "threeD": true,
      "initial": { "x": "GW/2", "y": "GH/2", "z": 300, "fill": "#38a169" } }
  ]
}
```

- A camera affects the `threeD` layers that are its **siblings** (same composition). A nested composition has its own camera for its children, and is itself a layer in its parent's space when it has `threeD: true`.
- Several cameras may exist if their lifespans (`at` / `duration`) do not overlap — each is a camera cut. Overlapping cameras warn; the last-listed one wins.
- With no camera layer the default camera is used.

### Depth of field

Write `focus` (and, if you want, `aperture`) on the camera and the `threeD` layers blur by how far they are from the plane in focus; the layer in focus stays sharp. Nothing else changes: without `focus` and `aperture` there is no blur and no cost.

```json
{
  "layers": [
    { "type": "camera", "initial": { "focus": "title" } },
    { "type": "text", "name": "title", "text": "Focus", "threeD": true, "style": { "fontSize": 96, "fill": "#ffffff" }, "initial": { "x": "GW/2", "y": "GH/2", "z": 0, "anchorX": 0.5, "anchorY": 0.5 } },
    { "type": "shape", "shape": "circle", "radius": 140, "threeD": true, "initial": { "x": "GW/2 + 260", "y": "GH/2", "z": -500, "fill": "#3a6ea5" } }
  ]
}
```

A focus pull is a normal keyframe on `focus`; a layer name works there too:

```json
{
  "layers": [
    { "type": "camera", "initial": { "focus": "front", "aperture": 60 },
      "keyframes": [{ "at": 1, "to": { "focus": "back" }, "duration": 1, "ease": "power2.inOut" }] },
    { "type": "shape", "shape": "rect", "name": "front", "width": 300, "height": 200, "threeD": true, "initial": { "x": "GW/2 - 200", "y": "GH/2", "z": 100, "fill": "#d96a3a" } },
    { "type": "shape", "shape": "rect", "name": "back", "width": 300, "height": 200, "threeD": true, "initial": { "x": "GW/2 + 200", "y": "GH/2", "z": -400, "fill": "#3a6ea5" } }
  ]
}
```

- `aperture` is the lens diameter in pixels; the blur radius of a layer is `aperture × focal × |1/depth − 1/focusDepth| / 2` (focal = `(H/2)/tan(fov/2)`), capped at 32 px. With the default camera at 720p and the focus on `z = 0`, a layer at `z = −400` blurs by: `aperture 10` → 1.4 px (a soft hint), `30` → 4.3 px (clearly shallow), `60` → 8.6 px (strong), `100` → 14.4 px (extreme: small bright objects show a faint speckle). A layer further away blurs more, up to the cap.
- A layer **nearer** than the focus blurs too, and for the same `z` distance a near layer blurs more than a far one: with `aperture: 58` and the focus on a sign at `z = −600`, a layer at `z = +250` blurs about 21 px; with the focus on a layer at `z = +250`, a layer at `z = −1100` blurs about 25 px (720p, default camera). Plan a scene with the formula above, or read `depthBlur` from `movie.inspect(frame)`.
- A layer name in `focus` means **the first `z`** of that layer; if its `z` moves later, animate `focus` itself with numbers (a warning says so). A name that no layer has, or a layer that is not `threeD`, warns and uses the `z = 0` plane.
- The blur is the same over the whole layer (decided by the depth of the layer's origin along the camera's view direction: with an orbiting camera a layer far off the look-at axis is a little deeper than its `z`). A tilted floor is one blur: split it into layers.
- It blurs `threeD` layers only. A nested `threeD` composition is blurred as one layer by its parent's camera; its own camera decides its content.
- The layer's own `blur` and its `filters` are separate and add to it.
- Many blurred layers cost one filter pass each (more on WebGPU): 20 or more at once warns. A field of bokeh lights is a few big `threeD` cards (a plain layer or a composition with a few dozen circles in it), not dozens of layers. To make a card at depth `z` fill the frame, size it `(W / s) × (H / s)` with `s = camZ / (camZ − z)` (`camZ` = the camera's z, about 989 at 720p, fov 40): at `z = −720` that is `s = 0.58`, so about 2210 × 1240 for a 1280 × 720 frame.
- A **dolly** needs no typed distance: leave the camera's `z` alone (it stays automatic) and animate `offsetZ` (negative = closer); the focus plane and the layers keep their meaning. Writing `z` yourself means typing the home distance, `H / 2 / tan(fov / 2)`, which as an expression is `H / 2 / tan(20 * PI / 180)` for the default fov 40.
- If two layers have the same `name`, `focus` takes the first `threeD` one (and warns that the name is not unique). `focus` and `aperture` are camera properties: on any other layer they only warn.
- A negative or non-numeric `aperture` warns once and turns depth of field off.
- `movie.inspect(frame)` reports each `threeD` layer's blur as `depthBlur` (px, 0 = sharp).

### Lights

A `light` layer lights the `threeD` layers of its composition: they get darker and brighter with their angle and distance, like cards in a dark room. It is a layer like the camera: it draws nothing, and its numbers go in `initial` and `keyframes` (so it moves, springs, takes expressions and `ease`).

```ts
{ type: 'light', kind: 'ambient', initial: { intensity: 0.2 } },                    // what no other light reaches is this dark, not black
{ type: 'light', kind: 'spot', castsShadows: true,                                  // a spotlight that crosses the picture
  initial: { x: 160, y: -120, z: 700, lookAtX: 260, lookAtY: 330, lookAtZ: 0, coneAngle: 34, coneFeather: 0.7, intensity: 1.1 },
  keyframes: [{ at: 0.5, to: { x: 1100, lookAtX: 1020 }, duration: 4.5, ease: 'sine.inOut' }] },
{ type: 'shape', shape: 'rect', name: 'card', width: 300, height: 200, threeD: true, castsShadows: true, initial: { x: 300, y: 300, z: 0, fill: '#e0a458' } },
```

`kind` (a fixed setting on the layer): `'ambient'` (the same colour everywhere), `'point'` (from a position in every direction; the default), `'spot'` (a point light inside a cone around the direction to its look-at point), `'parallel'` (a direction only, from the position toward the look-at point: the sun). `falloff` (also fixed): `'none'` (default), `'smooth'` (full inside `radius`, fading to nothing over `falloffDistance` more), `'inverseSquare'` (full at `radius`, a quarter at twice that). Numbers you can animate:

| name | meaning | default |
|---|---|---|
| `x` `y` `z` | where the light is (px, like a layer; `z` toward the viewer) | up and to the left of the picture, 0.6 of the camera's distance |
| `lookAtX` `lookAtY` `lookAtZ` | the point a `spot` or `parallel` light points at | the middle of the picture |
| `intensity` | a multiplier: 1 = full, 0.25 = a quarter (not a percentage) | 1 |
| `color` | any colour (`'#ffd9a0'`) | white |
| `coneAngle` `coneFeather` | a spot's full angle in degrees, and the soft part of its edge as a fraction of the half angle (0 = hard, 1 = soft all the way in) | 90, 0.5 |
| `radius` `falloffDistance` | where the falloff starts and how far it runs (px) | 500, 500 |
| `shadowDarkness` `shadowDiffusion` | how dark the shadows of this light are (0..1) and how soft their edge is (px; 0 = hard) | 1, 0 |

Rules:
1. **A composition with a `light` layer lights every `threeD` layer in it.** To keep one unlit, write `lit: false` on it. Layers without `threeD` are never lit. **A composition with no light and no fog makes nothing new: the shader is not built and the picture and the cost do not change.**
2. **What no light reaches is black.** Add an ambient light (the build warns when there is none). A white ambient light at intensity 1 is no light at all: the picture is the one you would get without lights. A light behind a layer does not light the side the camera sees.
3. **A light counts only while it is alive** (its own `at` and `duration`). With no light alive at a moment, the layers are drawn unlit, as in a composition without lights; so give the lights the length of the scene.
4. **Each composition has its own lights.** A light inside a nested composition lights only that composition's `threeD` layers; an outer light does not reach inside it. A `threeD` composition (a card) is lit as one picture by its parent's lights.
5. **Layers are drawn in distance order and there is no depth buffer.** Planes that cross each other cannot be shown; for a floor or a wall, put the layer's origin at its far edge so it sorts behind what stands on it.
6. **Shading works on the sRGB values** (like After Effects): a strong light clips to white. The shading is `colour × (ambient + the lights)`, each light by `N·L`, its falloff and its cone.
7. **Order:** the layer's own `filters` run first (they draw into the layer's picture), then the shading, the fog, the depth-of-field blur, and last the `blendMode`. All of them work together.
8. At most 8 lights besides the ambient ones are used (the first 8 in layer order; the build says which are left out). Ambient lights are added up.
9. `color` keyframes mix in sRGB like other colour keyframes (`'#ff0000'` → `'#0000ff'` passes `#800080`). A light has no `colorSpace`.
10. `movie.inspect(frame)` gives each lit `threeD` layer a `light`: how lit its middle is (1 = as bright as with no light, 0 = black); `check.mjs --at` prints the most lit first. It is the number at the layer's **middle** and shadows are not in it, so it can say 1 for a layer whose lit part is hidden.
11. **A spot's pool on a wall** is a circle of radius about `distance × tan(coneAngle / 2)` around where its axis meets the wall (a 36° cone from 700 px away lights a circle about 230 px in radius), softened by `coneFeather`. A card in front of the wall throws its shadow on the far side from the light and can cover the pool behind it: make the cards smaller than the pool, or bring the lamp closer. A caster outside the pool still throws its shadow into it. A **floor** is a big layer with `rotationX: 90` and its origin at its far edge (`anchorY: 0`).

Checked against an independent JS reference of the shading (every pixel within 2/255) on WebGPU and WebGL, for ambient, point, spot and parallel lights, the three falloffs, a card turned on two axes, and a card seen from its back. Cost, measured at 1080p on one machine (an Apple M1 Pro, headless Chrome) as the extra time per frame against the same scene without light: lights alone cost about 1 ms on WebGPU (20 layers, 3 lights: 2.6 ms) and about the same on WebGL; shadows are the price (below).

### Shadows

A shadow needs both halves: the **light** has `castsShadows: true` and the **layer** has `castsShadows: true`. Then the layer's outline (its own picture's alpha) darkens the other lit `threeD` layers behind it, on the side away from the light.

- Hard edges by default (a hard shadow can read as a dark slab: `shadowDiffusion` of 10 to 20 usually looks right). `shadowDiffusion` (px, on the light) widens the edge, wider the farther the shadow falls from the caster, so a card near the wall has a sharp shadow and one far from it a soft one. `shadowDarkness` (0..1) sets how dark.
- A layer receives shadows from at most **4** casters (the first 4 in layer order; the build says which are left out), never from itself, and a caster that is hidden (outside its life, alpha 0, behind the camera) casts nothing. Several shadows join by the strongest, not by adding up, so overlaps are not darker.
- A shadow is the shadow of a flat picture: a card turned on its axis casts the turned outline; there is no self-shadowing, no shadow on a layer that is not lit (`lit: false`), no coloured or see-through shadow.
- **Soft shadows are the expensive part** (16 samples per pixel per caster). Measured at 1080p, extra ms per frame (WebGPU / WebGL): 5 layers, 1 light, hard 1.4 / 1.6, soft 4.6 / 6.1; 20 layers, 1 light, hard 0.8 / 0.1, soft 5.3 / 10.4; 20 layers, 3 lights, hard 2.6 / 8.7, **soft 19.8 / 21.6**. Three or more lights with soft shadows warn; give `shadowDiffusion` to one or two lights.

### Fog

The camera takes `fogNear`, `fogFar` (distances along the view direction, px), `fogColor` and `fogAmount` (0..1, how much of the colour the farthest things get). Writing any one of them turns fog on (the others default to: near = the camera's home distance, far = three times that, black, 1). A `threeD` layer is mixed toward the fog colour by its depth, per pixel (so a floor going away gets a true gradient). It comes after the shading and before the depth-of-field blur. 2D layers are not fogged: draw the background in the fog colour so what is far dissolves into it. Without lights, fog alone costs almost nothing. `fogFar` not beyond `fogNear`, or an amount outside 0..1, warns.

### Depth order and limits

- Consecutive `threeD` layers are drawn farthest-first. A non-`threeD` layer between them splits the group (like After Effects).
- A layer at or behind the camera is hidden for that frame.
- v1 limits: planes do not intersect (whole layers are sorted; with lights this shows when you build a room: see [Lights](#lights)); masks, transitions and `filterArea` are not supported on `threeD` layers (a mask is ignored with a warning); each `threeD` layer costs one extra render pass per frame.
- Wrong-but-likely names (`rotateY`, `translateZ`, `depth`, `perspective`, `zoom`) are not accepted; the console tells you the right name.

---

## scene3d

A real 3D scene (meshes, glTF models, PBR materials, lights, shadows) as a layer, drawn by [PixiJS 3D](https://pixijs.com/3d) (`@pixi/3d`), the 3D engine of pixi-effects. The scene is drawn **inside PixiJS's own renderer**, in the layer's place in the stack: no second renderer, no canvas per layer, no copy. Everything a layer has works on it: `at` / `duration`, transform keyframes, `alpha` (and a parent's alpha), `blendMode`, [filters](#filters), [masks](#masks), nesting in compositions and in `threeD` cards.

`type: 'scene3d'` lives in the optional `pixi-effects/3d` entry (see [API reference](./api.md#pixi-effects3d)). **Import it before `movie.init`**: PixiJS loads the 3D drawing code while its renderer starts, so a renderer that started before `@pixi/3d` was imported cannot draw a scene3d layer (the build says so).

```ts
import { register3D, scene3d } from 'pixi-effects/3d';
import { Mesh3D, CubeGeometry, Material3D, DirectionalLight } from '@pixi/3d';

register3D();   // once, before Movie.init

scene3d({
  type: 'scene3d',
  name: 'hero',
  view: { toneMapping: 'aces', environment: { skyColor: 0xbcd4f0, groundColor: 0x6b6250, intensity: 0.7 } },
  setup: ({ root, camera }) => {
    const cube = new Mesh3D({ geometry: new CubeGeometry(), material: new Material3D({ baseColor: 0xdd4444, roughness: 0.5 }) });
    const sun = new DirectionalLight({ intensity: 3 });
    sun.rotation.set(-0.8, 0.5, 0);
    root.addChild(cube, sun);
    camera.position.set(0, 1.5, 5);
    camera.lookAt({ x: 0, y: 0, z: 0 });
    return { objects: { cube } };     // exposes `cube` to keyframes
  },
  update: (t, { objects }) => { objects.cube.rotation.y = t * 1.2; },          // set everything from t
  keyframes: [{ at: 1, to: { 'scene3d.cube.position.x': 1.5 }, duration: 1 }],
})
```

| Field | Type | Notes |
|---|---|---|
| `width?`, `height?` | `PropValue` | layer size in composition px; expressions allowed. Default: the parent composition's size. Place it like any layer (`initial: { x, y, anchorX, anchorY }`). |
| `view?` | `View3DOptions` | options of the PixiJS 3D view: `environment`, `toneMapping` (`'none'` default; `'aces'` for strong lights), `exposure`, `shadowQuality`, `passes` (bloom, SSAO … from `@pixi/3d/extras`), `cull`. The layer owns `width` / `height` / `autoResize`, and draws with `cull: 'cpu'` unless you name one. |
| `resolution?` | `number` | the view's resolution (a value other than 1 draws the scene at that scale and composites it). |
| `followCamera?`, `followLights?`, `followFog?` | `boolean` | live in the composition's space (see below). |
| `reuse?` | `boolean` | a rebuild (`setVars`, `resize`, `rebuild`) keeps the scene of a layer that did not change (same `name`, `setup`, size and options): `setup` runs once. Default `true`; a layer with no `name` is always built again; `false` runs `setup` at every rebuild. |
| `setup` | `(ctx) => { objects? } \| Promise<…>` | builds the scene once; async, so `Movie.init` waits for a model to load. A setup that throws stops `init` with the layer's name and the reason. |
| `update?` | `(t, ctx) => void` | per frame, `t` = the layer's own time in seconds. Set everything from `t`. |
| `destroy?` | `(ctx) => void` | cleanup for what you made (the view and everything under its root are destroyed by the layer). |

`ctx` is `{ view, root, camera, renderer, width, height, objects, texture(name), space? }`: the `View3D`, its `root` (add meshes, models and lights here), its `camera` (`fov` in degrees, `mode: 'perspective' | 'orthographic'`; place it with `position.set` and `lookAt`), PixiJS's renderer, the layer size, the `objects` setup returned (plus `camera` and `view`), and `texture('photo')`, the texture of the movie asset `photo` for a material (`new FlatMaterial({ baseColorTexture: ctx.texture('photo') })`; as scene2d's: a streamed photo is kept loaded for the whole movie, so ask in `setup`; an unknown name says which there are). Keyframes reach any of them as **`scene3d.<object>.<path>`** (`'scene3d.cube.rotation.y'`, `'scene3d.view.exposure'`); a path to an object setup did not name warns once with the known names.

**The @pixi/3d API itself.** Geometries: `CubeGeometry`, `SphereGeometry({ radius, widthSegments, heightSegments })`, `PlaneGeometry`, `CylinderGeometry({ radiusTop, radiusBottom, height })`, `ConeGeometry`, `CapsuleGeometry({ radius, height })`, `TorusGeometry({ radius, tube })`, `TorusKnotGeometry`, `IcosahedronGeometry`; materials: `Material3D({ baseColor, roughness, metallic, emissive: { color, strength }, alphaMode })` (PBR), `PhongMaterial`, `FlatMaterial` (unlit), `ToonMaterial`. An option @pixi/3d does not know is ignored with no warning, so read the official PixiJS 3D skill before guessing: `npx skills add pixijs/pixijs-skills`, or the copy in the npm package the template loads, https://cdn.jsdelivr.net/npm/@pixi/3d@0.1.0/skills/pixijs-3d/SKILL.md (topic files under `references/`: `geometry.md`, `materials.md`, `scene-and-lighting.md`, `cameras.md`, `models-and-animation.md`). Its ticker-driven examples become `update(t)` here.

**Time.** A frame is a function of the time, in playback, a seek and an export:
- `register3D()` turns off the self-updating of models and animation players (`autoUpdate`); anything else under the root that still updates itself on PixiJS's ticker (a particle system, an `autoUpdate: true` you passed) is turned off after `setup`, with one warning.
- **A model's clip:** pose it in `update`: `model.player.getState('Run').gotoAndStop(t % clip.duration)`. A clip left playing (a `Model3D` made with `autoPlay`) and posed by nobody is played on the layer's time by the layer (its speed and loop kept).
- PixiJS 3D's shader time `uTime` reads the layer's time (it is the wall clock in PixiJS 3D itself).
- `update` that calls `Math.random`, `Date.now`, `performance.now` or `new Date` warns at build; `check` draws the layer at four moments in two orders and reports a layer whose same frame is not the same picture (state kept from call to call, a particle system or a `MotionBlurEffect`, which reads the frame drawn before).
- Particles (`ParticleSystem3D`): give a `seed`; their births add up from frame to frame, so a seek does not reproduce them: drive a `ParticleContainer3D` from `t` instead, or keep particles in 2D (`particles()`).

**Look.** PixiJS 3D ignores `alpha` and `blendMode` on its view; the layer applies them (and a parent composition's alpha) through one filter of its own, added only while the layer is not at full strength or blends (`add`, `screen`, `multiply`; the other modes work as on any layer). `tint` does nothing on a scene3d layer (it warns): colour the materials, or use a filter. The two backends draw nearly the same scene (measured 2026-11-13 on one Apple machine: a mean difference of 0.03–0.04 of 255 between WebGL and WebGPU for a lit cube), but they are separate pipelines in PixiJS 3D and are not required to match.

### Living in the composition's space: `followCamera`, `followLights`, `followFog`

With `followCamera: true` the view's camera is put where the composition's `camera` layer is, every frame (position, look-at, vertical fov), so a `cameraPath()` flies through flat `threeD` layers and the 3D scene together. The scene is in **composition pixels with y flipped**: a point the composition calls (x, y, z) is (x, −y, z) in the scene; +z is toward the viewer in both. Give the layer the composition's size (the default; another shape warns). Measured 2026-11-13: planes of the scene land on the composition's own cards within 0.02 of 255 at 1280 × 720.

`followLights: true` makes the composition's `light` layers PixiJS 3D lights in the scene (ambient, point, spot, parallel; position, look-at, colour, intensity, cone, falloff), moved every frame; a light that ends is switched off. `followFog: true` makes the camera's fog the view's linear fog. `ctx.space` holds the raw numbers (camera, lights, fog) before `update` runs.

- **Brightness differs from the cards.** PixiJS 3D lights in linear light; the composition's cards shade the sRGB values. Positions, directions, cones and falloff match; a 3D surface is brighter in the shade (ambient 0.3: a card is 0.3 × its colour, a 3D surface 0.58 ×). Measured mean against the cards: ambient 7.2–7.7, parallel 2.6–2.8, spot 1.7–2.0, point 1.1–1.2 of 255. Pick intensities by looking.
- **Falloff.** `none` is constant over the scene; `inverseSquare` is exact beyond the radius (0.71 at the radius where the composition holds 1); `smooth` is fitted (largest difference 0.10–0.12 of full light for ordinary falls, 0.20–0.28 for a fall that is steep against its radius).
- **Shadows.** A `parallel` or `spot` light with `castsShadows` casts in the scene; meshes cast and receive by default in PixiJS 3D (`castShadow` / `receiveShadow` on a mesh to change it). A point light casts no shadow in PixiJS 3D (it warns). `shadowDarkness` / `shadowDiffusion` are not mirrored (warns once); the shadow box of a parallel light is the whole composition, and a spot light's shadow reaches far beyond it (PixiJS 3D's defaults are for a scene of a few units: in pixels they lost every shadow).
- **Fog** fades by smoothstep (the composition: linearly) and mixes in linear light: measured mean 1.3–3.5 of 255 against the cards; `fogAmount` below 1 warns (no amount in PixiJS 3D).
- With no light layer alive, the scene's own lights stay as they are.

### Picking: `movie.pick` into the scene

`movie.pick(x, y)` on a scene3d layer returns `kind: 'scene3d'` and `scene3d: { object, point, distance, node, grab }`: what the ray through that canvas point meets first, as the frame on screen shows it. `object` is the node's `label` (or its nearest labelled ancestor's: label a group to name a model); `point` is in the scene's units. `hit.scene3d.grab('floor' | 'wall' | 'screen' | [nx, ny, nz]).move(x, y)` gives where the pointer's ray meets a plane through the hit point and the `delta` to move the object by (recipes `pick-click`, `drag-drop`, `drag-3d` work the same way). The layer makes its meshes pickable per triangle (`eventMode: 'static'`, `hitVolume: 'geometry'`) unless you set your own. Skinned and morphed meshes are picked in their rest pose. `check --at T --pick X,Y` prints `world (scene3d: red)`. PixiJS 3D's own pointer events also work in a playing page (`mesh.eventMode = 'static'; mesh.on('pointerdown' | 'pointerover' | 'pointerout', …)` in `setup`; set `hitVolume = 'geometry'` too, or it hits the bounding box), for the frame on screen like `movie.pick`. Prefer `movie.pick` / `movie.hover`: one vocabulary for every layer, and `check --pick` can test it without a pointer.

### A 2D layer on a mesh: `layerTexture`

`const screen = await layerTexture(ctx, 'screen')` in `setup`, then `screen.material` on a mesh: the 2D layer named `screen` (a `composition` listed **before** the scene3d layer) is shown on it, upright on a `PlaneGeometry` and on a `CubeGeometry`'s faces. The 2D layer stays a layer of the movie (its timeline, keyframes, filters); it is drawn into a PixiJS texture at every frame (measured: identical to the 2D layer drawn flat, mean 0.000 of 255) and is no longer drawn on the stage. Options: `resolution` (2 for a screen seen large), `transparent` (its empty parts let the scene through). A pick on the mesh names the 2D layer under the point (`via` says which mesh). An unlit material: a screen shines by itself.

### glTF models: `loadModel`, `fitCamera`

`const model = await loadModel('model.glb', { animation, speed, offset, loop })` in `setup`: `model.object` (a group centred on the model's box: add it to `root`, place, turn and scale it about its centre), `model.animations` (the names of its animations), `model.size()`, `model.fit(n)` (the longest side n units: n px under `followCamera`), `model.pose(t)` (the clip at `t × speed + offset`, looped or held: call it in `update`). `animation` is a clip name, an index or `false` (the bind pose); default the first clip. `fitCamera(ctx, model.object, { direction, margin })` puts the camera where the whole model fits (a three-quarter view by default). Recipes `scene3d-basics` and `scene3d-in-space`.

**Colourways** (glTF `KHR_materials_variants`: a shoe in "midnight" and "street"): `loadModel(url, { variant: 'street' })` starts in one, `model.variants` lists them, `model.variant` is the one shown (`null`: the file's own colours), `model.setVariant(name)` switches (`null` goes back). It only swaps materials, so it is cheap: from `update(t)` it follows the time (`update: (t) => model.setVariant(t < 3 ? 'midnight' : 'street')`, the same picture at every seek), from a click it changes the picture at once (then `movie.redraw()`). A part the colourway does not name keeps its material; a wrong name throws with the names there are. `pixi-effects probe model.glb` lists a file's colourways.

**Compressed files** load as they are: Meshopt (its decoder is built into PixiJS 3D, offline too); KTX2 textures (nothing to add on the page: `loadModel` registers the loader for a texture with only a KTX2 image, and its transcoder loads from cdn.jsdelivr.net the first time; a texture with a PNG / JPEG beside it is drawn from that, offline and the same on every GPU); Draco (its decoder loads from www.gstatic.com the first time; offline, or on a page that blocks other sites, `loadModel` says so: serve the decoder and call `setDracoDecoderPath` from `@pixi/3d`, or export without Draco). `probe` says what a file needs.

### Keeping the scene across rebuilds: `reuse`

A rebuild builds the new composition while the old one plays. A named scene3d layer whose `setup`, size and options did not change takes over the old layer's scene at the swap: `setup` (and a model's loading) runs once, and the objects it made are the same objects. The view itself is a new one (a PixiJS display object has one parent, and the old tree draws until the swap); what `setup` did to it (background, environment, exposure, tone mapping, post effects, shadow settings, the camera it switched to) moves with the scene. Use `ctx.view` (or `objects.view`), not a `view` kept from `setup`. A rebuild that fails leaves the old layer drawing. Known limit: the new composition's `initial` values on `scene3d.<object>.<path>` are written to the shared objects while it is built, before the swap, and stay if the rebuild then fails (it matters only when such an initial value comes from a variable). `reuse: false` builds the layer again every time.


---

## Masks

> A mask is a layer in the **parent's** coordinate space and does **not** follow the layer it masks: slide the content and the mask separately. Reveal by growing the mask's `width` from a fixed edge (`anchorX: 0`); exit by tweening `x` and `width` together.

Any sequence can carry an inline `mask` — itself a full sequence — that shapes which pixels of the maskee are visible. The mask runs in the same coordinate space as the maskee (added to the same parent composition) and shares its lifetime, so a circular avatar crop is just:

```ts
{
  type: 'image', asset: 'photo',
  initial: { x: 'W/2', y: 'H/2', anchorX: 0.5, anchorY: 0.5 },
  mask: {
    type: 'shape', shape: 'circle', radius: 130,
    initial: { x: 'W/2', y: 'H/2', fill: '#ffffff' },
  },
}
```

The mask is itself a sequence, so it can have `keyframes` of its own — useful for reveal animations (a circle growing from `scale: 0` to full size, a rect wiping across, …):

```ts
// Iris reveal — image is wiped in by a growing circle
{
  type: 'image', asset: 'photo',
  initial: { x: 'W/2', y: 'H/2', anchorX: 0.5, anchorY: 0.5 },
  mask: {
    type: 'shape', shape: 'circle', radius: 200,
    initial: { x: 'W/2', y: 'H/2', fill: '#ffffff', scale: 0 },
    keyframes: [
      { at: 0, to: { scale: 1 }, duration: 1.0, ease: 'power2.out' },
    ],
  },
}
```

Notes:
- The mask sequence is rendered as a mask, not as a normal child — its `fill` / `stroke` only matter for which pixels are kept, not for the visible colour.
- Any sequence type works as a mask (shape / image / text / video / nested composition); shapes are the natural choice for geometric reveals.
- A plain **shape** mask (not inverted) is a hard-edged stencil, the cheapest way. Every other mask (a text, image or video layer, an inverted or luma mask, a named matte, a list) is drawn into a texture once per frame and applied as a **matte filter**: its edges are soft and antialiased, it costs one offscreen pass, and `blendMode` works with it (see [Mattes](#named-mattes-and-luma)).
- For a left-to-right wipe, give the mask `anchorX: 0` (rect/circle/ellipse) so `width: 0 → full` grows rightward from the left edge.

#### An inverted mask: `mask: { layer, invert: true }`

Write the mask layer inside `layer` and add `invert: true` to flip the mask sense: pixels INSIDE the mask shape become transparent, pixels OUTSIDE stay visible. Useful for knockout / cutout effects (punch a circular hole through a panel, etc.). It works inside a masked group too: the hole is cut out of what the outer mask lets through, and nothing shows outside the outer mask.

```ts
// Photo with a circular hole punched through the middle
{
  type: 'image', asset: 'photo',
  initial: { x: 'W/2', y: 'H/2', anchorX: 0.5, anchorY: 0.5 },
  mask: {
    invert: true,
    layer: {
      type: 'shape', shape: 'circle', radius: 80,
      initial: { x: 'W/2', y: 'H/2', fill: '#ffffff' },
      keyframes: [
        { at: 0, to: { radius: 120 }, duration: 1.5, ease: 'sine.inOut' },
        { at: 1.5, to: { radius: 80 }, duration: 1.5, ease: 'sine.inOut' },
      ],
    },
  },
}
```

An inverted mask goes through the matte filter (the letters of a text mask, or a hole with a soft edge), so it works with every `blendMode` and with a mask that has its own `filters`. `{ layer: <the mask layer>, invert: true }` is the same thing as `{ layer: 'matteName', invert: true }` on a named matte (below); `channel: 'luma'` works on a layer written in place too. (A layer written in place cannot go inside a list of masks: give it a name.)

#### Named mattes and luma

A layer can be named and used as the mask of **several** layers (After Effects' track matte). Write its name as the `mask`; the matte layer itself is then **not drawn**. It is drawn once per frame into a texture, so three layers sharing one moving matte cost one extra pass, not three.

```ts
// one moving band cuts three layers; the band itself is not on screen
{ type: 'shape', shape: 'rect', name: 'wipe', anchorX: 0, width: 0, height: 420,
  initial: { x: 60, y: 300 }, keyframes: [{ at: 0.3, to: { width: 560 }, duration: 1.5 }] },
{ type: 'text', text: 'SHARED', mask: 'wipe' },
{ type: 'text', text: 'MASK', at: 0.2, mask: 'wipe' },
{ type: 'composition', width: 400, height: 300, mask: 'wipe', layers: [ /* a whole picture, cut as one */ ] },

// by brightness instead of opacity (a grayscale image or a gradient layer), inverted, and a list
{ type: 'image', asset: 'photo', mask: { layer: 'vignette', channel: 'luma' } },
{ type: 'shape', shape: 'rect', width: 400, height: 300, mask: ['panel', { layer: 'hole', invert: true }] },  // inside `panel`, outside `hole`
```

| form | meaning |
|---|---|
| `mask: 'name'` | the same as `{ layer: 'name' }` |
| `mask: { layer, channel?, invert? }` | `channel: 'alpha'` (default: how opaque the matte is) or `'luma'` (how bright it is, Rec. 709); `invert: true` flips it (1 − matte) |
| `mask: [ref, ref, …]` | every one must let the pixel through: the result is the **product** (an intersection). **To subtract a matte, put `invert: true` on it** |
| `mask: { type: …, … }` | an inline mask layer, as above |

Rules:
1. **Outside the matte layer's own shape the matte is 0, for `luma` too** (nothing there is transparent and black), so a matte can be a wide gradient rectangle that you slide across the layers for a soft, moving reveal. **A layer that is used as a matte is not drawn.** It still needs to live long enough: the matte's time is the composition's time (its own `at` and `duration`). Where the matte is missing, the layers it cuts are **invisible**, so a matte whose lifetime does not cover its users warns.
2. **The name must be in the same composition** as the layer that uses it (a layer inside a nested composition cannot name a matte outside it). A layer that a transition wraps keeps its matte: the transition carries the `mask` to the wrapper.
3. A matte with a `parent` follows its parents (the null layers) as any layer does. A masked layer with a `parent` warns: the matte is in the composition's space, the layer in the null's space; put the mask on the null instead.
4. `threeD` layers cannot be mattes and cannot have one (a warning; the matte is drawn as the `threeD` layer it is, the mask is ignored).
5. **`blendMode` works with every matte**: the layer is cut by the matte and then blended (inside the matte it blends with the backdrop, outside it is the backdrop). A matte on a composition cuts the composition as one picture, as any filter does (its children's blends happen inside that picture).
6. A matte inside a **rotated or scaled nested composition** differs from the stencil only at the edges (soft instead of hard).
7. **Cost** (a prototype measurement at 1080p; not yet re-measured on the released code): WebGPU 0.32 ms for one layer, 0.75 ms for three, 2.65 ms for ten (0.67 ms and 1.97 ms when the layers share one matte); WebGL 1.22 / 4.03 / 11.0 ms. One matte is a texture of the composition's size (about 8 MiB at 1080p, more with anti-aliasing): **more than 8 mattes in one composition warns**. Share a matte between layers, or use fewer.
8. `inspect` does not list a matte layer (it is not drawn), and does not clip a masked layer's box by a named matte.

#### `blendMode`

How a layer blends with what is **behind it** (everything drawn below it in the stack): 18 modes, the CSS `mix-blend-mode` names (`add` and `linear-burn` are the two that CSS does not have; `linear-burn` is the After Effects / Photoshop name). Default `'normal'`. It works on every layer type, on `threeD` layers, and on a composition.

| mode | what it does |
|---|---|
| `normal` | the layer covers what is behind it |
| `add`, `screen` | brighten: overlapping glows, halos and light leaks add up instead of covering each other |
| `multiply` | darkens: shadows, vignettes, a tint over a photo |
| `overlay` | contrast: darks get darker, lights lighter, by what is behind |
| `soft-light` | a gentle `overlay`: colour casts, soft vignettes, a graded look |
| `hard-light` | `overlay` decided by the layer instead of the backdrop: strong punch |
| `color-dodge` | strong light: burns bright spots out toward white (light sources, lens flares) |
| `color-burn`, `linear-burn` | deep shadows and saturated darks |
| `darken`, `lighten` | keep the darker / the lighter of the two, channel by channel |
| `difference`, `exclusion` | the distance between the two colours (`exclusion` is softer): inversions, "film negative" looks |
| `hue`, `saturation`, `color`, `luminosity` | put only the hue, the saturation, the colour (hue + saturation) or the brightness of the layer onto the backdrop |

Rules:

1. **The order of layers decides what is blended.** Put the backdrop first (earlier in the array) and the blended layer after it.
2. **Names are CSS names, with the hyphen** (`soft-light`, not `softLight` / `soft_light`; a slip like that warns with the name you meant).
3. **Colours are mixed as the sRGB values you see** (as CSS does), not in linear light.
4. **`alpha` fades the blended result** (as CSS `opacity` does).
5. **A composition blends as one picture**: its children are drawn normally inside it, then the picture is blended with what is behind the composition (as a CSS element with `mix-blend-mode`, or an After Effects precomp). To blend each layer with the backdrop, give each layer its own `blendMode`.
6. **The 14 new modes are heavier** (each is a full-frame pass; about 1.5–2 ms a layer on WebGL at 1080p in the author's measurement, much less on WebGPU). 10 or more on screen at once warns (a composition with one is one pass, plus what its own layers add at one time); a glow or a haze should be one layer (a gradient), not a pile.
7. **Together with `filters`, `threeD` and depth of field they all work** (the blend is applied after the layer's own filters, and after the depth-of-field blur).
8. **Some modes only act on some tones.** `overlay` and `soft-light` change almost nothing over a near-black or a near-white backdrop (their formulas leave 0 and 1 where they are), so a colour cast needs a **mid-tone** picture under it; `color-dodge` over a dark backdrop gives a saturated colour (each channel is lifted separately), over a bright one it burns out to white; `multiply` can only darken and `screen` / `add` only brighten.
9. **`blendMode` is a setting of the layer, not an animatable property** (`initial` or a keyframe with it warns). To change the mode for a moment, put a second, short-lived layer (`at` / `duration`) on top, or fade a layer's `alpha`.
10. **With `mask`:** every mask works with every mode: the layer is cut by the mask first, then blended. A plain shape mask (not inverted) is a stencil as before; a text, image or video mask, an inverted mask and a named matte go through the matte filter (see [Named mattes and luma](#named-mattes-and-luma)), and the blend is applied after it.

Checked against the W3C formulas on WebGPU and WebGL: every pixel within 2/255 (measured worst: 0.5/255 at alpha 1, 1.5/255 at alpha 0.5; over opaque backdrops and over nothing, as inside a `threeD` composition: a half-transparent layer over a half-transparent backdrop can differ more, because Pixi lays the blended result over the backdrop once more); on the same machine a frame is the same picture however it was reached. Another GPU can differ by a step or two.

```ts
// A soft white glow that brightens whatever it overlaps
{ type: 'shape', shape: 'circle', radius: 120, blendMode: 'add',
  fillGradient: { type: 'radial', stops: [[0, 'rgba(255,255,255,0.9)'], [1, 'rgba(255,255,255,0)']] },
  initial: { x: 'W/2', y: 'H/2' } }

// A colour cast over everything below it: orange at the top, blue at the bottom
{ type: 'shape', shape: 'rect', width: 'GW', height: 'GH', anchorX: 0, anchorY: 0, blendMode: 'soft-light',
  fillGradient: { stops: [[0, '#ff9a3c'], [1, '#3c5bff']] } }

// A light leak: a strong source that burns out toward white where it meets the picture
{ type: 'shape', shape: 'circle', radius: 380, blendMode: 'color-dodge',
  fillGradient: { type: 'radial', stops: [[0, 'rgba(255,120,30,0.9)'], [1, 'rgba(255,120,30,0)']] },
  initial: { x: 1000, y: 160 } }
```

---

## Assets

Pass a flat list of named assets to `Movie.init({ assets })`. Layers refer to them by `name`.

```ts
await movie.init({
  assets: [
    { name: 'logo',  src: '/img/logo.png' },
    { name: 'bgm',   src: '/audio/bgm.mp3' },
    { name: 'green', src: '/video/green.mp4' },
  ],
  composition: { /* layers reference 'logo', 'bgm', 'green' */ },
});
```

`src` is a URL (a `data:` or `blob:` URL too) or the file itself: a `Blob`, or a `File` the user picked (`{ name: 'p1', src: file }`). The library makes and revokes any object URL it needs; a photo given as a Blob keeps its object URL once it is in PixiJS's `Assets`, until a rebuild lets it go.

Formats: photos are png, jpg, webp, avif, gif, bmp, heic, heif and jxl by name, and any raster picture MIME the browser decodes (`image/tiff` …) when the MIME says the kind; an animated gif shows its first frame only; other pictures are svg and ktx2; sound is mp3, wav, ogg, m4a, aac, flac or opus (decoded by the browser); video is mp4, webm, mov or mkv. The name says the kind: its extension, or a data URL's MIME. When the name does not say (a Blob, a `blob:` URL, a URL with no extension), the MIME says it: a Blob's `type`, or what a fetch of the URL returns. A MIME the library cannot use stops `init` with the asset's name, the MIME and the formats. A sound that does not decode stops it with the file and the formats; a photo that does not decode (a HEIC in a browser that cannot read one), with the asset's name and its source. Any other extension (a JSON, a web font) is loaded by PixiJS Assets as it is. A layer that names an asset the list does not have stops with the names there are and a did-you-mean (unless the page put that name in `Assets` itself).

**Many photos: `imageMemory`.** `movie.init({ imageMemory: 512 })` is the most megabytes of decoded photos the movie keeps at once (4 bytes a pixel). The default is 1024 on a desktop and 384 on a phone or tablet; a number you write is used on every device. Photos held whole keep their decoded picture beside the GPU copy, so they count twice: when twice the photos is more than `imageMemory`, each loads near its turn and is released when room is needed, and a streamed photo counts once (its decoded picture is let go as soon as it is on the GPU). A photo starts to load up to 3 s before its layer starts, when it fits. Its time on screen is its image layer's lifespan: a layer without `duration` lasts to its parent's end, so give each photo layer a `duration`. Photos on screen together all stay loaded, even over the budget, and one warning says so. Kept loaded for the whole movie: a photo inside a composition with its own time (`speed`, `time`, `loop`, a `frameRate` of its own), a luma map, a photo read by scene2d's or scene3d's `ctx.texture`, and pictures that are not photos (svg, ktx2, a `src` with `@2x`). What is kept loaded counts against the budget (a picture that is not a photo twice, as it is held whole). `movie.imageMemory` is the number in use. `check` prints an `images` line when the photos stream (with the most the frames need loaded at once, and the `imageMemory` to write when that is more than the budget), or when only a phone would stream them. While twice the photos fit, everything loads as before, each asset in PixiJS's `Assets` under its name.

While the photos stream, `Assets.get(name)` of a photo gives nothing: an image layer, a luma map and `ctx.texture` reach it. A streamed photo is on the GPU only (its decoded picture is let go), so a texture taken from `Assets` before a rebuild made the photos stream is the movie's from then on: draw it with the movie, not with a renderer of your own. A photo no layer shows is not kept loaded: it may stay loaded from init until room is needed, and it loads again only when one of these asks for it. Setup code in a canvas or shader layer has no `ctx.texture`, so it cannot reach a streamed photo: when such code reads photos, write `imageMemory: <MB>` above twice the total of the movie's photos (`check` prints the total).

Under the budget, a photo of the list that page code unloads (`Assets.unload`) must be loaded again (`await Assets.load(name)`) before the movie draws it; the error says so.

**Smaller photos: `imageMaxSize`.** `movie.init({ imageMaxSize: 2048 })` decodes a photo whose long side is larger at most that many pixels, its aspect kept. It is drawn at its own size: an image layer's box, `scale: 'cover'`, keyframed widths, masks and `pick` are as without it; only sharpness changes, and `imageMemory` counts the decoded pixels (a 12 MP photo is 46.5 MB, 12 MB at 2048). Use the size the movie is shown or exported at: a 3D gallery of 40 photos on a phone, a 1080p player. Photos only (svg, ktx2 and `@2x` pictures are left as they are). With a cap the photos are the movie's own: each is decoded by this movie at its cap, never taken from `Assets` nor put there (`Assets.get(name)` of a photo gives nothing, as while they stream; an image layer, a luma map and `ctx.texture` reach it), and it counts once. Under the budget they all load at init (a photo `rebuild` adds is decoded during the rebuild); over it they stream. Each capped decode is a moment of the full photo in memory: two run at a time on the page (every movie's together), and what is decoded leaves room for two of them in `imageMemory`. The same browser draws the same picture every time; two browsers may make a photo smaller a hair differently. Two movies of the same photos (a player and a 4K export) each decode at their own cap and hold their own: destroy the player, or pass `destroy({ releaseAssets: true })`, before a large export on a phone. `movie.imageMaxSize` reads it; `check` names it in its `images` line.

`movie.rebuild({ assets, composition })` changes the list without a new `Movie` (an app that adds and removes photos): see the [API reference](api.md#movie-variables-and-rebuilding-vars-setvars-resize-rebuild). Keeping the textures in your own code instead holds every photo in memory and defeats `imageMemory`.

---

## Keyframes

```ts
interface Keyframe {
  at?: number;       // start, in seconds from the start of THIS sequence; negative = back from the sequence's end (-0.5 = 0.5 s before it ends)
  duration?: number | 'auto'; // seconds (default 0 — instantaneous); 'auto' = the time a spring ease takes to settle
  ease?: string;     // Ease name (default 'none'), or a spring: 'spring(mass, stiffness, damping)', 'spring.gentle|snappy|bouncy|wobbly|slow'
  set?:  Props;      // jump to these values at `at`
  to?:   Props;      // animate from current to these values over `duration`
  from?: Props;      // animate from these values to current
  // `from` + `to` together is a 'fromTo' tween
}
```

**Relative values.** A number in `to`, `from` or `set` may be written `'+=36'` or `'-=36'`: it is measured from where the property stands when the keyframe starts (the way GSAP writes them), and the right side is an expression (`'-=GW*0.1'`). `from: { x: '-=36' }` starts 36 px to the left of where the layer is and arrives there (the usual slide-in); `to: { y: '+=40' }` moves 40 px further. Several keyframes one after another stack, whatever order you seek in; with `repeat` the same move plays again from the same start (it does not stack). A relative value in `initial`, a style, or the start side of a `from` + `to` keyframe has nothing to be measured from: it warns and is read as the number. `'+20'` (a plus with no `=`) is the number 20; in a keyframe it warns and names the `'+=20'` that moves from where the layer is.

The four kinds are mutually exclusive per keyframe:

- **`set`** — instantaneous property assignment at `at`.
- **`to`** — tween from whatever the property is at `at` to the given values, over `duration`. **Keyframes on one property run in the order of their `at`, not of the list** (written backwards they play the same). When a `to` starts while another keyframe of the same property still runs, it takes over from where the property IS at that moment, without a jump, and the earlier one stops there (A: x 40 → 160 over 0.5–1.5 s, B: → 280 from 1 s over 1 s: B starts at 100, where A is at 1 s, and reaches 280 at 2 s). So a short accent on top of a slow drift starts where the drift is; the drift does not come back after it (put the drift and the accent on two layers, a `null` parent and its child, to add them up). Two keyframes of one property with the SAME `at` are decided by the list: the one listed later writes the property from that `at` on, starting from where the property is then. A relative value (`'+=36'`) is measured from there too. Before 0.55.x an overlapping `to` started from the earlier one's END value and the picture jumped. Pinned by `tests/films/time-keyframe-order` and `time-same-at-and-speed-edges`.
- **`from`** — tween from the given values back to the current property, over `duration`.
- **`from` + `to`** — full fromTo tween, with explicit start and end values.

### Time: `speed` and `time`

Video, audio-file and composition layers have a clock of their own. **`speed`** is a fixed multiplier on the layer (`1` as it is, `2` twice as fast, `0.5` slow motion, negative backward; it starts at |speed| × `duration`, so `speed: -1` plays the first `duration` seconds in reverse; with no `duration` a video or audio file lasts its length ÷ |speed|). **`time`** is the same clock as an ordinary animatable property, in seconds of the layer's own content (a file's position, a composition's local playhead), in `initial` and `keyframes`, with every keyframe word (`at`, `duration`, `ease`, `repeat`, `yoyo`, `from`, `to`, `set`):

```js
// a freeze (the same value twice), then a ramp
keyframes: [
  { at: 0,   from: { time: 0 }, to: { time: 2 }, duration: 1 },        // plays 2 s of the file in 1 s
  { at: 1,   to: { time: 2 },   duration: 0.5 },                       // holds
  { at: 1.5, to: { time: 6 },   duration: 3, ease: 'power2.inOut' },   // then accelerates
]
```

A negative `time` counts back from the end of the content (`initial: { time: -2 }`, two seconds before the end). `speed` is not animatable (animate `time`); `speed` and keyframed `time` together: `time` wins. **Inside a composition with its own time the children are in that composition's local seconds** (with `speed: 2` the content is twice as long as `duration`, so children default to that length; with `speed: 0.5` a child at `at: 3` of a 4 s composition is never reached, and warns). The composition's own `at`, `duration`, `x` / `alpha` keyframes are outer time. The sound follows (pitch too); a sound inside a composition goes silent while its clock stands still, and an `sfx` longer than the clock's reach is reported ("its composition's clock only reaches …"). The content is as long as the larger of `duration` and the farthest `time` the clock reaches; a child whose life ends exactly where a held `time` stands is hidden during the hold (give it a longer `duration`).

### Springs

The ease `'spring(mass, stiffness, damping)'` (defaults 1, 100, 10) or a preset (`spring.gentle`, `spring.snappy`, `spring.bouncy`, `spring.wobbly`, `spring.slow`) moves a value as a damped spring would: it overshoots its target and rings, then rests. `duration: 'auto'` gives the keyframe the time the spring needs to settle (within 0.5 %), so mass and stiffness are real physics; with a number, `duration` is that settle time and only the damping ratio `damping / (2 √(stiffness × mass))` shapes the motion (below 1 it overshoots, 1 or more it does not: `spring(1, 170, 26)` does not bounce, `spring(1, 170, 12)` does).

```ts
{ at: 0.2, from: { y: -200 }, to: { y: 0 }, duration: 'auto', ease: 'spring.bouncy' }
{ at: 0,   to: { scale: 1 },  duration: 0.8,    ease: 'spring(1, 170, 12)' }
```

| Preset | Settles in | Highest value (target = 1) |
|---|---|---|
| `spring.snappy` | 0.42 s | 1.01 |
| `spring.gentle` | 0.72 s | 1.02 |
| `spring.bouncy` | 1.08 s | 1.28 |
| `spring.slow` | 1.29 s | 1.00 (no overshoot) |
| `spring.wobbly` | 1.61 s | 1.40 |

A colour is clamped in its colour space when it overshoots, and `alpha` past 1 is not visible. `'auto'` is for keyframes: `animateText` / `orbit` tweens take a spring name but a number `duration`. A malformed spring (`spring(1, 170`, `spring.floppy`) is reported once, with what is wrong.

### Repeating

`repeat` (extra plays, a finite whole number), `yoyo` (every other play runs backwards) and `repeatDelay` (seconds between plays) work on every kind of animation — position, alpha, colour, shape geometry, filters, text `fill`/`value`:

```ts
{ at: 0, to: { scale: 1.15 }, duration: 0.5, ease: 'sine.inOut', repeat: 5, yoyo: true }   // a heartbeat: 6 plays, 6 s total
```

Total time = `duration × (repeat + 1)` (+ delays). Endless repeats are not allowed (the timeline needs a fixed length); `repeat: -1` / `Infinity` is ignored with a warning — repeat as many times as the layer lasts.

### Seamless loops

A video made to play round and round (a hero background, a GIF, a looping clip) has no jump where it starts again when the frame after its last one is its first one. **Every movement is periodic and its period divides the movie's length:** a closed path sampled into short keyframes (one lap per period: there is no per-frame expression, so write the samples with a JS loop), a yoyo there and back (`repeat` odd, `yoyo: true`, `sine.inOut`), whole turns (`rotation: 360` per period). **What changes by itself loops too:** the `grain` filter with `loop: true` starts its pattern again at the movie's length, and a composition with `loop: true` or `loop: { duration }` repeats its content. **Check it:** `pixi-effects check page.html --seam` compares the last frame with the first and fails when that step is bigger than the movie's ordinary steps; `init({ loop: true })` plays it round in the player. Grain is noise, the hardest picture to compress: a 6 s 1080 x 1080 loop with grain 0.07 is 20-30 MB, so for a web page use less grain or `render --quality medium`. The whole pattern, tested: recipe `seamless-loop`.

### Negative `at`

If `at < 0`, it's interpreted as `duration + at` — measured back from the end of **the sequence the keyframe belongs to**. Useful for fade-outs:

```ts
{ type: 'text', text: 'bye', at: 2, duration: 3,
  keyframes: [{ at: -0.5, to: { alpha: 0 }, duration: 0.5 }] }   // fades during the last 500 ms of this text (global 4.5 s – 5 s)
```

### Easing

`'cubic-bezier(x1, y1, x2, y2)'` is the CSS curve exactly (x1 and x2 between 0 and 1, y1 and y2 may overshoot): `'cubic-bezier(.4, 0, .2, 1)'` is a gentle in-out, `'cubic-bezier(.2, .8, .2, 1)'` is front-loaded, not slow motion (half of the change in the first 13 % of the time, 99 % by 74 %, then a long settle). `power2` is a cubic: `power2.in` has done only 12.5 % at half time. A malformed one warns once and runs as `'none'`.

Ease strings (the names GSAP made familiar): `'none'`, `'linear'`, `'power1.in'` ... `'power4.inOut'`, `'sine.in/out/inOut'`, `'expo.in/out/inOut'`, `'circ.in/out/inOut'`, `'back.in/out/inOut(overshoot)'`, `'elastic.in/out/inOut(amplitude, period)'`, `'bounce.in/out/inOut'`. `'steps(n)'` is n equal steps.

### PIXI shorthands

These keys are shorthands the timeline understands when used in `initial` / `set` / `to` / `from` / `keyframes`:

```
scale, scaleX, scaleY
anchor, anchorX, anchorY
pivot, pivotX, pivotY
skew, skewX, skewY
tint, autoAlpha
fill, fillAlpha                 (a shape's own colour keys)
```

(In addition to plain DisplayObject props like `x`, `y`, `rotation`, `alpha`, `width`, `height`, `visible`.) `blur`, `colorize` and the other colour-matrix shorthands of GSAP's PixiPlugin are gone: use a named filter and animate `filters.<name>.<prop>` (below). **Angles are in degrees**: `rotation`, `skew` / `skewX` / `skewY`, and `rotationX` / `rotationY` for 3D layers.

### Filter keyframe paths

Animate a named filter's parameter using a dot-path key:

```ts
import { BlurFilter } from 'pixi.js';

{
  type: 'video',
  asset: 'green',
  filters: [
    { name: 'k', type: 'chromaKey', keyColor: '#00ff00' },
    { name: 'b', type: 'custom', filter: new BlurFilter({ strength: 0 }) },
  ],
  keyframes: [
    { at: 2, to: { 'filters.b.strength': 8 }, duration: 1 },
    { at: 4, to: { 'filters.k.threshold': 0.5 }, duration: 1 },
  ],
}
```

The path is `filters.<filter-name>.<animatable-param>`. A filter must have a `name` to be addressable.

---

## Expressions

Any string `Props` value may be an arithmetic expression. Strings whose first character is a letter or digit are tried as expressions; verbatim strings (color hex, font names, etc.) are passed through when used in fields that don't expect a number.

The expression parser is in-tree (no eval, CSP-safe). See [`src/expr/Parser.ts`](../src/expr/Parser.ts).

### Operators and functions

| Form                    | Notes                                                |
| ----------------------- | ---------------------------------------------------- |
| `+ - * /`               | binary arithmetic                                    |
| `-x`, `+x`              | unary                                                |
| `( ... )`               | parens                                               |
| `1`, `1.5`, `.25`       | decimals                                             |
| `min(a, b)`, `max(a, b)`| variadic                                             |
| `abs(x)`                |                                                      |
| `floor(x)`, `ceil(x)`, `round(x)` |                                            |
| `sqrt(x)`               |                                                      |
| `pow(a, b)`             | power                                                |
| `sin(x)`, `cos(x)`, `tan(x)` | radians                                         |
| `lerp(a, b, t)`         | `a + (b - a) * t`                                    |
| `clamp(x, lo, hi)`      |                                                      |
| `smoothstep(a, b, x)`   | 0 below `a`, 1 above `b`, smooth in between          |
| `mod(a, b)`             | never negative (`mod(-1, 3)` is 2)                   |
| `step(edge, x)`         | 0 below `edge`, 1 from `edge` on: the way to write an "if" |
| `rand(seed)`            | a number in 0…1; the same seed always gives the same number |
| `noise(x, seed)`        | smooth noise in −1…1, continuous in `x`; `seed` is optional |
| `PI`                    | a constant                                           |

No comparison, conditional, bitwise, or string operators — keep it numeric (`step()` and `clamp()` cover most "if"s).

**Randomness is seeded.** `rand(seed)` and `noise(x, seed)` depend only on their arguments, so playback, seeking and export agree; never use `Math.random()` for anything that ends up in the picture. Expressions are still evaluated once, when the layer is built, so give each layer its own seed (in a JS loop: `x: `W/2 + rand(${i}) * 200``). For randomness in plain JS use `random(seed)` (`const r = random(7); r(); r()`), exported by the library. For a shake that changes over time use [`wiggle()`](#wiggle).

### Scope variables

(Your own names, set from outside, are [Variables](#variables) below.)

Each sequence has its own scope, computed at build time:

| Name      | Meaning                                                                               |
| --------- | ------------------------------------------------------------------------------------- |
| `w`       | sequence intrinsic width (e.g. video natural width). 0 if not applicable.             |
| `h`       | sequence intrinsic height.                                                            |
| `W`       | parent composition width (or root if no parent).                                      |
| `H`       | parent composition height.                                                            |
| `GW`      | global (root) composition width.                                                      |
| `GH`      | global (root) composition height.                                                     |
| `contain` | scale factor that makes the sequence fit inside the parent (preserve aspect, no crop) |
| `cover`   | scale factor that makes the sequence cover the parent (preserve aspect, may crop)     |
| `t`       | sequence start time (the `at` after negative-`at` resolution), seconds                |
| `d`       | sequence duration, seconds                                                            |
| `T`       | parent (or root) duration, seconds                                                    |

### Examples

```ts
// Center an image
initial: { x: 'GW/2 - w/2', y: 'GH/2 - h/2' }

// Fit a video without cropping
initial: { x: 0, y: 0, scale: 'contain' }

// Fill a video, may crop
initial: { x: 0, y: 0, scale: 'cover' }

// Responsive font size
style: { fontSize: 'min(GW, GH) * 0.06' }

// Subtitle 4% above bottom
initial: { x: 'GW/2', y: 'GH * 0.96', anchorX: 0.5, anchorY: 1 }
```

### Variables

A **variable** is a name with a value you can change after the movie is built: the language of a title, a brand colour, an offset, the screen size. Declare them once in `movie.init`; the composition reads them by name.

```ts
await movie.init({
  vars: { title: 'NORD', accent: '#e5399a', shift: 0 },           // a number or a string; no booleans (write 0 / 1)
  composition: { layers: [
    { type: 'shape', shape: 'rect', width: 'GW', height: 'GH', initial: { x: 'GW/2', y: 'GH/2', fill: '{accent}' } },
    { type: 'text', text: '{title}', initial: { x: 'W/2 + shift', y: 'H/2' } },
  ] },
});
await movie.setVars({ title: 'SÜD', shift: 40 });                 // builds the composition again, at the same frame
```

| Where | How it reads a variable |
| --- | --- |
| a numeric expression (`x`, `scale`, `width`, `fontSize` … any value that takes an [expression](#expressions)) | the **name**, like `W` or `GW`: `'W/2 + shift'`. Only number variables. |
| any string anywhere in the composition (`text`, a colour, `asset`, a layer `name`, nested layers) | **`{name}`**: `'{title}'`, `'#{hex}'`, `'{lang}-logo'`. The text is replaced before the layer is built. A `{name}` that was not declared stays as written (`{value}` is the [counter](#counters-value) of a text layer, so it is also a name no variable can take). `$` is not used: it is a price (`'$5'`). |

Rules, all checked when the movie is built (each warning says what to change):
- A name is letters, digits and `_`, not starting with a digit. These are **reserved** and are refused: `w h W H GW GH t d T contain cover value`, every expression function (`min max abs … step rand noise lerp clamp smoothstep mod`) and `PI`.
- A variable that nothing reads (no `{name}` in a string, no use in an expression) is said: it is usually a typo on one side. A `{name}` that was not declared says the declared name it looks like.
- Values are read **when the composition is built**, once (not every frame). `at` and `duration` are plain numbers, so a variable moves values, not timing; to change the structure in time, call `movie.rebuild({ composition })` with a composition made by your own function.
- `setVars` of a name that was not declared is ignored with a did-you-mean; `setVars` of the values it already has does nothing.
- Everything is built again, the playhead stays at the same frame, a playing movie keeps playing, and the sound is mixed again **only if** the sound changed. See [`movie.rebuild`](api.md#movie-variables-and-rebuilding-vars-setvars-resize-rebuild).
- A video file is a function of the script **and** the variables: `pixi-effects render page.html --var title=SÜD --var shift=40`, `check --size 1920x1080,1080x1920` (a contact sheet per size).
- Layout that should follow the screen size uses `W` / `H` / `GW` / `GH`, not pixels: after `movie.resize(w, h)` they are the new size.

---

## Stops (presentations)

`composition.stops` says where a presentation pauses: seconds, or `{ at, page?, notes?, advance?, pdf? }` (see [Presentations in the API reference](api.md#presentations-stops-and-pixi-effectspresent)). A stop with `page` begins a page (a name, or `true`), the others are steps of it; with no `page` anywhere each stop is a page. `movie.play()` ignores them; the `Controller` shows marks on the seek bar and its play button plays to the next stop (`pauseAtStops: false` plays through), and `next(movie)` (from `pixi-effects/present`) pauses on them (so does the deprecated `Presenter`, removed in 2.0). **`pdf: true` / `pdf: false`** on a stop chooses which moment stands for a page in a PDF: `true` = this stop is the page's picture, `false` = never use it (default: the page's last stop). Use it when the last stop is mid-exit. [`deck()`](#deck) builds the whole thing from pages.

## Transitions

A composition can declare scene-to-scene `transitions` that compress paired keyframes into a single line and add visual effects (mask wipes, iris reveals) that aren't expressible at the keyframe level.

```ts
{
  layers: [
    { type: 'video', name: 'A', asset: 'a', at: 0, duration: 5 },
    { type: 'video', name: 'B', asset: 'b', at: 4, duration: 5 },
  ],
  transitions: [
    { kind: 'crossfade', from: 'A', to: 'B', at: 4, duration: 1, ease: 'sine.inOut' },
  ],
}
```

Common fields (`TransitionCommon`):

| Field      | Type    | Notes                                                                                  |
| ---------- | ------- | -------------------------------------------------------------------------------------- |
| `from`     | string  | sibling sequence's `name`. Must exist in the same composition.                         |
| `to`       | string  | sibling sequence's `name`. Must be declared **after** `from` in `layers[]`.         |
| `at`       | number  | start of the transition, in the **parent composition's** time (like a sequence's `at`, not sequence-local); negative = back from the parent's end. |
| `duration` | number  | seconds, must be > 0.                                                                  |
| `ease`     | string? | Ease name. Default `'none'` (linear).                                           |

Validation runs at composition build time. Errors throw with the offending `transitions[<index>]` quoted in the message: missing names, `to` before `from`, transition window outside either sequence's lifespan, duplicate use of one sequence as `from`, `from === to`, `duration <= 0`.

### `crossfade`

Alpha cross-dissolve. `from` fades to `alpha: 0`, `to` starts at `alpha: 0` and fades to `1`, both over `[at, at + duration]`. **It is not a linear mix of the two pictures:** `to` is laid over a fading `from`, so over black the middle is darker (a red `from` and a blue `to` at the half way are (64, 0, 127), not (128, 0, 127)). A composition fades as one picture: its own background does not show through its top layers while it fades. Pinned by `tests/films/transition-under-matte`.

```ts
{ kind: 'crossfade', from: 'A', to: 'B', at: 4, duration: 1, ease: 'sine.inOut' }
```

If `to` already has an explicit `initial.alpha` (other than 0), the expander throws — remove the manual setting.

### `wipe`

A directional reveal. `to` is masked by a soft edge that travels across the screen: at progress 0 nothing of `to` shows, at 1 nothing of `from`, and the edge travels the whole width as the progress goes from 0 to 1; `from` is cut away hard where `to` is fully revealed.

```ts
{
  kind: 'wipe', from: 'A', to: 'B', at: 4, duration: 1,
  direction: 'left' | 'right' | 'up' | 'down',
  softness: 0.04,     // 0..1 edge softness (default 0.02)
}
```

`direction` is the direction the wipe edge travels — `'left'` means the edge moves leftward across the canvas, exposing B starting from the right side. Mirror that for `'right'` / `'up'` / `'down'`.

### `iris`

A circular reveal centered on the canvas.

```ts
{
  kind: 'iris', from: 'A', to: 'B', at: 4, duration: 1,
  mode: 'in',         // default — B opens up from a point. 'out' = A closes down to a point.
  softness: 0.03,     // 0..1 edge softness (default 0.02)
}
```

`mode: 'in'` (default): B emerges from the center and grows outward.
`mode: 'out'`: A disappears from the outside in, exposing B.

### `slide`

Both layers slide together; the new scene comes in from the opposite side.

```ts
{
  kind: 'slide', from: 'A', to: 'B', at: 4, duration: 1,
  direction: 'left' | 'right' | 'up' | 'down',
}
```

`direction` is the direction of motion. `'left'` means A slides off to the left and B enters from the right.

The slide macro reads each sequence's existing `initial.x` / `initial.y` (if any) and treats it as the natural resting position. `B` is shifted off-screen by ±W or ±H from that position and slides back to it; `A` slides from its position to off-screen on the opposite side. So a centered text with `initial: { x: 'GW/2', anchorX: 0.5 }` ends the slide centered, not at `x: 0`.

If you've manually keyframed `x` / `y` on `A` or `B`, the slide expansion appends new keyframes alongside — your existing motion is not overwritten. Behavior with conflicting motion is the user's responsibility.

### `dip`

"Dip through": A fades out across the first half of the window and B fades in across the second half. The visible color during the dip is whatever sits behind A and B — set `Movie.background` (or place a persistent layer beneath them) for dip-to-black / dip-to-white / dip-to-color.

```ts
{ kind: 'dip', from: 'A', to: 'B', at: 4, duration: 1, ease: 'sine.inOut' }
```

If `to` already has a non-zero `initial.alpha`, the expander throws — remove the manual setting.

### `zoom`

A scaled punch-in / punch-out. By default `B` opens up: it starts large and zooms back to scale 1 while fading in; `A` simply fades. With `mode: 'out'` it's the opposite — `A` zooms outward as it fades, and `B` fades in at scale 1.

```ts
{
  kind: 'zoom', from: 'A', to: 'B', at: 4, duration: 1,
  mode: 'in',          // default — B opens up. 'out' = A closes outward.
  fromScale: 4,        // starting scale of the zoomed sequence (default 4)
  ease: 'power2.out',
}
```

### `dissolve`

A noise reveal driven by deterministic 2D Perlin noise (`from` loses exactly the pixels `to` reveals: the same noise, a hard cutoff, like wipe and iris). Pixels with a low noise value reveal first; as `uProgress` advances, more pixels reveal. At the default `scale` of 30 it reads as large blotches (about 40 px each), not as grain: `scale: 200` or more gives a fine grain. The same `seed` always produces the same dissolve pattern, so a render is bit-exact reproducible.

```ts
{
  kind: 'dissolve', from: 'A', to: 'B', at: 4, duration: 1,
  scale: 30,         // pattern frequency (higher = finer grain). Default 30.
  seed: 0,           // pattern offset. Different seeds → different reveal patterns.
  softness: 0.05,    // edge softness within each chunk. Default 0.05.
}
```

### `luma`

A wipe that follows a **brightness map** (After Effects' Gradient Wipe): the dark parts of the map change first, the light parts last. `to` appears through a soft edge; `from` holds until `to` has covered it (a hard cutoff, as `wipe` and `iris` do).

```ts
{
  kind: 'luma', from: 'A', to: 'B', at: 4, duration: 1,
  map: 'radial',     // 'linear' (left to right, default), 'diagonal', 'radial' (from the middle, a circle on screen),
                     // or the name of a grayscale image asset (dark parts change first)
  softness: 0.1,     // width of the soft band, in brightness units (0..1). Default 0.1.
  invert: false,     // true = reverse the map (light parts first)
}
```

The three built-in maps need no image (they are computed on the GPU from the position on screen). A `map` name that is neither a built-in nor a loaded asset warns once (with the likely name) and wipes as if the map were white. The map covers the whole composition, so give it the composition's aspect ratio.

---

## Filters

> **`filterArea`** (on any layer) is a rectangle in the layer's **own** coordinates — origin = its local origin, e.g. a circle's centre — that widens the area a filter may draw into. Without it a blur or glow is clipped to the layer's bounding box: `filterArea: { x: -(r + 260), y: -(r + 260), width: 2 * (r + 260), height: 2 * (r + 260) }` for a circle of radius `r` blurred by up to 260 px. `threeD` layers add the filters' padding automatically.

Filters are named, ordered, and per-sequence. Animate parameters via `'filters.<name>.<param>'` keyframe paths.

### `chromaKey`

Removes a key color from the source. Works on video, image, or composition layers.

```ts
{
  name: 'k',
  type: 'chromaKey',
  keyColor?: string | [number, number, number],  // hex '#00ff00' or RGB 0..1; default green
  threshold?: number,        // default 0.4 — distance from key color counted as transparent
  smoothing?: number,        // default 0.1 — softness of the cutoff edge
  spill?: number,            // default 0.2 — green-tint suppression
}
```

Animatable: `threshold`, `smoothing`, `spill`. `keyColor` is set at build time.

### Named filters (`{ type: 'glow', … }`)

**Which ones to use.** A filter works on a layer's own pixels (a glow around the letters, an outline, a shadow), which a `shader` layer cannot do (it draws new content). The 38 named filters that come from `pixi-filters` are not equally trustworthy: `tests/tools/filterSweep.test.ts` draws these on WebGPU (the default backend) and on WebGL and requires that each one shows and looks the same: **`glow`, `outline`, `dropShadow`, `bevel`, `bloom`, `pixelate`, `crt`, `rgbSplit`, `dot`, `radialBlur`, `glitch`** (`grain`, `warp` and `blur` are this library's or PixiJS's own). Reach for these first. The others are not tested on both backends; measured differences: `multiColorReplace` draws the whole picture black on WebGPU (use `colorReplace`), `kawaseBlur` blurs far less on WebGPU (use `blur`), `advancedBloom` is sharper on WebGPU (use `bloom`), `ascii` shows stripes on WebGPU. A filter only shows along the edges of a layer's own picture: on a full-bleed opaque layer `glow` and `outline` have nothing to follow, so put them on the shapes and text. `radialBlur` did nothing on WebGPU before 0.34 (an upstream i32 / f32 mismatch, worked around).

A filter by name, as plain data. `type` is the filter's class name without `Filter`, in camelCase (case does not matter), and every other key is that filter's own option. No import, and the layer stays JSON:

```ts
{ type: 'text', text: 'NEON', style: { fontSize: 140, fill: '#fff' }, initial: { x: 'GW/2', y: 'GH/2', anchorX: 0.5, anchorY: 0.5 },
  filters: [{ type: 'glow', name: 'halo', outerStrength: 0, color: '#ff4d9d', distance: 20 }],
  keyframes: [{ at: 0, to: { 'filters.halo.outerStrength': 6 }, duration: 1 }] }       // animate any scalar option by name
```

Name a filter (`name: 'halo'`) to animate it with `'filters.halo.<option>'`. `blur`, `noise`, `alpha`, `colorMatrix` and `grain` need no extra package (`grain` is this library's own). All the others come from the **`pixi-filters`** package, which is loaded the first time a layer uses one (add `"pixi-filters": "https://esm.sh/pixi-filters@6.1.5?external=pixi.js"` to the import map, or `npm i pixi-filters`; `skills/pixi-effects/template.html` already has it). A misspelt type says what you probably meant. Rendering and exporting were verified in a real browser for 40 of them (`tests/films/named-filters.html` and `named-filters-2.html`); `colorMap` and `simpleLightmap` need a texture, which JSON cannot hold, so use `custom` for those two:

| `type` | Options (the useful ones) | What it does |
|---|---|---|
| `blur` | `strength`, `quality` | Gaussian blur (pixi.js) |
| `noise` | `noise` (0–1), `seed` | Uniform noise (pixi.js): one frozen pattern (`seed` 0.5 unless you give it: the same grain on every load; animate `seed` for a grain that moves), the same strength at every tone, it lifts blacks. For film grain use `grain` |
| `grain` | `amount` (0.08: the standard deviation at mid-grey, of full scale), `size` (px, 1.5), `seed` (0), `fps` (24: new grain this many times a second, 0 = still), `color` (0 = luminance only, 1 = per channel), `loop` (`true`: the pattern starts again after the movie's length, so a clip made to loop has no jump in its grain at the seam; `{ duration: 10 }`: after 10 s; `duration × fps` must be a whole number of grain frames, e.g. 10 s at 24 fps, or it warns) | Film grain: seeded, new every 1/`fps` s, weighted to the mid-tones (it fades out toward black and white: blacks are not lifted, the mean brightness does not move), an integer hash so every GPU draws the same grain pattern (the 8-bit values agree to within 1/255). The grain is anchored to the filter's own frame: on a layer it moves with the layer, on the root it is fixed to the picture. On a layer or on the root `composition.filters`. A static pattern is `fps: 0`. Keyframe it by name: `'filters.g.amount'`. Grain eats video bitrate (see pitfall 119 in `skills/pixi-effects/reference/pitfalls.md`) |
| `alpha` | `alpha` | Whole-layer opacity (pixi.js) |
| `colorMatrix` | `preset`: `'sepia' 'grayscale' 'negative' 'polaroid' 'technicolor' 'vintage' 'kodachrome' 'browni'`, or `matrix` (20 numbers) | Colour grade (pixi.js) |
| `adjustment` | `gamma contrast saturation brightness red green blue alpha` (1 = unchanged) | Colour grading |
| `hslAdjustment` | `hue` (degrees) `saturation lightness colorize alpha` | Hue shift |
| `grayscale` | – | Black and white |
| `glow` | `distance outerStrength innerStrength color alpha quality knockout` | Glow around the shape |
| `dropShadow` | `offset: { x, y }` `blur alpha color shadowOnly` | Shadow |
| `outline` | `thickness color alpha quality knockout` | Stroke around the shape |
| `pixelate` | `size` (a number, or `[w, h]`); animate `sizeX` / `sizeY` | Mosaic |
| `crt` | `curvature lineWidth lineContrast noise vignetting vignettingAlpha time` | Old monitor |
| `rgbSplit` | `red green blue` (each `{ x, y }` offset) | Chromatic aberration |
| `oldFilm` | `sepia noise scratch scratchDensity vignetting seed` | Aged film |
| `glitch` | `slices offset direction seed average` | Digital glitch. The slices are cut from `seed` and `slices`: the same on every load and seek (another `seed`, other slices) |
| `warp` | `kind: 'wave' \| 'haze'`, `strength` (max shift, px, 6), `scale` (wavelength or cell size, px, 80), `speed` (0.5), `angle` (degrees: the way a wave travels, 0), `seed` (`haze`) | Bends the picture: a travelling wave (flags, water) or drifting noise (heat haze). This library's own, time-driven |
| `bulgePinch` | `center radius strength` (`center`: 0–1 of the layer) | Bulge (+) / pinch (−) |
| `twist` | `radius angle offset: { x, y }` | Swirl |
| `zoomBlur` | `strength center innerRadius radius` | Radial zoom streaks |
| `kawaseBlur` | `strength quality` | Cheap, wide blur |
| `radialBlur` / `motionBlur` | `angle center radius` / `velocity kernelSize` | Spin / directional blur |
| `emboss` | `strength` | Relief |
| `ascii` | `size color replaceColor` | Text-art |
| `colorOverlay` | `color alpha` | Tint over everything |
| `advancedBloom` / `bloom` | `threshold bloomScale brightness blur` | Bloom |
| `bevel` | `thickness rotation lightColor lightAlpha shadowColor shadowAlpha` | Raised edge |
| `dot` / `crossHatch` | `scale angle grayscale` / – | Halftone / hatching |
| `godray` | `angle gain lacunarity alpha parallel time` | Light shafts (animate `time`) |
| `reflection` | `mirror boundary amplitude waveLength alpha time` (ranges are `[start, end]`) | Water reflection |
| `simplexNoise` | `strength scale offset` | Cloudy noise over the layer |
| `colorGradient` | `gradientType: 'linear' 'radial' 'conic'` (the filter's own option is `type`, which the DSL uses), `stops: [{ offset, color, alpha }]`, `angle` | A gradient laid over the layer |
| `colorReplace` / `multiColorReplace` | `originalColor targetColor tolerance` / `replacements: [[from, to], …] tolerance` | Swap colours |
| `convolution` | `matrix` (9 numbers), `width height` | Sharpen, edge detect |
| `tiltShift` / `tiltShiftAxis` | `blur gradientBlur start end` (canvas pixels) | Miniature blur |
| `shockwave` | `center amplitude wavelength brightness speed radius time` (animate `time` 0 → 1) | A ripple from a point |
| `backdropBlur` | `strength` | Blurs what is BEHIND the layer, so alone it shows nothing |
| the rest of pixi-filters (`colorMap`, `simpleLightmap`) | need a texture: `{ type: 'custom' }` | see the [pixi-filters docs](https://pixijs.io/filters/docs/) |

Gotchas, all measured:

- **Distortion:** `warp` (`wave`: a flag or the surface of water, `haze`: heat shimmer; moves with the frame's time, no keyframes needed, and pads the layer by `strength` so a shifted edge is not cut), `twist` (a swirl), `bulgePinch` (a lens), `shockwave` (a ring that spreads), `rgbSplit` (colour fringes), `glitch` (slices). `warp`'s time is the time of the frame (inside a time-remapped composition, that composition's clock), `speed: 0` stands still, `strength` is in px and is capped at 200. It bends the layer's picture; to draw something that does not exist yet, use a `shader` layer.
- **`bulgePinch.center` is a fraction of the filtered layer, not pixels** (measured): `{ x: 0.5, y: 0.5 }` is the layer's middle and `{ x: 0.7, y: 0.7 }` is a bit down and to the right of it, and it can be animated (`filters.bp.center.x`, 0 to 1). A pixel value such as `{ x: 900, y: 500 }` puts the bulge far outside the layer and nothing shows (it warns).
- **The other centres and offsets are in canvas pixels, not the layer's:** `twist.offset`, `zoomBlur.center`, `radialBlur.center`, `shockwave.center` default to the canvas's top-left corner, so a layer in the middle looks unaffected. Put the centre on the layer: `{ type: 'twist', offset: { x: 640, y: 360 } }` for a layer centred on a 1280×720 canvas.
- **A filter works inside the layer's bounds.** Glow, dropShadow, outline and blur draw outside it and are clipped unless you widen the area (`filterArea: { x: -24, y: -24, width: w + 48, height: h + 48 }`, in the layer's own coordinates). Do not widen it for `grayscale`, `oldFilm` or other filters that paint the whole area: they fill the extra margin with black.
- **Animate scalars by name** (`'filters.halo.outerStrength'`). Options that are points (`rgbSplit.red`, `dropShadow.offset`) are animated one leaf at a time: `'filters.<name>.red.x'` / `'filters.<name>.red.y'` tween like any number (the whole point `red: { x, y }` as a keyframe value switches at its keyframe and does not tween; a path that leads nowhere is warned about once and ignored). `pixelate` animates through `sizeX` / `sizeY`, not `size`.
- `shockwave` and `godray` are driven by `time` (a still frame at `time: 0` looks like nothing): animate it. `radialBlur`, `shockwave` and `tiltShift` positions are canvas pixels too.
- Some filters take their value as one argument; the DSL hides that (`{ type: 'pixelate', size: 8 }`, `{ type: 'emboss', strength: 6 }`).

### `custom`

Escape hatch for any PIXI `Filter` instance — including PIXI's own built-ins (`BlurFilter`, `ColorMatrixFilter`, `NoiseFilter`, etc.), [pixi-filters](https://github.com/pixijs/filters), community packages, or your own `Filter` subclass. The instance is used as-is; animation works the same way as for `chromaKey` as long as the filter has writable scalar properties at the addressed paths.

```ts
import { BlurFilter } from 'pixi.js';
import { GlowFilter, OldFilmFilter } from 'pixi-filters';

{
  type: 'image',
  asset: 'photo',
  filters: [
    { type: 'custom', name: 'b',    filter: new BlurFilter({ strength: 0 }) },
    { type: 'custom', name: 'glow', filter: new GlowFilter({ outerStrength: 1, color: 0xffaa00 }) },
    { type: 'custom', name: 'film', filter: new OldFilmFilter() },
  ],
  keyframes: [
    { at: 1,    to: { 'filters.b.strength': 8 },          duration: 0.5 },
    { at: 2,    to: { 'filters.glow.outerStrength': 4 },  duration: 1 },
    { at: -0.5, to: { 'filters.film.noise': 0 },          duration: 0.5 },
  ],
}
```

Notes:

- `filter` must be a `Filter` instance (constructor must have run on the consumer side).
- A dotted key (`'filters.s.red.x'`) is a path into the filter: the leaf of the point is written in place, which `pixi-filters` reads when it draws (checked on `RGBSplitFilter` in a real browser, `tests/tools/pointOptions.test.ts`). Before 0.32 such a key was written as a property literally named `red.x` and nothing moved.
- Without a `name`, the filter still applies but cannot be addressed via `filters.<name>.<prop>` keyframe paths.

Notes:

- `filter` must be a PIXI `Filter` instance (constructor must have run on the consumer side). Plain object literals throw.
- Use `custom` for a filter that has no name above (a community filter, or your own `Filter`). For everything in pixi.js and `pixi-filters`, prefer the named form.
- Without a `name`, the filter still applies but cannot be addressed via `filters.<name>.<prop>` keyframe paths.

---

## Presets

Presets are pure helpers that return a ready-to-use `LayerSpec`. They expand into the existing keyframe / initial primitives — no engine surgery — so anything you can do with a preset you can also write by hand.

### `kenBurns`

Per-image motion preset for slideshows. Returns an `ImageLayerSpec`; drop the result straight into `layers[]`. Pair with `crossfade` / `dip` etc. transitions for the cuts between images — `kenBurns` itself emits no fade.

```ts
import { kenBurns } from 'pixi-effects';

layers: [
  kenBurns({ asset: 'photo1', name: 'p1', at: 0,  duration: 6, motion: 'scale',    origin: [0.25, 0.25], zoom: 1.2 }),
  kenBurns({ asset: 'photo2', name: 'p2', at: 5,  duration: 6, motion: 'rotation', angle: 6 }),
  kenBurns({ asset: 'photo3', name: 'p3', at: 10, duration: 6, motion: 'position', from: [0, 0], to: [1, 1] }),
  kenBurns({ asset: 'photo4', name: 'p4', at: 15, duration: 6, motion: 'still' }),
],
```

The image is centred on the canvas; `fit` (default `'cover'`) controls how the texture is scaled to fill. The fitted scale is computed at runtime from the texture's intrinsic size, so you don't pass `imageWidth` / `imageHeight`.

#### Common fields

| Field      | Type                  | Notes                                                                                |
| ---------- | --------------------- | ------------------------------------------------------------------------------------ |
| `asset`    | string                | image asset name (registered via `Movie.init({ assets })`)                           |
| `duration` | number                | seconds of animation (required)                                                      |
| `name?`    | string                | sequence name so transitions can reference it                                        |
| `at?`      | number \| string      | start time, parent-relative seconds; or a moment: `'host@in'`, `'title@end + 0.2'`, `'@drop'` (see [Markers](#markers-moments-by-name-markers-at-hostin)) |
| `fit?`     | `'cover'` \| `'contain'` | how the texture fills the canvas. Default `'cover'`.                              |
| `ease?`    | string                | Ease name. Default `'sine.inOut'`.                                            |

#### `motion: 'still'`

Image sits at the canvas centre, fitted but unanimated. Useful as a stable "rest" in between motion-heavy frames.

#### `motion: 'scale'`

Zoom in or out around an arbitrary 9-point pivot.

| Field        | Type                       | Notes                                                                                       |
| ------------ | -------------------------- | ------------------------------------------------------------------------------------------- |
| `origin?`    | `[number, number]`         | pivot in [0..1] image coords. Default `[0.5, 0.5]` (centre). The original convention uses the 9-point grid `0.25 / 0.5 / 0.75`. |
| `zoom?`      | number                     | zoom factor relative to the fitted base. Default `1.15`.                                    |
| `direction?` | `'in'` \| `'out'`          | `'in'`: 1 → zoom (default). `'out'`: zoom → 1.                                              |

The pivot point stays pinned at its world position; the rest of the image grows / shrinks around it. This is the "focal-point" zoom you want for ken-burns slideshows — the eye anchors on the pivot while the surrounding pixels move.

#### `motion: 'rotation'`

Gentle rotation while keeping the image filling the canvas.

| Field        | Type                                | Notes                                                                                       |
| ------------ | ----------------------------------- | ------------------------------------------------------------------------------------------- |
| `angle?`     | number                              | total rotation in degrees. Default `8`. Capped at 30.                                       |
| `direction?` | `'cw'` \| `'ccw'` \| `'through'`    | `'cw'` (default) = 0 → +angle. `'ccw'` = 0 → −angle. `'through'` = −angle/2 → +angle/2.     |

The scale is over-set so the rotated bounding box still covers the canvas — no background gaps as the image tilts.

#### `motion: 'position'`

Pan the image between two points within its over-scaled bounds.

| Field   | Type                | Notes                                                                                  |
| ------- | ------------------- | -------------------------------------------------------------------------------------- |
| `from?` | `[number, number]`  | start position in [0..1] of the over-scaled bounds. Default `[0.25, 0.25]`.            |
| `to?`   | `[number, number]`  | end position. Default `[0.75, 0.75]`.                                                  |
| `zoom?` | number              | over-scale factor (must be > 1 for any pan to be visible). Default `1.15`.             |

`[0, 0]` looks at the top-left of the image; `[1, 1]` looks at the bottom-right. The default pans diagonally across the upper-left and lower-right quarters of the over-scaled image (matches the Yajima-Motion preset).

### `orbit`

A camera that circles a point. There is no per-frame expression in the DSL, so the circle is sampled into short linear keyframes (one per 0.1 s; the easing is applied to the angle). Returns a `camera` layer for `layers[]`.

```ts
import { orbit } from 'pixi-effects';

layers: [
  orbit({ duration: 6, degrees: 40 }),                                   // ±20° around the middle of the movie, whatever its size
  // …threeD layers…
]
```

| Option | Notes |
|---|---|
| `duration`, `degrees` | required. `degrees` is the total sweep (negative = the other way) |
| `startAngle` | start angle in degrees; default `-degrees / 2` (0 = straight in front of the centre) |
| `radius` | distance from the centre; default = the default camera distance for the movie's height and `fov`, so `z = 0` is 1:1 at angle 0 |
| `center` | `[x, y]` to circle and look at; default the middle of the movie (`W/2`, `H/2`: the camera's values are expressions of the movie's size) |
| `fov`, `ease`, `at`, `name`, `samplesPerSecond` | `ease` default `'sine.inOut'` |

`z` is specified, so it stops following `fov`; for an orbit **plus** a dolly zoom give `dollyZoom: { from, to }`.

### `wiggle`

A seeded shake as keyframes (an expression cannot change over time, so it is baked into ordinary keyframes): drift, hand-held camera, a flickering light.

```ts
import { wiggle } from 'pixi-effects';

{ type: 'text', text: 'hi', at: 0, duration: 6, initial: { x: 'GW/2', y: 'GH/2' },
  keyframes: [
    ...wiggle({ duration: 6, freq: 4, seed: 3, props: { x: { around: 'GW/2', amp: 6 }, rotation: { around: 0, amp: 1.5 } } }),
  ] }
```

| Option | Type | Notes |
| ------ | ---- | ----- |
| `duration` | number | seconds; required |
| `props` | `{ [prop]: { around, amp } }` | each property moves on its own (x and y are not in lockstep). `around` is the resting value: a number or an expression; the shake starts and ends there. `amp` is how far it strays. Any animatable name works (`rotation`, `scale`, `alpha`, `'filters.blur.blur'`). |
| `at` | number | start, seconds from the start of the layer (default 0) |
| `freq` | number | new random targets per second (default 3 drifts; 8 and up shakes) |
| `seed` | number | another seed is another take (default 0) |
| `ease` | string | between targets (default `'sine.inOut'`; `'none'` gives jittery straight lines) |

It returns `Keyframe[]`: spread it into `keyframes`, next to others. Do not put another keyframe on the same property during the wiggle.

### `particles`

Particles as plain layers: a burst, a fountain, snow, confetti, sparks. Each particle is a layer with its own **seeded** start, launch angle and speed, size, colour and life, and a path baked into keyframes, so playback, seeking and export agree; it exists only while it is alive. Spread the result into `layers`.

```ts
import { particles } from 'pixi-effects';

...particles({ count: 240, at: 2, life: [1.2, 2], area: { x: 640, y: 330 }, speed: [40, 520], gravity: 220, drag: 1.1,
               size: [4, 8], scale: [1, 0.3], colors: ['#ffd166', '#ff6b9d', '#4cc9f0'], fade: { out: 0.7 }, blendMode: 'add' })   // a burst of sparks
```

| Option | Notes |
| ------ | ----- |
| `count`, `life` | required: how many, and how long each lives (a number or `[min, max]` seconds) |
| `area` | required: `{ x, y }` is the centre they start from; add `width` / `height` to spread over a box (snow: `{ x: 640, y: -20, width: 1400 }`) |
| `at`, `emit` | the first birth, and the seconds over which births are spread (`0`, the default, is a burst) |
| `angle`, `speed` | launch direction (degrees: 0 right, 90 down, −90 up; default `[0, 360]`) and speed (px/s; default `[100, 300]`) |
| `gravity`, `wind`, `drag` | accelerations (px/s², down and sideways) and air drag per second |
| `sway` | `{ amp, freq }`: a smooth side-to-side wobble (snow, leaves, embers) |
| `size`, `scale`, `fade` | radius (default `[3, 6]`), scale over the life (`[1, 0]` shrinks away), alpha ramps `{ in, out }` in seconds |
| `colors`, `shape` | fill colours picked per particle; `'circle'` (default), `'rect'` (square) or `'star'` |
| `spin` | degrees per second (they also start at a random angle) |
| `blendMode` | `'add'` makes overlaps glow |
| `template` | any layer (an image, a text) used for every particle instead of a shape; its keyframes are kept |
| `seed`, `name` | another seed is another burst; layers are named `<name>-0`, `<name>-1`, … |
| `samplesPerSecond` | samples of a curved path a second (default 20; straight between samples); a path with no gravity, wind, drag or sway is one straight tween |

It throws, with the fix, when it would bake an absurd number of keyframes: lower `count`, `life` or `samplesPerSecond`. Particles are real layers (names like `burst1-0`), so `inspect` and the timeline list them, grouped as one family.

### `cameraPath`

A camera flight as keyframes for `x`, `y`, `z`, `lookAtX`, `lookAtY` and `lookAtZ`: a route through `[x, y, z]` points, walked by arc length (an even speed whatever the curve) and sampled once per frame.

```ts
import { cameraPath, wiggle } from 'pixi-effects';

{ type: 'camera', keyframes: [
  ...cameraPath({ points: [[640, 360, 2200], [690, 330, 900], [640, 360, -3000]], duration: 7, ease: 'power2.in', samplesPerSecond: 30 }),
  ...wiggle({ duration: 7, freq: 9, props: { offsetX: { around: 0, amp: 5 }, offsetY: { around: 0, amp: 3 } } }),      // a handheld shake on the offsets
] }
```

| Option | Notes |
| ------ | ----- |
| `points` | `[[x, y, z], …]`, at least two, the route in order |
| `duration` | seconds; required |
| `at` | start, seconds from the start of the camera layer (default 0) |
| `ease` | Ease for the progress along the route (default `'none'`: constant speed; `'power2.in'` an accelerating rush) |
| `look` | `'ahead'` (default: face where it flies) or a fixed `[x, y, z]` |
| `lookAhead` | with `'ahead'`: how far ahead, as a fraction 0–1 of the route (default 0.08); past the end it continues along the last direction |
| `smooth` | `true` (default): a smooth curve through the points (Catmull-Rom); `false`: straight lines |
| `from` / `to` | fractions 0–1 of the route to start and stop at (default 0 → 1; `from: 1, to: 0` flies it backwards) |
| `samplesPerSecond` | samples a second, straight between them (not a stepped look: that is a composition's `frameRate`): your movie's frame rate puts the layer exactly on the path at every frame (default 30) |

Layers the camera passes take `hideBehindCamera: true`. The recipe `camera-fly-through` in `skills/pixi-effects/reference/recipes.md` is a whole corridor.

### `followPath`

A layer travelling along an SVG path, as keyframes for `x` and `y` (and `rotation`). The layer's own `x` / `y` are the points of the path (give shapes their centre there, and text `anchorX: 0.5, anchorY: 0.5`). The path is walked by arc length, so the speed is even whatever the curve, and sampled once per frame as short straight steps: set `frameRate` to the movie's and the layer is exactly on the path at every frame.

```ts
import { followPath } from 'pixi-effects';

{ type: 'shape', shape: 'polygon', points: [[-18, -12], [18, 0], [-18, 12]], at: 0.5, duration: 4,
  initial: { fill: '#ffd166' },
  keyframes: followPath({ d: 'M 120 560 C 360 120 920 120 1160 560', duration: 4, ease: 'power2.inOut', orient: true, samplesPerSecond: 30 }) }
```

| Option | Notes |
| ------ | ----- |
| `d` | the route: SVG path data in canvas coordinates; several sub-paths are walked in order; a closed one comes back to its start |
| `duration` | seconds; required |
| `at` | start, seconds from the start of the layer (default 0): give the layer its own `at` so it is not drawn at the origin before the trip |
| `ease` | Ease for the progress along the path (default `'none'`: constant speed) |
| `from` / `to` | fractions 0–1 of the path to start and stop at (default 0 → 1; `from: 1, to: 0` goes backwards) |
| `orient` / `rotate` | `orient: true` also keyframes `rotation` (degrees) to face the way it is going, without ever jumping by a turn; `rotate` adds an offset (`-90` for an image that points up) |
| `samplesPerSecond` | samples a second, straight between them (default 30) |

It returns `Keyframe[]`: spread it next to other keyframes, but not another `x`, `y` or `rotation` during the trip.

### `react`

Keyframes that follow a sound: `base + amount × level`, sampled once per frame from an envelope. Analyse the sound first (`await audioEnvelope(url)`, or `bpmEnvelope(bpm, { duration })` with no file), then:

```ts
import { audioEnvelope, react } from 'pixi-effects';

const env = await audioEnvelope('music.mp3', { frameRate: 30 });
{ type: 'shape', shape: 'circle', radius: 120, initial: { x: 640, y: 360 },
  keyframes: react(env, { duration: 12, props: {
    scale: { base: 1, amount: 0.4, band: 'bass', attack: 0.02, release: 0.2 },     // swells with the low end, falls back slowly
    alpha: { base: 0.5, amount: 0.5, beats: true, decay: 0.15 },                    // flashes on every beat
  } }) }
```

See [the API reference](api.md#audio-reactive-audioenvelope-react-bpmenvelope) for the options. A bar equaliser is one layer per band with `height: { base: 6, amount: 220, band: 'b7' }`.

### `deck`

A deck of pages as one movie, played stop to stop by the `Controller` (`import { deck } from 'pixi-effects/present'`; the fullscreen `Presenter` is deprecated, removed in 2.0). Each page is a nested composition laid out after the one before (so its layers are written in the page's own time), the stops come from the pages, and an optional `transition` joins them with the existing transitions.

```ts
import { deck } from 'pixi-effects/present';

await movie.init({ canvas, width: 1280, height: 720, frameRate: 30, ...deck({
  transition: { kind: 'slide', direction: 'left', duration: 0.6, ease: 'power3.inOut' },
  pages: [
    { name: 'Hello', duration: 3.2, stops: [2.6], layers: [ /* the title, at: 0 = the start of the page */ ] },
    { name: 'Why',   duration: 5.2, stops: [1.5, 3.0, 4.6], layers: [ /* three bullets, each starting at the previous stop */ ] },
  ],
}) });
```

| Option | Notes |
| ------ | ----- |
| `pages[]` | required: `{ name?, duration, layers, stops?, notes?, advance?, initial?, keyframes?, filters?, … }` |
| `page.duration` | seconds; **a page should last its last stop plus the transition** (after the last stop the next press plays the rest of the page and the slide) |
| `page.stops` | page-local times, or `{ at, pdf? }`: the first is the page settled, the others are steps (a bullet, a growing chart: **a step is a layer that starts at the previous stop and ends at this one**). Default: where the transition begins (the end for the last page) |
| `page.notes`, `page.advance` | notes stay on the page's first stop; `advance` (seconds) on its last |
| `transition` | `{ kind, duration, … }`: any [transition](#transitions) without `from` / `to` / `at`; the next page starts `duration` seconds early and the transition plays across the overlap. It must be shorter than every page |
| movie options | `width`, `height`, `frameRate`, `background`, `canvas`, `assets`, `poster`, `motionBlur`, `loader` pass through |

It returns `{ duration, composition: { layers, transitions?, stops }, …your movie options }`, ready to spread into `movie.init`. The page layers are named `page-1`, `page-2`, …

### `stagger`

Delays for a wave of items, in the style of GSAP's `stagger`. Pure and seeded, so playback and export agree.

```ts
import { stagger } from 'pixi-effects';

const d = stagger(6, { each: 0.08 });                      // [0, 0.08, 0.16, 0.24, 0.32, 0.4]  -> `at: 1 + d[i]`
const letters = stagger(layers, { each: 0.05, from: 'center' });   // the same layers, `at` pushed back (the originals are not touched)
const ripple = stagger(18, { each: 0.12, grid: [6, 3], from: 'center', ease: 'sine.out' });
```

| Option | Notes |
| ------ | ----- |
| `each` | seconds between neighbours (the farthest one waits `each` × its distance). Default 0.1. Not together with `amount`. |
| `amount` | seconds from the first to the last, however many there are |
| `from` | `'start'` (default), `'end'`, `'center'` (outward), `'edges'` (inward), `'random'` (a seeded shuffle of the same delays) or an item index |
| `grid` | `[columns, rows]`: items fill the grid row by row, and the wave travels by straight-line distance (a ripple) |
| `ease` | an ease that reshapes the spread (default `'none'`); the first stays at 0, the last at the full spread |
| `seed` | for `from: 'random'`: another seed, another order |

With a layer array each layer's own `at` is kept and the delay is added to it. Keyframes inside the layers stay as they are (they count from the layer's start).

### `withFade`

Spec helper that adds alpha fade-in / fade-out to **any** sequence spec. Mutates and returns the spec, so it composes with other presets (`kenBurns`, …) and drops straight into `layers[]`.

```ts
import { kenBurns, withFade } from 'pixi-effects';

layers: [
  withFade(kenBurns({ asset: 'photo', at: 0, duration: 6, motion: 'scale' }), { in: 0.5, out: 0.5 }),
  withFade({ type: 'text', text: 'hi', at: 5, duration: 3, initial: { x: 'GW/2' } }, { in: 0.4 }),
]
```

| Option | Type   | Notes                                                                                         |
| ------ | ------ | --------------------------------------------------------------------------------------------- |
| `in?`  | number | fade-in length in seconds, at the start of the sequence. Sets `initial.alpha = 0`.            |
| `out?` | number | fade-out length in seconds, anchored to `at + duration`. **Requires `duration` on the spec** (throws otherwise). |

The added keyframes are layered on top of any keyframes the spec already has. `withFade` is available since `0.2.0`.
