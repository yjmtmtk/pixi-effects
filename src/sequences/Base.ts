import type { Container } from 'pixi.js';
import { Rectangle } from 'pixi.js';
import { applyKeyframes, applyInitial, type PathRouters } from '../core/Timeline';
import { buildScope, type Scope } from '../expr/Scope';
import { createFilter, grainLoop, type NamedFilter } from '../filters';
import type { CompositionShape, LayerSpec, AudioDescriptor } from '../types';
import type { SpaceHost } from '../space/Layer3D';
import type { Timeline } from '../core/timelineEngine';
import { layerAt } from '../core/layerAt';



export abstract class Sequence {
  spec: LayerSpec;
  parent: CompositionShape | null;
  root: CompositionShape;
  target: Container | null = null;
  intrinsicWidth = 0;
  intrinsicHeight = 0;
  at: number;
  duration: number | undefined;
  /** @internal */
  filters: NamedFilter[] = [];
  /**
   * Mask sequence built from `spec.mask`, if any. Built and added to the
   * scene graph by the parent CompositionSequence; rendered as a mask
   * (not a normal child) by PIXI when `target.mask = maskSequence.target`.
   * @internal
   */
  maskSequence: Sequence | null = null;
  /**
   * Set by the parent composition on a sprite-based (image / video) mask. PIXI hides such a mask with
   * `renderable = false`; the lifespan toggles must not switch it back on, or the mask is drawn as a picture.
   * @internal
   */
  keepHidden = false;
  /**
   * Absolute start time on the global timeline (offset + at), recorded by
   * bindTimeline. Movie._awaitVideoFrames uses it to determine the correct
   * time to pass to awaitFrameAt. Subclasses that override bindTimeline
   * without calling super must set this field themselves. Null until bound.
   * @internal
   */
  absoluteStart: number | null = null;

  constructor(spec: LayerSpec, parent: CompositionShape | null, root: CompositionShape) {
    this.spec = shapeColourForms(liftAnchor(spec));
    this.parent = parent;
    this.root = root;
    this.at = layerAt(spec);
    this.duration = spec.duration;
  }

  abstract build(): Promise<void>;

  buildFilters(): void {
    const specs = (this.spec.filters ?? []).map(f => grainLoop(f, this.root.duration));
    this.filters = specs.map(f => createFilter(f, { images: this.root.images, assets: this.root.assets }));
    if (this.target && 'filters' in this.target) {
      (this.target as unknown as { filters: NamedFilter[] }).filters = this.filters;
    }
    // Honor an explicit filterArea override (e.g. set by expandTransitions so
    // a wipe / iris filter on a small text sprite still covers the whole
    // composition rather than being clipped to the text bbox).
    const fa = this.spec.filterArea;
    if (fa && this.target) {
      this.target.filterArea = new Rectangle(fa.x, fa.y, fa.width, fa.height);
    }
  }

  scope(): Scope {
    return buildScope(this, this.parent, this.root);
  }

  /**
   * Prefix routers contributed to the keyframe pipeline (e.g. `scene3d.` in
   * pixi-effects/3d). Base sequences route nothing extra.
   */
  protected pathRouters(): PathRouters {
    return {};
  }

  /**
   * The `initial` and `keyframes` that go onto the display object. A layer whose `time` runs a clock (video, composition) takes `time`
   * out of them: it is not a property of the display object.
   */
  protected displayProps(): { initial: LayerSpec['initial']; keyframes: LayerSpec['keyframes'] } {
    return { initial: this.spec.initial, keyframes: this.spec.keyframes };
  }

  /** @internal */
  bindTimeline(timeline: Timeline, offset = 0): void {
    if (!this.target) return;
    const scope = this.scope();
    const routers = this.pathRouters();
    // Keyframe `at` is measured from THIS sequence's start (After Effects style),
    // and negative `at` back from its end — so the origin is offset + this.at.
    const startTime = offset + this.at;
    const { initial, keyframes } = this.displayProps();
    applyInitial(this.target, initial as Record<string, unknown> | undefined, scope as unknown as Record<string, number>, [], routers);
    applyKeyframes(timeline, this.target, keyframes, this.duration!, scope as unknown as Record<string, number>, [], startTime, routers);
    // Hide before lifespan starts. Before its first `set` a property is what it is when the timeline is first played, so this
    // baseline is what a sequence with at>0 (or any non-zero offset from a nested composition) shows at t<startTime, instead of
    // PIXI's default `renderable: true`.
    const endTime = startTime + this.duration!;
    this.absoluteStart = startTime;
    if (this.keepHidden) return;                    // a sprite mask: PIXI keeps it hidden (see keepHidden)
    this.target.renderable = startTime <= 0;
    timeline.set(this.target, { renderable: true }, startTime);
    timeline.set(this.target, { renderable: false }, endTime);
  }

