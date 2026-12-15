// @vitest-environment node
// What native rendering cannot draw, found in the composition before anything is drawn: one sentence per layer.
import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { refusals, refusalsInTree } = await import(pathToFileURL(resolve(__dirname, '../../../ai/tools/native/refuse.mjs')).href);
const glsl = (name: string) => `native rendering has no WebGL: the shader layer "${name}" is GLSL; write it as wgsl (fn mainImage(fragCoord: vec2f) -> vec4f) to render it natively`;
const video = (name: string) => `native rendering cannot decode video yet: the video layer "${name}" needs Chrome (render without --native)`;

describe('refusals', () => {
  it('a glsl shader, named and not; a fragment one; a wgsl one is fine', () => {
    expect(refusals({ layers: [{ type: 'shader', name: 'sky', glsl: 'void mainImage(out vec4 c, in vec2 p) {}' }] })).toEqual([glsl('sky')]);
    expect(refusals({ layers: [{ type: 'shader', fragment: '…' }] })).toEqual([glsl('(unnamed)')]);
    expect(refusals({ layers: [{ type: 'shader', name: 'w', wgsl: 'fn mainImage(p: vec2f) -> vec4f { return vec4f(1.0); }' }] })).toEqual([]);
    expect(refusals({ layers: [{ glsl: '…', name: 'guess' }] })).toEqual([glsl('guess')]);
  });
  it('a video layer, by any of its names, inside a composition or a component definition', () => {
    expect(refusals({ layers: [{ type: 'composition', layers: [{ type: 'video', name: 'clip-a', src: 'a.mp4' }] }] })).toEqual([video('clip-a')]);
    expect(refusals({ components: { card: { layers: [{ type: 'clip', name: 'c' }] } }, layers: [] })).toEqual([video('c')]);
    expect(refusals({ layers: [{ type: 'footage' }, { type: 'movie' }] })).toEqual([video('(unnamed)'), video('(unnamed)')]);
  });
  it('nothing to refuse: none; a composition missing: none', () => {
    expect(refusals({ layers: [{ type: 'text', text: 'shader video glsl' }, { type: 'image', src: 'video.png' }] })).toEqual([]);
    expect(refusals(undefined)).toEqual([]);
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
