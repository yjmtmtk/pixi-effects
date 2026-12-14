import type { MusicSummary } from './audio/music/events';
import type { CameraState } from './space/math';
import type { LightState } from './space/lighting';
import type { FogState } from './space/LitMaterial';
import type { ReusePool } from './core/reuse';
import type { Container, Renderer, Texture } from 'pixi.js';
/**
 * pixi-effects public DSL types.
 *
 * The composition spec users pass to `Movie.init({ composition })` is
 * shaped by `CompositionSpec`. Every `LayerSpec` is a discriminated
 * union over `type`, so editor autocomplete narrows correctly.
 */

/** A string is treated as an arithmetic expression evaluated against the scope (see src/expr/Parser.ts). */
export type Expr = string;

/** Any prop value: a number, an Expr string, or any string passed through verbatim (e.g. color hex, font names). */
export type PropValue = number | string;

/** Generic prop bag (key → value). */
export type Props = Record<string, PropValue>;

/** What a keyframe's `set` / `to` / `from` may hold: the usual numbers and strings, and for a layer with a `fillGradient` a partial gradient (`{ angle, center, innerRadius, radius, stops }`; the same number of stops). */
export type KeyframeProps = Props & { fillGradient?: Partial<GradientSpec> };

/** A single keyframe entry. Either `set`, `to`, `from`, or `from`+`to` is meaningful per kind. */
/** A moment by name, for a layer's `at`: `'host@in'`, `'title@end + 0.2'`, `'@drop'`. */
export type Moment = `${string}@${string}`;

export interface Keyframe {
  /**
   * Start time in seconds, measured from the start of the sequence this
   * keyframe belongs to (After Effects style): `0` = the moment the layer
   * appears. Negative values count back from the sequence's end
   * (`-0.5` = 0.5 s before it ends). Or a moment by name, as for a layer's `at` (`'host@out'`): made seconds from the start of the layer
   * before the movie is built.
   */
  at?: number | Moment;
  /** Seconds, or 'auto' with a spring ease: the time the spring takes to settle (within 0.5 %). */
  duration?: number | 'auto';
  ease?: string;
  /** Extra plays of this tween after the first (a finite count; infinite repeats are not allowed — the timeline needs a fixed length). Total time = duration × (repeat + 1) plus delays. */
  repeat?: number;
  /** With `repeat`: every other play runs backwards (there-and-back). */
  yoyo?: boolean;
  /** With `repeat`: seconds to wait between plays. */
  repeatDelay?: number;
  set?: KeyframeProps;
  to?: KeyframeProps;
  from?: KeyframeProps;
}

export interface AssetSpec {
  name: string;
  /** A URL (a data URL too), or the file itself: a `Blob` or a `File` (what an `<input type="file">` gives). */
  src: string | Blob;
}

// ─── Filter specs ─────────────────────────────────────────────────────────

/**
 * Escape hatch for arbitrary PIXI filters (e.g. anything from `pixi-filters`,
 * a custom user-built `Filter` subclass, or a community filter package).
 *
 * The instance is used as-is; animation paths (`filters.<name>.<prop>`) work
 * as long as the filter has a writable property at that path.
 *
 * Example:
 * ```ts
 * import { GlowFilter } from 'pixi-filters';
 *
 * filters: [
 *   { type: 'custom', name: 'glow', filter: new GlowFilter({ outerStrength: 2 }) },
 * ],
 * keyframes: [
 *   { at: 1, to: { 'filters.glow.outerStrength': 5 }, duration: 0.5 },
 * ],
 * ```
 */
export interface CustomFilterSpec {
  type: 'custom';
  name?: string;
  /** A PIXI `Filter` instance. Imported here as `unknown` to avoid a hard `pixi.js` type dep on consumers reading this file purely as types. */
  filter: unknown;
}

export interface ChromaKeyFilterSpec {
  type: 'chromaKey';
  name?: string;
  keyColor?: string | [number, number, number];
  threshold?: number;
  smoothing?: number;
  spill?: number;
}

/**
 * A filter by name: `{ type: 'glow', outerStrength: 3, color: '#ffd166' }`. The type is the filter's class name without
 * `Filter` in camelCase (case does not matter); every other key is the filter's own option. `blur`, `noise`, `alpha` and
 * `colorMatrix` (`preset: 'sepia' | 'grayscale' | …` or a 20-number `matrix`) come from pixi.js; `grain` and `warp` are this library's own, the rest are the filters of
 * the `pixi-filters` package (add it to the import map, or `npm i pixi-filters`), loaded on first use. Animate an option with
 * `'filters.<name>.<option>'` like any other filter.
 */
export interface NamedFilterSpec {
  type: NamedFilterType;
  name?: string;
  [option: string]: unknown;
}
export type NamedFilterType =
  | 'blur' | 'noise' | 'alpha' | 'colorMatrix' | 'grain' | 'warp'
  | 'adjustment' | 'advancedBloom' | 'ascii' | 'backdropBlur' | 'bevel' | 'bloom' | 'bulgePinch' | 'colorGradient' | 'colorMap'
  | 'colorOverlay' | 'colorReplace' | 'convolution' | 'crossHatch' | 'crt' | 'dot' | 'dropShadow' | 'emboss' | 'glitch' | 'glow'
  | 'godray' | 'grayscale' | 'hslAdjustment' | 'kawaseBlur' | 'motionBlur' | 'multiColorReplace' | 'oldFilm' | 'outline'
  | 'pixelate' | 'radialBlur' | 'reflection' | 'rgbSplit' | 'shockwave' | 'simpleLightmap' | 'simplexNoise' | 'tiltShift'
  | 'tiltShiftAxis' | 'twist' | 'zoomBlur';

export type FilterSpec = ChromaKeyFilterSpec | CustomFilterSpec | NamedFilterSpec;

// ─── Transition specs ────────────────────────────────────────────────────────

export interface TransitionCommon {
  /** Sibling sequence's `name` — the outgoing scene. */
  from: string;
  /** Sibling sequence's `name` — the incoming scene. Must be declared after `from` in the parent's `layers`. */
  to: string;
  /** Start time in the PARENT composition's time (like a sequence's `at`, not sequence-local). Negative = back from the parent's end. */
  /** Seconds on the clock of the composition, or a moment by name (`'a@end - 1'`). */
  at: number | Moment;
  /** Length of the transition in seconds. Must be > 0. */
  duration: number;
  /** Ease name (`'power2.out'`, `'back.out(1.7)'`, `'spring.bouncy'`, `'cubic-bezier(.4,0,.2,1)'`, `'steps(8)'`). Default `'none'` (linear). */
  ease?: string;
}

export interface CrossfadeTransition extends TransitionCommon {
  kind: 'crossfade';
}

export interface WipeTransition extends TransitionCommon {
  kind: 'wipe';
  direction: 'left' | 'right' | 'up' | 'down';
  /** 0..1 edge softness. Default 0.02. */
  softness?: number;
}

export interface IrisTransition extends TransitionCommon {
  kind: 'iris';
  /** `'in'` (default) = B opens up from a point. `'out'` = A closes down to a point. */
  mode?: 'in' | 'out';
  softness?: number;
}

