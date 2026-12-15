/**
 * What native rendering cannot draw, found before anything is drawn: a GLSL shader (Dawn has no WebGL), a video layer and a video asset
 * (decoding by ffmpeg comes in a later release). The composition's layers are looked at wherever they are written, inside compositions and
 * inside the components the composition uses (`use`); a component defined and never used is not drawn, so it is not looked at. One
 * sentence per layer or asset, said before the first frame.
 */
const VIDEO_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv)$/i;

const nameOf = (layer) => (typeof layer.name === 'string' && layer.name ? layer.name : '(unnamed)');
const glslSentence = (layer) => `native rendering has no WebGL: the shader layer "${nameOf(layer)}" is GLSL; write it as wgsl (fn mainImage(fragCoord: vec2f) -> vec4f) to render it natively`;
const videoSentence = (layer) => `native rendering cannot decode video yet: the video layer "${nameOf(layer)}" needs Chrome (render without --native)`;

/** One layer spec's own refusal (not its children's), or null. A layer with no `type` but GLSL code is a shader, as the library guesses. */
function refusalOf(v) {
  const type = typeof v.type === 'string' ? v.type.toLowerCase() : undefined;
  if (type === 'video') return videoSentence(v);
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

/** Where an asset's source says video: a file name ending in a video extension, a `data:video/…` URL, a Blob of a video type. */
function isVideoSource(src) {
  if (typeof Blob !== 'undefined' && src instanceof Blob) return /^video\//i.test(src.type);
  if (typeof src !== 'string') return false;
  if (/^data:video\//i.test(src)) return true;
  return VIDEO_EXT.test(src.split(/[?#]/)[0]);
}

/**
 * The assets that are video (`movie.init({ assets })`): loaded at init even when no layer shows them, so refused before init. An asset
 * that only audio layers use (an .mp4 of a song) is decoded as sound and passes.
 */
export function assetRefusals(assets, composition) {
  if (!Array.isArray(assets)) return [];
  const heard = new Set();
  const shown = new Set();
  const seen = new Set();
  const walk = (v) => {
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    if (typeof v.asset === 'string') (v.type === 'audio' ? heard : shown).add(v.asset);
    for (const k of Object.keys(v)) walk(v[k]);
  };
  walk(composition);
  return assets
    .filter((a) => a && isVideoSource(a.src) && !(heard.has(a.name) && !shown.has(a.name)))
    .map((a) => `native rendering cannot decode video yet: the video asset "${a.name ?? '(unnamed)'}" needs Chrome (render without --native)`);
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
    if (spec && typeof spec === 'object') { const r = refusalOf(spec); if (r) out.push(r); }
    for (const child of seq.childLayers ?? []) visit(child);
  };
  visit(root);
  return out;
}
