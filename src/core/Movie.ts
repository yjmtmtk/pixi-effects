import { usesAdvancedBlend, enableAdvancedBlend, usesBackdropFilter, useBackBuffer } from './blend';
import { soundsBase } from '../audio/music/soundsBase';
import { Application, Assets, Container, Culler, Rectangle, extensions, CullerPlugin } from 'pixi.js';
import { createTimeline, lengthen, type Timeline } from './timelineEngine';
import { forgetAssets, heldWholeBytes, loadAssets, lookupOf, releaseAssets, stageAssets, type AssetChange, type AssetState } from './AssetLoader';
import type { AssetLookup } from './assetLookup';
import { gpuAlphaReader, pixiTextureOps, type ImageStreamer, type ImageStreamerStats } from './ImageStreamer';
import { WHOLE_COPIES, resolveImageMaxSize, resolveImageMemory, textureBytes, type DeviceClass } from './imageBudget';
import { collectImagePins, collectImageUses, planImages, type ImageUse, type PinReason } from './imagePlan';
import { installQuietUnbind, quietUnbind } from './quietUnbind';
import { ScreenAwake } from './keepAwake';
import { CompositionSequence } from '../sequences/Composition';
import { mixdown, limitMix, normalizeMix, cleanMix, type MixStats } from './AudioMixer';
import { analyzeAudio, type AudioReport, type AudioInspectOptions } from './inspectAudio';
import { inspectFonts, type FontReport } from './inspectFonts';
import { namedScenes } from './scenes';
import { collectTimeFilters, type TimeFilter } from './timeFilters';
import { resolveAtList, reviewMovie, type ReviewOptions, type ReviewReport } from './review';
import { onionAlphas, onionTimes } from './onion';
import { exportFrames, planExport, type ExportPlan } from './Renderer';
import { expandTransitions, carryTransitionWindows } from './Transitions';
import { canvasProblems, canvasReport, type CanvasRow } from './canvasCheck';
import { inspectScene, type InspectReport, type InspectOptions } from './inspect';
import { pickScene, type PickHit, type PickOptions } from './pick';
import { placeFollows, pointOf, resolveTarget, type FollowComposition, type Resolved } from './follow';
import { textPictureOf } from './textPicture';
import { commitReuse, reusePoolOf, type ReusePool } from './reuse';
import { startHover, type HoverOptions } from './hover';
import { collectTimeline, timelineHtml, timelineSvg, type TimelineData, type TimelineHtmlOptions, type TimelineSvgOptions } from './timelineChart';
import { pickFrames, sheetLayout } from './frames';
import { warnUnknownOptions, suggestName } from './options';
import { normalizeVars, applyVars, numericVars, lintVars, type Vars } from './vars';
import { expandComponents } from './components';
import { resolveMoments, type MarkerTime } from './moments';
import { lintTransitions } from './transitionLint';
import { rootSize, rebuildDuration, positiveNumber } from './rootSize';
import { mixKey, MixCache } from './mixCache';
import { startWhenRunning, audioIsBlocked } from './startWhenRunning';
import { normalizePoster } from './poster';
import { normalizeStops, type Stop } from './stops';
import { maskSourceOf } from './matte';
import { resolveLoader, dismissLoader, failLoader, setLoaderProgress, type LoaderOption } from './loader';
import { LoadProgress, type LoadProgressState, type LoadStage } from './loadProgress';
import { resolveMotionBlur, blurTimes, type MotionBlurSpec, type MotionBlurOptions, type ResolvedMotionBlur } from './motionBlur';
import { ensureFilterLibrary } from '../filters/named';
import type { Sequence } from '../sequences/Base';
import type {
  AssetSpec, CompositionSpec, CompositionShape, AudioDescriptor,
} from '../types';

extensions.add(CullerPlugin);

export interface MovieOptions {
  width?: number;
  height?: number;
  duration?: number;
  frameRate?: number;
  background?: string;
  canvas?: HTMLCanvasElement;
  assets?: AssetSpec[];
  composition?: CompositionSpec;
  /**
   * Named variables: numbers an expression reads as identifiers (`x: 'W/2 + shift'`) and strings that `{name}` stands for anywhere in the
   * composition (`text: '{title}'`, `fill: '{accent}'`). Change them later with `movie.setVars()`, which rebuilds the movie at the same time.
   * A name an expression already means (`W`, `t`, `sin`, `PI`, `value` …) is refused.
   */
  vars?: Vars;
  /**
   * The poster time in seconds: the moment that stands for the movie before it plays. The canvas shows that frame once the movie is
   * ready, the playhead stays at 0 and play starts from 0 (like `<video poster>`); `movie.posterImage()` is that picture. A negative
   * value counts back from the end. Default: none (the first frame).
   */
  poster?: number;
  /**
   * Motion blur for everything that is *made* (not for live playback): `render()`, `snapshot()` and `contactSheet()` expose each frame
   * over a shutter interval and average `samples` renders of it, so fast motion smears like on film. `true` is 8 samples at a 180° shutter,
   * a number is the sample count, `{ samples, shutter }` sets both. Default: off. Each of those calls can override it (`false` turns it off).
   */
  motionBlur?: MotionBlurSpec;
  /**
   * The page's loader (see `pixi-effects/loader.css`): an element, a selector, or `false` for none. By default a `.pe-loader` next to
   * the canvas is used. It is faded out once the movie is ready (the poster is on the canvas) and, if `init()` fails, it stops and says so.
   */
  loader?: LoaderOption;
  /** Start with `movie.loop` on: playing goes back to the start at the end instead of stopping. Default false (like a `<video>`). */
  loop?: boolean;
  /**
   * The loudness of the whole mix in LUFS (ITU-R BS.1770): `-16` is usual for web video. The finished mix gets one gain (up or down) so its integrated loudness is that number: a look-ahead limiter takes a click or a hit on top of a quiet bed down (by up to 10 dB) and the true peak
   * never passes -1 dBTP. A mix whose peaks are out of that reach stops short, and `inspectAudio()` / `check` say how far it got and why. Default: off (the mix is what the layers make; `check` says when it is quiet).
   * A number of 0 or below, or `false`.
   */
  loudness?: number | false;
  /**
   * Megabytes of decoded photos (png, jpg, webp, avif, gif, bmp) the movie keeps at once. While all its photos fit, they all load at init as
   * always; over it, each loads near its turn and is released when room is needed (photos on screen together all stay loaded), so a film of hundreds of
   * photos plays on a phone. What is drawn never changes, only when memory is used. Default 1024 on a desktop, 384 on a phone or a tablet;
   * a number written here is used on every device. `movie.imageMemory` is the number in use.
   */
  imageMemory?: number;
  /**
   * Keep the screen on while the movie plays or exports (the browser's Screen Wake Lock; a canvas is not a `<video>`, so a phone dims and
   * locks the screen otherwise). Default true; nothing happens where the browser has no Screen Wake Lock. `false` never asks.
   */
  keepAwake?: boolean;
  /**
   * The most pixels on a photo's long side: a larger photo is decoded smaller, its aspect kept, and drawn at its own size (only sharpness
   * changes; `imageMemory` counts the decoded pixels). With it the photos are the movie's own: never in PixiJS's `Assets` (reach them with an
   * image layer, a luma map, `ctx.texture`), each decoded at this movie's cap. A whole number of 16 or more; default none (full size).
   */
  imageMaxSize?: number;
  /**
   * Where the recorded instruments of `music` come from (`sound: 'recorded'`, or an instrument such as `cello`): a folder or URL holding
   * `catalog.json`, `gm/` and `kits/`, such as `'./sounds/'` made by `npx pixi-effects sounds fetch <page.html>`, for a page that works
   * offline. Default: the `pixi-effects-sounds` package on jsDelivr. Only the files a score uses are fetched; a synthesised score fetches nothing.
   */
  sounds?: string;
}

export type { MotionBlurSpec, MotionBlurOptions };

export interface RenderOptions {
  /** Motion blur for this export (see `MovieOptions.motionBlur`); overrides the movie's own setting, `false` turns it off. */
  motionBlur?: MotionBlurSpec;
  /** `mp4`, `mov`, `webm`, `mkv`: the picture with its sound. `wav`, `ogg`: only the sound of the movie (an error when it has none). */
  format?: 'mp4' | 'mov' | 'webm' | 'mkv' | 'wav' | 'ogg';
  video?: {
    /** `'avc'` (H.264), `'hevc'`, `'vp9'`, `'av1'`, `'vp8'`: default the usual one for the format, the next that works if this browser cannot encode it; a name you give is never swapped. */
    codec?: string;
    /** A quality name, or bits a second: `8_000_000` or `'8M'`, `'800k'`. */
    bitrate?: 'very-low' | 'low' | 'medium' | 'high' | 'very-high' | number | string;
    /** Where to encode: `'prefer-hardware'`, `'prefer-software'` or `'no-preference'` (default). */
    hardware?: 'no-preference' | 'prefer-hardware' | 'prefer-software';
    /** Seconds between keyframes (default 2): shorter seeks faster and makes a bigger file. */
    keyFrameInterval?: number;
  };
  audio?: { codec?: string; bitrate?: 'very-low' | 'low' | 'medium' | 'high' | 'very-high' | number | string };
  /**
   * Only part of the movie: `[from, to]` in seconds. The file starts at 0 and its sound is cut the same way (with a 10 ms fade on a cut
   * edge). Past the end or backwards is an error.
   */
  range?: [number, number];
  /** Only one top-level layer (a scene), from its start to its end, by its name: as `range`. An unknown name is an error. */
  scene?: string;
  /** Output size relative to the canvas, above 0 and at most 1. Each frame is drawn at full size and copied smaller before it is encoded: the file and the encoding get smaller, the drawing is not faster. */
  scale?: number;
  /** For looking, not for delivering: `scale: 0.5`, `video.bitrate: 'low'` and no motion blur. Anything you set yourself wins. */
  draft?: boolean;
}

export interface ThumbnailOptions {
  /** Width of the picture in px (default 160); the height follows the movie's shape. */
  width?: number;
  /** Instead of `width`: the size relative to the canvas (0 to 4). */
  scale?: number;
}

export interface SnapshotOptions {
  /** Motion blur for this picture (see `MovieOptions.motionBlur`); overrides the movie's own setting, `false` turns it off. */
  motionBlur?: MotionBlurSpec;
  /** Output size relative to the canvas (default 1). */
  scale?: number;
  /** `'image/png'` (default) or `'image/jpeg'`. */
  type?: 'image/png' | 'image/jpeg';
  /** JPEG quality, 0 to 1 (the encoder's default when left out). */
  quality?: number;
  /** Return a `data:` URL string instead of a Blob (handy for scripts that can only return text), or `'imageData'`: the pixels as an `ImageData` (to measure, compare). */
  as?: 'blob' | 'dataURL' | 'imageData';
}

/** What `movie.rebuild()` may change: the composition itself, variables (a partial set), the size of the movie, its length, the assets. */
export interface RebuildOptions {
  composition?: CompositionSpec;
  vars?: Vars;
  width?: number;
  height?: number;
  /**
   * The movie's new length in seconds (more than 0); from then on the length is the one written, like `init({ duration })`. Without it, a
   * length nobody wrote follows the new composition's own `duration`, and a written one stays (said when the composition's differs).
   */
  duration?: number;
  /**
   * The whole new list of assets, as in `movie.init({ assets })`. An asset whose name and `src` are the same (`===`; a Blob by identity) is
   * kept as it is loaded; the others are added (loaded while the old composition plays) or removed (let go after the swap).
   */
  assets?: AssetSpec[];
}
export type RebuildReason = 'vars' | 'resize' | 'rebuild';
/** What a rebuild did: how long it took, whether the sound was mixed again (`'mixed'`), reused from the last mix (`'reused'`) or there is none, and where the playhead was put back. */
export interface RebuildReport {
  reason: RebuildReason;
  ms: number;
  audio: 'reused' | 'mixed' | 'none';
  frame: number;
  playing: boolean;
  /** True when nothing changed (`setVars` with the values it already has): nothing was rebuilt. */
  unchanged?: boolean;
  /** With `rebuild({ assets })`: the names of the assets added and removed (a replaced one is in both). */
  assets?: { added: string[]; removed: string[] };
}

export interface ContactSheetOptions {
  /** Motion blur for these pictures (see `MovieOptions.motionBlur`); overrides the movie's own setting, `false` turns it off. */
  motionBlur?: MotionBlurSpec;
  /** Frames to show. Default: `count` frames spread evenly over the movie. */
  frames?: number[];
  /** Times in seconds to show (used when `frames` is not given). */
  times?: number[];
  /** How many frames when neither `frames` nor `times` is given. Default 6. */
  count?: number;
  /** Columns in the grid. Default 3. */
  columns?: number;
  /** Width of each picture in pixels. Default 480. */
  cellWidth?: number;
  as?: 'blob' | 'dataURL';
}

export interface OnionSkinOptions {
  /** Where the movement starts, in seconds. Default 0. */
  from?: number;
  /** Where it ends, in seconds. Default: the end of the movie. */
  to?: number;
  /** How many frames are overlaid, 1–64, spread evenly from `from` to `to`. Default 8. */
  count?: number;
  /** Output size relative to the canvas, above 0 and at most 4. Default 1. */
  scale?: number;
  /** Motion blur for these pictures (see `MovieOptions.motionBlur`); overrides the movie's own setting, `false` turns it off. */
  motionBlur?: MotionBlurSpec;
  as?: 'blob' | 'dataURL';
}

export interface FrameEvent { frame: number; totalFrames: number }
/** How far `render()` is: `progress` 0 to 1 (as `loadprogress`), the frame just encoded and the movie's frame count. */
export interface RenderProgressEvent { progress: number; frame: number; totalFrames: number }
/** `volumechange`: the values after the change. */
export interface VolumeEvent { volume: number; muted: boolean }
/** `loopchange`: the value of `movie.loop` after the change. */
export interface LoopEvent { loop: boolean }
/** `error`: something failed in `init()`, `render()` or during playback. The call that failed still rejects / warns as before. */
export interface MovieErrorEvent { where: 'init' | 'render' | 'playback' | 'rebuild'; message: string; error: unknown }

type Listener = (...args: any[]) => void;

