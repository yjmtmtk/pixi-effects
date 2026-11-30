import { describe, it, expect, vi } from 'vitest';
import { bindGroupSweeper, dropIdleBindGroups } from '../../src/core/ImageStreamer';

// PixiJS 8.23 (WebGPU) caches each native bind group in renderer.bindGroup._hash as an entry { gpuBindGroup, _gcLastUsed, unload() },
// stamped with renderer.gc.now by every render call that uses it. An older PixiJS 8 kept the native GPUBindGroup itself there.
type Entry = { gpuBindGroup: object | null; _gcLastUsed: number; unload: () => void };
const entry = (used: number): Entry => { const e: Entry = { gpuBindGroup: {}, _gcLastUsed: used, unload: vi.fn(() => { e.gpuBindGroup = null; }) }; return e; };

/** A fake WebGPU renderer: its runners record what is added; render(target, now) emits prerender and postrender as PixiJS does. */
function fakeRenderer(hash: Record<string, unknown> | null = {}) {
  const screen = { name: 'the canvas' };
  const added: Record<string, Array<Record<string, (o?: unknown) => void>>> = { prerender: [], postrender: [] };
  const renderer = {
    gc: { now: 0 },
    view: { renderTarget: screen },
    bindGroup: hash === null ? undefined : { _hash: hash },
    runners: {
      prerender: { add: (o: Record<string, (o?: unknown) => void>) => { added.prerender.push(o); } },
      postrender: { add: (o: Record<string, (o?: unknown) => void>) => { added.postrender.push(o); } },
    },
  };
  const render = (now: number, target: unknown = screen) => {
    renderer.gc.now = now;   // PixiJS's GCSystem stamps it first, in its own prerender
    for (const o of added.prerender) o.prerender!({ target });
    for (const o of added.postrender) o.postrender!({ target });
  };
  return { renderer, render, screen };
}
const flush = () => new Promise<void>(r => queueMicrotask(r));

describe('dropIdleBindGroups: the cached native bind groups no draw used since a moment go at once', () => {
  it('PixiJS 8.23 entries older than the moment are unloaded and taken out; the others stay', () => {
    const old = entry(5), now = entry(10), later = entry(12);
    const hash: Record<string, unknown> = { a: old, b: now, c: later, d: null };
    dropIdleBindGroups(fakeRenderer(hash).renderer as never, 10);
    expect(old.unload).toHaveBeenCalledOnce();
    expect(Object.keys(hash).sort()).toEqual(['b', 'c', 'd']);
    expect(now.unload).not.toHaveBeenCalled();
  });

  it('an older PixiJS (a native group in the hash, no unload, no stamp) and a renderer without the cache: nothing is touched, nothing throws', () => {
    const native = { label: 'GPUBindGroup' };
    const hash: Record<string, unknown> = { a: native };
    expect(() => dropIdleBindGroups(fakeRenderer(hash).renderer as never, 10)).not.toThrow();
    expect(hash.a).toBe(native);
    expect(() => dropIdleBindGroups(fakeRenderer(null).renderer as never, 10)).not.toThrow();
    expect(() => dropIdleBindGroups({} as never, 10)).not.toThrow();
  });
});

describe('bindGroupSweeper: a release drops what the frame on screen did not use, once per task and again after the next frame', () => {
  it('the moment is where the frame on screen began: its render-to-texture passes are kept, a readback after it does not move it', async () => {
    const hash: Record<string, unknown> = {};
    const { renderer, render } = fakeRenderer(hash);
    const sweeper = bindGroupSweeper(renderer as never);
    render(10, { name: 'a matte' });   // the frame: a render to a texture first,
    render(12);                         // then the canvas
    render(20, { name: 'pick readback' });   // a 1 x 1 read after it is not a frame
    const lastFrame = entry(5), matte = entry(10), stage = entry(12), read = entry(20);
    Object.assign(hash, { lastFrame, matte, stage, read });
    sweeper.sweep();
    expect(lastFrame.unload, 'swept once the task is done, not at the call').not.toHaveBeenCalled();
    await flush();
    expect(Object.keys(hash).sort()).toEqual(['matte', 'read', 'stage']);
  });

  it('several releases in one task sweep once', async () => {
    const hash: Record<string, unknown> = {};
    const { renderer, render } = fakeRenderer(hash);
    const sweeper = bindGroupSweeper(renderer as never);
    render(10);
    let scans = 0;
    const proxy = new Proxy(hash, { ownKeys: (t) => { scans++; return Reflect.ownKeys(t); } });
    (renderer.bindGroup as { _hash: unknown })._hash = proxy;
    for (let i = 0; i < 5; i++) sweeper.sweep();
    await flush();
    expect(scans).toBe(1);
  });

  it('a photo destroyed while the frame on screen still showed it: its group goes after the next frame, which no longer draws it', async () => {
    const hash: Record<string, unknown> = {};
    const { renderer, render } = fakeRenderer(hash);
    const sweeper = bindGroupSweeper(renderer as never);
    render(10);
    const shown = entry(10);   // the photo of the frame on screen, destroyed now (a rebuild's swap lets it go)
    hash.shown = shown;
    sweeper.sweep();
    await flush();
    expect(hash.shown, 'the frame on screen used it').toBe(shown);
    render(20);   // the next frame, without it
    expect(hash.shown).toBeUndefined();
    expect(shown.unload).toHaveBeenCalledOnce();
  });

  it('an older PixiJS renderer (no gc, no cache): made and swept without a throw', async () => {
    const renderer = { runners: { prerender: { add() {} }, postrender: { add() {} } } };
    const sweeper = bindGroupSweeper(renderer as never);
    expect(() => sweeper.sweep()).not.toThrow();
    await flush();
  });
});
