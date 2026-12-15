// @vitest-environment node
// The export frames, drawn by the library and read back from the GPU; motion blur averaged as a 2D canvas averages it in Chrome.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(__dirname, '../../..');
const F: any = await import(pathToFileURL(resolve(root, 'ai/tools/native/frames.mjs')).href);
const dawn = spawnSync(process.execPath, ['-e', "import('webgpu').then(async w => { const a = await w.create([]).requestAdapter(); console.log(a ? 'yes' : 'no'); process.exit(0); }).catch(() => { console.log('no'); process.exit(0); })"], { encoding: 'utf8' }).stdout.trim() === 'yes';

describe('blendInto', () => {
  it('a running mean in 8 bits, as drawImage with globalAlpha composes an opaque picture', () => {
    const out = new Uint8Array([0]);
    F.blendInto(out, new Uint8Array([200]), 1); expect(out[0]).toBe(200);
    F.blendInto(out, new Uint8Array([100]), 1 / 2); expect(out[0]).toBe(150);
    F.blendInto(out, new Uint8Array([0]), 1 / 3); expect(out[0]).toBe(100);
  });
});

describe.skipIf(!dawn || !existsSync(resolve(root, 'dist/index.js')))('drawFrames on Dawn', () => {
  const run = spawnSync(process.execPath, [resolve(__dirname, 'fixtures/frames-probe.mjs')], { encoding: 'utf8', timeout: 90_000 });
  const r = (() => { try { return JSON.parse(run.stdout.trim().split('\n').pop()!); } catch { return null; } })();
  it('runs', () => { expect(r, run.stderr).not.toBeNull(); });
  it('every frame of the movie, in order, the bar moving right', () => {
    expect(r.plain.map((f: any) => f.i)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(r.plain[0].left).toBeLessThan(r.plain[9].left);
    expect(r.plain[5].grey).toBeLessThanOrEqual(16);                 // a sharp bar: only its anti-aliased edges are grey
  });
  it('with motion blur the moving edges are grey', () => {
    expect(r.blurred).toHaveLength(10);
    expect(r.blurred[5].grey).toBeGreaterThan(r.plain[5].grey + 32);
  });
  it('a range is its frames: [0.5, 0.8) at 10 fps is frames 5, 6, 7', () => {
    expect(r.ranged.map((f: any) => f.i)).toEqual([5, 6, 7]);
    expect(r.ranged[0].left).toBe(r.plain[5].left);
  });
  it("the movie's ticker runs again afterwards", () => { expect(r.tickerStarted).toBe(true); });
});