export class Movie {
  private _events: Record<string, Listener[]> = {};
  private _initState: 'idle' | 'pending' | 'ready' | 'destroyed' = 'idle';
  app: Application | null = null;
  /** @internal The timeline engine (the movie's clock). Not part of the 1.0 promise: seek with gotoFrame, play with play(). */
  timeline: Timeline | null = null;
  audioBuffer: AudioBuffer | null = null;
  /** @internal */
  audioSource: AudioBufferSourceNode | null = null;
  /** @internal */
  gainNode: GainNode | null = null;
  private _cancelAudioStart: (() => void) | null = null;
  /** The poster time in seconds (`movie.init({ poster })`), or null. */
  poster: number | null = null;
  /** The stops of the composition (`composition.stops`), checked and in order: named times for a presentation to pause on (`pixi-effects/present`). Empty for an ordinary movie. */
  stops: Stop[] = [];
  /** The frame `playUntil()` is playing toward, or null (also null while it plays to the end). */
  private _until: number | null = null;
  private _untilWaiters: Array<(landed: boolean) => void> = [];
  /** The motion blur `render()`, `snapshot()` and `contactSheet()` apply unless told otherwise (`movie.init({ motionBlur })`), or null. */
  motionBlur: ResolvedMotionBlur | null = null;
  private _posterFrame: number | null = null;
  /** The canvas shows the poster picture while the playhead is still at frame 0 (like `<video poster>`): the first seek or play replaces it. */
  private _atPoster = false;
  /** > 0 while the movie moves its own playhead (playback, render, snapshot, contactSheet): those are not the seeks `seeking` / `seeked` report. */
  private _quiet = 0;
  private _volume = 1;
  private _muted = false;
  private _loop = false;
  private _isPlaying = false;
  /** The screen wake lock (`init({ keepAwake })`): held while it plays or exports; null with `keepAwake: false`. */
  private _awake: ScreenAwake | null = null;
  /** The exports (`render()`) running now. */
  private _exports = 0;
  private _currentFrame = 0;
  private _totalFrames = 0;
  private _width = 0;
  private _height = 0;
  private _duration = 0;
  private _frameRate = 30;
  /** `init({ sounds })`, made absolute: where the recorded instruments come from (undefined: the default CDN). */
  private _sounds: string | undefined;
  private _background = '#000000';
  /** `imageMemory` in use and where it came from, or null before init. */
  private _imageBudget: { mb: number; from: 'written' | DeviceClass; maxSize: number | null } | null = null;
  /** The photos' streamer when they are over `imageMemory`, else null (they are all in Assets). */
  private _images: ImageStreamer | null = null;
  /**
   * The movie's assets as loaded (init's, then each `rebuild({ assets })`'s): the photos' decoded bytes, the pictures that are not photos,
   * the object URLs made for Blob sources (revoked by destroy()).
   */
  private _assets: AssetState | null = null;
  /** How the trees find the movie's assets by name (its list as it is now). */
  private _assetLookup: AssetLookup | undefined;

  // The state is read: writing it does not seek, play or resize, so a write says which call does (a module is strict: a bare getter would
  // throw a TypeError that names nothing). `movie.currentFrame = 90` reads like `video.currentTime = t`.
  /** The frame on screen (read-only: `await movie.gotoFrame(n)` moves it). */
  get currentFrame(): number { return this._currentFrame; }
  set currentFrame(_v: number) { readOnly('currentFrame', 'to move the playhead, await movie.gotoFrame(90)'); }
  /** Whether it is playing (read-only: `play()` / `pause()`). */
  get isPlaying(): boolean { return this._isPlaying; }
  set isPlaying(_v: boolean) { readOnly('isPlaying', 'call movie.play() or movie.pause()'); }
  /** How many frames the movie has: duration × frameRate (read-only). */
  get totalFrames(): number { return this._totalFrames; }
  set totalFrames(_v: number) { readOnly('totalFrames', 'it is duration × frameRate, set by movie.init({ duration, frameRate }) and movie.rebuild({ duration })'); }
  /** The canvas width in pixels (read-only: `resize()`). */
  get width(): number { return this._width; }
  set width(_v: number) { readOnly('width', 'to change the size, await movie.resize(width, height)'); }
  /** The canvas height in pixels (read-only: `resize()`). */
  get height(): number { return this._height; }
  set height(_v: number) { readOnly('height', 'to change the size, await movie.resize(width, height)'); }
  /** The length in seconds (read-only). */
  get duration(): number { return this._duration; }
  set duration(_v: number) { readOnly('duration', 'it is set by movie.init({ duration }) and movie.rebuild({ duration })'); }
  /** Frames a second (read-only). */
  get frameRate(): number { return this._frameRate; }
  set frameRate(_v: number) { readOnly('frameRate', 'it is set by movie.init({ frameRate })'); }
  /** The colour behind the picture (read-only). */
  get background(): string { return this._background; }
  set background(_v: string) { readOnly('background', 'it is set by movie.init({ background })'); }
  private _audioContext: AudioContext | null = null;
  private _rootSequence: Sequence | null = null;
  /** The filters that take the time of the frame they draw (`grain`), collected once after the build. */
  private _timeFilters: TimeFilter[] = [];
  /** While a motion-blurred frame is exposed: the frame's own time, so all its sub-frames share one grain frame (and not the playhead's). */
  private _nominalTime: number | null = null;
  private _feedTimeFilters(): void {
    if (!this._timeFilters.length) return;
    const t = this._nominalTime ?? this._timeOf(this._currentFrame);
    for (const f of this._timeFilters) f.setTime(t);
  }
  private _rootContainer: Container | null = null;
  private _raf: number | null = null;
  /** The variables now, and the names that were declared (a `setVars` of any other name is refused). */
  private _vars: Vars = {};
  /** @internal Every composition's markers on the movie's clock (for `check --at host@in`): those of the tree on stage. */
  _markers: MarkerTime[] = [];
  /** the markers of each built tree, taken over when that tree goes on stage (a rebuild that fails keeps the old ones) */
  private _markersOf = new WeakMap<object, MarkerTime[]>();
  private _saidMoments = new Set<string>();
  /** init gave the size: it wins over a size the composition names (said when they differ) */
  private _initSized = false;
  /** The length was written (`init({ duration })` or a `rebuild({ duration })`): a rebuild's composition does not change it (said when it differs). */
  private _lengthWritten = false;
  /** `init({ poster })` as given: a rebuild that changes the length counts it again (a negative one from the new end). */
  private _posterOption: unknown = undefined;
  /** The warnings about the length, the poster and the stops said so far: each once for the movie's life (a slider rebuilds on every move). */
  private _said = new Set<string>();
  /** Say `w` unless a warning with the same `key` was said. */
  private _sayOnce(w: string, key = w): void { if (!this._said.has(key)) { this._said.add(key); console.warn(w); } }
  /** The same warning about a poster or a stop at another length (a length slider): said once. */
  private _sayOnceAnyLength = (w: string): void => this._sayOnce(w, w.replace(/\((?:0 to )?[\d.]+ s\)/g, '(…)'));
  private _declared = new Set<string>();
  /** The composition as the author wrote it (before `{name}` is replaced): a rebuild starts from it. */
  private _composition: CompositionSpec | undefined;
  /** True once `resize()` was called: the size of the movie then replaces an explicit `width` / `height` of the composition. */
  private _resized = false;
  private _mixCache = new MixCache<MixStats | null>();
  private _rebuildRun: Promise<RebuildReport> | null = null;
  private _rebuildNext: { change: RebuildOptions; reason: RebuildReason; promise: Promise<RebuildReport>; resolve: (r: RebuildReport) => void; reject: (e: unknown) => void } | null = null;
  /** > 0 while a rebuild stops and restarts playback: `play` / `pause` are not announced then (a player's button must not flicker). */
  private _silent = 0;
  /** render() / peek() in flight: a rebuild does not swap the composition under them. */
  private _busy = 0;
  /** > 0 while the movie is moving its scene to another moment (a seek, a motion-blurred frame, the poster): a thumbnail does not start then. */
  private _moving = 0;
  /** The thumbnail being drawn, if any: a seek waits for it (it has the scene on another moment for a few microtasks). */
  private _thumbRun: Promise<void> | null = null;
  private _idleWaiters: Array<() => void> = [];
  /** What went into the mix, and its peak before limiting — kept for inspectAudio(). */
  private _audioSources: AudioDescriptor[] = [];
  private _mixStats: MixStats | null = null;
  private _loudness: number | null = null;          // init({ loudness }): the LUFS the whole mix is brought to (null: left as it is)

  on(event: 'ready', fn: () => void): this;
  on(event: 'frame', fn: (e: FrameEvent) => void): this;
  /** A jump to another frame (`gotoFrame`, a seek bar) starts / finishes. Not emitted for playback ticks, `render()`, `snapshot()` or `contactSheet()`. */
  on(event: 'seeking' | 'seeked', fn: (e: FrameEvent) => void): this;
  /** Playback ran off the end (after `pause`). Pausing by hand does not emit it. */
  on(event: 'ended', fn: () => void): this;
  on(event: 'volumechange', fn: (e: VolumeEvent) => void): this;
  /** `movie.loop` changed (set by the page, the bar's loop button or `init({ loop })` is not a change). */
  on(event: 'loopchange', fn: (e: LoopEvent) => void): this;
  on(event: 'error', fn: (e: MovieErrorEvent) => void): this;
  /** How far `render()` is: `progress` 0 to 1, once per encoded frame. */
  on(event: 'renderprogress', fn: (e: RenderProgressEvent) => void): this;
  /** How far `init()` is while it builds the movie: `{ stage: 'assets' | 'build' | 'sound' | 'frames', loaded, total, progress }`, `progress` 0 to 1. The page's `.pe-loader` shows it by itself. */
  on(event: 'loadprogress', fn: (e: LoadProgressState) => void): this;
  /** A `rebuild()` (a `setVars()` or a `resize()` too) finished: what it was and what it cost. */
  on(event: 'rebuilt', fn: (e: RebuildReport) => void): this;
  on(event: 'play', fn: () => void): this;
  on(event: 'pause', fn: () => void): this;
  on(event: string, fn: Listener): this {
    if (!MOVIE_EVENTS.includes(event)) {
      const guess = event === 'progress' ? null : suggestName(event, MOVIE_EVENTS);
      console.warn(event === 'progress'
        ? `pixi-effects: movie.on('progress'): the render's progress is 'renderprogress' (progress 0 to 1, as 'loadprogress')`
        : `pixi-effects: movie.on('${event}'): no such event${guess ? ` — did you mean '${guess}'?` : ''} (events: ${MOVIE_EVENTS.join(', ')})`);
    }
    (this._events[event] ??= []).push(fn);
    if (event === 'ready' && this._initState === 'ready') {
      try { fn(); } catch (e) { console.warn('pixi-effects: ready listener threw:', e); }
    }
    return this;
  }
  off(event: string, fn: Listener): this {
    const list = this._events[event];
    if (!list) return this;
    const i = list.indexOf(fn);
    if (i > -1) list.splice(i, 1);
    return this;
  }
  /** @internal */
  emit(event: string, ...args: unknown[]): void {
    for (const fn of this._events[event] ?? []) fn(...args);
  }

  get isReady(): boolean { return this._initState === 'ready'; }

  /** Milliseconds `init()` spent in each stage (assets, build, sound, frames), or null before it has finished: `check` says which stage is the slow one. */
  get loadStages(): Record<LoadStage, number> | null { return this._loadStages; }
  private _loadStages: Record<LoadStage, number> | null = null;

  /** Megabytes of decoded photos kept at once (`movie.init({ imageMemory })`, else the device's default), or null before init and after destroy(). */
  get imageMemory(): number | null { return this._imageBudget?.mb ?? null; }

  /** The most pixels on a photo's long side (`init({ imageMaxSize })`), or null (photos at their full size); null before init and after `destroy()`. */
  get imageMaxSize(): number | null { return this._imageBudget?.maxSize ?? null; }

  /**
   * @internal What the photos cost and whether they stream: `check` prints it. `from` is where `imageMemory` came from; under the budget
   * `streaming` is false and the streamer's counts are zeros. Null before init and after destroy().
   */
  get imageStats(): (ImageStreamerStats & { from: 'written' | DeviceClass; streaming: boolean; maxSize: number | null }) | null {
    const budget = this._imageBudget, init = this._assets;
    if (!budget || !init) return null;
    if (!this._images) {
      return { budgetMB: budget.mb, totalBytes: init.totalBytes, residentBytes: 0, reservedBytes: 0, residentCount: 0, peakBytes: 0, peakAt: null, neededPeakBytes: 0, neededPeakAt: null, streamed: 0, pinned: [], loads: 0, from: budget.from, streaming: false, maxSize: budget.maxSize };
    }
    const stats = this._images.stats;
    // the pictures that are not photos are whole in Assets: kept loaded, said beside the streamer's own pins
    const pinned = [...stats.pinned, ...init.otherImages.map(name => ({ name, reason: 'not a photo format' as const }))];
    return { ...stats, pinned, from: budget.from, streaming: true, maxSize: budget.maxSize };
  }

  /** True while the movie has sound but the browser keeps it silent until the viewer taps (iOS Safari, a page nobody has touched): a player can show "tap for sound"; the sound starts at a tap or key press that arrives while play() is pending, or at the next play() made from a tap. */
  get audioBlocked(): boolean { return audioIsBlocked(this._audioContext, !!this.audioBuffer); }

  /** The poster time as a frame number, or null. */
  get posterFrame(): number | null { return this._posterFrame; }

  /** Draw the poster frame on the canvas and leave the playhead where it is (frame 0): the picture before the movie plays. */
  private async _showPoster(): Promise<void> {
    if (this._posterFrame === null || !this.timeline) return;
    if (this._images) return this._showPosterStreaming();
    const back = this._currentFrame;
    this._currentFrame = this._posterFrame;                 // the drawing steps read the playhead
    this._moving++;
    try {
      this.timeline.time(this._timeOf(this._posterFrame));
      await this._awaitVideoFrames();
      this._updateSpace();
      this._renderNow();
    } finally {
      this._currentFrame = back;
      this._moving--;
    }
    this._atPoster = true;
  }