export interface SlideTransition extends TransitionCommon {
  kind: 'slide';
  /** Direction of motion: `'left'` = both layers slide leftward (B enters from the right). */
  direction: 'left' | 'right' | 'up' | 'down';
}

/**
 * "Dip through": A fades out across the first half of the window, B fades in
 * across the second half. The visible color during the dip is whatever sits
 * behind A and B (canvas background, or any persistent layer beneath them).
 */
export interface DipTransition extends TransitionCommon {
  kind: 'dip';
}

export interface ZoomTransition extends TransitionCommon {
  kind: 'zoom';
  /**
   * `'in'` (default): B opens up — starts at `fromScale` and zooms to 1.
   * `'out'`: A closes — zooms from 1 to `fromScale` and fades.
   */
  mode?: 'in' | 'out';
  /** Starting scale of the zoomed sequence. Default 4 (B starts 4x size). */
  fromScale?: number;
}

export interface DissolveTransition extends TransitionCommon {
  kind: 'dissolve';
  /** Pattern frequency. Higher = finer grain. Default 30. */
  scale?: number;
  /** Pattern offset for reproducibly varying the dissolve shape. Default 0. */
  seed?: number;
  /** 0..1 edge softness within each chunk. Default 0.05. */
  softness?: number;
}

export interface LumaTransition extends TransitionCommon {
  kind: 'luma';
  /** The brightness map the wipe follows: `'linear'` (left to right), `'diagonal'`, `'radial'` (from the middle), or the name of a grayscale image asset (dark parts change first). Default `'linear'`. */
  map?: string;
  /** Width of the soft band between the scenes, in brightness units (0..1). Default 0.1. */
  softness?: number;
  /** Reverse the map (light parts change first). */
  invert?: boolean;
}

export type TransitionSpec =
  | CrossfadeTransition
  | WipeTransition
  | IrisTransition
  | SlideTransition
  | DipTransition
  | ZoomTransition
  | DissolveTransition
  | LumaTransition;

// ─── Sequence specs ───────────────────────────────────────────────────────

/** How a layer blends with what is behind it: the CSS `mix-blend-mode` names, plus `add` and `linear-burn`. */
export type BlendModeName =
  | 'normal' | 'add' | 'screen' | 'multiply'
  | 'overlay' | 'soft-light' | 'hard-light' | 'color-dodge' | 'color-burn' | 'darken' | 'lighten' | 'difference' | 'exclusion'
  | 'hue' | 'saturation' | 'color' | 'luminosity' | 'linear-burn';

/**
 * A matte with options: `layer` is another layer of the same composition by name, or a layer written in place. `channel` is how it is read (`'alpha'` by
 * default, or `'luma'`: its brightness); `invert` uses 1 − matte (a hole instead of a crop). A layer written in place cannot go inside a list.
 */
export interface MatteRefSpec { layer: string | LayerSpec; channel?: 'alpha' | 'luma'; invert?: boolean }
/** A layer's `mask` can be a layer written in place, the name of another layer, `{ layer, channel, invert }`, or a list of those (intersect). */
export type MaskRefSpec = string | MatteRefSpec;

export interface LayerCommon {
  name?: string;
  /**
   * Attach this layer to a `{ type: 'null' }` layer (by its `name`): it is drawn inside that layer, so its `x` / `y`
   * are measured from the null's origin and the null's position, rotation, scale and alpha carry it along. The layer is
   * drawn where the null is in the stack, not where it is listed. Only `null` layers can be parents (they chain); not for `threeD` layers.
   */
  parent?: string;
  /**
   * Stay next to an object of a scene, or another layer, every frame: `'planets/Mars'` (an object of the `scene3d` or `scene2d`
   * layer "planets": a name its setup returned in `objects`, or the label of a node in it) or `'title'` (another layer's anchor point; a path
   * through nested compositions, `'group/title'`, or a name found anywhere when it is unique). This layer's own `x` / `y` become an offset
   * from that point, in px. It is hidden while the object is behind the camera or the followed layer is not on screen. Not for `threeD`
   * layers. `movie.project(target)` says where the same target is.
   */
  follow?: string;
  /**
   * When the layer starts, in seconds of the composition it is in; or a moment by name: `'host@in'` (marker `in` of the composition
   * `host`), `'title@end + 0.2'` (any layer has `@start`, `@mid`, `@end`), `'@drop'` (a marker of the composition it is in, or of one
   * around it). A name is looked for nearest first. Resolved to seconds before the movie is built. A keyframe's `at` takes a moment too.
   */
  at?: number | Moment;
  duration?: number;
  initial?: Props;
  keyframes?: Keyframe[];
  filters?: FilterSpec[];
  /**
   * Override PIXI's auto-computed filter region. By default, filters apply
   * only inside the target's bounding box. This rectangle is in the layer's
   * OWN coordinate space (origin = the layer's local origin, before its
   * x/y/scale/rotation — e.g. a circle's centre), not the parent's. Use it to
   * let a filter (blur, glow, a wipe / iris transition) draw beyond the
   * layer's own bounds; without it a blur is clipped to the bounding box.
   */
  filterArea?: { x: number; y: number; width: number; height: number };
  /**
   * Inline mask spec. The mask sequence is built as a hidden sibling and
   * wired via `target.mask` — it shapes which pixels of this sequence are
   * visible. Mask coordinates live in the same space as this sequence
   * (i.e. relative to the same parent composition).
   *
   * The mask is itself a sequence, so it can have its own `initial` and
   * `keyframes` — useful for reveal animations (a circle growing from
   * `radius: 0` to full-size). It defaults to running for this sequence's
   * full lifetime.
   *
   * Any sequence type works as a mask; shapes are the natural choice for
   * geometric reveals.
   *
   * Instead of a layer written in place, `mask` can name another layer of the same composition (a matte: it is not drawn, and several
   * layers can share it), `{ layer, channel, invert }` (`layer` is a name, or a layer written in place), or a list of names and `{ layer: name }`
   * (all of them must let the layer through: intersect; subtract with `invert: true`). A hole instead of a crop: `mask: { layer: { …the shape… }, invert: true }`.
   */
  mask?: LayerSpec | MaskRefSpec | MaskRefSpec[];
  /**
   * How this layer blends with what is behind it (everything drawn below it). `'add'` and `'screen'` brighten (glows, light
   * leaks, overlapping halos add up instead of covering each other), `'multiply'` darkens; `'overlay'`, `'soft-light'`,
   * `'color-dodge'`, `'hue'`, ... are the CSS `mix-blend-mode` modes. Default `'normal'`.
   * A composition blends as one picture: its layers are drawn normally inside it, then the picture is blended with what is behind it.
   */
  blendMode?: BlendModeName;
  /**
   * Opt this layer into 2.5D: it can then use `z`, `rotationX`, `rotationY`
   * (in `initial` / keyframes) and is projected through the composition's
   * `camera` layer. Default false. With z = 0, no 3D rotation and the default
   * camera, a threeD layer renders exactly like a 2D one.
   */
  threeD?: boolean;
  /** A threeD layer the camera passes (a fly-through): hide it quietly when it is at or behind the camera instead of warning. Default false. */
  hideBehindCamera?: boolean;
  /** `false` keeps this `threeD` layer unlit when the composition has `light` layers (default true: every threeD layer receives the lights). */
  lit?: boolean;
  /** This `threeD` layer's outline shadows the other lit layers under lights that have `castsShadows`. Default false. */
  castsShadows?: boolean;
}

