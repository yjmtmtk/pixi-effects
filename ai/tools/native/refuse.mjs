/**
 * What native rendering cannot draw, found before anything is drawn: a GLSL shader (Dawn has no WebGL). (Video layers and video assets draw
 * natively since 1.11: ffmpeg decodes them, mediabunny.mjs.) The composition's layers are looked at wherever they are written, inside compositions and
 * inside the components the composition uses (`use`); a component defined and never used is not drawn, so it is not looked at. One
 * sentence per layer or asset, said before the first frame.
 */
const nameOf = (layer) => (typeof layer.name === 'string' && layer.name ? layer.name : '(unnamed)');
const glslSentence = (layer) => `native rendering has no WebGL: the shader layer "${nameOf(layer)}" is GLSL; write it as wgsl (fn mainImage(fragCoord: vec2f) -> vec4f) to render it natively`;

/** One layer spec's own refusal (not its children's), or null. A layer with no `type` but GLSL code is a shader, as the library guesses. */
function refusalOf(v) {
  const type = typeof v.type === 'string' ? v.type.toLowerCase() : undefined;
  if ((type === undefined || type === 'shader') && (typeof v.glsl === 'string' || typeof v.fragment === 'string')) return glslSentence(v);
  return null;
}

export function refusals(composition) {
  const out = [];
  if (!composition || typeof composition !== 'object') return out;
  const components = composition.components && typeof composition.components === 'object' ? composition.components : {};
  const seen = new Set();
  const used = new Set();
  const walk = (v) => {
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    const r = refusalOf(v);
    if (r) out.push(r);
    if (typeof v.use === 'string' && components[v.use] && !used.has(v.use)) { used.add(v.use); walk(components[v.use]); }
    for (const k of Object.keys(v)) if (!(v === composition && k === 'components')) walk(v[k]);
  };
  walk(composition);
  return out;
}

/**
 * The same, in the built layer tree (`movie._rootSequence`): what a variable made a shader only exists there. Each layer's own
 * spec is looked at (not deeper: its children are layers of their own).
 */
export function refusalsInTree(root) {
  const out = [];
  const visit = (seq) => {
    if (!seq) return;
    const spec = seq.spec;
    if (spec && typeof spec === 'object') { const r = refusalOf(spec); if (r) out.push(r); }
    for (const child of seq.childLayers ?? []) visit(child);
  };
  visit(root);
  return out;
}