  /**
   * `_showPoster` when the photos stream: in a turn, the photos prepared before the scene moves (as a seek does). It and `_showPoster` draw
   * the poster the same way: a change to one is a change to the other (`_showPoster` keeps the code from before the photos streamed).
   */
  private async _showPosterStreaming(): Promise<void> {
    const turn = this._takeTurn(), release = typeof turn === 'function' ? turn : await turn;
    const back = this._currentFrame;
    this._moving++;
    try {
      if (this._posterFrame === null || !this.timeline) return;
      await this._preparePhotos(this._timeOf(this._posterFrame));
      if (this._posterFrame === null || !this.timeline) return;
      this._currentFrame = this._posterFrame;                 // the drawing steps read the playhead
      this.timeline.time(this._timeOf(this._posterFrame));
      await this._awaitVideoFrames(undefined, true);
      this._updateSpace();
      await this._drawWhenResident(this._timeOf(this._posterFrame));
      await this._preparePhotos(this._timeOf(this._posterFrame));    // drawn: the frame it left need not be kept now
    } finally {
      this._currentFrame = back;
      this._moving--;
      release();
    }
    this._atPoster = true;
  }

  /**
   * The picture at the poster time (frame 0 if the movie has none), as `snapshot()` returns it, and the movie is left as it was:
   * still showing the poster, or back at the frame it was at.
   */
  async posterImage(opts?: SnapshotOptions & { as?: 'blob' }): Promise<Blob>;
  async posterImage(opts: SnapshotOptions & { as: 'dataURL' }): Promise<string>;
  async posterImage(opts: SnapshotOptions = {}): Promise<Blob | string> {
    this._requireReady('posterImage');
    const back = this._currentFrame, wasAtPoster = this._atPoster;
    try {
      return await (this.snapshot as (f: number, o: SnapshotOptions) => Promise<Blob | string>)(this._posterFrame ?? 0, opts);
    } finally {
      this._currentFrame = back;                      // snapshot() moved the playhead to the poster: put it back before restoring the display
      if (wasAtPoster) await this._showPoster();
      else await this._quietly(() => this.gotoFrame(back, true));
    }
  }

  private _ensureAudioContext(): AudioContext {
    if (!this._audioContext) {
      const Ctx = (window as unknown as { AudioContext: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
        .AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this._audioContext = new Ctx();
    }
    return this._audioContext;
  }

  async init(options: MovieOptions = {}): Promise<void> {
    warnUnknownOptions('movie.init()', options, ['width', 'height', 'duration', 'frameRate', 'background', 'canvas', 'assets', 'composition', 'vars', 'poster', 'motionBlur', 'loader', 'loop', 'loudness', 'imageMemory', 'imageMaxSize', 'keepAwake', 'sounds']);
    if (options.keepAwake !== undefined && typeof options.keepAwake !== 'boolean') {
      throw new Error(`pixi-effects: movie.init({ keepAwake }) is true or false (keepAwake: false leaves the screen to the browser), got ${JSON.stringify(options.keepAwake)}`);
    }
    this._awake = options.keepAwake === false ? null : new ScreenAwake();
    if (options.loudness !== undefined && options.loudness !== false && !(typeof options.loudness === 'number' && Number.isFinite(options.loudness) && options.loudness <= 0 && options.loudness >= -70)) {
      throw new Error(`pixi-effects: movie.init({ loudness }) is the loudness of the whole mix in LUFS: a number from -70 to 0 (-16 is usual for web video: loudness: -16), or false for no change; got ${JSON.stringify(options.loudness)}`);
    }
    this._loudness = options.loudness === undefined || options.loudness === false ? null : options.loudness;
    const imageBudget = { ...resolveImageMemory(options.imageMemory), maxSize: resolveImageMaxSize(options.imageMaxSize) };
    this._sounds = soundsBase(options.sounds, 'movie.init()');
    this._initState = 'pending';
    try {
      // the size and the length: init's, or the composition's when init gives none (both, and different: init's, said)
      const sized = rootSize({ ...options, composition: options.composition as never });
      for (const w of sized.warnings) console.warn(w);
      this._width = sized.width;
      this._height = sized.height;
      this._duration = sized.duration;
      this._initSized = options.width !== undefined || options.height !== undefined;
      this._lengthWritten = options.duration !== undefined;
      this._posterOption = options.poster;
      this._frameRate = options.frameRate ?? 30;
      this._totalFrames = Math.round(this._duration * this._frameRate);
      const poster = normalizePoster(options.poster, this._duration, this._frameRate, this._sayOnceAnyLength);
      this.poster = poster.seconds;
      this.motionBlur = resolveMotionBlur(options.motionBlur, 'movie.init()');
      this._loop = options.loop === true;
      this._vars = normalizeVars(options.vars, 'movie.init()');
      this._declared = new Set(Object.keys(this._vars));
      this._composition = options.composition;
      this._resized = false;
      for (const w of lintComposition(options.composition, this._vars)) console.warn(w);
      this._mixCache.set(null, null);
      this.stops = normalizeStops(this._stopsOf(options.composition, this._vars), this._duration, this._frameRate, this._sayOnceAnyLength);
      this._posterFrame = poster.frame;
      this._background = options.background ?? '#000000';

      this.timeline = createTimeline({ paused: true, defaults: { ease: 'none' } });
      lengthen(this.timeline, this._duration);

      // Try WebGPU first, fall back to WebGL on any init failure. PIXI's
      // autoDetectRenderer only checks `navigator.gpu` existence — it doesn't
      // catch device-init failures (old drivers, GPU lost, hostile origin
      // policies). We wrap and retry so those cases don't break playback.
      const baseAppOptions = {
        width: this._width,
        height: this._height,
        background: this._background,
        antialias: true,
        resolution: 1,
        autoDensity: false,
        preserveDrawingBuffer: true,
        canvas: options.canvas,
      };
      installQuietUnbind();                                                   // before the first bind group (see quietUnbind)
      this.app = new Application();
      try {
        await this.app.init({ ...baseAppOptions, preference: 'webgpu' });
      } catch (err) {
        console.warn('pixi-effects: WebGPU init failed, falling back to WebGL —', err);
        // PIXI's Application.init can't be called twice on the same instance,
        // so create a fresh one for the fallback path.
        this.app = new Application();
        await this.app.init({ ...baseAppOptions, preference: 'webgl' });
      }

      const root = new Container();
      root.cullable = true;
      root.cullableChildren = true;
      root.cullArea = new Rectangle(0, 0, this._width, this._height);
      this.app.stage.addChild(root);
      this._rootContainer = root;

      const audioContext = this._ensureAudioContext();
      let loaderEl: HTMLElement | null | undefined;
      const lp = new LoadProgress(state => {
        if (loaderEl === undefined) loaderEl = resolveLoader(options.loader, options.canvas ?? (this.app?.canvas as HTMLCanvasElement | undefined) ?? null);
        setLoaderProgress(loaderEl, state);       // the loader first, so a listener sees what the viewer sees
        this.emit('loadprogress', state);
      }, { yieldEveryMs: (globalThis as { __peLoadYieldMs?: number }).__peLoadYieldMs });   // __peLoadYieldMs: a hook for the test that yielding changes nothing
      const assetCount = (options.assets ?? []).length;
      lp.begin('assets', assetCount);
      let assetsSeen = 0;
      const loaded = await loadAssets(options.assets ?? [], audioContext, imageBudget, pixiTextureOps(this.app.renderer, () => this._afterGpuLost(), imageBudget.maxSize), p => { const n = Math.round(p * assetCount); if (n > assetsSeen) { lp.tick(n - assetsSeen); assetsSeen = n; } });
      this._imageBudget = imageBudget;                          // only once the photos loaded: a failed init has no imageMemory
      this._images = loaded.streamer;
      this._assets = loaded;
      this._assetLookup = lookupOf(loaded);

      const composition = await this._construct(this._composition, this._vars, this._width, this._height, lp, this._resized || this._initSized);
      this._rootSequence = composition;
      this._markers = this._markersOf.get(composition) ?? [];
      if (composition.target) root.addChild(composition.target);
      composition.bindTimeline(this.timeline);
      this._timeFilters = collectTimeFilters(composition);
      if (this._images) {
        // (a photo no layer shows stays in the streamer, unloaded until a layer, a luma map or ctx.texture asks for it)
        this._planImages(composition);
        this._reserveWhole();
      }

      lp.begin('sound', 1);                                    // one whole: `mixdown` says how far it is
      await this._mixSound(composition, audioContext, lp);

      lp.begin('frames', 0);
      this.timeline.time(this._timeOf(0));                     // the first picture is the movie at its start: a `set` at 0 is already applied
      await this._awaitVideoFrames();
      this._updateSpace();
      this._renderNow();

      lp.finish();
      this._loadStages = lp.timings();
      this._initState = 'ready';
      if (this._posterFrame !== null) await this._showPoster();     // the canvas shows the poster until the first seek or play
      this.emit('ready');
      dismissLoader(resolveLoader(options.loader, options.canvas ?? (this.app?.canvas as HTMLCanvasElement | undefined) ?? null));
    } catch (err) {
      failLoader(resolveLoader(options.loader, options.canvas ?? null), 'COULD NOT LOAD');
      try { await this.destroy(); } catch (cleanupErr) {
        console.warn('pixi-effects: cleanup after init failure also threw:', cleanupErr);
      }
      this._emitError('init', err);
      throw err;
    }
  }

  /** The composition's stops in seconds: after its components and variables, a stop that names a moment (`'host@in'`) made a time. */
  private _stopsOf(composition: CompositionSpec | undefined, vars: Vars, duration = this._duration): CompositionSpec['stops'] {
    return resolveMoments(applyVars(expandComponents(composition).spec, vars), { duration, frameRate: this._frameRate }).spec?.stops;
  }

  /**
   * Build the composition tree for these variables and this size, off stage: `{name}` replaced, the root shape (with the numeric variables for the
   * expressions), transitions expanded, every layer built. Used by `init` and by `rebuild`.
   */
  private async _construct(composition: CompositionSpec | undefined, vars: Vars, width: number, height: number, lp?: LoadProgress, sizeWins = this._resized, reuse?: ReusePool, images: ImageStreamer | null = this._images, assets: AssetLookup | undefined = this._assetLookup, duration = this._duration): Promise<CompositionSequence> {
    // components placed first (their {params} before the movie's {vars}), then the moments by name (`at: 'host@in'`) become seconds
    const timed = resolveMoments(applyVars(expandComponents(composition).spec, vars), { duration, frameRate: this._frameRate });
    const spec = timed.spec;
    // said once each for the movie's life: a rebuild (new variables, a new composition) says only what is new
    for (const w of timed.warnings) if (!this._saidMoments.has(w)) { this._saidMoments.add(w); console.warn(w); }
    const rootShape: CompositionShape = {
      width, height, duration, frameRate: this._frameRate, vars: numericVars(vars),
      ...(this.app?.renderer ? { renderer: this.app.renderer } : {}),
      ...(images ? { images } : {}),
      ...(assets ? { assets } : {}),
      ...(this._sounds ? { sounds: this._sounds } : {}),
      ...(reuse ? { reuse } : {}),
      ...(lp ? { onLayerBuilt: async () => { lp.tick(); await lp.yieldIfDue(); } } : {}),
    };
    // Inject root dimensions before expanding transitions: the macro
    // expander reads `width` / `height` to compute filter areas, so the
    // values must be present on the spec it sees rather than being merged
    // in below as overrides. (After `resize()` the movie's size wins over a size the composition names.)
    const seededComposition = spec
      ? {
          ...spec,
          // the movie's size and length (taken from the composition at init when init gave none; after resize() the new size)
          width: sizeWins ? width : (spec.width ?? width),
          height: sizeWins ? height : (spec.height ?? height),
          duration,
        }
      : undefined;
    await ensureFilterLibrary(seededComposition);            // pixi-filters, only when a layer names one of its filters
    if (usesAdvancedBlend(seededComposition)) await enableAdvancedBlend(this.app!.renderer);
    if (usesBackdropFilter(seededComposition)) useBackBuffer(this.app!.renderer);                 // backdropBlur reads what is behind the layer: on WebGL from the back buffer   // (on the spec after {name} is replaced: a variable may name the mode)
    const userComposition = seededComposition ? expandTransitions(seededComposition) : undefined;
    const rootSeqSpec = {
      type: 'composition' as const,
      width,
      height,
      duration,
      ...userComposition,
    };
    if (userComposition) carryTransitionWindows(userComposition, rootSeqSpec);
    const sequence = new CompositionSequence(rootSeqSpec, null, rootShape);
    lp?.begin('build', countLayers(rootSeqSpec));
    try { await sequence.build(); }
    catch (err) { safeRun(() => sequence.destroy()); throw err; }
    this._markersOf.set(sequence, timed.markers);
    return sequence;
  }

  /** Make the sound of a built composition: the same mix as last time when the sounds are the same (`'reused'`), else mix it. */
  private async _mixSound(sequence: CompositionSequence, audioContext: AudioContext, lp?: LoadProgress, duration = this._duration): Promise<'reused' | 'mixed' | 'none'> {
    const audios: AudioDescriptor[] = [];
    sequence.collectAudio(audios, 0);
    let status: 'reused' | 'mixed' | 'none' = 'none';
    if (audios.length === 0) {
      this.audioBuffer = null; this._mixStats = null; this._mixCache.set(null, null);
    } else {
      const baseKey = mixKey(audios, duration, audioContext.sampleRate);
      const key = baseKey === null ? null : `${baseKey}|loudness:${this._loudness}`;
      const hit = this._mixCache.get(key);
      if (hit) { this.audioBuffer = hit.buffer; this._mixStats = hit.extra; status = 'reused'; }
      else {
        this.audioBuffer = await mixdown(audios, duration, audioContext.sampleRate, lp ? async (done) => { lp.part(done); await lp.yieldIfDue(); } : undefined);
        if (this.audioBuffer) cleanMix(this.audioBuffer, audios);                                                 // a NaN or an Infinity would silence or blind everything after
        const loudness = this.audioBuffer && this._loudness !== null ? await normalizeMix(this.audioBuffer, this._loudness, lp ? () => lp.yieldIfDue() : undefined) : undefined;      // before the limiter: it then has nothing to do
        this._mixStats = this.audioBuffer ? { ...limitMix(this.audioBuffer, audios), ...(loudness ? { loudness } : {}) } : null;
        this._mixCache.set(key, this.audioBuffer, this._mixStats);
        status = 'mixed';
      }
      lp?.tick();
    }
    this._audioSources = audios;
    return status;
  }

  /** The variables now (a copy; change them with `setVars()`). */
  get vars(): Readonly<Vars> { return { ...this._vars }; }

  /**
   * Change variables and rebuild at the same time. Only the declared names (`movie.init({ vars })`) are accepted; another name says which one it
   * looks like and is ignored. Values it already has change nothing: no rebuild (`unchanged: true`).
   */
  async setVars(changes: Vars): Promise<RebuildReport> {
    this._requireReady('setVars');
    return this._rebuild({ vars: changes }, 'vars');
  }

  /** Make the movie `width` x `height` pixels (the canvas, and `W` / `H` / `GW` / `GH` in every expression) and rebuild at the same time. */
  async resize(width: number, height: number): Promise<RebuildReport> {
    this._requireReady('resize');
    return this._rebuild({ width, height }, 'resize');
  }

  /**
   * Build the composition again, with what `change` replaces (variables, the composition, the size, the length, the list of assets), and put
   * the movie back where it was: the same frame (the new last frame when the movie got shorter than that), playing or not, the poster if that
   * was shown. The new composition is built first: when that fails the
   * old one stays (with its assets), `error` is emitted and the promise rejects. The sound is mixed again only when it changed (`audio: 'reused'`
   * otherwise). Calls that arrive while a rebuild runs are joined into one more rebuild (the latest values win), so a slider can call it on
   * every move.
   */
  async rebuild(change: RebuildOptions = {}): Promise<RebuildReport> {
    return this._rebuild(change, 'rebuild');
  }

  private async _rebuild(change: RebuildOptions, reason: RebuildReason): Promise<RebuildReport> {
    this._requireReady('rebuild');
    warnUnknownOptions('movie.rebuild()', change, ['composition', 'vars', 'width', 'height', 'duration', 'assets']);
    if (this._rebuildRun) {
      if (!this._rebuildNext) {
        let resolve!: (r: RebuildReport) => void, reject!: (e: unknown) => void;
        const promise = new Promise<RebuildReport>((res, rej) => { resolve = res; reject = rej; });
        this._rebuildNext = { change: {}, reason, promise, resolve, reject };
      }
      const next = this._rebuildNext;
      // (a key given as undefined says nothing: it does not erase a value a call before it queued, as running them one after the other would not)
      const given = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)) as RebuildOptions;
      next.change = { ...next.change, ...given, vars: { ...(next.change.vars ?? {}), ...(change.vars ?? {}) } };
      if (reason !== 'vars') next.reason = reason;
      return next.promise;
    }
    return this._runRebuild(change, reason);
  }

