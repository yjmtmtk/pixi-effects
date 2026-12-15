/**
 * What native rendering cannot draw, found in the composition before anything is drawn: a GLSL shader (Dawn has no WebGL) and a video
 * layer (decoding by ffmpeg comes in a later release). Every object in the composition is looked at, components' definitions included, so
 * a layer is found wherever it is written. One sentence per layer, said before the first frame.
 */
const VIDEO_TYPES = new Set(['video', 'movie', 'clip', 'footage']);
const SHADER_TYPES = new Set(['shader', 'glsl', 'fragment']);

const nameOf = (layer) => (typeof layer.name === 'string' && layer.name ? layer.name : '(unnamed)');

export function refusals(composition) {
  const out = [];
  const seen = new Set();
  const walk = (v) => {
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    const type = typeof v.type === 'string' ? v.type.toLowerCase() : undefined;
    if (type && VIDEO_TYPES.has(type)) out.push(`native rendering cannot decode video yet: the video layer "${nameOf(v)}" needs Chrome (render without --native)`);
    else if ((type === undefined || SHADER_TYPES.has(type)) && (typeof v.glsl === 'string' || typeof v.fragment === 'string')) {
      out.push(`native rendering has no WebGL: the shader layer "${nameOf(v)}" is GLSL; write it as wgsl (fn mainImage(fragCoord: vec2f) -> vec4f) to render it natively`);
    }
    for (const k of Object.keys(v)) walk(v[k]);
  };
  walk(composition);
  return out;
}

/**
 * The same, in the built layer tree (`movie._rootSequence`): what a variable made a shader or a video only exists there. Each layer's own
 * spec is looked at (not deeper: its children are layers of their own).
 */
export function refusalsInTree(root) {
  const out = [];
  const visit = (seq) => {
    if (!seq) return;
    const spec = seq.spec;
    if (spec && typeof spec === 'object') {
      const own = { ...spec, layers: undefined, components: undefined };
      out.push(...refusals(own));
    }
    for (const child of seq.childLayers ?? []) visit(child);
  };
  visit(root);
  return out;
}
