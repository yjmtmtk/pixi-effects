/**
 * `movie.pick(x, y)`: what is under a point of the canvas, at the frame that is on screen. The layers are asked in the way each is drawn: a flat layer by its own shape (a rotated one by its
 * rotated rectangle, a round one by its circle), a `threeD` card by its projected quad, a `scene3d` layer by a ray through its camera, a `scene2d` layer by its objects. No clock: it reads the display tree as the last render left it.
 */
import type { Container } from 'pixi.js';
import type { Sequence } from '../sequences/Base';
import { CompositionSequence } from '../sequences/Composition';
import { maskSourceOf } from './matte';

export interface PickHit {
  /** The layer's `name` (when it has one). */
  name?: string;
  /** Names (or `type#index`) from the root, joined by `/`: the same as `movie.inspect()`'s `path`. */
  path: string;
  type: string;
  /** `'flat'`: a 2D layer; `'card'`: a `threeD` layer (its projected card); `'scene2d'`: a `scene2d` layer, and `scene2d` says which of its objects is under the point; `'scene3d'`: a `scene3d` layer, and `scene3d` says what the ray met. */
  kind: 'flat' | 'card' | 'scene3d' | 'scene2d';
  /** The point asked about, in canvas pixels. */
  point: { x: number; y: number };
  /** A flat layer: the point in the layer's own pixels (the top-left of its picture is 0, 0). */
  local?: { x: number; y: number };
  /** The layer is shown on a mesh of a `scene3d` layer (`layerTexture`) and the point is on that mesh: the layer (`path` of the scene3d layer) and the object (its name) it came through. `point` is still the canvas point; `local` is the point in the layer's own pixels. */
  via?: { path: string; object: string };
  /**
   * A `scene3d` layer: what the ray through that point met first: the object (its label, or its nearest labelled ancestor's, or `''`), where (the scene's own units), how far from
   * the camera, and the node itself. `grab(plane)` fixes a plane through the hit point (`'screen'` facing the camera, the default; `'floor'`; `'wall'`; or a normal `[x, y, z]`), and
   * `move(x, y)` takes the pointer in canvas pixels and gives where its ray meets that plane (`point`) and how far that is from the hit point (`delta`): move the object by it. null where
   * the ray never meets the plane.
   */
  scene3d?: {
    object: string; point: [number, number, number]; distance: number; node?: unknown;
    grab?: (plane?: DragPlane) => { move: (x: number, y: number) => DragStep | null };
  };
  /**
   * A `scene2d` layer: the top object of its scene under the point (its label, or its nearest labelled ancestor's, or `''`), the node itself, and the point in the layer's own
   * pixels. `grab().move(x, y)` takes the pointer in canvas pixels and gives where it is in the node's parent's pixels and how far that is from where it was grabbed (`delta`).
   */
  scene2d?: { object: string; node: unknown; point: [number, number]; grab: () => { move: (x: number, y: number) => { point: [number, number]; delta: [number, number] } } };
}

/** A plane to drag on: `'screen'` facing the camera, `'floor'` (horizontal), `'wall'` (z constant), or a normal `[x, y, z]`. */
export type DragPlane = 'screen' | 'floor' | 'wall' | [number, number, number];
/** Where the pointer's ray meets the drag plane (`point`, the scene's units) and how far that is from the point taken (`delta`). */
export interface DragStep { point: [number, number, number]; delta: [number, number, number] }
/** What a ray through a canvas point met first in a scene3d layer. */
export interface RayHit { object: string; point: [number, number, number]; distance: number; node: unknown; uv?: { u: number; v: number }; material?: unknown }
/**
 * What a layer that is hit by a ray answers to (a scene3d layer; duck-typed: the core does not import PixiJS 3D). Points are canvas pixels (the stage's global space).
 * `pickAt` casts the ray; `dragPlane` gives a function of the pointer for a plane through the point taken; `screenOf` names the 2D layer a material shows (`layerTexture`).
 */