  private _runRebuild(change: RebuildOptions, reason: RebuildReason): Promise<RebuildReport> {
    const run = this._doRebuild(change, reason);
    this._rebuildRun = run;
    const settled = () => {
      if (this._rebuildRun === run) this._rebuildRun = null;
      const next = this._rebuildNext;
      if (next && this._initState === 'ready') { this._rebuildNext = null; this._runRebuild(next.change, next.reason).then(next.resolve, next.reject); }
      else if (next) { this._rebuildNext = null; next.reject(new Error('pixi-effects: the movie was destroyed before the rebuild could run')); }
    };
    run.then(settled, settled);
    return run;
  }

  private async _doRebuild(change: RebuildOptions, reason: RebuildReason): Promise<RebuildReport> {
    const started = performance.now();
    const root = this._rootContainer, app = this.app;
    if (!root || !app) throw new Error('pixi-effects: movie.rebuild() needs a ready movie — await movie.init(...) first');
    const who = `movie.${reason === 'vars' ? 'setVars' : 'rebuild'}()`;
    let sequence: CompositionSequence | null = null;
    let reusePool: ReusePool | null = null;
    let swapped = false;
    /** The sound before the mix: put back when the rebuild fails after it (the mix is made before the swap). */
    let soundBefore: { buffer: AudioBuffer | null; stats: MixStats | null; sources: AudioDescriptor[] } | null = null;
    /** `rebuild({ assets })`: the new list made ready; committed after the swap, taken back when the rebuild fails before it. */
    let staged: AssetChange | null = null;
    const alive = () => { if (this._initState !== 'ready') throw new Error('pixi-effects: the movie was destroyed while it was being rebuilt'); };
    try {
      // what changes
      const vars: Vars = { ...this._vars };
      let changed = false;
      if (change.vars !== undefined) {
        const given = normalizeVars(change.vars, who);
        for (const [name, value] of Object.entries(given)) {
          if (!this._declared.has(name)) {
            const guess = suggestName(name, [...this._declared]);
            console.warn(`pixi-effects: ${who}: "${name}" is not a declared variable${guess ? ` — did you mean "${guess}"?` : ''} (declared in movie.init({ vars }): ${[...this._declared].join(', ') || 'none'}); ignored`);
            continue;
          }
          if (vars[name] !== value) { vars[name] = value; changed = true; }
        }
      }
      for (const [k, v] of [['width', change.width], ['height', change.height]] as const) {
        if (v !== undefined && !(Number.isFinite(v) && v >= 1)) throw new Error(`pixi-effects: movie.rebuild(): ${k} must be a number of pixels (1 or more), got ${JSON.stringify(v)}`);
      }
      if (change.duration !== undefined && positiveNumber(change.duration) === undefined) {
        throw new Error(`pixi-effects: movie.rebuild(): duration must be a length in seconds (more than 0), got ${JSON.stringify(change.duration)}`);
      }
      const width = change.width ?? this._width, height = change.height ?? this._height;
      const sizeChanged = width !== this._width || height !== this._height;
      const composition = change.composition ?? this._composition;
      if (change.composition !== undefined) for (const w of lintComposition(change.composition, vars)) console.warn(w);
      // the length, by the size's rule: rebuild({ duration }) sets it; one nobody wrote follows the new composition's own duration
      // (a composition only when the rebuild brings one: the one on stage was said when it came)
      const length = rebuildDuration({ current: this._duration, written: this._lengthWritten, given: change.duration, composition: change.composition });
      if (length.warning) this._sayOnce(length.warning);
      const duration = length.duration;
      const lengthChanged = duration !== this._duration;
      // the movie at the new length: its frames, its poster (counted again from the one init was given; said at the swap)
      const posterWarnings: string[] = [];
      const nextLength = lengthChanged
        ? { duration, totalFrames: Math.round(duration * this._frameRate), poster: normalizePoster(this._posterOption, duration, this._frameRate, w => posterWarnings.push(w)) }
        : null;
      changed = changed || sizeChanged || lengthChanged || change.composition !== undefined || reason === 'rebuild';
      if (!changed) return { reason, ms: 0, audio: 'none', frame: this._currentFrame, playing: this._isPlaying, unchanged: true };

      // the new list of assets: the added ones load off the stage while the old composition goes on; a streamed photo removed or replaced
      // is kept for the tree on stage under another key until the swap (its plan follows it at once)
      if (change.assets !== undefined) {
        staged = await stageAssets(change.assets, this._assets!, retired => { const onStage = this._rootSequence; if (onStage) this._planImages(onStage, retired); });
        alive();
      }
      const retired = staged?.retired;
      const assetsAdded = staged?.added ?? [], assetsRemoved = staged?.removed ?? [];
      const images = staged ? staged.streamer : this._images;
      // build the new composition and its sound off the stage, while the old one goes on (playing, seekable): the size and the swap come last.
      // A layer of the old tree is not taken over when an asset its setup may read by name (a scene2d or scene3d setup) is removed or
      // replaced, nor when the photos start to stream with this list (a scene2d's ctx.texture was made for a movie without a streamer)
      const lendable = !staged || (staged.removed.length === 0 && staged.streamer === this._images);
      reusePool = reusePoolOf(lendable ? this._rootSequence as CompositionSequence | null : null);
      sequence = await this._construct(composition, vars, width, height, undefined, this._resized || this._initSized || sizeChanged, reusePool, images, staged ? staged.lookup : this._assetLookup, duration);
      alive();
      const timeline = createTimeline({ paused: true, defaults: { ease: 'none' } });
      lengthen(timeline, duration);
      sequence.bindTimeline(timeline);
      const hadSound = this.audioBuffer !== null;
      soundBefore = { buffer: this.audioBuffer, stats: this._mixStats, sources: this._audioSources };
      const audio = await this._mixSound(sequence, this._ensureAudioContext(), undefined, duration);
      const soundChanged = audio === 'mixed' || (audio === 'none' && hadSound);
      // not under a render() / peek(); when the photos stream, not between a frame made ready for the old tree and its draw either (the
      // photos it made ready are the old tree's)
      let release: () => void = () => {};
      // a seek asked once the swap has asked for its turn waits for the swap, then draws the new tree where it was asked (read before
      // asking: a seek that asks while the swap waits for its turn is one of those)
      let askedAtSwap = this._gotoAsked;
      for (;;) {
        while (this._busy > 0) { await new Promise<void>(r => this._idleWaiters.push(r)); }
        if (!this._images) break;
        askedAtSwap = this._gotoAsked;
        const turn = this._takeTurn();
        release = typeof turn === 'function' ? turn : await turn;
        if (this._busy === 0) break;
        release();
      }
      try {
        alive();
        const onStage = this._rootSequence;
        if (images && onStage) {
          // the new tree's photos at this moment load while the old tree is still on stage, its own kept (a plan of both trees): the swap
          // shows no photo missing. A streamer new with this list of assets is the new tree's alone (the old tree shows Assets' photos)
          const own = images === this._images;
          const pins = own ? this._imagePins(onStage, retired) : new Map<string, PinReason>();
          for (const [name, reason] of collectImagePins(sequence)) if (!pins.has(name)) pins.set(name, reason);
          images.setPlan(planImages([...(own ? this._imageUses(onStage, retired) : []), ...collectImageUses(sequence)], pins));
          // (at a new length the new tree shows the moment shown clamped to its end, or its own poster: the old tree's moment is kept)
          await images.prepare(this._shownTimeAt(nextLength), nextLength ? this._shownTime() : undefined);
          alive();
          // no turn holds a playing movie without a streamer still: the moment shown may have moved on meanwhile, its photos are made ready
          // again (nothing waits from this check to the swap). A few times at most: loads slower than playback swap on, and the put-back
          // below draws the moment then with its photos
          for (let again = 0; again < SWAP_PREPARES && !own && !images.residentAt(this._shownTimeAt(nextLength)); again++) { await images.prepare(this._shownTimeAt(nextLength)); alive(); }
        }
      } catch (e) { release(); throw e; }

      // the swap, in one go: what the movie is doing NOW (the user may have paused, sought or played meanwhile) is what it keeps doing
      const wasPlaying = this._isPlaying, frame = this._currentFrame, wasAtPoster = this._atPoster;
      const oldSize = { w: this._width, h: this._height }, oldResized = this._resized;
      // a playing movie whose sound stays the same is not stopped at all: the frame clock and the sound go on, only the picture's tree is swapped
      const goOn = wasPlaying && !soundChanged;
      this._silent++;
      try {
        if (goOn) this._cancelUntil(); else this.pause();                     // (a `playUntil()` in flight ends here too)
        if (sizeChanged) {
          try {
            this._width = width; this._height = height; this._resized = true;
            app.renderer.resize(width, height);
            root.cullArea = new Rectangle(0, 0, width, height);
          } catch (e) {
            this._width = oldSize.w; this._height = oldSize.h; this._resized = oldResized;
            safeRun(() => app.renderer.resize(oldSize.w, oldSize.h));
            root.cullArea = new Rectangle(0, 0, oldSize.w, oldSize.h);
            if (wasPlaying && !goOn) this.play();
            throw e;
          }
        }
        const old = this._rootSequence, oldTimeline = this.timeline;
        // the new tree goes on stage at the moment shown, not at its timeline's 0: PixiJS's ticker may draw it before the put-back below
        // has its turn (a playback frame queued meanwhile may be loading a photo)
        if (images) timeline.time(this._shownTimeAt(nextLength));
        if (old?.target) root.removeChild(old.target);
        if (sequence.target) root.addChild(sequence.target);
        this._rootSequence = sequence;
        this._markers = this._markersOf.get(sequence) ?? [];
        commitReuse(sequence, reusePool);                                     // a layer that took over an old layer's state owns it now
        this.timeline = timeline;
        this._timeFilters = collectTimeFilters(sequence);
        if (staged) this._images = staged.streamer;                          // (the photos may stream from this list on)
        this._planImages(sequence);                                           // the new tree's photos: when each is on screen, what it keeps loaded
        const loud = quietUnbind();
        try { safeRun(() => old?.destroy()); } finally { loud(); }
        safeRun(() => oldTimeline?.kill());
        if (staged) {
          // the old tree is gone: what the new list does not have is let go
          const done = staged;
          staged = null;
          const shown = new Set([...collectImageUses(sequence).map(u => u.asset), ...collectImagePins(sequence).keys()]);
          safeRun(() => done.commit(shown));
          this._reserveWhole();
        }
        this._vars = vars;
        this._composition = composition;
        this._lengthWritten = length.written;
        if (nextLength) {
          // the length goes with the tree: the frames, the poster
          this._duration = nextLength.duration;
          this._totalFrames = nextLength.totalFrames;
          this.poster = nextLength.poster.seconds;
          this._posterFrame = nextLength.poster.frame;
          for (const w of posterWarnings) this._sayOnceAnyLength(w);
        }
        this.stops = normalizeStops(this._stopsOf(composition, vars, duration), duration, this._frameRate, this._sayOnceAnyLength);
        sequence = null;
        swapped = true;
      } finally { this._silent--; release(); }

      // put the movie back where it was; the swap has happened, so a picture that cannot be drawn is a playback error, not a failed rebuild
      // (a seek or a playback frame asked while the swap waited draws the new tree where it was asked: putting it back here would undo it)
      try {
        if (this._gotoAsked !== askedAtSwap) { /* drawn by that seek */ }
        else if (wasAtPoster) await this._showPoster();
        else await this._quietly(() => this.gotoFrame(frame, true));
      } catch (e) { console.warn('pixi-effects: could not draw the frame after a rebuild:', e); this._emitError('playback', e); }
      if (wasPlaying && !goOn && this._initState === 'ready' && !this._isPlaying) {
        // a shorter movie whose playhead was past its new end has ended there, as at any end (a looping one goes on from 0)
        if (frame >= this._totalFrames && !this._loop && this._gotoAsked === askedAtSwap) { this.emit('pause'); this.emit('ended'); }
        else { this._silent++; try { this.play(); } finally { this._silent--; } }
      }
      const report: RebuildReport = { reason, ms: Math.round((performance.now() - started) * 10) / 10, audio, frame, playing: wasPlaying,
        ...(change.assets !== undefined ? { assets: { added: assetsAdded, removed: assetsRemoved } } : {}) };
      this.emit('rebuilt', report);
      return report;
    } catch (err) {
      if (sequence) safeRun(() => sequence!.destroy());
      // the sound as it was (the mix is made before the swap)
      if (soundBefore && !swapped) { this.audioBuffer = soundBefore.buffer; this._mixStats = soundBefore.stats; this._audioSources = soundBefore.sources; }
      // the assets as they were (after the tree that failed is gone: it may show an added photo)
      if (staged) { const back = staged; staged = null; safeRun(() => back.rollback()); }
      // the tree that failed may have pinned photos (a luma map, a scene2d texture), or been planned beside the one on stage: that one's plan again
      const onStage = this._rootSequence;
      if (!swapped && onStage) safeRun(() => this._planImages(onStage));
      this._emitError('rebuild', err);
      throw err;
    }
  }

