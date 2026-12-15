// @vitest-environment node
// What native rendering cannot draw, found in the composition before anything is drawn: one sentence per layer.
import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { refusals, refusalsInTree, assetRefusals } = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/refuse.mjs')).href);
const glsl = (name: string) => `native rendering has no WebGL: the shader layer "${name}" is GLSL; write it as wgsl (fn mainImage(fragCoord: vec2f) -> vec4f) to render it natively`;
const video = (name: string) => `native rendering cannot decode video yet: the video layer "${name}" needs Chrome (render without --native)`;

describe('refusals', () => {
  it('a glsl shader, named and not; a fragment one; a wgsl one is fine', () => {
    expect(refusals({ layers: [{ type: 'shader', name: 'sky', glsl: 'void mainImage(out vec4 c, in vec2 p) {}' }] })).toEqual([glsl('sky')]);
    expect(refusals({ layers: [{ type: 'shader', fragment: '…' }] })).toEqual([glsl('(unnamed)')]);
    expect(refusals({ layers: [{ type: 'shader', name: 'w', wgsl: 'fn mainImage(p: vec2f) -> vec4f { return vec4f(1.0); }' }] })).toEqual([]);
    expect(refusals({ layers: [{ glsl: '…', name: 'guess' }] })).toEqual([glsl('guess')]);
  });
  it('a video layer, inside a composition or a component that is used', () => {
    expect(refusals({ layers: [{ type: 'composition', layers: [{ type: 'video', name: 'clip-a', src: 'a.mp4' }] }] })).toEqual([video('clip-a')]);
    expect(refusals({ components: { card: { layers: [{ type: 'video', name: 'c' }] } }, layers: [{ use: 'card' }] })).toEqual([video('c')]);
    expect(refusals({ components: { a: { layers: [{ use: 'b' }] }, b: { layers: [{ type: 'shader', name: 'deep', glsl: '…' }] } }, layers: [{ use: 'a' }] })).toEqual([glsl('deep')]);
  });
  it('a component that is defined and never used is not drawn: nothing to refuse in it (Chrome draws the page)', () => {
    expect(refusals({ components: { spare: { layers: [{ type: 'video', name: 'v' }, { type: 'shader', name: 's', glsl: '…' }] } }, layers: [{ type: 'shape', shape: 'rect' }] })).toEqual([]);
  });
  it('names that are not layer types are not refused as video or GLSL (Chrome only warns about an unknown type)', () => {
    expect(refusals({ layers: [{ type: 'movie' }, { type: 'clip' }, { type: 'footage' }, { type: 'glsl', glsl: '…' }, { type: 'fragment', fragment: '…' }] })).toEqual([]);
  });
  it('nothing to refuse: none; a composition missing: none', () => {
    expect(refusals({ layers: [{ type: 'text', text: 'shader video glsl' }, { type: 'image', src: 'video.png' }] })).toEqual([]);
    expect(refusals(undefined)).toEqual([]);
  });
});

describe('assetRefusals', () => {
  const asset = (name: string) => `native rendering cannot decode video yet: the video asset "${name}" needs Chrome (render without --native)`;
  it('a video file among the assets, by its extension, a data: URL or a Blob type: refused even when no layer shows it', () => {
    expect(assetRefusals([{ name: 'clip', src: 'green.mp4' }, { name: 'b', src: 'a.webm?x=1' }, { name: 'c', src: 'data:video/mp4;base64,AAAA' }, { name: 'd', src: new Blob([], { type: 'video/quicktime' }) }], {}))
      .toEqual([asset('clip'), asset('b'), asset('c'), asset('d')]);
  });
  it('an mp4 that only audio layers use is sound, decoded as sound: not refused; pictures and sounds pass', () => {
    expect(assetRefusals([{ name: 'song', src: 'song.mp4' }, { name: 'p', src: 'a.png' }, { name: 's', src: 'a.mp3' }], { layers: [{ type: 'audio', asset: 'song' }] })).toEqual([]);
    expect(assetRefusals(undefined, {})).toEqual([]);
  });
});

describe('refusalsInTree', () => {
  it('the built layers (after variables): a shader with glsl in a nested composition; the rest pass', () => {
    const tree = { spec: { type: 'composition' }, childLayers: [
      { spec: { type: 'shape', name: 'bg' } },
      { spec: { type: 'composition', name: 'inner' }, childLayers: [{ spec: { type: 'shader', name: 'sky', glsl: '…' } }] },
      { spec: { type: 'shader', name: 'ok', wgsl: '…' } },
    ] };
    expect(refusalsInTree(tree)).toEqual([glsl('sky')]);
    expect(refusalsInTree(null)).toEqual([]);
  });
});
