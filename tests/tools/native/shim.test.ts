// @vitest-environment node
// The browser shim, run in a child Node as the command runs it: WebGPU drawing read back, images, text, fetch, fonts, Web Audio.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { statSync, existsSync } from 'node:fs';

const root = resolve(__dirname, '../../..');
const dawn = spawnSync(process.execPath, ['-e', "import('webgpu').then(async w => { const a = await w.create([]).requestAdapter(); console.log(a ? 'yes' : 'no'); process.exit(0); }).catch(() => { console.log('no'); process.exit(0); })"], { encoding: 'utf8' }).stdout.trim() === 'yes';

describe.skipIf(!dawn)('the native shim', () => {
  const run = spawnSync(process.execPath, [resolve(__dirname, 'fixtures/shim-probe.mjs')], { encoding: 'utf8', timeout: 60_000 });
  const r = (() => { try { return JSON.parse(run.stdout.trim().split('\n').pop()!); } catch { return { error: run.stderr || run.stdout }; } })();
  it('runs', () => { expect(r.error, run.stderr).toBeUndefined(); });
  it("the page's address: its path under the root, its query", () => { expect(r.location).toEqual({ href: 'http://pixi-effects.local/tests/films/x.html?a=1', search: '?a=1' }); });
  it('PixiJS draws with WebGPU on Dawn and the canvas reads back', () => {
    expect(r.init).toBe('webgpu');
    expect(r.red).toEqual([255, 0, 0, 255]);
  });
  it('an image loads through Assets and draws', () => { expect(r.sprite).toEqual([0, 255, 0, 255]); });
  it('text is rasterised', () => { expect(r.text).toBeGreaterThan(20); });
  it('fetch: relative to the page, root-relative, a missing file, an object URL', () => {
    const size = statSync(resolve(root, 'tests/films/assets/bgm.mp3')).size;
    expect(r.fetchRelative).toEqual({ ok: true, size });
    expect(r.fetchRootRelative).toEqual({ ok: true, size });
    expect(r.fetchMissing).toEqual({ ok: false, status: 404 });
    expect(r.fetchBlob).toBe('abc');
  });
  it.skipIf(!existsSync('/System/Library/Fonts/Supplemental/Andale Mono.ttf'))('a FontFace registers its font', () => { expect(r.font).toBe(true); });
  it.skipIf(!existsSync('/System/Library/Fonts/Supplemental/Andale Mono.ttf'))("the page's CSS fonts: an inline @font-face registered, the loader stylesheet skipped, a missing stylesheet said", () => {
    expect(r.pageFonts.has).toBe(true);
    expect(r.pageFonts.warnings).toEqual(['native rendering could not fetch the stylesheet /nope.css (404): its fonts fall back to system fonts']);
  });
  it('Web Audio is the Node one', () => { expect(r.offline).toBe(48000); });
  it('installed once per process', () => { expect(r.again).toBe('native shim already installed'); });
});