  /**
   * @internal What `render(options)` would cover (frames, motion blur, size, the sound cut to the range), without encoding anything. The native
   * renderer (`pixi-effects render --native`) draws these frames itself and encodes them with ffmpeg.
   */
  _exportPlan(options: RenderOptions = {}): ExportPlan {
    this._requireReady('render');
    return planExport(this, options);
  }

  /**
   * @internal One frame of `render()`, as its quiet `gotoFrame(frame, true)` draws it. The frames of an export are drawn in order: when the
   * photos stream, those left behind are not kept for an ahead load, as in playback (a seek or a snapshot made meanwhile is not one of them).
   */
  async _drawExportFrame(frame: number): Promise<void> {
    if (this._initState !== 'ready') return;
    this._cancelUntil();
    return this._goto(frame, false, false, true) as Promise<unknown> as Promise<void>;
  }

  /** Show frame `frame` (0 … totalFrames): a seek, with `seeking` / `seeked`. To draw the frame on screen again (something the page reads changed), `redraw()`. */
  gotoFrame(frame: number): Promise<void>;
  /** @internal `force`: draw it even when it is the frame on screen (the library's own seeks). */
  gotoFrame(frame: number, force: boolean): Promise<void>;
  async gotoFrame(frame: number, force = false): Promise<void> {
    if (this._initState !== 'ready') return;
    this._cancelUntil();                                                          // a seek by someone else ends a `playUntil()` in flight
    if (!force && !this._atPoster && this._currentFrame === frame) return;      // (at the poster the canvas shows another frame)
    if (this._quiet > 0) return this._goto(frame) as Promise<unknown> as Promise<void>;   // (handed on as it is: the same steps as before)
    const target = Math.max(0, Math.min(frame, this._totalFrames));
    this.emit('seeking', { frame: target, totalFrames: this._totalFrames } satisfies FrameEvent);
    const drawn = await this._goto(frame, true);
    // docs/api.md: `seeked` carries the frame the seek lands on; one overtaken by a newer seek (photos streaming) lands nowhere itself, and
    // says the frame it was asked for (the newer one's `seeked` follows with its own)
    this.emit('seeked', { frame: drawn ? this._currentFrame : target, totalFrames: this._totalFrames } satisfies FrameEvent);
  }

  /**
   * Draw the frame on screen again, quietly (no `seeking` / `seeked`). For a paused movie when something outside it that a layer reads has changed: a `scene3d` or `scene2d` layer whose `update` reads the page's own
   * state (a dragged object's place) shows it after `await movie.redraw()`. A playing movie needs no call: the next frame draws it.
   */
  async redraw(): Promise<void> {
    this._requireReady('redraw');
    await this._quietly(() => this.gotoFrame(this._currentFrame, true));
  }

  /** Run `fn` with `seeking` / `seeked` silenced: the movie is moving its own playhead, not answering a seek. */
  private async _quietly<T>(fn: () => Promise<T>): Promise<T> {
    this._quiet++;
    try { return await fn(); } finally { this._quiet--; }
  }

  /**
   * The last error playback said, by its sentence: a photo that could not be loaded fails every frame it is on screen the same way, said
   * once. A frame that plays again clears it.
   */
  private _saidPlayback: string | null = null;

  /** A frame of playback could not be drawn: warned and sent as `error` (where `playback`), once for the same sentence. */
  private _playbackFailed(what: string, err: unknown): void {
    const said = err instanceof Error ? err.message : String(err);
    if (said === this._saidPlayback) return;
    this._saidPlayback = said;
    console.warn(`pixi-effects: ${what}`, err);
    this._emitError('playback', err);
  }

  private _emitError(where: MovieErrorEvent['where'], error: unknown): void {
    this.emit('error', { where, message: error instanceof Error ? error.message : String(error), error } satisfies MovieErrorEvent);
  }

  /**
   * Draw `frame`; whether it was drawn (a seek overtaken by a newer one is not). `droppable`: a seek or a playback tick, which a newer seek
   * makes pointless while it waits for its turn; `playback`: a frame of playback (a photo that failed is not fetched again for it). Both
   * only matter when the photos stream.
   *
   * This body and `_gotoStreaming` draw a frame the same way: a change to one is a change to the other. This one is the code from before
   * the photos streamed, kept as it was, so a film under the budget seeks exactly as before.
   */
  private async _goto(frame: number, droppable = false, playback = false, inOrder = false): Promise<boolean> {
    if (this._images) return this._gotoStreaming(frame, droppable, playback, inOrder);
    if (this._thumbRun) await this._thumbRun;
    this._moving++;
    try {
      this._atPoster = false;
      this._currentFrame = Math.max(0, Math.min(frame, this._totalFrames));
      this.timeline!.time(this._timeOf(this._currentFrame));
      await this._awaitVideoFrames();
      this._updateSpace();
      this._renderNow();
    } finally { this._moving--; }
    this.emit('frame', { frame: this._currentFrame, totalFrames: this._totalFrames } satisfies FrameEvent);
    return true;
  }

  /**
   * The GPU lost its textures (a WebGL context given back, a new WebGPU device) and every streamer let its photos go (`pixiTextureOps`:
   * a streamed photo's decoded picture was closed once it was on the GPU, PixiJS cannot upload it again). A movie at rest draws its frame
   * (or its poster) again; a playing one loads them at its next frame, and a turn already waiting prepares its own (each draw makes sure
   * its photos are resident first: `_drawWhenResident`), so it is not overtaken by this one.
   */
  private _afterGpuLost(): void {
    if (!this._images || this._initState !== 'ready' || this._isPlaying || this._turns > 0) return;
    const again = this._atPoster ? this._showPosterStreaming() : this._goto(this._currentFrame);
    again.catch(err => this._playbackFailed('the frame could not be drawn again after the GPU lost its textures:', err));
  }

  /**
   * Draws the stage once every photo on screen at `t` is resident: a prepare made them ready, but the GPU losing its textures between it
   * and the draw (`_awaitVideoFrames` may wait) lets them go, and the frame would show the transparent placeholder (an export would keep it).
   */
  private async _drawWhenResident(t: number, playback = false, inOrder = false): Promise<void> {
    for (let again = 0; again < SWAP_PREPARES && this._images && !this._images.residentAt(t); again++) await this._preparePhotos(t, playback, inOrder);
    this._renderNow();
  }

  /** Counts the `_goto`s asked for: a droppable one that waited for its turn and is not the last asked returns without drawing. */
  private _gotoAsked = 0;

  /**
   * `_goto` when the photos stream: one turn from the prepare to the draw. A seek that waited behind another and has been overtaken by a
   * newer one draws nothing (the Controller seeks on every pointer move without waiting: only the newest is worth its photos).
   */
  private async _gotoStreaming(frame: number, droppable: boolean, playback: boolean, inOrder: boolean): Promise<boolean> {
    const asked = ++this._gotoAsked;
    const turn = this._takeTurn(), release = typeof turn === 'function' ? turn : await turn;
    if (!this.timeline || (droppable && asked !== this._gotoAsked)) { release(); return false; }   // destroyed meanwhile, or overtaken
    this._moving++;
    try {
      const target = Math.max(0, Math.min(frame, this._totalFrames));
      // the photos first, while the scene is still on the frame the canvas shows (they are kept): what PixiJS's ticker draws meanwhile is
      // that frame, never the next one with a photo missing
      await this._preparePhotos(this._timeOf(target), playback, inOrder);
      if (!this.timeline) return false;
      this._atPoster = false;
      this._currentFrame = target;
      this.timeline.time(this._timeOf(this._currentFrame));
      await this._awaitVideoFrames(undefined, true);
      this._updateSpace();
      await this._drawWhenResident(this._timeOf(this._currentFrame), playback, inOrder);
      await this._preparePhotos(this._timeOf(this._currentFrame), playback, inOrder);   // drawn: the frame it left need not be kept now (back under imageMemory)
    } finally { this._moving--; release(); }
    this.emit('frame', { frame: this._currentFrame, totalFrames: this._totalFrames } satisfies FrameEvent);
    return true;
  }

  /** The frame being prepared and drawn, then each one waiting for its turn, as a chain; and how many hold or wait for a turn. */
  private _turnTail: Promise<void> = Promise.resolve();
  private _turns = 0;

  /**
   * Waits until no other frame is being prepared or drawn (nor a thumbnail made), then holds the turn until the returned function is
   * called. "Prepare the photos, the video frames, draw" is one turn: the streamer may release what a prepare made ready as soon as
   * another one starts, so a frame made ready is drawn before the next is prepared (two seeks not awaited draw one after the other).
   */
  private _takeTurn(): (() => void) | Promise<() => void> {
    const before = this._turnTail, free = this._turns === 0 && !this._thumbRun;
    let done!: () => void;
    this._turnTail = new Promise<void>(r => { done = r; });
    this._turns++;
    let released = false;
    const release = () => { if (released) return; released = true; this._turns--; done(); };
    if (free) return release;                                      // nothing to wait for: taken at once, as a seek started before turns existed
    return (async () => {
      await before;
      while (this._thumbRun) await this._thumbRun;                // a thumbnail started before this turn was asked for (none starts while one is asked)
      return release;
    })();
  }

  /**
   * Makes the photos on screen at `t` (and every pinned one) resident. Nothing on screen at the moment the canvas shows, or goes back to
   * (`_home`), is released meanwhile. Call it within a turn: the frame it made ready is drawn before the next one is prepared.
   */
  private async _preparePhotos(t: number, playback = false, inOrder = false): Promise<void> {
    await this._images?.prepare(t, this._home ?? this._shownTime(), { playback, inOrder });
  }

  /** The moment the canvas shows: the playhead's frame, or the poster while it is shown. */
  private _shownTime(): number {
    return this._atPoster && this._posterFrame !== null ? this._timeOf(this._posterFrame) : this._timeOf(this._currentFrame);
  }

  /** The moment shown, at the length a rebuild is about to give (`null`: the length now): the frame shown clamped to its end, or its poster. */
  private _shownTimeAt(next: { duration: number; totalFrames: number; poster: { frame: number | null } } | null): number {
    if (!next) return this._shownTime();
    const frame = this._atPoster && next.poster.frame !== null ? next.poster.frame : Math.min(this._currentFrame, next.totalFrames);
    return Math.min(frame / this._frameRate, Math.max(0, next.duration - END_MARGIN));
  }

  /** While a call draws other frames and then puts the canvas back (peek, review, contactSheet, onionSkin): the moment it goes back to. */
  private _home: number | null = null;

  /** Runs `fn` with the moment on the canvas as `_home`: the photos on screen then are not released while `fn` draws other frames, so going back needs no load. */
  private async _awayFromHome<T>(fn: () => Promise<T>): Promise<T> {
    if (this._home !== null) return fn();                          // inside another such call: its moment is the one to go back to
    this._home = this._shownTime();
    try { return await fn(); } finally { this._home = null; }
  }

  /**
   * The photos' plan for a tree on stage (init, a rebuild's swap): when each photo is on screen, and what the tree keeps loaded for its own reasons.
   * `retired`: the streamed photos a `rebuild({ assets })` took off their names, by the key the tree on stage still shows each under.
   */
  private _planImages(tree: Sequence, retired?: Map<string, string>): void {
    const images = this._images;
    if (!images) return;
    const pins = this._imagePins(tree, retired);
    images.retainPins(pins.keys());                                // a pin the tree before made and this one does not: that photo streams again
    images.setPlan(planImages(this._imageUses(tree, retired), pins));
  }

  /** A tree's uses of the photos (`collectImageUses`), a retired photo named by the key it is kept under. */
  private _imageUses(tree: Sequence, retired?: Map<string, string>): ImageUse[] {
    const uses = collectImageUses(tree);
    return retired && retired.size > 0 ? uses.map(u => (retired.has(u.asset) ? { ...u, asset: retired.get(u.asset)! } : u)) : uses;
  }

  /** What a tree keeps loaded (`collectImagePins`), a retired photo named by the key it is kept under. */
  private _imagePins(tree: Sequence, retired?: Map<string, string>): Map<string, PinReason> {
    const pins = collectImagePins(tree);
    return retired && retired.size > 0 ? new Map([...pins].map(([name, reason]) => [retired.get(name) ?? name, reason])) : pins;
  }

  /** imageMemory is the ceiling of every image the movie holds: what is whole in Assets (twice: its decoded picture stays beside the GPU copy) leaves the photos that much less room. */
  private _reserveWhole(): void {
    const images = this._images, a = this._assets;
    if (!images || !a) return;
    images.reserve(WHOLE_COPIES * heldWholeBytes(a.otherImages));
  }

  /**
   * The moment frame `frame` shows. The very last frame (`totalFrames`) is at the end of the movie, where every layer's lifespan
   * has just closed: it is drawn a hair before, so a layer that lasts to the end is still on screen in the final frame
   * (it used to be an empty one, the last frame of every export).
   */
  private _timeOf(frame: number): number {
    return Math.min(frame / this._frameRate, Math.max(0, this._duration - END_MARGIN));
  }