  /** @internal */
  collectAudio(_out: AudioDescriptor[], _baseTime: number): void {
    // default: no audio
  }

  /**
   * 2.5D hook. Runs once per rendered frame, after the timeline seek and the
   * per-frame media sync, before the render. Compositions override it to
   * project their `threeD` layers; everything else has nothing to do.
   * @internal
   */
  updateSpace(_t: number, _host: SpaceHost): void {
    // default: nothing to project
  }

  /**
   * Runs once per rendered frame, after the timeline seek and before the cull. Layers whose drawn
   * geometry follows tweened state (shapes) redraw here, so the culler measures where the layer is NOW
   * and not where it was drawn at the previous render.
   * @internal
   */
  syncFrame(): void {
    this.maskSequence?.syncFrame();
  }

  destroy(): void {
    this.maskSequence?.destroy();
    this.maskSequence = null;
    this.target?.destroy?.();
    this.target = null;
  }
}

/** A top-level `anchorX` / `anchorY` on text, image or video (a shape keeps them as its geometry) goes into `initial`, where it wins. */
function liftAnchor(spec: LayerSpec): LayerSpec {
  const s = spec as unknown as { type: string; anchorX?: unknown; anchorY?: unknown; initial?: Record<string, unknown> };
  if ((s.type !== 'text' && s.type !== 'image' && s.type !== 'video') || (s.anchorX === undefined && s.anchorY === undefined)) return spec;
  const { anchorX, anchorY, ...rest } = s;
  return { ...rest, initial: { ...(s.initial ?? {}), ...(anchorX !== undefined ? { anchorX } : {}), ...(anchorY !== undefined ? { anchorY } : {}) } } as unknown as LayerSpec;
}

/**
 * A shape's colours as PixiJS and SVG write them: `fill: { color, alpha }`, `stroke: { color, width, alpha }` (spread into fill / fillAlpha,
 * stroke / strokeWidth / strokeAlpha, a key written beside it wins) and `'none'` (no fill, no stroke), in initial and in keyframes.
 */
function shapeColourForms(spec: LayerSpec): LayerSpec {
  const s = spec as unknown as { type: string; initial?: Record<string, unknown>; keyframes?: Array<Record<string, unknown>> };
  if (s.type !== 'shape') return spec;
  const bag = (b: unknown): unknown => {
    if (!b || typeof b !== 'object') return b;
    const o = b as Record<string, unknown>;
    if (!('fill' in o) && !('stroke' in o)) return b;
    const out: Record<string, unknown> = { ...o };
    for (const [key, alpha, width] of [['fill', 'fillAlpha', null], ['stroke', 'strokeAlpha', 'strokeWidth']] as const) {
      const v = o[key];
      if (v === 'none') { delete out[key]; continue; }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const c = v as { color?: unknown; alpha?: unknown; width?: unknown };
        delete out[key];
        if (c.color !== undefined) out[key] = c.color;
        if (c.alpha !== undefined && o[alpha] === undefined) out[alpha] = c.alpha;
        if (width && c.width !== undefined && o[width] === undefined) out[width] = c.width;
      }
    }
    return out;
  };
  const touches = (b: unknown) => !!b && typeof b === 'object' && ('fill' in (b as object) || 'stroke' in (b as object));
  if (!touches(s.initial) && !(s.keyframes ?? []).some(k => touches(k?.set) || touches(k?.to) || touches(k?.from))) return spec;
  return {
    ...s,
    ...(s.initial ? { initial: bag(s.initial) } : {}),
    ...(s.keyframes ? { keyframes: s.keyframes.map(k => (k && typeof k === 'object' ? { ...k, ...(k.set ? { set: bag(k.set) } : {}), ...(k.to ? { to: bag(k.to) } : {}), ...(k.from ? { from: bag(k.from) } : {}) } : k)) } : {}),
  } as unknown as LayerSpec;
}

