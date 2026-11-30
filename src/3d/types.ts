import type { Renderer, Texture } from 'pixi.js';
import type { Camera3D, Container3D, View3D, View3DOptions } from '@pixi/3d';
import type { LayerCommon, PropValue, SpaceNow } from '../types';

/** Handed to setup / update / destroy. One per scene3d layer. */
export interface Scene3DContext {
  /** The PixiJS 3D view the layer shows: a PixiJS display object that draws the scene inside PixiJS's own renderer. */
  view: View3D;
  /** `view.root`: add the meshes, models and lights here. */
  root: Container3D;
  /** `view.camera`: the view owns its camera (fov in degrees, `mode` perspective or orthographic); place it with `position.set` and `lookAt`. */
  camera: Camera3D;
  /** PixiJS's renderer (the same one that draws every layer). */
  renderer: Renderer;
  /** The layer's size in composition px. */
  width: number;
  height: number;
  /** What setup returned in `objects`, plus `camera` and `view`: the names keyframes reach as `scene3d.<name>.<path>`. */
  objects: Record<string, object>;
  /**
   * The texture of the movie asset `name` (`init({ assets })`), for a material (`new FlatMaterial({ baseColorTexture: ctx.texture('p1') })`).
   * A streamed photo is kept loaded for the whole movie (`imageMemory` counts it); ask in `setup` (first asked in `update`, that frame waits
   * for it and it is said once). An unknown name says which there are.
   */
  texture(name: string): Texture;
  /** With `followCamera`: the composition's camera (and lights, fog) at this moment, as plain numbers, set before every `update`; undefined otherwise. */
  space?: SpaceNow;
}

export interface Scene3DSetupResult {
  /** Objects addressable from keyframes as `scene3d.<name>.<path>` (`camera` and `view` are added unless you name your own). */
  objects?: Record<string, object>;
}

export interface Scene3DLayerSpec extends LayerCommon {
  type: 'scene3d';
  /** Layer size in composition px. Expressions allowed (e.g. 'W * 0.5'). Default: the parent composition's size. */
  width?: PropValue;
  height?: PropValue;
  /**
   * Options for the PixiJS 3D view (`environment`, `toneMapping`, `exposure`, `shadowQuality`, `passes`, `cull`, ...). `width`, `height` and `autoResize` belong to the layer.
   * The layer draws with `cull: 'cpu'` unless you name one (the GPU cull of large batches is not the same from draw to draw on WebGPU).
   */
  view?: Omit<View3DOptions, 'width' | 'height' | 'autoResize'>;
  /**
   * Live in the composition's space: before every frame the view's camera is put where the composition's `camera` layer is (position, look-at, vertical fov), so a
   * `cameraPath()` flies through the flat layers and this scene together. The scene is in composition PIXELS with y flipped: a point the composition calls (x, y, z) is
   * (x, -y, z) here. Give the layer the composition's size (the default).
   */
  followCamera?: boolean;
  /**
   * The composition's `light` layers become PixiJS 3D lights in this scene (ambient, point, spot, parallel; same position, colour, intensity, cone, falloff), moved every
   * frame. A parallel or spot light with `castsShadows` casts in the scene (meshes cast and receive by default in PixiJS 3D); a point light cannot cast in PixiJS 3D (it says so).
   */
  followLights?: boolean;
  /** The composition camera's fog (`fogNear` / `fogFar` / `fogColor`) becomes the view's linear fog, every frame (PixiJS 3D fades by smoothstep; no `fogAmount` below 1). */
  followFog?: boolean;
  /**
   * A rebuild (`setVars`, `resize`, `rebuild`) keeps this layer's scene when the layer did not change (same `name`, same `setup` function, size and options): `setup` runs once,
   * not at every rebuild, and a model is not loaded again. Default `true`; a layer with no `name` is always built again. `false`: `setup` runs again at every rebuild (when it
   * reads something a variable changes). `update` is the new composition's own and runs on the kept scene.
   */
  reuse?: boolean;
  /** The view's resolution (1 draws at the layer's size; another value draws the scene at that scale and composites it). */
  resolution?: number;
  /** Build the scene: add objects to `ctx.root`, place `ctx.camera`. May be async (a model loads): Movie.init waits for it. */
  setup: (ctx: Scene3DContext) => Promise<Scene3DSetupResult | void> | Scene3DSetupResult | void;
  /**
   * Per frame; `t` is the layer's own time in seconds. MUST set everything from `t` (no clock, no unseeded randomness, no state carried from the last call):
   * playback, a seek and an export each draw a frame on its own. A model's clip: `model.player.getState(name).gotoAndStop(t)`.
   */
  update?: (t: number, ctx: Scene3DContext) => void;
  /** Cleanup for resources you made (the view and everything under its root are destroyed by the layer). */
  destroy?: (ctx: Scene3DContext) => void;
}