export interface VideoLayerSpec extends LayerCommon {
  /** The point of the layer that sits at `x` / `y`, 0..1 of its size (as a shape's): the same as `initial.anchorX` / `anchorY`, and it wins over them. */
  anchorX?: PropValue;
  anchorY?: PropValue;

  type: 'video';
  asset: string;
  loop?: boolean;
  audio?: boolean;
  volume?: number;
  /**
   * Playback speed: 1 = as recorded, 2 = twice as fast, 0.5 = slow motion, negative = backward (it starts at |speed| × duration, so
   * `speed: -1` plays the first `duration` seconds in reverse). A fixed setting; to change the speed over time, animate `time`
   * (seconds in the file) in `initial` / `keyframes`. When `duration` is not given it is the file's length divided by |speed|.
   */
  speed?: number;
}
export interface ImageLayerSpec extends LayerCommon {
  /** The point of the layer that sits at `x` / `y`, 0..1 of its size (as a shape's): the same as `initial.anchorX` / `anchorY`, and it wins over them. */
  anchorX?: PropValue;
  anchorY?: PropValue;

  type: 'image';
  asset: string;
  /**
   * Colour space used to interpolate `tint` keyframes. Default `'rgb'`
   * (linear sRGB lerp via PIXI's tint pipeline). Set to `'oklab'` /
   * `'oklch'` for perceptually uniform interpolation — same semantics
   * as on `shape`.
   */
  colorSpace?: 'rgb' | 'oklab' | 'oklch';
  /**
   * How the picture is filtered when it is drawn larger or smaller than it is: `'linear'` (smooth, the default) or `'nearest'` (hard square pixels: pixel art, a sprite
   * sheet). It belongs to the asset, so every layer that shows the same asset gets it.
   */
  scaleMode?: 'nearest' | 'linear';
}
/**
 * One piece of a text layer's `spans`: its text and what it changes of the layer's `style`: only what keeps the baseline (colours, weight, slant,
 * letter spacing, a shadow). `\n` in `text` starts a new line. A size, a font or a line height belongs to the layer's `style`.
 */
export interface TextSpan {
  text: string;
  fill?: string | number;
  stroke?: string | { color?: PropValue; width?: PropValue };
  fontWeight?: string | number;
  fontStyle?: 'normal' | 'italic' | 'oblique';
  fontVariant?: string;
  letterSpacing?: number;
  dropShadow?: boolean | Record<string, PropValue>;
}

export interface TextLayerSpec extends LayerCommon {
  /** The point of the layer that sits at `x` / `y`, 0..1 of its size (as a shape's): the same as `initial.anchorX` / `anchorY`, and it wins over them. */
  anchorX?: PropValue;
  anchorY?: PropValue;

  type: 'text';
  /**
   * The text. May contain `{value}`, replaced by the layer's animatable number
   * `value` (a counter): `text: '{value} users'`, `initial: { value: 0 }`,
   * keyframe `to: { value: 2480 }`. Format it with `format`.
   *
   * The text can change over time: a keyframe `set: { text: 'Two' }` swaps the string at that time (and back when
   * you seek back; a string cannot be tweened). `visibleChars` is a number that shows only the first N characters
   * (a typewriter): `initial: { visibleChars: 0 }`, keyframe `to: { visibleChars: 20 }`. It starts at 0 once it is animated.
   */
  text?: string;
  /**
   * Colour and style inside ONE text layer, written instead of `text`: an array of strings (the layer's own `style`) and `{ text, fill, fontWeight … }`
   * objects, shown one after the other (`\n` starts a new line): `spans: [{ text: 'type', fill: '#7fa07f' }, ': ', { text: "'text'", fill: '#ffd166' }]`.
   * At build time the layer becomes a group of plain text layers, so `name`, `at`, `duration`, `initial` (`anchorX` / `anchorY` too), `keyframes`
   * (`x`, `y`, `alpha`, `scale`, `rotation`, `visibleChars` for a typewriter over all the spans), `filters`, `mask` and `blendMode` work as on a text.
   * `style.align` places the lines (default `'center'`, like every text). Measuring needs the fonts loaded (`await document.fonts.load(...)`).
   */
  spans?: Array<string | TextSpan>;
  /**
   * Draw the text at this many times the pixels (1 to 8; default: the renderer's own). A text is drawn once at its own size and then stretched by its parents, so text inside a
   * group that is scaled up (a zoom, a pull-in) is soft: give it `resolution: 3` for a group that grows to 3x. The cost is the memory of a picture that much larger.
   */
  resolution?: number;
  /** How `{value}` is printed: `decimals` (default 0) and thousands `grouping` (default false). */
  format?: { decimals?: number; grouping?: boolean; /** Zero-pad the whole part to this many digits (`pad: 2` → `05`; a clock `18:42:05`). */ pad?: number; /** Print `value` (seconds) as a clock: `'hh:mm:ss'`, `'h:mm:ss'`, `'hh:mm'`, `'mm:ss'` or `'m:ss'` (the seconds are cut, not rounded; the hours do not wrap). */ time?: 'hh:mm:ss' | 'h:mm:ss' | 'hh:mm' | 'mm:ss' | 'm:ss' };
  /** Subset of PIXI v8 TextStyleOptions. String values may be exprs (e.g. fontSize: 'GW * 0.05'). */
  style?: Record<string, PropValue | { color?: PropValue; width?: PropValue }>;
  /**
   * Colour space used to interpolate `fill` keyframes. Default `'rgb'`.
   * Set to `'oklab'` / `'oklch'` for perceptually uniform interpolation
   * — same semantics as on `shape`. The text's fill is re-rasterised on
   * every frame the tween is active.
   */
  colorSpace?: 'rgb' | 'oklab' | 'oklch';
  /**
   * A gradient fill for the letters (like a shape's `fillGradient`; replaces `style.fill`). Animatable: a keyframe's
   * `to: { fillGradient: { angle: 290, stops: [...] } }` (the same number of stops). The text is re-rasterised on every change.
   */
  fillGradient?: GradientSpec;
}
export type SfxPreset =
  | 'click' | 'pop' | 'swoosh' | 'swipe' | 'hit' | 'riser' | 'chime' | 'beep' | 'coin' | 'glitch' | 'typewriter';

/** The intent-level knobs shared by presets and custom sounds. */
export interface SfxKnobs {
  /** Semitones up (+) or down (−); 12 = one octave. Default 0, range ±24. */
  pitch?: number;
  /** −1 = dark / muffled … 0 = as designed … 1 = bright / crisp. Default 0. */
  brightness?: number;
  /** Another take of the random parts (noise grain, glitch pattern, typewriter key). Same seed ⇒ same sound. Default 0. */
  seed?: number;
}

/**
 * One layer of a custom sound. Most sounds are one or two voices: noise through a moving band-pass
 * (whooshes, air, impacts) or a tone with a pitch sweep (blips, zaps, drops).
 */