  /** `photosReady`: the caller prepared the photos of `t` in this turn, before the scene moved (a seek, the poster), keeping the frame it left. */
  private async _awaitVideoFrames(t: number = this._timeOf(this._currentFrame), photosReady = false, inOrder = false): Promise<void> {
    if (!this._rootSequence) return;
    // the photos first: every one on screen at t (and every pinned one) is resident when the layers draw
    if (!photosReady && this._images) await this._preparePhotos(t, false, inOrder);
    if (!this._rootSequence) return;
    const collected: VideoLike[] = [];
    const clocks = new Map<VideoLike, () => number>();
    collectVideoSequences(this._rootSequence, collected, clocks);
    const wait = (v: VideoLike): Promise<void> => {
      if (v.selfTimed) return v.awaitFrameAt(t);                          // a video knows the playhead its own timeline wrote (remapped, local inside a remapped composition)
      // a layer inside a composition with its own time lives in THAT composition's seconds: its `absoluteStart` is local
      const local = (clocks.get(v)?.() ?? t) - (v.absoluteStart ?? v.at);
      if (local < 0 || local > (v.duration ?? 0)) return Promise.resolve();
      return v.awaitFrameAt(local);
    };
    // A scene3d layer that shows a 2D layer on a mesh draws that layer into a texture when it draws: it must come AFTER everything the layer holds is up to date: the frames of its videos (awaited
    // with the others) and its mattes and cards (made by the space update, which normally comes after this wait). So those layers wait for the rest, and for one space update.
    const late = collected.filter(v => (v as VideoLike & { showsLayers?: boolean }).showsLayers === true);
    await Promise.all(collected.filter(v => !late.includes(v)).map(wait));
    if (late.length > 0) {
      this._updateSpace(t);
      await Promise.all(late.map(wait));
    }
  }

  /**
   * A picture of one frame (the canvas only: the player bar is not included). Seeks there first and
   * stays there. Use it to LOOK at your composition.
   */
  async snapshot(frame?: number, opts?: SnapshotOptions & { as?: 'blob' }): Promise<Blob>;
  async snapshot(frame: number | undefined, opts: SnapshotOptions & { as: 'dataURL' }): Promise<string>;
  async snapshot(frame: number | undefined, opts: SnapshotOptions & { as: 'imageData' }): Promise<ImageData>;
  async snapshot(frame: number = this._currentFrame, opts: SnapshotOptions = {}): Promise<Blob | string | ImageData> {
    warnUnknownOptions('movie.snapshot()', opts, ['scale', 'type', 'quality', 'as', 'motionBlur']);
    this._requireReady('snapshot');
    return this._captureFrame(clampFrame(frame, this._totalFrames), { scale: opts.scale ?? 1, type: opts.type ?? 'image/png', quality: opts.quality, as: opts.as ?? 'blob', motionBlur: opts.motionBlur });
  }

  /**
   * Copy the canvas the movie draws on into a 2D context, for a picture of it. Through a VideoFrame where the browser has one, as the export reads
   * it: WebKit (Safari's engine) returned the picture shown before from drawImage of its WebGPU canvas now and then (a snapshot of frame 30 that was
   * frame 0, in a run of many pages), while a VideoFrame of the same canvas was always the frame drawn, in every browser.
   */
  private _copyCanvas(g: CanvasRenderingContext2D, source: HTMLCanvasElement, x: number, y: number, w: number, h: number): void {
    if (source === this.app?.canvas && typeof VideoFrame === 'function') {
      let frame: VideoFrame | null = null;
      try { frame = new VideoFrame(source, { timestamp: 0 }); g.drawImage(frame, x, y, w, h); return; }
      catch { /* a browser that cannot make one of this canvas: read it directly */ }
      finally { frame?.close(); }
    }
    g.drawImage(source, x, y, w, h);
  }

