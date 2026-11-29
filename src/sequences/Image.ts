import { Sprite, type Texture } from 'pixi.js';
import { kfDuration } from '../core/spring';
import { Sequence } from './Base';
import { applyKeyframes, applyInitial, resolveAt, loopVars } from '../core/Timeline';
import { revertibleSet } from '../core/revertibleSet';
import { tweenColor } from '../expr/colorTween';
import type { ColorInput, ColorSpace } from '../expr/colorInterp';
import type { ImageLayerSpec, Keyframe, Props } from '../types';
import type { Timeline } from '../core/timelineEngine';
import { describeLayer } from '../core/lint';
import { assetBinding, assetNames, unknownAsset } from '../core/assetLookup';



/** The scale mode each texture source had before any layer changed it. */
const ORIGINAL_SCALE_MODE = new WeakMap<object, string | undefined>();

export class ImageSequence extends Sequence {
  declare spec: ImageLayerSpec;

  /** Stops applying this layer's scaleMode to the photos swapped into a streamed texture. */
  private _offSwap: (() => void) | null = null;

  async build(): Promise<void> {
    // a streamed photo's texture is the movie's streamer's (it is not in Assets), the same one for every build; every other picture is Assets'
    const images = this.root.images;
    const found = assetBinding(this.root, this.spec.asset);
    if (!found) throw new Error(`pixi-effects: ${describeLayer(this.spec)}: ${unknownAsset(this.spec.asset, assetNames(this.root))}`);
    const streamed = 'key' in found;
    const texture = 'key' in found ? images!.texture(found.key) : await found.value as Texture;
    const mode = this.spec.scaleMode as unknown;
    if (mode !== undefined && mode !== 'nearest' && mode !== 'linear') console.warn(`pixi-effects: ${describeLayer(this.spec)}: scaleMode "${String(mode)}" is not "nearest" or "linear": ignored`);
    // The filter belongs to the asset's texture (shared by every layer that shows it, and by a later build of the same page), so the asset's own mode is remembered the
    // first time and put back when a layer does not ask: the same spec draws the same picture whatever was built before it.
    const applyMode = (source: { scaleMode?: string; style?: { update?(): void } } | null | undefined) => {
      if (!source) return;
      if (!ORIGINAL_SCALE_MODE.has(source)) ORIGINAL_SCALE_MODE.set(source, source.scaleMode);
      const want = (mode === 'nearest' || mode === 'linear' ? mode : ORIGINAL_SCALE_MODE.get(source)) as string;
      if (source.scaleMode === want) return;
      source.scaleMode = want;
      source.style?.update?.();   // a source already on the GPU (a photo loaded again, a texture an earlier build showed) takes the new filter
    };
    if (streamed) {
      // a streamed photo is a new source each time it is loaded again: each one gets the mode; the placeholder, shared by every photo, never does
      const onSwap = () => { if (!images!.isPlaceholder(texture.source)) applyMode(texture.source); };
      onSwap();
      texture.on('update', onSwap);
      this._offSwap = () => texture.off('update', onSwap);
    } else applyMode((texture as unknown as { source: { scaleMode?: string } }).source);
    const sprite = new Sprite({ texture, label: this.spec.name });
    sprite.cullable = true;
    this.target = sprite;
    this.intrinsicWidth = texture.width;
    this.intrinsicHeight = texture.height;
    if (this.duration === undefined) {
      this.duration = this.parent?.duration ?? this.root.duration;
    }
    this.buildFilters();
  }

  override bindTimeline(timeline: Timeline, offset = 0): void {
    if (!this.target) return;
    const colorSpace = this.spec.colorSpace;
    if (!colorSpace || colorSpace === 'rgb') {
      // Default path — tint goes through PixiPlugin's native colour
      // interpolation along with everything else.
      super.bindTimeline(timeline, offset);
      return;
    }

    // Custom colour-space path: strip `tint` from the standard pipeline
    // and route it through tweenColor() so the interpolator runs in OKLab
    // / OKLCH instead of linear sRGB.
    const scope = this.scope();
    const startTime = offset + this.at;   // keyframe `at` is sequence-local
    const initial = stripKeys(this.spec.initial, ['tint']);
    const keyframes = this.spec.keyframes
      ? this.spec.keyframes.map(kf => stripKeysInKeyframe(kf, ['tint']))
      : undefined;
    applyInitial(this.target, initial as Record<string, unknown> | undefined, scope as unknown as Record<string, number>);
    applyKeyframes(timeline, this.target, keyframes, this.duration!, scope as unknown as Record<string, number>, [], startTime);

    // Seed tint from initial.
    const initTint = (this.spec.initial as Record<string, unknown> | undefined)?.tint as ColorInput | undefined;
    if (initTint !== undefined) (this.target as unknown as { tint: ColorInput }).tint = initTint;

    // Walk keyframes and emit a perceptual colour tween for any `tint` key.
    for (const kf of this.spec.keyframes ?? []) {
      const at = startTime + resolveAt(kf.at, this.duration!);
      const duration = kfDuration(kf);
      const ease = kf.ease ?? 'none';
      const fromTint = (kf.from as Record<string, unknown> | undefined)?.tint as ColorInput | undefined;
      const toTint   = (kf.to   as Record<string, unknown> | undefined)?.tint as ColorInput | undefined;
      const setTint  = (kf.set  as Record<string, unknown> | undefined)?.tint as ColorInput | undefined;
      if (setTint !== undefined) {
        const sprite = this.target as unknown as { tint: ColorInput };
        revertibleSet(timeline, at, () => sprite.tint, c => { sprite.tint = c; }, setTint, [sprite, 'tint']);
      }
      if (toTint !== undefined) {
        tweenColor(
          timeline,
          this.target as unknown as Record<string, unknown>,
          'tint',
          fromTint,
          toTint,
          duration, ease, at, colorSpace, undefined, loopVars(kf),
        );
      }
    }

    this.absoluteStart = startTime;
    const endTime = startTime + this.duration!;
    if (this.keepHidden) return;                    // a sprite mask: PIXI keeps it hidden (see Sequence.keepHidden)
    this.target.renderable = startTime <= 0;
    timeline.set(this.target, { renderable: true }, startTime);
    timeline.set(this.target, { renderable: false }, endTime);
  }

  override destroy(): void {
    this._offSwap?.();
    this._offSwap = null;
    super.destroy();
  }
}

function stripKeys(props: Props | undefined, keys: string[]): Props | undefined {
  if (!props) return props;
  const drop = new Set(keys);
  const out: Record<string, unknown> = {};
  let changed = false;
  for (const k of Object.keys(props)) {
    if (drop.has(k)) { changed = true; continue; }
    out[k] = (props as Record<string, unknown>)[k];
  }
  return changed ? (out as unknown as Props) : props;
}

function stripKeysInKeyframe(kf: Keyframe, keys: string[]): Keyframe {
  return {
    ...kf,
    set: stripKeys(kf.set, keys),
    to: stripKeys(kf.to, keys),
    from: stripKeys(kf.from, keys),
  };
}