export interface SfxVoice {
  /** `'noise'` for air, hiss and impacts; a waveform for tones. */
  wave: 'sine' | 'triangle' | 'square' | 'saw' | 'noise';
  /** Tone frequency in Hz, or `[from, to]` to sweep (exponentially). Ignored for noise. Default 440. */
  freq?: number | [number, number];
  /** Keeps part of the spectrum; `freq` may sweep: `{ type: 'bandpass', freq: [500, 5000] }` = a band of noise rising. `q` default 0.7 (≥ 0.7). */
  filter?: { type: 'lowpass' | 'highpass' | 'bandpass'; freq: number | [number, number]; q?: number };
  /** Level over the voice: `'fall'` (default) hit then decay · `'bell'` swell then fade · `'swell'` grow to the end · `'hold'` steady. */
  envelope?: 'fall' | 'bell' | 'swell' | 'hold';
  /** −1 left … 1 right, or `[from, to]` to move. Default 0. */
  pan?: number | [number, number];
  /** The part of the sound this voice plays, as fractions 0–1 of its length. Default 0 and 1. */
  from?: number;
  to?: number;
  /** Level relative to the other voices. Default 1. */
  gain?: number;
}

/** A preset with knobs, or a custom sound made of `voices` (length = the layer's duration, default 0.5 s). */
export type SfxOptions =
  | (SfxKnobs & { preset: SfxPreset; voices?: never })
  | (SfxKnobs & { voices: SfxVoice[]; preset?: never });

interface AudioBase extends LayerCommon {
  type: 'audio';
  /** Level. 1 = the file as recorded, or the sfx preset's standard level (peaks at −12 dBFS). Animatable. */
  volume?: number;
  /**
   * Playback speed of an audio FILE (1 = as recorded; negative = backward; the pitch follows the speed, like a tape). Not for `sfx` /
   * `music` (change an sfx's `pitch` in semitones). To change the speed over time, animate `time` (seconds in the file).
   */
  speed?: number;
}

/** Plays an audio file from `assets`. `duration` defaults to the file's length (with `loop`: to the composition's end). */
export interface AudioAssetSpec extends AudioBase {
  asset: string;
  sfx?: never;
  music?: never;
  /** Repeat the file for the whole `duration`. Without it the layer goes silent when the file ends. */
  loop?: boolean;
}

/**
 * Plays a synthesised sound effect. `duration` IS the sound's length: omitted, it is the preset's own
 * length; given, the sound is stretched or shortened to it. `at` is where the sound starts.
 */
export interface AudioSfxSpec extends AudioBase {
  sfx: SfxPreset | SfxOptions;
  asset?: never;
  music?: never;
  loop?: never;
}

export type MusicInstrument = 'keys' | 'pluck' | 'pad' | 'bass' | 'sub' | 'lead' | 'bell' | 'musicbox'
  | 'piano' | 'organ' | 'strings' | 'brass' | 'choir' | 'flute' | 'guitar' | 'saw' | 'supersaw' | 'square' | '808' | 'marimba';
/** The drum sounds: `classic` (the default), `808` (hip-hop, trap), `acoustic` (a real kit: rock, pop, jazz), `lofi` (dusty), `chip` (8-bit). */
export type MusicKit = 'classic' | '808' | 'acoustic' | 'lofi' | 'chip';
/** The recorded drum kits (1.8; downloaded when used): `standard`, `room`, `power`, `electronic`, `tr-808`, `jazz`, `brush`, `orchestra`. */
export type MusicRecordedKit = 'standard' | 'room' | 'power' | 'electronic' | 'tr-808' | 'jazz' | 'brush' | 'orchestra';
/** What plays a score or a track: the built-in synthesiser (default) or recorded instruments (1.8; downloaded when used). */
export type MusicSound = 'synth' | 'recorded';
/** A delay as a number (how loud the echoes are, 0–1; a dotted eighth apart) or in full. */
export type MusicDelay = number | { /** Beats between echoes (default 0.75: a dotted eighth). */ beats?: number; /** Echo level 0–1 (default 0.35). */ mix?: number; /** How much of each echo comes back, 0–0.9 (default 0.35). */ feedback?: number };
/** Chords played one note at a time: a direction (0.25 beats a note, one octave), or in full. */
export type MusicArp = 'up' | 'down' | 'updown' | 'random' | { mode?: 'up' | 'down' | 'updown' | 'random'; /** Beats a note (default 0.25). */ rate?: number; /** Octaves climbed (default 1). */ octaves?: number };
export type MusicDrum = 'kick' | 'snare' | 'hat' | 'openhat' | 'clap' | 'rim' | 'tom' | 'crash' | 'shaker' | 'sleigh';
/** A level that may change over the music: a number, or `[beat, level]` points joined by straight lines (held before the first and after the last). */
export type MusicLevel = number | Array<[number, number]>;

export interface MusicTrack {
  /** A synth instrument, or a recorded instrument by its General MIDI name (`acoustic-grand-piano`, `cello`, `alto-sax`: `npx pixi-effects sounds list`). */
  inst: MusicInstrument | (string & {});
  /** `'recorded'` plays a synth name (`piano`, `guitar`, `bass` …) with its recording, `'synth'` keeps it synthesised in a recorded score (default: the score's `sound`). */
  sound?: MusicSound;
  /** The notes as text: `'c4 e4 g4:2 _ Am7:4 [c4 e4 g4]:2'`. A token is a note (`c4`, `f#3`, `Bb2`) or a chord (`Am7`, `C@4`, `Am7/e`, `[c4 e4]`), `_` a rest, `~` a hold; `:2` is its length in beats; `|` is ignored; `!` accents, `,` softens. */
  notes: string;
  /** Level 0–1 (default 0.8), or `[beat, level]` points for a fade or a swell. */
  vol?: MusicLevel;
  /** −1 (left) … 1 (right). */
  pan?: number;
  /** Length of a token without `:` in beats (default 1). */
  step?: number;
  /** Seconds between the notes of a chord (0.01 sounds like a strum). */
  strum?: number;
  /** How much of its written length a note sounds, 0.1–1 (default 0.96). */
  legato?: number;
  /** Brightness 0–1 (default 1): lower is darker; `[beat, value]` points sweep the filter (`[[0, 0.2], [16, 1]]`: a build). */
  tone?: MusicLevel;
  /** The filter's peak at its cutoff, 0–1 (default 0): with a moving `tone`, the acid / wah squelch. */
  resonance?: number;
  /** Saturation 0–1 (default 0): 0.3 warm, 0.7 a rock guitar, 1 fuzz. */
  drive?: number;
  /** Bit-crush 0–1 (default 0): fewer bits and a lower rate, lo-fi or 8-bit grit. */
  crush?: number;
  /** Stereo chorus 0–1 (default 0): wider and shimmering. */
  chorus?: number;
  /** Echoes: a level 0–1 (a dotted eighth apart), or `{ beats, mix, feedback }`. */
  delay?: MusicDelay;
  /** Duck under every kick of the drums, 0–1 (default 0): the pump of house / EDM. */
  sidechain?: number;
  /** Seconds each note slides from the one before (lead, bass, sub, saw, square, 808, flute). */
  glide?: number;
  /** Play the chords as arpeggios: `'up'`, `'down'`, `'updown'`, `'random'`, or `{ mode, rate, octaves }`. */
  arp?: MusicArp;
  /** Pulse width of `square`, 0.05–0.5 (default 0.5): 0.125 and 0.25 are the thinner console sounds. */
  width?: number;
  /** How much of this track goes to the reverb, 0–1 (default 1). */
  reverb?: number;
  /** Seconds a pad / lead / sub takes to fade in. */
  attack?: number;
  /** Seconds a note fades out after its written length. */
  release?: number;
  /** Seconds a bell / musicbox / marimba keeps ringing (default 2.5 / 1.3 / 1.1). */
  ring?: number;
  /** Shift every note by this many semitones. */
  transpose?: number;
}