  /** Seek to `frame` (quietly, and stay there) and draw the canvas on a new canvas of `scale` times its size. */
  private async _frameCanvas(frame: number, scale: number, motionBlur?: MotionBlurSpec): Promise<HTMLCanvasElement> {
    const mb = this._blurFor(motionBlur, 'a picture');            // undefined: the movie's own setting; false: none
    let source = this.app!.canvas as HTMLCanvasElement;
    if (mb) { source = this._blurCanvas(); await this._quietly(() => this._exposeFrame(frame, mb, source, true)); }
    else await this._quietly(() => this.gotoFrame(frame, true));
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(this._width * scale));
    out.height = Math.max(1, Math.round(this._height * scale));
    this._copyCanvas(out.getContext('2d')!, source, 0, 0, out.width, out.height);
    return out;
  }

  /** Seek to `frame` (quietly, and stay there) and encode the canvas as a picture. */
  private async _captureFrame(frame: number, o: { scale: number; type: string; quality?: number; as: 'blob' | 'dataURL' | 'imageData'; motionBlur?: MotionBlurSpec }): Promise<Blob | string | ImageData> {
    const out = await this._frameCanvas(frame, o.scale, o.motionBlur);
    if (o.as === 'imageData') return out.getContext('2d')!.getImageData(0, 0, out.width, out.height);
    return encodeCanvas(out, o.type, o.as, o.quality);
  }

  /**
   * Why `thumbnail()` is off for this movie: `'variables'` (it declares `vars`: the picture depends on them and changes when they do) or `'video'` (a video
   * layer: its frame must be waited for, which would seek the playing video). `null`: it works.
   */
  get thumbnailsOff(): 'variables' | 'video' | null {
    if (this._declared.size > 0) return 'variables';
    if (!this._rootSequence) return null;
    const found: VideoLike[] = [];
    collectVideoSequences(this._rootSequence, found);
    return found.some(v => (v as unknown as { spec?: { type?: string } }).spec?.type === 'video') ? 'video' : null;
  }

  /**
   * A small picture of any frame, drawn WITHOUT moving the playhead or changing what is on the canvas, so it can be made while the movie plays or is
   * paused (a seek-bar preview). The scene is put on that moment, drawn, copied, and put back, all within the microtasks of one task: the browser never
   * shows the in-between. Gives `null` when it cannot be made right now: the movie has thumbnails off (see `thumbnailsOff`), is moving somewhere else
   * (a seek, a render, a peek), or is another thumbnail's turn. It is the picture `snapshot()` gives at that size (without motion blur).
   */
  async thumbnail(frame: number, opts: ThumbnailOptions = {}): Promise<HTMLCanvasElement | null> {
    warnUnknownOptions('movie.thumbnail()', opts, ['width', 'scale']);
    this._requireReady('thumbnail');
    if (opts.width !== undefined && !(opts.width > 0 && opts.width <= this._width * 4)) throw new Error(`pixi-effects: movie.thumbnail(): width must be above 0 and at most ${this._width * 4} px, got ${opts.width}`);
    if (opts.scale !== undefined && !(opts.scale > 0 && opts.scale <= 4)) throw new Error(`pixi-effects: movie.thumbnail(): scale must be above 0 and at most 4, got ${opts.scale}`);
    if (this.thumbnailsOff || this._moving > 0 || this._busy > 0 || this._thumbRun || this._turns > 0) return null;
    const target = clampFrame(frame, this._totalFrames);
    const images = this._images;
    if (images) {
      // a thumbnail does not wait for a load (it is drawn and put back within one task): a photo not resident starts loading, and the
      // next thumbnail of that moment has it. Nothing on the canvas is released for it.
      for (const t of [this._timeOf(target), this.timeline!.time()]) {
        if (!images.residentAt(t)) { images.startAhead(t, this._shownTime(), { playing: this._isPlaying }); return null; }
      }
    }
    const w = Math.max(1, Math.round(opts.width ?? (opts.scale !== undefined ? this._width * opts.scale : 160)));
    const h = Math.max(1, Math.round(w * this._height / this._width));
    let done!: () => void;
    this._thumbRun = new Promise<void>(r => { done = r; });
    const shape = images ? this._rootSequence?.root : undefined;
    if (shape) shape.drawingThumbnail = true;
    try {
      const picture = await this._drawThumbnail(target, w, h);
      // a photo a layer asked for while it was drawn (a scene2d update() that reads one first) is not there yet: no picture this time
      if (images && !images.residentAt(this._timeOf(target))) return null;
      return picture;
    } finally {
      if (shape) shape.drawingThumbnail = false;
      this._thumbRun = null; done();
    }
  }

  private async _drawThumbnail(frame: number, w: number, h: number): Promise<HTMLCanvasElement> {
    const stage = this.app!.canvas as HTMLCanvasElement;
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    const keep = this.timeline!.time();                         // where the scene is now (the playhead's moment, or the poster's)
    const t = this._timeOf(frame);
    this._nominalTime = t;                                      // time-driven filters read the moment being drawn, not the playhead
    try {
      this.timeline!.time(t);
      await this._awaitVideoFrames(t, true);                   // 3D and shader layers prepare their picture here, as in a seek (the photos were resident)
      this._updateSpace(t);
      this._renderNow();
      this._copyCanvas(out.getContext('2d')!, stage, 0, 0, w, h);
    } finally {
      this._nominalTime = keep;                                 // and the scene goes back, drawn the same way: the canvas ends as it was
      try {
        this.timeline!.time(keep);
        await this._awaitVideoFrames(keep, true);
        this._updateSpace(keep);
        this._renderNow();
      } finally { this._nominalTime = null; }
    }
    return out;
  }

  /**
   * One picture of a movement: `count` frames from `from` to `to` drawn one over the other, each later one stronger, so a thing that
   * moves leaves a trail (its path and its easing: even steps = constant speed, bunched = slow) and what stays still stays itself.
   * The movie is left where it was.
   */
  async onionSkin(opts?: OnionSkinOptions & { as?: 'blob' }): Promise<Blob>;
  async onionSkin(opts: OnionSkinOptions & { as: 'dataURL' }): Promise<string>;
  async onionSkin(opts: OnionSkinOptions = {}): Promise<Blob | string> {
    warnUnknownOptions('movie.onionSkin()', opts, ['from', 'to', 'count', 'scale', 'as', 'motionBlur']);
    this._requireReady('onionSkin');
    const from = opts.from ?? 0, to = opts.to ?? this._duration, count = opts.count ?? 8, scale = opts.scale ?? 1;
    if (!(Number.isInteger(count) && count >= 1 && count <= 64)) throw new Error(`pixi-effects: movie.onionSkin(): count must be a whole number from 1 to 64, got ${count}`);
    if (!(from >= 0 && to <= this._duration + 1e-9 && (count === 1 || from < to))) throw new Error(`pixi-effects: movie.onionSkin(): from must be before to, inside the movie (0 to ${this._duration} s), got ${from} to ${to}`);
    if (!(scale > 0 && scale <= 4)) throw new Error(`pixi-effects: movie.onionSkin(): scale must be above 0 and at most 4, got ${scale}`);
    const mb = this._blurFor(opts.motionBlur, 'movie.onionSkin()');
    const blurred = mb ? this._blurCanvas() : null;
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(this._width * scale));
    out.height = Math.max(1, Math.round(this._height * scale));
    const g = out.getContext('2d')!;
    const alphas = onionAlphas(count);
    const frames = onionTimes(from, to, count).map(t => clampFrame(t * this._frameRate, this._totalFrames));
    const back = this._currentFrame, wasAtPoster = this._atPoster;
    await this._awayFromHome(async () => {
      try {
        for (let i = 0; i < frames.length; i++) {
          const f = frames[i]!;
          if (mb && blurred) await this._quietly(() => this._exposeFrame(f, mb, blurred, true));
          else await this._quietly(() => this.gotoFrame(f, true));
          g.globalAlpha = alphas[i]!;
          this._copyCanvas(g, blurred ?? (this.app!.canvas as HTMLCanvasElement), 0, 0, out.width, out.height);
        }
      } finally {
        g.globalAlpha = 1;
        if (wasAtPoster) await this._showPoster();                   // the movie is left as it was: still showing its poster
        else await this._quietly(() => this.gotoFrame(back, true));
      }
    });
    return encodeCanvas(out, 'image/png', opts.as ?? 'blob');
  }

  /**
   * Several frames on ONE image, each labelled with its frame number and time — the cheapest way to
   * check a whole animation by eye. Restores the current frame afterwards.
   */
  async contactSheet(opts?: ContactSheetOptions & { as?: 'blob' }): Promise<Blob>;
  async contactSheet(opts: ContactSheetOptions & { as: 'dataURL' }): Promise<string>;
  async contactSheet(opts: ContactSheetOptions = {}): Promise<Blob | string> {
    warnUnknownOptions('movie.contactSheet()', opts, ['frames', 'times', 'count', 'columns', 'cellWidth', 'as', 'motionBlur']);
    this._requireReady('contactSheet');
    const mb = this._blurFor(opts.motionBlur, 'movie.contactSheet()');
    const blurred = mb ? this._blurCanvas() : null;
    const frames = (opts.frames
      ?? opts.times?.map(t => Math.round(t * this._frameRate))
      ?? pickFrames(this._totalFrames, opts.count ?? 6)).map(f => clampFrame(f, this._totalFrames));
    const LABEL_H = 26;
    const L = sheetLayout(frames.length, opts.columns ?? 3, opts.cellWidth ?? 480, this._width, this._height, LABEL_H);
    const sheet = document.createElement('canvas');
    sheet.width = L.width;
    sheet.height = L.height;
    const g = sheet.getContext('2d')!;
    g.fillStyle = '#10131c';
    g.fillRect(0, 0, L.width, L.height);
    const back = this._currentFrame, wasAtPoster = this._atPoster;
    await this._awayFromHome(async () => {
      try {
        for (let i = 0; i < frames.length; i++) {
          const f = frames[i]!;
          if (mb && blurred) await this._quietly(() => this._exposeFrame(f, mb, blurred, true));
          else await this._quietly(() => this.gotoFrame(f, true));
          const { x, y } = L.positions[i]!;
          this._copyCanvas(g, blurred ?? (this.app!.canvas as HTMLCanvasElement), x, y + LABEL_H, L.cellW, L.cellH);
          g.fillStyle = '#e8ecf8';
          g.font = '600 15px system-ui, sans-serif';
          g.textBaseline = 'middle';
          g.fillText(`frame ${f}  ·  ${(f / this._frameRate).toFixed(2)}s`, x + 8, y + LABEL_H / 2);
        }
      } finally {
        if (wasAtPoster) await this._showPoster();                   // the movie is left as it was: still showing its poster
        else await this._quietly(() => this.gotoFrame(back, true));
      }
    });
    return encodeCanvas(sheet, 'image/png', opts.as ?? 'blob');
  }

  /**
   * Where every layer is drawn at `frame` (canvas pixels, visibility) plus `issues` — text that is off
   * the canvas, cut by an edge, empty, or overlapping other text. Seeks there and stays there.
   */
  /**
   * What is under the canvas point (x, y) (canvas pixels: the movie's own `width` x `height`; `canvasPoint(event)` makes them from a pointer event) at the frame on screen: the layer on
   * top, or null. A flat layer is hit by its own shape, a `threeD` card by its projected quad, a `scene3d` layer by a ray through its camera (`hit.scene3d` has the object), a `scene2d` layer by its objects. It reads the
   * frame as the last draw left it, so after `await movie.snapshot(frame)` or any seek it answers for that frame. `opts.only` / `opts.ignore`: layer names or paths.
   */
  pick(x: number, y: number, opts: PickOptions = {}): PickHit | null {
    return this.pickAll(x, y, opts)[0] ?? null;
  }

  /**
   * Where `target` is on the canvas in the frame on screen (canvas pixels, as `pick` takes them), or null while it is not seen (behind the camera, or its layer is not on
   * screen). `target` is what a layer's `follow` takes: `'planets/Mars'` (an object of a scene3d or scene2d layer: a name its setup returned in `objects`, or a
   * node's label) or `'title'` (a layer's anchor point; a path through nested compositions, or a name found anywhere when it is unique). An unknown name throws with the names there are.
   */
  project(target: string): { x: number; y: number } | null {
    this._requireReady('project()');
    const r = resolveTarget(this._rootSequence as unknown as FollowComposition, target);
    if ('error' in r) throw new Error(`pixi-effects: project("${target}"): ${r.error}`);
    return pointOf(r);
  }

  /** @internal What each follower's target is, per build (a mistake is said once). */
  private _follows = new WeakMap<object, Resolved>();

  /** Every layer under the canvas point, the one on top first (see `pick`). */
  pickAll(x: number, y: number, opts: PickOptions = {}): PickHit[] {
    warnUnknownOptions('movie.pick()', opts, ['only', 'ignore', 'alpha']);
    this._requireReady('pick');
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`pixi-effects: movie.pick(x, y) needs two numbers (canvas pixels), got ${x}, ${y}. For a pointer event: movie.pick(...movie.canvasPoint(event))`);
    // a text layer is a PixiJS Text drawn into a canvas: with { alpha } its letters are looked at, not its box
    const textureOf = textPictureOf;
    // a streamed photo's decoded picture is closed once it is on the GPU: its pixel is read from there
    const gpuAlpha = this.app ? gpuAlphaReader(this.app.renderer) : undefined;
    return pickScene(this._rootSequence as CompositionSequence, x, y, opts, { textureOf, gpuAlpha });
  }

  /**
   * Which layer the pointer is over, as callbacks: `onEnter(hit)` when the layer (or, in a `scene3d` or `scene2d` layer, the object) under the pointer changes to another, `onLeave(hit)` for the one it
   * left (also when the pointer leaves the picture). While the pointer rests inside, it is asked again on every frame, so a picture that moves under a still pointer is followed.
   * `{ only, ignore }` as for `pick`; `cursor: true` (or a CSS cursor) shows it while something is hovered. Returns the function that stops it. A page-side tool: an exported video has no pointer.
   */
  hover(opts: HoverOptions = {}): () => void {
    warnUnknownOptions('movie.hover()', opts, ['onEnter', 'onLeave', 'cursor', 'only', 'ignore']);
    this._requireReady('hover');
    const canvas = this.app?.canvas as HTMLCanvasElement | undefined;
    if (!canvas) throw new Error("pixi-effects: movie.hover needs the movie's canvas");
    return startHover({ canvas, pick: (x, y, o) => this.pick(x, y, o), point: (e) => this.canvasPoint(e) }, opts);
  }

  /** A pointer event's place in canvas pixels (the canvas may be shown larger or smaller than its own size): `movie.pick(...movie.canvasPoint(event))`. */
  canvasPoint(event: { clientX: number; clientY: number }): [number, number] {
    this._requireReady('canvasPoint');
    const canvas = this.app?.canvas as HTMLCanvasElement | undefined;
    if (!canvas) throw new Error('pixi-effects: movie.canvasPoint needs the movie\'s canvas');
    const r = canvas.getBoundingClientRect();
    return [((event.clientX - r.left) * this._width) / (r.width || this._width), ((event.clientY - r.top) * this._height) / (r.height || this._height)];
  }

  async inspect(frame: number = this._currentFrame, opts: InspectOptions = { layers: 'visible' }): Promise<InspectReport> {
    warnUnknownOptions('movie.inspect()', opts, ['layers']);
    this._requireReady('inspect');
    const f = clampFrame(frame, this._totalFrames);
    await this.gotoFrame(f, true);
    return inspectScene(this._rootSequence as CompositionSequence, f, f / this._frameRate, { width: this._width, height: this._height }, opts);
  }

  /** @internal The canvas layers whose same frame is not the same picture: one sentence each (`review()` returns them, in `problems`). */
  canvasProblems(): string[] {
    this._requireReady('canvasProblems');
    return canvasProblems(this._rootSequence as CompositionSequence);
  }

  /** @internal Every canvas layer as the determinism check saw it (`review()` returns it, as `canvas`). */
  canvasReport(): CanvasRow[] {
    this._requireReady('canvasReport');
    return canvasReport(this._rootSequence as CompositionSequence);
  }

  /**
   * Every layer as a row with absolute start / end / keyframe times (seconds), plus the transition windows. Runs of
   * similar layers (`pop-1` … `pop-12`) are one row with a `parts` span each. Read it, or draw it with `timelineChart()`.
   */
  timelineData(): TimelineData {
    this._requireReady('timelineData');
    return collectTimeline(this._rootSequence as CompositionSequence, this._duration);
  }

  /** The timeline as one self-contained HTML page (an inline SVG, no scripts): layers as bars on a time axis, ◆ keyframes, transition bands. Open it in a browser. */
  timelineChart(opts: TimelineHtmlOptions = {}): string {
    warnUnknownOptions('movie.timelineChart()', opts, ['title']);
    return timelineHtml(this.timelineData(), opts);
  }

  /** Just the chart: one `<svg>` whose geometry is in `data-*` attributes (a viewer puts a playhead on it: `pixi-effects view`). */
  timelineSvg(opts: TimelineSvgOptions = {}): string {
    warnUnknownOptions('movie.timelineSvg()', opts, ['chartWidth', 'labels']);
    return timelineSvg(this.timelineData(), opts);
  }

  /**
   * The soundtrack, measured: when every audio layer plays, how loud the mix is over time, and `issues`
   * (limiting, inaudible layers, sounds cut off by the end). Use it to CHECK sound you cannot hear.
   */
  /** The pictures to look at for moments such as `3.5`, `50%`, `f120`, `title@end` (comma-separated). A mistake says what could not be read. */
  resolveAt(list: string): Array<{ label: string; frame: number }> {
    this._requireReady('resolveAt');
    return resolveAtList(list, { frameRate: this._frameRate, totalFrames: this._totalFrames, duration: this._duration, rows: this.timelineData().rows, markers: this._markers });
  }

  /**
   * One call that looks at everything `pixi-effects check` looks at inside the page: layout issues over the whole timeline (every
   * scene's first and last frame and a frame every 0.25 s), fonts and the sound. See `ReviewReport`. Page warnings are in `window.__logs`. The movie is left as it was.
   */
  async review(opts: ReviewOptions = {}): Promise<ReviewReport> {
    warnUnknownOptions('movie.review()', opts, ['at', 'strict']);
    this._requireReady('review');
    const back = this._currentFrame, wasAtPoster = this._atPoster;
    return this._awayFromHome(async () => {
      try {
        return await reviewMovie(this, opts);
      } finally {                                                  // the movie is left as it was: still showing its poster, or back at its frame
        this._currentFrame = back;
        if (wasAtPoster) await this._showPoster();
        else await this._quietly(() => this.gotoFrame(back, true));
      }
    });
  }

  /**
   * The fonts of the text layers: `missing` lists layers none of whose `fontFamily` entries is available in this browser (they are
   * drawn in a fallback font), `failed` lists web fonts (`@font-face`) whose file could not be loaded.
   */
  inspectFonts(): FontReport {
    this._requireReady('inspectFonts');
    return inspectFonts(this._rootSequence as Sequence);
  }

  inspectAudio(opts: AudioInspectOptions = {}): AudioReport {
    warnUnknownOptions('movie.inspectAudio()', opts, ['window', 'scenes']);
    this._requireReady('inspectAudio');
    const scenes = opts.scenes ?? namedScenes(this.timelineData().rows);       // the scenes of the movie: named top-level compositions of a second or more
    return analyzeAudio(this.audioBuffer, this._audioSources, this._mixStats, this._duration, { ...opts, scenes });
  }

  /**
   * Draw the stage now. PixiJS's CullerPlugin only culls inside `app.render()` (the ticker), and we render
   * by hand — while seeking and especially during `render()`, which stops the ticker — so without this the
   * `culled` flags are whatever the last tick left: a layer that is now on screen can stay culled and be
   * missing from the frame or from the exported video. Cull again (updating transforms: the timeline just
   * moved things) right before drawing.
   */
  private _renderNow(): void {
    const app = this.app;
    if (!app?.renderer) return;
    if (!this._synced) this._rootSequence?.syncFrame();           // normally _updateSpace() has already done it (see there)
    this._synced = false;
    this._feedTimeFilters();                                       // the same time again when nothing called _updateSpace first
    Culler.shared.cull(app.stage, app.renderer.screen, false);
    app.renderer.render({ container: app.stage });
  }

  private _requireReady(what: string): void {
    if (this._initState !== 'ready' || !this._rootSequence || !this.app) {
      throw new Error(`pixi-effects: movie.${what}() needs a ready movie — await movie.init(...) first`);
    }
  }

  /** True when the layers were already synced to the playhead for the frame about to be drawn (so `_renderNow` need not do it again). */
  private _synced = false;

  /**
   * Projects every `threeD` layer for the current frame (see src/space). A threeD card is drawn into its own texture HERE, before the stage is
   * drawn, so the shapes inside it must be brought up to the playhead first: syncing only in `_renderNow` left every card showing the state of
   * the frame before (after a jump seek, a card whose children were animated showed a stale picture).
   */
  private _updateSpace(t: number = this._timeOf(this._currentFrame)): void {
    this._feedTimeFilters();                                       // before anything is drawn: a threeD card is drawn to its texture right here
    if (!this._rootSequence || !this.app) return;
    this._rootSequence.syncFrame();
    this._synced = true;
    placeFollows(this._rootSequence as unknown as FollowComposition, this._follows as WeakMap<never, Resolved>);   // after every layer is set for the frame, before the threeD projection
    this._rootSequence.updateSpace(t, this.app.renderer);
  }

  /** The motion blur an operation uses: its own option when given (`false` is off), otherwise the movie's. */
  private _blurFor(option: MotionBlurSpec | undefined, where: string): ResolvedMotionBlur | null {
    return option === undefined ? this.motionBlur : resolveMotionBlur(option, where);
  }

  /**
   * @internal Draw `frame` with motion blur into `target` (a canvas the size of the stage): the average of `mb.samples` renders at moments
   * spread over the shutter interval around the frame time. With `settle` the playhead and the stage are left exactly on the frame.
   */
  async _exposeFrame(frame: number, mb: ResolvedMotionBlur, target: HTMLCanvasElement, settle: boolean, inOrder = false): Promise<void> {
    const g = target.getContext('2d')!;
    const stage = this.app!.canvas as HTMLCanvasElement;
    const times = blurTimes(frame, this._frameRate, mb, Math.max(0, this._duration - END_MARGIN));
    // (before the nominal time is set: a thumbnail has its own and clears it when done) when the photos stream, the samples are one turn
    let release: (() => void) | null = null;
    if (this._images) {
      const turn = this._takeTurn();
      release = typeof turn === 'function' ? turn : await turn;
      if (!this.timeline) { release(); return; }                       // destroyed while it waited for its turn
    } else if (this._thumbRun) await this._thumbRun;
    this._atPoster = false;
    this._nominalTime = this._timeOf(Math.max(0, Math.min(frame, this._totalFrames)));
    this._moving++;
    try {
      for (let k = 0; k < times.length; k++) {
        const t = times[k]!;
        this.timeline!.time(t);
        await this._awaitVideoFrames(t, false, inOrder);
        this._updateSpace(t);
        await this._drawWhenResident(t, false, inOrder);
        if (k === 0) g.clearRect(0, 0, target.width, target.height);
        g.globalAlpha = 1 / (k + 1);                                     // a running mean: sample k weighs 1/(k + 1)
        g.drawImage(stage, 0, 0, target.width, target.height);
      }
    } finally { this._nominalTime = null; this._moving--; release?.(); }
    g.globalAlpha = 1;
    if (settle) await this._goto(frame, false, false, inOrder);
    else {
      this._currentFrame = Math.max(0, Math.min(frame, this._totalFrames));
      this.emit('frame', { frame: this._currentFrame, totalFrames: this._totalFrames } satisfies FrameEvent);
    }
  }

  private _blurCanvas(): HTMLCanvasElement {
    const stage = this.app!.canvas as HTMLCanvasElement;
    const c = document.createElement('canvas');
    c.width = stage.width; c.height = stage.height;
    return c;
  }

  /**
   * Play and pause exactly at `seconds`: it resolves `true` when the playhead has landed on that frame, `false` when something else ended it
   * first (a `pause()`, a seek, a newer `playUntil()`), or when there is nothing to play toward (a time at or before the playhead, which also
   * pauses it where it is, or a movie that is not ready). A time at or past the end lands on the last frame; with no time at all it plays to
   * the end and resolves `true` once the movie has ended (and says `ended`). An ordinary `play()` is
   * not affected by it. It is the one primitive a presentation is built on (see `pixi-effects/present`).
   */
  async playUntil(seconds?: number): Promise<boolean> {
    if (this._initState !== 'ready') return false;
    this._settleUntil(false);                                                    // a new target replaces the one in flight
    if (this._currentFrame >= this._totalFrames) return false;
    const frame = seconds === undefined ? Infinity : Math.round(seconds * this._frameRate);
    if (frame <= this._currentFrame) { this.pause(); return false; }
    this._until = Number.isFinite(frame) ? Math.min(frame, this._totalFrames) : null;      // a time at or past the end lands on the last frame (no 'ended'); only no time at all runs to the end
    const landed = new Promise<boolean>(resolve => this._untilWaiters.push(resolve));
    if (!this._isPlaying) this.play();
    return landed;
  }

  /**
   * Look around and put the movie back: pauses, runs `fn` (seek, take pictures: the seeks made inside are not reported as `seeking` / `seeked`),
   * then puts the playhead (or the poster) back where it was, whatever `fn` did, and returns what `fn` returned.
   */
  async peek<T>(fn: () => Promise<T>): Promise<T> {
    this._requireReady('peek');
    return this._exclusive(() => this._awayFromHome(async () => {
      this.pause();
      const back = this._currentFrame, wasAtPoster = this._atPoster;
      try { return await this._quietly(fn); }
      finally {
        if (wasAtPoster) await this._showPoster();
        else await this._quietly(() => this.gotoFrame(back, true));
      }
    }));
  }

  /** Run `fn` as the only thing that moves the composition: waits for a rebuild in flight, and holds the next one's swap until `fn` is done. */
  private async _exclusive<T>(fn: () => Promise<T>): Promise<T> {
    while (this._rebuildRun) await this._rebuildRun.catch(() => {});
    this._busy++;
    try { return await fn(); }
    finally { if (--this._busy === 0) { const waiting = this._idleWaiters; this._idleWaiters = []; waiting.forEach(w => w()); } }
  }

  private _settleUntil(landed: boolean): void {
    const waiters = this._untilWaiters; this._untilWaiters = []; this._until = null;
    waiters.forEach(w => w(landed));
  }
  private _cancelUntil(): void { if (this._untilWaiters.length > 0 || this._until !== null) this._settleUntil(false); }
  /** The playhead reached the frame `playUntil()` was playing to: land exactly on it, pause, resolve true. */
  private async _arriveUntil(): Promise<void> {
    const frame = this._until!;
    const waiters = this._untilWaiters; this._untilWaiters = []; this._until = null;      // (taken first, so the pause below does not cancel them)
    let landed = true;
    try { this.pause(); await this._goto(frame); }
    catch (err) { landed = false; console.warn('pixi-effects: could not land on the frame playUntil() was playing to:', err); this._emitError('playback', err); }
    waiters.forEach(w => w(landed));
  }

  play(): void {
    if (this._initState !== 'ready') return;
    if (this._currentFrame >= this._totalFrames) this._currentFrame = 0;
    const wasPlaying = this._isPlaying;
    this._isPlaying = true;
    this._awake?.want('play', true);
    const startFrame = this._currentFrame;
    const startTime = performance.now() - (this._currentFrame / this._frameRate * 1000);
    let inFlight = false;
    const tick = (time: number) => {
      if (!this._isPlaying) return;
      if (inFlight) {
        this._raf = requestAnimationFrame(tick);
        return;
      }
      const elapsed = (time - startTime) / 1000;
      const frame = Math.max(startFrame, Math.floor(elapsed * this._frameRate));        // (rAF's time is a little before `startTime`: the first tick must not land a frame back)
      if (this._until !== null && frame >= this._until) { void this._arriveUntil(); return; }
      if (frame <= this._totalFrames) {
        inFlight = true;
        this._goto(frame, true, true)
          .then(() => { this._saidPlayback = null; }, (err) => this._playbackFailed('gotoFrame failed during playback:', err))
          .finally(() => { inFlight = false; });
        this._raf = requestAnimationFrame(tick);
      } else if (this._loop && this._untilWaiters.length === 0) {
        // loop: back to the start, playing on (the stop and start are the movie's own: no pause / play events, no ended)
        this._silent++;
        // each pass tries a photo that failed in the one before again (and says it again, once, if it fails again)
        this._images?.retryFailed();
        try { this.pause(); this._goto(0, false, true).catch((err) => this._playbackFailed('gotoFrame failed at the loop:', err)); this.play(); }
        finally { this._silent--; }
      } else {
        const toEnd = this._untilWaiters; this._untilWaiters = []; this._until = null;     // `playUntil()` to the end: it has landed
        this.pause();
        // Final frame — also catch so the play loop never leaves an unhandled rejection.
        this._goto(this._totalFrames, false, true).catch((err) => this._playbackFailed('final gotoFrame failed:', err));
        this.emit('ended');
        toEnd.forEach(w => w(true));
      }
    };
    this._raf = requestAnimationFrame(tick);

    if (this.audioBuffer) {
      const ctx = this._ensureAudioContext();
      const buffer = this.audioBuffer;
      this._cancelAudioStart?.();
      // A browser keeps the context suspended until the user has interacted with the page: start the sound when it
      // runs, from the position the movie has reached by then, instead of at a stale offset.
      this._cancelAudioStart = startWhenRunning(ctx, () => {
        if (!this._isPlaying) return;
        this.audioSource = ctx.createBufferSource();
        this.audioSource.buffer = buffer;
        this.gainNode = ctx.createGain();
        this.gainNode.gain.value = this._muted ? 0 : this._volume;
        this.audioSource.connect(this.gainNode).connect(ctx.destination);
        this.audioSource.start(0, Math.min(this._currentFrame / this._frameRate, buffer.duration));
      }, typeof window !== 'undefined' ? window : undefined);
    }
    if (!wasPlaying && !this._silent) this.emit('play');
  }

  pause(): void {
    const wasPlaying = this._isPlaying;
    this._isPlaying = false;
    this._awake?.want('play', false);
    this._cancelAudioStart?.();
    this._cancelAudioStart = null;
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
    if (this.audioSource) {
      try { this.audioSource.stop(); } catch { /* ignore */ }
      this.audioSource.disconnect();
      this.audioSource = null;
    }
    if (this.gainNode) {
      this.gainNode.disconnect();
      this.gainNode = null;
    }
    if (wasPlaying && !this._silent) this.emit('pause');
    this._cancelUntil();
  }

  set volume(v: number) {
    const next = Math.max(0, Math.min(1, v));
    const changed = next !== this._volume;
    this._volume = next;
    if (this.gainNode) this.gainNode.gain.value = this._muted ? 0 : this._volume;
    if (changed) this.emit('volumechange', { volume: this._volume, muted: this._muted } satisfies VolumeEvent);
  }
  get volume(): number { return this._volume; }
  set muted(v: boolean) {
    const changed = !!v !== this._muted;
    this._muted = !!v;
    if (this.gainNode) this.gainNode.gain.value = this._muted ? 0 : this._volume;
    if (changed) this.emit('volumechange', { volume: this._volume, muted: this._muted } satisfies VolumeEvent);
  }
  get muted(): boolean { return this._muted; }
  toggleMute(): boolean { this.muted = !this.muted; return this.muted; }

  /**
   * At the end of an ordinary `play()` the movie goes back to the start and plays on (no `ended`, no `pause` / `play` events at the wrap; the sound
   * starts again). Default false. `playUntil()` and `render()` ignore it. Can be changed at any time; `loopchange` says so.
   */
  set loop(v: boolean) {
    const next = !!v;
    if (next === this._loop) return;
    this._loop = next;
    this.emit('loopchange', { loop: next } satisfies LoopEvent);
  }
  get loop(): boolean { return this._loop; }

  async render(options?: RenderOptions): Promise<Blob> {
    warnUnknownOptions('movie.render()', options, ['format', 'video', 'audio', 'motionBlur', 'range', 'scene', 'scale', 'draft']);
    this._exports++;                                           // two exports at once: the screen stays on until the last is done
    this._awake?.want('export', true);
    try {
      return await this._exclusive(() => this._quietly(() => exportFrames(this, options)));
    } catch (err) {
      this._emitError('render', err);
      throw err;
    } finally {
      this._exports--;
      this._awake?.want('export', this._exports > 0);
    }
  }

  async destroy(options?: { releaseAssets?: boolean } | null): Promise<void> {
    // only a plain object is options: destroy(null), or destroy as a click handler (an Event), is destroy()
    const opts: { releaseAssets?: boolean } = options !== null && typeof options === 'object' && Object.getPrototypeOf(options) === Object.prototype ? options : {};
    if (opts === options) warnUnknownOptions('movie.destroy()', opts, ['releaseAssets']);
    safeRun(() => this.pause());
    safeRun(() => this._awake?.destroy());
    this._awake = null;
    this._timeFilters = [];
    const loud = quietUnbind();                                               // the textures it drew with a moment ago go; it never draws again
    try {
      safeRun(() => this._rootSequence?.destroy());
      this._rootSequence = null;
      safeRun(() => this._images?.destroy());                                 // the photos' textures: after the layers that showed them, while the renderer still lives
      this._images = null;
      // { releaseAssets }: what only this movie held leaves Assets, before the renderer goes (a texture destroyed with it is not known as the library's any more)
      if (opts.releaseAssets && this._assets) { const a = this._assets; safeRun(() => releaseAssets(a)); }
      safeRun(() => this.timeline?.kill());
      this.timeline = null;
      // `{ removeView: true }`, not `true`: `true` also releases PixiJS's global resources (GlobalResourceRegistry), pools every renderer
      // of the page shares (PixiJS 3D's geometry atlas among them): another movie on the page lost its geometry and threw at its next frame
      safeRun(() => this.app?.destroy({ removeView: true }, { children: true, texture: true }));
      this.app = null;
    } finally { loud(); }
    if (this._assets) {
      for (const url of this._assets.objectUrls) URL.revokeObjectURL(url);
      forgetAssets(this._assets);                                             // what it held in Assets stays there, as before
    }
    this._assets = null;
    this._assetLookup = undefined;
    this._imageBudget = null;
    this.audioBuffer = null;
    this._audioSources = [];
    this._mixStats = null;
    this._mixCache.set(null, null);
    safeRun(() => this._audioContext?.close().catch(() => {}));
    this._audioContext = null;
    this._initState = 'destroyed';
  }
}