export interface RayPickable {
  pickAt(at: { x: number; y: number }): RayHit | null;
  dragPlane(point: [number, number, number], plane?: DragPlane): (x: number, y: number) => DragStep | null;
  screenOf(material: unknown): { source: Sequence; at(u: number, v: number): { x: number; y: number } } | null;
}
const rayPickable = (s: Sequence): s is Sequence & RayPickable => typeof (s as unknown as Partial<RayPickable>).pickAt === 'function';

/** How opaque a picture's resource (an image, a canvas, a video frame) is at a pixel of its own, 0..1, or null when it cannot be read (a picture from another origin). */
export type AlphaReader = (resource: unknown, x: number, y: number) => number | null;

let scratch: CanvasRenderingContext2D | null | undefined;
/** The layers whose picture could not be read, said once each. */
const saidBlind = new Set<string>();
/** A drawn picture and where a layer's own pixels are in it: what `{ alpha }` reads. */
export interface PictureOf { frame: { x: number; y: number; width: number; height: number }; source?: { resolution?: number; resource?: unknown } }

/** A decoded picture that was closed (a closed ImageBitmap is 0 x 0): only its GPU copy can be read. */
const isClosedBitmap = (resource: unknown): boolean => typeof ImageBitmap !== 'undefined' && resource instanceof ImageBitmap && resource.width === 0;

/** The browser's reader: draw the one pixel into a 1 x 1 canvas and look at its alpha. */
const readResourceAlpha: AlphaReader = (resource, x, y) => {
  try {
    if (scratch === undefined) {
      const c = document.createElement('canvas'); c.width = c.height = 1;
      scratch = c.getContext('2d', { willReadFrequently: true });
    }
    if (!scratch) return null;
    scratch.clearRect(0, 0, 1, 1);
    scratch.drawImage(resource as CanvasImageSource, x, y, 1, 1, 0, 0, 1, 1);
    return scratch.getImageData(0, 0, 1, 1).data[3]! / 255;
  } catch { return null; }                                              // a picture from another origin taints the canvas: it cannot be read
};

export interface PickOptions {
  /**
   * Look at the picture, not the box: a pixel of an image, a video, a `canvas` layer or the letters of a text layer whose alpha is at or below this (0..1; `0.1` leaves out what is nearly clear) is not a hit.
   * Off by default (the box is the picture, and nothing is read). Shapes are always hit by their outline, a `shader` layer by its box (and text by its box too unless `alpha` is given); a picture that cannot be read (from another origin) stays a hit.
   */
  alpha?: number;
  /** Only these layers can be hit (by `name` or by `path`; a group's name stands for everything in it). */
  only?: string[];
  /** These layers cannot be hit (by `name` or by `path`; a group's name stands for everything in it). */
  ignore?: string[];
}

/** Is the point inside the quad given as 8 numbers (x0, y0 … x3, y3), whichever way round its corners go? */
export function pointInQuad(q: readonly number[], x: number, y: number): boolean {
  let pos = 0, neg = 0;
  for (let i = 0; i < 4; i++) {
    const ax = q[i * 2]!, ay = q[i * 2 + 1]!, bx = q[((i + 1) % 4) * 2]!, by = q[((i + 1) % 4) * 2 + 1]!;
    const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (cross > 0) pos++; else if (cross < 0) neg++;
  }
  return pos === 0 || neg === 0;
}

type Display = Container & { toLocal(p: { x: number; y: number }): { x: number; y: number }; containsPoint?: (p: { x: number; y: number }) => boolean };

/** Where a display object is in the display tree, from the stage down: (zIndex, index) per level. What is drawn later is on top. */
function orderOf(node: unknown): Array<[number, number]> {
  const key: Array<[number, number]> = [];
  for (let n = node as { parent?: { children?: unknown[] } | null; zIndex?: number } | null; n && n.parent; n = n.parent as typeof n) {
    key.unshift([n!.zIndex ?? 0, Math.max(0, n!.parent!.children?.indexOf(n) ?? 0)]);
  }
  return key;
}
const above = (a: Array<[number, number]>, b: Array<[number, number]>): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i]![0] !== b[i]![0]) return b[i]![0] - a[i]![0];
    if (a[i]![1] !== b[i]![1]) return b[i]![1] - a[i]![1];
  }
  return b.length - a.length;
};