/** Drum patterns: a string of steps (`x` hit, `o` soft hit, `.` nothing), one step = 1/`grid` of a beat. The pattern repeats; `from` / `to` (beats) limit where it plays. */
export type MusicDrums = { [D in MusicDrum]?: string } & { from?: number; to?: number; /** This section's kit (default: the score's). */ kit?: MusicKit | MusicRecordedKit };

export interface MusicOptions {
  /** Beats per minute, or `[beat, bpm]` points for a tempo change (a ritardando: `[[0, 96], [28, 96], [32, 60]]`). */
  bpm: number | Array<[number, number]>;
  /** Beats in a bar (default 4; a waltz is 3). Only names the bars in `musicEvents()` and the `check` read-back; playback does not use it. */
  meter?: number;
  tracks?: MusicTrack[];
  /** Drum patterns that repeat, or a list of them with `from` / `to` (beats) for sections. */
  drums?: MusicDrums | MusicDrums[];
  /** The drum sounds (default `classic`); a drum section can set its own. */
  kit?: MusicKit | MusicRecordedKit;
  /** `'recorded'`: the instruments and kits that have a recording play it (downloaded when used); default `'synth'`. */
  sound?: MusicSound;
  /** Drum steps per beat (default 4: sixteenth notes; 3 for a triplet / 6/8 feel; 2 for eighths). */
  grid?: number;
  /** Delays the off-beat eighths and sixteenths by this much of a beat, 0–0.4 (default 0). */
  swing?: number;
  /** Reverb amount 0–0.6 (default 0.22). */
  reverb?: number;
  /** Seeded timing jitter in seconds (default 0.012; 0 = exact). */
  humanize?: number;
  /** Level of the drums 0–1 (default 0.8). */
  drumVol?: number;
  /** Shift every pitched track by this many semitones. */
  transpose?: number;
  /** Seconds of reverb tail after the last note (default 2.5). */
  tail?: number;
  /** Same seed, same music (default 1). */
  seed?: number;
}

/**
 * Plays music written as text, with no audio file. `duration` defaults to the music's length plus its tail; shorter cuts it (with a
 * short fade), longer is silent after the music unless `loop: true`, which repeats it until the layer ends.
 */
export interface AudioMusicSpec extends AudioBase {
  music: MusicOptions;
  asset?: never;
  sfx?: never;
  /** Repeat the music for the whole `duration` (default: until the composition ends). */
  loop?: boolean;
}

export type AudioLayerSpec = AudioAssetSpec | AudioSfxSpec | AudioMusicSpec;
export interface CompositionLayerSpec extends LayerCommon {
  type: 'composition';
  width?: number;
  height?: number;
  layers?: LayerSpec[];
  transitions?: TransitionSpec[];
  /**
   * Cut the content to the composition's `width` × `height` (CSS `overflow: hidden`). Default false: a child outside the rectangle is drawn.
   * Whatever `clip` says, the composition is one picture: its `alpha`, `blendMode`, `filters` and `mask` act on what its layers drew together.
   */
  clip?: boolean;
  /**
   * The speed of this composition's own time: 2 = its content runs twice as fast, 0.5 = slow motion, negative = backward. The layers
   * inside write `at` / `duration` / `keyframes` in THIS time (the composition's local time); the composition's own `at`, `duration`
   * and keyframes stay in the outer time. To change the speed over time, animate `time` (the local playhead, in seconds).
   */
  speed?: number;
  /**
   * Place a component (declared in the root's `components`) here: its size, time and layers, with this layer's own keys (`name`, `at`, `initial`,
   * `keyframes`, …) on top. In a page's plain JavaScript `type` may be left out when `use` is given.
   */
  use?: string;
  /**
   * The content steps at this many pictures a second (After Effects' Posterize Time: a stop-motion or hand-drawn feel), below the movie's
   * frame rate. The composition's own moves and its sound are not stepped.
   */
  frameRate?: number;
  /**
   * The content repeats: `true` repeats what happens inside (up to the end of its last layer or keyframe), `{ duration: 2 }` repeats its
   * first 2 seconds. Its sounds play again each time round.
   */
  loop?: boolean | { duration: number };
  /**
   * Named moments of this composition, in its own seconds (negative: from its end): `{ in: 0.6, out: 2.4 }`. Layers anywhere name them in
   * their `at`: `'host@in'` from outside (on their own clock, through `speed` and `time`), `'@in'` from inside. `check --at host@in` too.
   */
  markers?: Record<string, number>;
  /** The values of the component's params for this place (the rest keep their defaults): `{title}` in its strings, a number as a word in its expressions. */
  params?: Record<string, number | string>;
}

/** A component: a composition written once in the root's `components` and placed with `use`. `params` are its names and default values. */
export type ComponentSpec = Omit<CompositionLayerSpec, 'type' | 'use' | 'params'> & { params?: Record<string, number | string> };

/**
 * A camera layer. Put its props in `initial` / `keyframes`:
 * `x`, `y`, `z`, `lookAtX`, `lookAtY`, `lookAtZ`, `fov` (vertical degrees, default 40), and `offsetX` / `offsetY` / `offsetZ` /
 * `lookOffsetX` / `lookOffsetY` / `lookOffsetZ` (default 0): added to the position and to the look-at point, so a shake (`wiggle`) on them
 * never collides with the camera's own moves.
 * Unset `z` follows `fov` so the z = 0 plane stays 1:1. Affects only `threeD`
 * siblings in the same composition. +z points toward the viewer.
 */
export interface CameraLayerSpec extends LayerCommon {
  type: 'camera';
}

/**
 * A light layer. Like the camera it draws nothing; put its props in `initial` / `keyframes`:
 * `x y z lookAtX lookAtY lookAtZ intensity color coneAngle coneFeather radius falloffDistance shadowDarkness shadowDiffusion`.
 */
export interface LightLayerSpec extends LayerCommon {
  type: 'light';
  /** `ambient`: a flat colour everywhere; `point`: from a position in every direction; `spot`: a point limited to a cone around the direction to its look-at point; `parallel`: a direction only (the sun). Default `'point'`. */
  kind?: 'ambient' | 'point' | 'spot' | 'parallel';
  /** How a point or spot light weakens with distance. Default `'none'`. */
  falloff?: 'none' | 'smooth' | 'inverseSquare';
}

/**
 * A shader layer: a Shadertoy fragment shader drawn into a picture. Everything a layer can do works on it (initial, keyframes, mask, filters,
 * blendMode, threeD, lights).
 */