/** How many times a rebuild whose photos start to stream makes the moment shown ready again before the swap, while the movie plays on. */
const SWAP_PREPARES = 4;

/** How far before the end of the movie its last frame is drawn (seconds): inside every layer's lifespan, far below a frame. */
const END_MARGIN = 1e-4;

/** The events a movie emits (`movie.on`). */
const MOVIE_EVENTS: readonly string[] = ['ready', 'frame', 'seeking', 'seeked', 'play', 'pause', 'ended', 'volumechange', 'loopchange', 'error', 'renderprogress', 'loadprogress', 'rebuilt'];

/** A write to the read-only state of a movie: said, and nothing changes. */
function readOnly(key: string, instead: string): void {
  console.warn(`pixi-effects: movie.${key} is read-only: ${instead}`);
}

const clampFrame = (f: number, last: number): number => Math.max(0, Math.min(Math.round(f), last));

function encodeCanvas(canvas: HTMLCanvasElement, type: string, as: 'blob' | 'dataURL', quality?: number): Promise<Blob | string> {
  if (as === 'dataURL') return Promise.resolve(canvas.toDataURL(type, quality));
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('pixi-effects: could not encode the image'))), type, quality));
}

interface VideoLike {
  at: number;
  duration: number | undefined;
  absoluteStart?: number | null;
  /** The layer draws the frame its own timeline is at (a video): Movie does not compute a local time for it. */
  selfTimed?: boolean;
  awaitFrameAt(t: number): Promise<void>;
}

function safeRun(fn: () => unknown): void {
  try { fn(); } catch (e) { console.warn('pixi-effects: cleanup step threw, continuing:', e); }
}

/**
 * Exported for tests/internal use only — not part of the public API.
 * Walks a sequence tree (including mask sequences) collecting any node
 * that exposes `awaitFrameAt`, so Movie can await frame-driven sequences
 * (video, scene3d) wherever they appear, including inside masks.
 */
export function collectVideoSequences(seq: Sequence, out: VideoLike[], clocks?: Map<VideoLike, () => number>, clock: (() => number) | null = null): void {
  if (typeof (seq as Sequence & Partial<VideoLike>).awaitFrameAt === 'function') {
    out.push(seq as unknown as VideoLike);
    if (clock && clocks) clocks.set(seq as unknown as VideoLike, clock);       // inside a composition with its own time: that composition's clock
  }
  if (seq.maskSequence) collectVideoSequences(seq.maskSequence, out, clocks, clock);
  const own = (seq as Sequence & { localClock?: () => (() => number) | null }).localClock?.() ?? clock;
  for (const child of (seq as Sequence & { _children?: Sequence[] })._children ?? []) {
    collectVideoSequences(child, out, clocks, own);
  }
}

/** How many layers a composition spec holds (its children, theirs, …): the size of the `build` stage of `loadprogress`. */
function countLayers(spec: { layers?: unknown[] } | undefined): number {
  let n = 0;
  for (const s of spec?.layers ?? []) {
    const mask = (s as { mask?: unknown }).mask;
    n += 1 + countLayers(s as { layers?: unknown[] });
    const spans = (s as { spans?: unknown }).spans;
    if (Array.isArray(spans)) n += spans.length;                         // a text with spans is built as a group and one layer per piece (at least one per span)
    const src = maskSourceOf(mask);
    if (src.kind === 'inline') n += 1 + countLayers(src.spec as { layers?: unknown[] });   // an inline mask is built as a layer too
  }
  return n;
}

/** What the composition says about its components and its variables (said once, when it is given: not on every rebuild). */
function lintComposition(composition: CompositionSpec | undefined, vars: Vars): string[] {
  const { spec, warnings } = expandComponents(composition, Object.keys(vars));
  const root = (composition ?? {}) as { sequences?: unknown; layers?: unknown };
  const renamed = root.sequences !== undefined ? ['pixi-effects: the root composition: "sequences" is now "layers" (the layers of a composition are layers: [ … ]); they are not drawn'] : [];
  return [...renamed, ...warnings, ...lintVars(spec, vars), ...lintTransitions(applyVars(spec, vars))];
}