/** Every layer under the canvas point (x, y), the one on top first. */
export function pickScene(root: CompositionSequence, x: number, y: number, opts: PickOptions = {}, deps: {
  readAlpha?: AlphaReader;
  /** The picture a text layer is drawn from (PixiJS keeps it in a canvas): its glyphs are looked at for `{ alpha }`. */
  textureOf?: (display: unknown) => PictureOf | null | undefined;
  /** Reads a pixel of a picture from its GPU copy: a streamed photo's decoded picture is closed once it is on the GPU. */
  gpuAlpha?: (source: NonNullable<PictureOf['source']>, x: number, y: number) => number | null;
} = {}): PickHit[] {
  if (opts.alpha !== undefined && !(opts.alpha >= 0 && opts.alpha <= 1)) throw new Error(`pixi-effects: pick: alpha must be a number from 0 to 1 (a pixel at or below it is not a hit), got ${opts.alpha}`);
  const readAlpha = deps.readAlpha ?? readResourceAlpha;
  const found: Array<{ hit: PickHit; order: Array<[number, number]> }> = [];
  // an entry names a layer (its name or its whole path) or a group: everything inside a nested composition of that name or path
  const names = (list: string[], name: string | undefined, path: string): boolean => list.some((e) => e === path || (name !== undefined && e === name) || path.startsWith(e + '/') || path.split('/').slice(0, -1).includes(e));
  const wanted = (name: string | undefined, path: string): boolean => {
    if (opts.ignore && names(opts.ignore, name, path)) return false;
    if (opts.only && !names(opts.only, name, path)) return false;
    return true;
  };
  const inside = (b: { x: number; y: number; width: number; height: number }, p: { x: number; y: number }): boolean => p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;

  // A masked layer's box: PixiJS cuts `getLocalBounds()` by the mask with the wrong matrix (the mask is a sibling), so the box of the layer itself is read from the view where there is one
  const boxOf = (d: Display, masked: boolean): { x: number; y: number; width: number; height: number } => {
    const v = (d as unknown as { bounds?: { minX: number; minY: number; maxX: number; maxY: number } }).bounds;
    if (masked && v && Number.isFinite(v.minX) && Number.isFinite(v.maxX)) return { x: v.minX, y: v.minY, width: v.maxX - v.minX, height: v.maxY - v.minY };
    return d.getLocalBounds();
  };
  // Is the point inside an inline mask? A mask has no measurable box of its own (PixiJS sets measurable = false on it), so its box says nothing: ask its shape
  const inMask = (maskTarget: Container, p: { x: number; y: number }): boolean => {
    const c = maskTarget as unknown as { containsPoint?: (q: { x: number; y: number }) => boolean; toLocal: (q: { x: number; y: number }) => { x: number; y: number }; measurable?: boolean; getBounds: () => { x: number; y: number; width: number; height: number } };
    if (typeof c.containsPoint === 'function') return c.containsPoint(c.toLocal(p));
    const was = c.measurable; c.measurable = true;
    try { return inside(c.getBounds(), p); } finally { c.measurable = was; }
  };

  // a 2D layer that a mesh of a scene3d layer shows (`layerTexture`) is not on the stage (visible = false): a point on the mesh is answered for it, below
  const hiddenSources = new Map<CompositionSequence, string>();
  const forwards: Array<{ source: CompositionSequence; at: { x: number; y: number }; via: { path: string; object: string }; order: Array<[number, number]> }> = [];
  const rays = new Map<Sequence, RayHit | null>();
  /** The ray through a canvas point, once per layer per pick (a layer is asked about one point). */
  const rayOf = (seq: Sequence & RayPickable, at: { x: number; y: number }): RayHit | null => {
    if (!rays.has(seq)) rays.set(seq, seq.pickAt(at));
    return rays.get(seq)!;
  };
  /** The point is on a mesh that shows a 2D layer: remember to ask that layer's own layers too. */
  const forwardThrough = (seq: Sequence & RayPickable, d: Display, path: string, at: { x: number; y: number }): void => {
    const r = rayOf(seq, at);
    const shown = r?.uv ? seq.screenOf(r.material) : null;
    if (r?.uv && shown) forwards.push({ source: shown.source as CompositionSequence, at: shown.at(r.uv.u, r.uv.v), via: { path, object: r.object }, order: orderOf(d) });
  };

  const walk = (comp: CompositionSequence, prefix: string, parentVisible: boolean, at: { x: number; y: number } = { x, y }, orderBase?: Array<[number, number]>, via?: { path: string; object: string }): void => {
    comp.layers().forEach(({ seq, display, threeD, carriers, quad }, i) => {
      const d = display as unknown as Display | null;
      if (!d) return;                                                     // a layer with no picture (a sound)
      const t = seq.target as (Container & { renderable: boolean; visible: boolean; alpha: number }) | null;
      const name = seq.spec.name;
      const path = prefix + (name ?? `${seq.spec.type}#${i}`);
      const alpha = (t?.alpha ?? 1) * carriers.reduce((a, c) => a * ((c.target as { alpha?: number } | null)?.alpha ?? 1), 1);
      const alive = (threeD ? d.visible : (t?.renderable ?? true) && t?.visible !== false) && carriers.every((c) => c.target?.renderable ?? true);
      const visible = parentVisible && alive && alpha > 0;
      if (!visible) {
        // hidden from the stage on purpose but alive: the picture of a mesh
        if (seq instanceof CompositionSequence && !threeD && parentVisible && alpha > 0 && t?.visible === false && (t?.renderable ?? true) && carriers.every((c) => c.target?.renderable ?? true)) hiddenSources.set(seq, path);
        return;
      }
      const isComposition = seq instanceof CompositionSequence;
      if (isComposition && !threeD) {                                                                 // a group is not a target: what is in it is
        const gm = seq.maskSequence?.target as Container | null | undefined, gs = maskSourceOf((seq.spec as { mask?: unknown }).mask);
        if (gm && gs.kind === 'inline' && !gs.invert && !inMask(gm, at)) return;                      // ... but not what its own mask cuts away
        if ((seq.spec as { clip?: unknown }).clip === true) {                                        // ... nor what `clip: true` cuts away
          const l = d.toLocal(at);
          if (l.x < 0 || l.y < 0 || l.x > seq.intrinsicWidth || l.y > seq.intrinsicHeight) return;
        }
        walk(seq as CompositionSequence, path + '/', visible, at, orderBase, via); return;
      }
      if (!wanted(name, path)) {
        if (!threeD && rayPickable(seq) && inside(boxOf(d, !!seq.maskSequence), d.toLocal(at))) forwardThrough(seq, d, path, at);   // not wanted itself, but it may show a layer that is
        return;
      }
      const point = at;
      let hit: PickHit | null = null;
      const scene2d = (seq as unknown as { pick2d?: (p: { x: number; y: number }) => { object: string; node: Container; point: [number, number] } | null }).pick2d;
      if (typeof scene2d === 'function' && !threeD) {
        // a scene2d layer is hit where one of its objects is, not by its box: empty space falls through to the layer below
        const found = scene2d.call(seq, point);
        if (found) {
          const s2 = seq as unknown as { dragFrom(n: Container, p: { x: number; y: number }): (x: number, y: number) => { point: [number, number]; delta: [number, number] } };
          hit = { name, path, type: seq.spec.type, kind: 'scene2d', point, scene2d: { object: found.object, node: found.node, point: found.point, grab: () => ({ move: s2.dragFrom(found.node, point) }) } };
        }
      } else if (threeD) {
        if (quad && pointInQuad(quad, d.toLocal(point).x, d.toLocal(point).y)) hit = { name, path, type: seq.spec.type, kind: 'card', point };
      } else {
        const local = d.toLocal(point);
        const lb = boxOf(d, !!seq.maskSequence);
        if (inside(lb, local)) {
          const isScene = rayPickable(seq);                                                          // a scene3d layer: a ray through its camera
          const ray = isScene ? rayOf(seq, point) : undefined;
          if (isScene) forwardThrough(seq, d, path, point);
          if (isScene && ray) {
            const scene3d: NonNullable<PickHit['scene3d']> = {
              object: ray.object, point: ray.point, distance: ray.distance, node: ray.node,
              grab: (plane = 'screen') => ({ move: seq.dragPlane(ray.point, plane) }),
            };
            hit = { name, path, type: seq.spec.type, kind: 'scene3d', point, scene3d };
          }
          else if (!isScene && (typeof d.containsPoint !== 'function' || d.containsPoint(local))) {
            let opaque = true;
            // a shader layer's picture lives in a WebGL canvas whose drawing buffer is not kept: reading it back would call a lit pixel clear, so its box stays its picture
            const tex: PictureOf | null | undefined = opts.alpha !== undefined && seq.spec.type !== 'shader' ? ((d as unknown as { texture?: PictureOf }).texture ?? deps.textureOf?.(d)) : undefined;
            if (tex?.source?.resource) {
              const res = tex.source.resolution ?? 1;
              const px = (tex.frame.x + ((local.x - lb.x) / lb.width) * tex.frame.width) * res, py = (tex.frame.y + ((local.y - lb.y) / lb.height) * tex.frame.height) * res;
              const onGpu = isClosedBitmap(tex.source.resource);   // a streamed photo: only its GPU copy is left
              const a = onGpu ? (deps.gpuAlpha?.(tex.source, px, py) ?? null) : readAlpha(tex.source.resource, px, py);
              if (a === null) {
                if (!saidBlind.has(path)) {
                  saidBlind.add(path);
                  console.warn(onGpu
                    ? `pixi-effects: pick: the picture of layer "${path}" could not be read from the GPU for { alpha }, so the box counts as the picture`
                    : `pixi-effects: pick: the picture of layer "${path}" cannot be read for { alpha } (a picture from another origin: load it with crossorigin="anonymous" or from the same site), so the box counts as the picture`);
                }
              } else opaque = a > opts.alpha!;
            }
            if (opaque) hit = { name, path, type: seq.spec.type, kind: 'flat', point, local: { x: local.x - lb.x, y: local.y - lb.y } };
          }
        }
      }
      if (!hit) return;
      // a mask cuts the layer: what is outside it is not under the point (an inverted mask cuts a hole, which is not looked at here)
      const maskTarget = seq.maskSequence?.target as Container | null | undefined;
      const maskSrc = maskSourceOf((seq.spec as { mask?: unknown }).mask);
      if (maskTarget && !(maskSrc.kind === 'inline' && maskSrc.invert) && !(maskSrc.kind === 'inline' ? inMask(maskTarget, point) : inside(maskTarget.getBounds(), point))) return;
      found.push({ hit: via ? { ...hit, point: { x, y }, via } : hit, order: orderBase ? [...orderBase, ...orderOf(d)] : orderOf(d) });
    });
  };
  walk(root, '', true);
  // the point is on a mesh that shows a 2D layer: ask that layer's own layers at the point of the picture under it (above the mesh in the answer)
  for (const f of forwards) {
    const path = hiddenSources.get(f.source);
    if (path === undefined) continue;                                      // the layer is not alive now: the mesh shows nothing of it
    const g = (f.source.target as unknown as Display).toGlobal({ x: f.at.x * f.source.intrinsicWidth, y: f.at.y * f.source.intrinsicHeight });
    const sm = f.source.maskSequence?.target as Container | null | undefined, ss = maskSourceOf((f.source.spec as { mask?: unknown }).mask);
    if (sm && ss.kind === 'inline' && !ss.invert && !inMask(sm, g)) continue;                    // the screen's own mask: the mesh shows nothing of it there
    walk(f.source, path + '/', true, g, f.order, f.via);
  }
  return found.sort((a, b) => above(a.order, b.order)).map((f) => f.hit);
}

export type { Sequence };