export interface ShaderLayerSpec extends LayerCommon {
  type: 'shader';
  /** A Shadertoy fragment shader in GLSL: write `void mainImage(out vec4 fragColor, in vec2 fragCoord)` (GLSL ES 3.00). `iResolution`, `iTime` (this layer's own seconds) and `iFrame` are declared for you, and so is every name in `uniforms`. Write one of `glsl` and `wgsl`. */
  glsl?: string;
  /** The same shader in WGSL, drawn by PixiJS's WebGPU renderer (on WebGL it warns and is a checkerboard; a render without a browser has only this one): write `fn mainImage(fragCoord: vec2f) -> vec4f`. The same names are declared for you (`iResolution` vec3f, `iTime` f32, `iFrame` i32, the uniforms as f32 / vec2f / vec3f / vec4f). */
  wgsl?: string;
  /** @deprecated The old name of `glsl`: it works the same in every 1.x release and is removed in 2.0. */
  fragment?: string;
  /** Numbers (`float`), arrays of 2–4 numbers (`vec2` … `vec4`) and colours (`'#ff8040'` → `vec3`), animated with keyframes as `'uniforms.speed'` (a component of a vector or a colour: `'uniforms.tint.0'`). */
  uniforms?: Record<string, number | number[] | string>;
  /** Layer size in px (expressions allowed). Default: the composition's size. */
  width?: number | string;
  height?: number | string;
  /** Draw at this fraction of the layer size and scale up (0.5 = a quarter of the pixels). Default 1. */
  resolution?: number;
  /** `true`: the shader's alpha is used (premultiplied). Default `false`: opaque. */
  transparent?: boolean;
}

/** What `draw` (and `setup`) of a canvas layer is given besides the time. */
export interface CanvasInfo {
  /** The layer's own frame number (0 at its start): `Math.round(t * frameRate)`. */
  frame: number;
  duration: number;
  /** `t / duration`, 0 to 1. */
  progress: number;
  /** The layer's size in its own pixels (`ctx` is already scaled by `resolution`). */
  width: number;
  height: number;
  resolution: number;
  frameRate: number;
  /** The values of `params` at this time (keyframes already applied). */
  params: Record<string, number>;
  /** What `setup` returned (undefined without one). */
  state: unknown;
  /** A seeded random generator: its sequence starts again at every call of `draw`, so a frame always draws the same numbers. */
  random: () => number;
  /** Where the layer starts on the movie's clock (its `at`, plus the starts of the compositions around it): `time = start + t`. Inside a time-remapped composition (`speed` / `time`) it is that composition's own clock. In `setup` it is the layer's own `at`. */
  start: number;
  /** The movie's time at this call: what several canvas layers (and the sound) share, whatever each layer's `at`. */
  time: number;
  /** An offscreen canvas of that size for sprites, masks and scratch pictures, with a 2D context made for reading (`willReadFrequently`, drawn by the CPU): it draws the same picture the first time and every time after, which a GPU canvas does not always do when it is drawn into another canvas. */
  canvas: (width: number, height: number) => HTMLCanvasElement;
}

/**
 * A canvas layer: its picture is drawn by a function of the time into a canvas of its own and shown like an image, in its place in the stack. Everything a
 * layer can do works on it (initial, keyframes, mask, filters, blendMode, threeD, lights). It cannot see or paint on what is below it. A spec that has one holds functions, so it
 * is no longer pure JSON: an escape hatch like `scene3d` and the `custom` filter.
 */
export interface CanvasLayerSpec extends LayerCommon {
  type: 'canvas';
  /**
   * Draws the picture at `t` (seconds since this layer started). `ctx` is the 2D context of the layer's own canvas, already cleared, with the layer's pixels as units. The same `t` and
   * the same `params` must give the same pixels: no `Math.random`, no `Date.now`, nothing that outlives the call (a trail is drawn from the positions of the past).
   */
  draw: (ctx: CanvasRenderingContext2D, t: number, info: CanvasInfo) => void;
  /** Called once when the layer is built (may be async): heavy preparation, such as a whole simulation computed in advance and read by frame. Its result is `info.state`. */
  setup?: (info: CanvasInfo) => unknown;
  /** Layer size in px (expressions allowed, at most 8192). Default: the composition's size. */
  width?: number | string;
  height?: number | string;
  /** Canvas pixels per layer pixel, 0.25 to 4 (default 1). Text and fine lines under a zoom need 2 or more. */
  resolution?: number;
  /** Numbers that keyframes can animate as `'params.amount'` and that `draw` reads as `info.params`. */
  params?: Record<string, number>;
  /** Seeds `info.random()` (an integer, default 0). */
  seed?: number;
  /** `'nearest'`: hard pixels when the layer is scaled up, and no smoothing when images are drawn into it (pixel art), as an image's `scaleMode`. Default `'linear'`. */
  scaleMode?: 'linear' | 'nearest';
}

/** Handed to a scene2d layer's setup / update / destroy. One per layer. */
export interface Scene2DContext {
  /** The layer's own PixiJS container, in the layer's pixels (0, 0 is the top-left of its box): add Graphics, Sprites, Text, a ParticleContainer, Meshes here. */
  root: Container;
  /** PixiJS's renderer (the one that draws every layer). */
  renderer: Renderer;
  /** The layer's box in composition px. Nothing is clipped to it (add a `mask` to clip); `anchorX` / `anchorY` name a point of it and `check` draws it for the determinism test (the layout check measures what is drawn). */
  width: number;
  height: number;
  /** What setup returned in `objects`, plus `root`: the names keyframes reach as `scene2d.<name>.<path>`. */
  objects: Record<string, object>;
  /** The texture of a movie asset (`init({ assets })`) by its name. An unknown name throws with the known names. */
  texture(name: string): Texture;
}

export interface Scene2DSetupResult {
  /** Objects addressable from keyframes as `scene2d.<name>.<path>` (`root` is added unless you name your own). */
  objects?: Record<string, object>;
}

/**
 * A scene2d layer: PixiJS 2D display objects built by your code (`setup`) and set from the time (`update`), shown in the layer's place in the stack. Everything a layer can do works on
 * it (initial, keyframes, mask, filters, blendMode, threeD). A spec that has one holds functions, so it is no longer pure JSON: an escape hatch like `canvas`, `scene2d` and `scene3d`.
 */
export interface Scene2DLayerSpec extends LayerCommon {
  type: 'scene2d';
  /** The layer's box in px (expressions allowed). Default: the composition's size. */
  width?: number | string;
  height?: number | string;
  /** Build the scene: add display objects to `ctx.root`. May be async (a texture loads): Movie.init waits for it. */
  setup: (ctx: Scene2DContext) => Promise<Scene2DSetupResult | void> | Scene2DSetupResult | void;
  /**
   * Per frame; `t` is the layer's own time in seconds. MUST set everything from `t` (no clock, no unseeded randomness, no state carried from the last call): playback, a seek and an
   * export each draw a frame on their own. An AnimatedSprite left playing is posed from the layer's time by the layer.
   */
  update?: (t: number, ctx: Scene2DContext) => void;
  /** Cleanup for resources you made (the root and everything under it are destroyed by the layer; textures you made are yours). */
  destroy?: (ctx: Scene2DContext) => void;
  /**
   * A rebuild (`setVars`, `resize`, `rebuild`) keeps this layer's scene when the layer did not change (same `name`, same `setup` function, same size): `setup` runs once. Default `true`;
   * a layer with no `name` is always built again. `false`: `setup` runs again at every rebuild (when it reads something a variable changes).
   */
  reuse?: boolean;
}

// ─── Shape sequence ──────────────────────────────────────────────────────
//
// `type: 'shape'` renders a parametric primitive (rect / circle / ellipse /
// line / polygon / path) via PIXI v8 `Graphics`. Geometry properties
// (width, radius, points, …) accept the usual expression language so they
// can follow the canvas (`width: 'W * 0.5'`) and are resolved once at build.
//
// Style properties (`fill`, `fillAlpha`, `stroke`, `strokeAlpha`,
// `strokeWidth`) live on the regular `initial` / `keyframes` surface and
// animate via the standard pipeline — every frame the shape redraws itself
// from its current style state, so colour/width tweens "just work".

/**
 * A gradient fill for a shape (replaces `fill`). Positions are relative to the shape's own
 * bounds (0–1), so it follows the shape's size. Colours may have alpha (`'rgba(0,0,0,0.6)'`), so a
 * radial gradient from transparent to dark is a vignette. Animatable on shapes and text: a keyframe's `set` / `from` / `to` carries a partial `fillGradient` (see KeyframeProps).
 */
export interface GradientSpec {
  /** Default `'linear'`. */
  type?: 'linear' | 'radial';
  /** Colour stops, `[offset 0–1, colour]` or `{ offset, color }`. At least two. */
  stops: Array<[number, string | number] | { offset: number; color: string | number }>;
  /** linear: the way the colours run, in degrees as CSS `linear-gradient` — 0 = to the top, 90 = to the right, 180 = to the bottom (default). */
  angle?: number;
  /** radial: centre in 0–1 of the bounds. Default `[0.5, 0.5]`. */
  center?: [number, number];
  /** radial: inner radius where the first stop applies, 0–1. Default 0. */
  innerRadius?: number;
  /** radial: outer radius where the last stop applies, 0–1. Default 0.5. */
  radius?: number;
}

/**
 * Stroke trim (draw-on): the part of the outline that is stroked, as fractions 0–1 of its length. Animate `trimEnd`
 * from 0 to 1 to draw a line / path / outline on; animate both for a travelling dash. The outline of a rect starts at
 * its top-left and goes clockwise, of a circle / ellipse at 12 o'clock and goes clockwise; a polygon's closing edge counts.
 * The fill is not trimmed. Not for `arc` (animate its `endAngle`).
 */
export interface Trimmable {
  /** Where the stroke starts, 0–1 of the outline. Default 0. Animatable. */
  trimStart?: PropValue;
  /** Where the stroke ends, 0–1 of the outline. Default 1. Animatable. */
  trimEnd?: PropValue;
  /** A path with several sub-paths: `true` trims each sub-path on its own, so they all draw on at the same time (default: the trim walks them in order, as one outline). */
  trimEach?: boolean;
}

interface ShapeBase extends LayerCommon {
  type: 'shape';
  /** Fill with a gradient instead of `fill` (top level or in `initial`). */
  fillGradient?: GradientSpec;
  /**
   * Colour space used to interpolate `fill` / `stroke` keyframes.
   *
   * - `'rgb'` (default): a straight lerp of the red, green and blue channels.
   *   Fast, but a red → green ramp passes through muddy brown / olive
   *   greys at the midpoint because intermediate sRGB values are
   *   perceptually unbalanced.
   * - `'oklab'` / `'oklch'`: perceptually uniform colour spaces. Hue and
   *   chroma stay vibrant through the transition. `oklch` interpolates
   *   hue along the shorter angular path, giving smooth rainbow-like
   *   sweeps; `oklab` is straight-line in the chromaticity plane.
   */
  colorSpace?: 'rgb' | 'oklab' | 'oklch';
  /** How an open stroke ends: `'butt'` (default), `'round'` (a friendly progress-ring end) or `'square'`. Top level or in `initial`. */
  strokeCap?: 'butt' | 'round' | 'square';
  /** How stroke corners join: `'miter'` (default; sharp points can poke out), `'round'` or `'bevel'`. Top level or in `initial`. */
  strokeJoin?: 'miter' | 'round' | 'bevel';
}

export interface RectShapeSpec extends ShapeBase, Trimmable {
  shape: 'rect';
  width: PropValue;
  height: PropValue;
  /** Rounded corner radius. Default 0 (sharp). */
  cornerRadius?: PropValue;
  /**
   * Where the local origin sits relative to the rect's bounding box.
   * `0` = left / top edge, `0.5` = centre (default), `1` = right / bottom
   * edge. Animating `width` with `anchorX: 0` makes the bar grow
   * rightward (progress-bar style) without the left edge drifting.
   */
  anchorX?: PropValue;
  anchorY?: PropValue;
}

export interface CircleShapeSpec extends ShapeBase, Trimmable {
  shape: 'circle';
  radius: PropValue;
  /** See RectShapeSpec.anchorX. Default 0.5 (centre). */
  anchorX?: PropValue;
  anchorY?: PropValue;
}

export interface EllipseShapeSpec extends ShapeBase, Trimmable {
  shape: 'ellipse';
  radiusX: PropValue;
  radiusY: PropValue;
  /** See RectShapeSpec.anchorX. Default 0.5 (centre). */
  anchorX?: PropValue;
  anchorY?: PropValue;
}

/**
 * An arc around the local origin (its centre). Angles are in degrees: 0 = 3 o'clock, positive = clockwise,
 * so a progress ring starts at `startAngle: -90` (12 o'clock) and animates `endAngle` from -90 to 270.
 * With a stroke and no fill it is an open arc line (`strokeCap: 'round'` for rounded ends); with a fill it is a
 * sector (a pie slice), and with `innerRadius` a ring segment (a donut slice). A sweep of 360° or more is a full circle.
 */
export interface ArcShapeSpec extends ShapeBase {
  shape: 'arc';
  radius: PropValue;
  /** Hole radius of a filled ring segment. Default 0 (a pie slice to the centre). Animatable. */
  innerRadius?: PropValue;
  /** Degrees. Default 0. Animatable. */
  startAngle?: PropValue;
  /** Degrees. Default 360. Animatable. */
  endAngle?: PropValue;
}

export interface LineShapeSpec extends ShapeBase, Trimmable {
  shape: 'line';
  /** Line endpoints relative to the shape's local origin. */
  from: [PropValue, PropValue];
  to: [PropValue, PropValue];
}

export interface PolygonShapeSpec extends ShapeBase, Trimmable {
  shape: 'polygon';
  /** Vertices in local space. The path is auto-closed. */
  points: Array<[PropValue, PropValue]>;
  /** When true, draw an open polyline instead of a closed polygon. Default false. */
  open?: boolean;
}

export interface PathShapeSpec extends ShapeBase, Trimmable {
  shape: 'path';
  /** SVG path data (`d` attribute). Goes through PIXI's GraphicsContext.svg(). */
  d: string;
  /** `'evenodd'`, as in SVG: a sub-path inside another one is a hole in it, a sub-path inside that hole is filled again, and sub-paths side by side are separate pieces (a donut is two circles; a cup's body, handle and saucer are one `d`). Default `'nonzero'`: each sub-path is filled on its own, no holes. */
  fillRule?: 'nonzero' | 'evenodd';
  /**
   * A second outline (SVG path data, in the same canvas coordinates as `d`) to morph into. Animate `morph` from 0 (the
   * `d` outline) to 1 (this one); in between the layer is drawn as a polygon of points half way from one to the other.
   * Sub-paths are paired in order (an extra one grows from / shrinks to its centre), and closed outlines are lined up so
   * they do not twist.
   */
  morphTo?: string;
  /** How far the morph has gone, 0–1 (animatable, top level or in `initial`). Needs `morphTo`. Default 0. */
  morph?: number;
  /** Points per sub-path the outlines are sampled at for the in-between shapes (8–2048, default 128). */
  morphPoints?: number;
}

export type ShapeLayerSpec =
  | RectShapeSpec
  | CircleShapeSpec
  | EllipseShapeSpec
  | ArcShapeSpec
  | LineShapeSpec
  | PolygonShapeSpec
  | PathShapeSpec;

/**
 * A layer that draws nothing, only moves: the parent of other layers (`parent: 'name'`). Animate `x y rotation scale
 * scaleX scaleY skewX skewY alpha pivotX pivotY` in `initial` / `keyframes` like any layer; its children follow.
 */
export interface NullLayerSpec extends LayerCommon {
  type: 'null';
}

export type LayerSpec =
  | NullLayerSpec
  | VideoLayerSpec
  | ImageLayerSpec
  | TextLayerSpec
  | AudioLayerSpec
  | CompositionLayerSpec
  | CameraLayerSpec
  | LightLayerSpec
  | ShaderLayerSpec
  | CanvasLayerSpec
  | Scene2DLayerSpec
  | ShapeLayerSpec;

/** Top-level composition (root node) — same as `CompositionLayerSpec` minus the discriminant. */
export interface CompositionSpec extends LayerCommon {
  width?: number;
  height?: number;
  layers?: LayerSpec[];
  transitions?: TransitionSpec[];
  /**
   * Where a presentation pauses: seconds, or `{ at, page?, notes?, advance? }` (see `StopSpec`). A stop with `page` begins a page, the others
   * are steps of it; with no `page` anywhere each stop is a page. Nothing changes for an ordinary player: `Presenter` (and `next(movie)`, from `pixi-effects/present`)
   * stop at them, `Controller` shows them as marks on the seek bar.
   */
  stops?: Array<number | Moment | import('./core/stops').StopSpec>;
  /**
   * Compositions written once and placed many times: `{ lowerThird: { params: { title: 'Name' }, width, height, layers } }`, placed with
   * `{ use: 'lowerThird', params: { title: 'Aiko' }, at, initial }` anywhere in the movie (also inside another component).
   */
  components?: Record<string, ComponentSpec>;
  /** Named moments of the movie, in seconds: `{ drop: 12.5 }`. Any layer names one as `at: '@drop'` (on its own clock). */
  markers?: Record<string, number>;
}

// ─── Internal shape types (used by sequences and core) ────────────────────

/** Resolved parent / root composition shape used for scope and sizing. */
export interface CompositionShape {
  width: number;
  height: number;
  duration: number;
  /** The movie's frame rate, on the root shape only (a shader layer's `iFrame` needs it). */
  frameRate?: number;
  /** Called after each layer is built (the root shape only): feeds `loadprogress` and lets the page paint now and then. */
  onLayerBuilt?: () => void | Promise<void>;
  /** The numbers declared as variables (`movie.init({ vars })`), on the root shape only: an expression reads them as identifiers. */
  vars?: Record<string, number>;
  /** What a layer that lives in the composition's space (a `scene3d` layer with `followCamera` / `followLights`) asks for: the camera and the lights alive at time `t` (the composition's own clock). Set by the composition. */
  spaceAt?: (t: number) => SpaceNow;
  /** The layers of the tree that a rebuild replaces, that a new layer of the same kind may take the state of instead of building its own (`scene2d` and `scene3d` layers: see core/reuse.ts). Root shape only. */
  reuse?: ReusePool;
  /** A layer of this composition by its `name`, among those already built (the ones listed before the asker): a `scene3d` layer shows one of them on a mesh (`layerTexture`). */
  findLayer?: (name: string) => import('./sequences/Base').Sequence | null;
  layerNames?: () => string[];
  /** PixiJS's renderer, on the root shape only: what draws a layer into a texture for a `scene3d` layer's `layerTexture` and a `scene2d` layer. */
  renderer?: import('pixi.js').Renderer;
  /** The movie's photo streamer, on the root shape only, when the photos are over `imageMemory`: an image layer takes its texture from it. */
  images?: import('./core/ImageStreamer').ImageStreamer;
  /** On the root shape only: the movie's assets by name, as this tree finds them (see core/assetLookup.ts). */
  assets?: import('./core/assetLookup').AssetLookup;
  /** On the root shape only: where the recorded instruments of `music` come from (`movie.init({ sounds })`, made absolute); unset: the default CDN. */
  sounds?: string;
  /** On the root shape only, while the movie draws a thumbnail (drawn and put back within one task): a layer does not wait for a load then. */
  drawingThumbnail?: boolean;
}

/** The composition's camera and the lights alive at one moment (what its `camera` and `light` layers say, after their keyframes). */
export interface SpaceNow { camera: CameraState; lights: LightState[]; /** The active camera's depth fog (linear, by the depth along the view), or null when it writes none. */ fog: FogState | null }

/** Audio descriptor pushed to the mixdown queue by AudioSequence/VideoSequence. */
export interface AudioDescriptor {
  /** Decoded audio (a file or a video's soundtrack). Exactly one of `buffer` / `synth` is set. */
  buffer?: AudioBuffer;
  /** Stereo samples (left, right) made on demand at the mix's sample rate (a synthesised sfx). Equal keys render equal samples. */
  synth?: {
    key: string;
    render: (sampleRate: number) => [Float32Array, Float32Array];
    /** The same samples in slices: `pace(done)` (0..1) runs between them and may wait, so a long piece does not freeze the page. */
    renderAsync?: (sampleRate: number, pace?: (done: number) => Promise<void> | void) => Promise<[Float32Array, Float32Array]>;
  };
  /** Who made it, for warnings and inspectAudio: `layer "pop-1"`. */
  layer?: string;
  /** What it plays: `sfx "pop"`, `asset "bgm"`, `video "green"`. */
  source?: string;
  /** A music layer's score read back: bars per track, what starts in each bar, the drum spans (for `movie.inspectAudio()` and the `check` tool). */
  music?: MusicSummary;
  loop: boolean;
  start: number;
  end: number;
  initialVolume: number;
  volumeKeyframes: { time: number; value: number }[];
  /**
   * Time remap. `warp` maps the movie's time to the time `start` / `end` / `volumeKeyframes` are measured in (a remapped composition's
   * local time), NaN where it is silent. `sourceMap` maps that time to a position in the sound (the layer's own speed / `time`); absent:
   * the sound plays straight from `start`. The mixer resamples through them, so a speed other than 1 changes the pitch.
   */
  warp?: (t: number) => number;
  sourceMap?: (u: number) => number;
}
