import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(__dirname, '../..');
const tool: any = await import(/* @vite-ignore */ pathToFileURL(join(root, 'ai/tools/render.mjs')).href);
const check: any = await import(/* @vite-ignore */ pathToFileURL(join(root, 'ai/tools/check.mjs')).href);

describe('render.mjs — pure helpers', () => {
  it('fileSeconds: the file\'s own length; if it could not be read, the range asked for; only then the whole movie\'s', () => {
    expect(tool.fileSeconds({ length: 1.5, duration: 4 }, { range: [1, 2] })).toBe(1.5);
    expect(tool.fileSeconds({ length: null, duration: 4 }, { range: [1, 2.5] })).toBe(1.5);
    expect(tool.fileSeconds({ length: null, duration: 4 }, { range: [1, null] })).toBe(3);
    expect(tool.fileSeconds({ length: null, duration: 4 }, { range: [null, 2] })).toBe(2);
    expect(tool.fileSeconds({ length: null, duration: 4 }, { range: null })).toBe(4);
  });

  it('--help lists every option the command takes (--video-bitrate was missing: an agent could not find it)', () => {
    for (const flag of ['--video-bitrate', '--video-codec', '--audio-codec', '--motion-blur', '--shutter', '--all-stops', '--format', '--quality', '--range', '--scene', '--scale', '--draft', '--query', '--var', '--size', '--strict', '--quiet', '--timeout', '--root', '--chrome']) {
      expect(tool.USAGE, flag).toContain(flag);
    }
  });

  it('progress: a terminal gets one rewritten line; a command whose stderr is not a terminal (an agent, a script) gets a line now and then, so a long render is not silent; --quiet gets nothing', () => {
    const run = (o: { quiet: boolean; isTTY: boolean }, steps: [number, number][]) => {
      const out: string[] = []; let clock = 0;
      const p = tool.makeProgress({ ...o, write: (s: string) => out.push(s), now: () => clock });
      for (const [t, pct] of steps) { clock = t; p(pct); }
      return out;
    };
    expect(run({ quiet: true, isTTY: false }, [[0, 1], [60_000, 50]])).toEqual([]);
    expect(run({ quiet: true, isTTY: true }, [[0, 1], [60_000, 50]])).toEqual([]);
    expect(run({ quiet: false, isTTY: true }, [[0, 1], [100, 1], [200, 2]])).toEqual(['\rrendering 1%', '\rrendering 2%']);
    const quiet = run({ quiet: false, isTTY: false }, [[0, 0], [400, 1], [5_000, 3], [14_000, 9], [16_000, 11], [20_000, 12], [31_000, 25], [47_000, 40]]);
    expect(quiet).toEqual(['rendering 0%\n', 'rendering 11% (16 s)\n', 'rendering 25% (31 s)\n', 'rendering 40% (47 s)\n']);           // the first at once, then no more than one every 15 s
  });

  it('qualityLabel: says which setting the file was made with (two agents asked whether --quality high was applied: the file was as small as the preview)', () => {
    expect(tool.qualityLabel({ quality: 'high', qualityGiven: false, draft: false, videoBitrate: null })).toBe('quality high');
    expect(tool.qualityLabel({ quality: 'very-high', qualityGiven: true, draft: false, videoBitrate: null })).toBe('quality very-high');
    expect(tool.qualityLabel({ quality: 'high', qualityGiven: false, draft: true, videoBitrate: null })).toBe('draft: quality low');
    expect(tool.qualityLabel({ quality: 'high', qualityGiven: false, draft: false, videoBitrate: '8M' })).toBe('video bitrate 8M');
  });

  it('bitrateLine: the real bitrate of the file, and a sentence when --video-bitrate asked for far more than it got (55M gave 17.8 Mbps on a mostly black picture)', () => {
    const got = tool.bitrateLine(2_225_000, 1, '55M');                       // 2 225 000 bytes in 1 s = 17.8 Mbps
    expect(got.mbps).toBe(17.8);
    expect(got.note).toMatch(/asked 55M, got 17\.8 Mbps/);
    expect(got.note).toMatch(/ceiling|quiet|probe/i);
    expect(tool.bitrateLine(2_225_000, 1, '20M').note).toBe('');              // 17.8 of 20: close enough
    expect(tool.bitrateLine(2_225_000, 1, 'high').note).toBe('');             // a quality word has no number to miss
    expect(tool.bitrateLine(2_225_000, 1, null).note).toBe('');
    expect(tool.bitrateLine(2_225_000, 1, '8000000').note).toBe('');          // plain bits a second: 8 Mbps, got more
    expect(tool.bitrateLine(250_000, 1, '800k').note).toBe('');               // 2 Mbps of 0.8: more than asked
    expect(tool.bitrateLine(1000, 0, '8M').mbps).toBeNull();                  // no length: no number
  });

  it('formatFromPath: the container follows the output file extension', () => {
    expect(tool.formatFromPath('out.mp4')).toBe('mp4');
    expect(tool.formatFromPath('/a/b/clip.WEBM')).toBe('webm');
    expect(tool.formatFromPath('x.mov')).toBe('mov');
    expect(tool.formatFromPath('x.mkv')).toBe('mkv');
    expect(tool.formatFromPath('deck.PDF')).toBe('pdf');
    expect(tool.formatFromPath('x')).toBeNull();
    expect(tool.formatFromPath('mix.WAV')).toBe('wav');
    expect(tool.formatFromPath('tune.ogg')).toBe('ogg');
    expect(() => tool.formatFromPath('x.gif')).toThrow(/mp4, webm, mov, mkv, wav, ogg or pdf/);
  });

  it("--hardware: the words movie.render({ video: { hardware } }) takes, for a picture; the Chrome render passes it on", () => {
    expect(tool.parseRenderArgs(['p.html']).hardware).toBe(null);
    for (const w of ['prefer-hardware', 'prefer-software', 'no-preference']) expect(tool.parseRenderArgs(['p.html', '--hardware', w]).hardware).toBe(w);
    expect(tool.parseRenderArgs(['p.html', '--native', '--hardware', 'prefer-hardware']).hardware).toBe('prefer-hardware');
    expect(() => tool.parseRenderArgs(['p.html', '--hardware', 'gpu'])).toThrow(/--hardware must be prefer-hardware, prefer-software or no-preference \(got "gpu"\)/);
    expect(() => tool.parseRenderArgs(['p.html', '-o', 'a.wav', '--hardware', 'prefer-hardware'])).toThrow(/--hardware.*for a picture/);
    expect(() => tool.parseRenderArgs(['p.html', '-o', 'a.pdf', '--hardware', 'prefer-hardware'])).toThrow(/--hardware.*not for a PDF/);
    const script = (...args: string[]) => tool.chromeRenderScript(tool.parseRenderArgs(['p.html', ...args]));
    expect(script('--hardware', 'prefer-hardware')).toContain('hardware: "prefer-hardware"');
    expect(script()).not.toContain('hardware');
    const all = script('--hardware', 'prefer-software', '--draft', '--video-bitrate', '8M');
    expect(all).toMatch(/const video = \{ bitrate: "8M", hardware: "prefer-software" \}/); expect(all).toContain('draft: true');
    expect(tool.qualityLabel({ quality: 'high', qualityGiven: false, draft: false, videoBitrate: null, hardware: 'prefer-hardware' })).toBe('quality high, prefer-hardware');
    expect(tool.qualityLabel({ quality: 'high', qualityGiven: false, draft: false, videoBitrate: '8M', hardware: 'prefer-software' })).toBe('video bitrate 8M, prefer-software');
    expect(tool.USAGE).toContain('--hardware');
  });

  it("warmScript: the Chrome render starts the H.264 encoder at the page's first line, only for an export that will use its constant-quality mode", () => {
    const warm = (...args: string[]) => tool.warmScript(tool.parseRenderArgs(['p.html', ...args]));
    const script = warm();
    expect(script).toContain("bitrateMode: 'quantizer'"); expect(script).toContain('__pixiEffectsEncoderWarm');
    expect(warm('-o', 'a.mov')).toBe(script);
    expect(warm('--quality', 'low', '--video-codec', 'avc', '--hardware', 'prefer-hardware')).toBe(script);
    for (const args of [['-o', 'a.webm'], ['-o', 'a.mkv'], ['-o', 'a.wav'], ['-o', 'a.pdf'], ['--video-codec', 'hevc'], ['--video-bitrate', '8M'], ['--hardware', 'prefer-software'], ['--native']]) {
      expect(warm(...args), args.join(' ')).toBe(null);
    }
    expect(warm('--video-bitrate', 'medium')).toBe(script);   // a quality word is still the constant-quality mode
    expect(warm('--draft')).toBe(script);                       // a draft is quality 'low'
    for (const args of [['--video-bitrate', '3000000'], ['--video-codec', 'AVC'], ['-o', 'x.mov', '--video-codec', 'hevc']]) expect(warm(...args), args.join(' ')).toBe(null);
    expect(script).toContain('window !== window.top');          // the page itself, not each iframe in it
  });

  it('the Chrome render starts the encoder as the page opens: before the page\'s own first script for an mp4, never for a webm', async () => {
    // a copy of the film that never becomes ready when the encoder was (or was not) started before its first script runs
    const lock = (when: string) => `<head>\n  <script>if (${when}) Object.defineProperty(window, '__ready', { value: false, writable: false });</script>`;
    const film = readFileSync(join(root, 'tests/films/export-range.html'), 'utf8');
    const pages = { mp4: join(root, 'tests/films/.warm-check-mp4.html'), webm: join(root, 'tests/films/.warm-check-webm.html') };
    writeFileSync(pages.mp4, film.replace('<head>', lock('!globalThis.__pixiEffectsEncoderWarm')));
    writeFileSync(pages.webm, film.replace('<head>', lock('globalThis.__pixiEffectsEncoderWarm')));
    const dir = mkdtempSync(join(tmpdir(), 'render-warm-'));
    try {
      for (const [fmt, page] of Object.entries(pages)) {
        const r = await promisify(execFile)('node', [join(root, 'ai/tools/render.mjs'), page, '-o', join(dir, `x.${fmt}`), '--range', '0:0.2', '--quiet', '--timeout', '40'], { timeout: 80_000 })
          .then((x) => ({ ...x, code: 0 }), (e: { stdout: string; stderr: string; code: number }) => e);
        expect(r.code, `${fmt}: ${r.stdout}${r.stderr}`).toBe(0);
      }
    } finally { rmSync(pages.mp4, { force: true }); rmSync(pages.webm, { force: true }); rmSync(dir, { recursive: true, force: true }); }
  }, 200_000);

  it('--native: mp4, wav and ogg with the options that apply; what is Chrome\'s is refused with a sentence', () => {
    expect(tool.parseRenderArgs(['p.html', '--native']).native).toBe(true);
    expect(tool.parseRenderArgs(['p.html', '--native', '-o', 'a.wav']).format).toBe('wav');
    expect(tool.parseRenderArgs(['p.html', '--native', '-o', 'a.ogg']).format).toBe('ogg');
    const ok = tool.parseRenderArgs(['p.html', '--native', '--scale', '0.5', '--range', '1:2', '--motion-blur', '4', '--quality', 'low', '--var', 'a=1', '--size', '640x360', '--root', '.', '--video-codec', 'avc']);
    expect(ok.native).toBe(true);
    for (const [args, word] of [[['-o', 'a.webm'], 'webm'], [['-o', 'a.mov'], 'mov'], [['-o', 'a.mkv'], 'mkv'], [['-o', 'a.pdf'], 'pdf'], [['--webgl'], '--webgl'], [['--chrome', '/x'], '--chrome'], [['--video-codec', 'vp9'], 'vp9'], [['--audio-codec', 'opus'], 'opus']] as const) {
      expect(() => tool.parseRenderArgs(['p.html', '--native', ...args]), word).toThrow(new RegExp(`${word.replace('-', '\\-')}.*Chrome`));
    }
    expect(tool.USAGE).toContain('--native');
  });

  it('--no-antialias and --x264-preset: --native only; a preset is a word of libx264, not with VideoToolbox', () => {
    expect(tool.parseRenderArgs(['p.html', '--native', '--no-antialias', '--x264-preset', 'veryfast'])).toMatchObject({ antialias: false, x264Preset: 'veryfast' });
    expect(tool.parseRenderArgs(['p.html', '--native'])).toMatchObject({ antialias: true, x264Preset: null });
    expect(() => tool.parseRenderArgs(['p.html', '--no-antialias'])).toThrow("--no-antialias is for --native (Chrome's export draws as the browser does)");
    expect(() => tool.parseRenderArgs(['p.html', '--x264-preset', 'fast'])).toThrow("--x264-preset is for --native (Chrome's export has its own encoder)");
    expect(() => tool.parseRenderArgs(['p.html', '--native', '--x264-preset', 'fast', '--hardware', 'prefer-hardware'])).toThrow('--x264-preset is for libx264; --hardware prefer-hardware encodes with VideoToolbox');
    expect(() => tool.parseRenderArgs(['p.html', '--native', '--x264-preset', 'veryfst'])).toThrow('--x264-preset veryfst: one of ultrafast superfast veryfast faster fast medium slow slower veryslow (did you mean veryfast?)');
    expect(() => tool.parseRenderArgs(['p.html', '--native', '--x264-preset', 'zzz'])).toThrow(/--x264-preset zzz: one of ultrafast .* veryslow$/);
    expect(tool.USAGE).toContain('--no-antialias'); expect(tool.USAGE).toContain('--x264-preset');
  });

  it('a page given by its URL: --native only, no --root; check and view take a page on disk', async () => {
    const view: any = await import(/* @vite-ignore */ pathToFileURL(join(root, 'ai/tools/view.mjs')).href);
    const url = 'https://example.com/dir/index.html';
    expect(tool.parseRenderArgs([url, '--native']).page).toBe(url);
    expect(() => tool.parseRenderArgs([url])).toThrow('a page given by its URL renders only with --native (the Chrome render serves a folder: download the page, or add --native)');
    expect(() => tool.parseRenderArgs(['HTTP://example.com/', '-o', 'a.mp4'])).toThrow('renders only with --native');
    expect(() => tool.parseRenderArgs([url, '--native', '--root', '.'])).toThrow('--root is for a page on disk; a URL page is read from its own site');
    expect(() => check.parseArgs([url])).toThrow('check takes a page on disk (a URL renders with render --native)');
    expect(() => view.parseViewArgs([url])).toThrow('view takes a page on disk (a URL renders with render --native)');
  });

  it('parseRenderArgs: a page, -o, and options; the format comes from -o unless --format says otherwise', () => {
    const o = tool.parseRenderArgs(['my.html', '-o', 'out/video.webm', '--quality', 'medium', '--timeout', '900', '--query', 'lang=ja', '--quiet']);
    expect(o).toMatchObject({ page: 'my.html', out: 'out/video.webm', format: 'webm', quality: 'medium', timeout: 900, query: 'lang=ja', quiet: true });
    const d = tool.parseRenderArgs(['my.html']);
    expect(d.format).toBe('mp4');
    expect(d.out).toBeNull();                                   // the default name comes from the page
    expect(d.quality).toBe('high');
    expect(tool.parseRenderArgs(['p.html', '-o', 'x.mp4', '--format', 'mov']).format).toBe('mov');
    expect(tool.parseRenderArgs(['p.html', '--strict']).strict).toBe(true);
    expect(() => tool.parseRenderArgs(['p.html', '--fail-on-warn'])).toThrow(/--fail-on-warn is now --strict/);
  });

  it('parseRenderArgs: a PDF, and --all-stops only goes with it', () => {
    expect(tool.parseRenderArgs(['d.html', '-o', 'deck.pdf', '--all-stops'])).toMatchObject({ format: 'pdf', allStops: true });
    expect(tool.parseRenderArgs(['d.html', '--format', 'pdf']).format).toBe('pdf');
    expect(() => tool.parseRenderArgs(['d.html', '-o', 'x.mp4', '--all-stops'])).toThrow(/--all-stops goes with a PDF/);
  });

  it('parseRenderArgs: --range A:B, --scene, --scale and --draft', () => {
    const d = tool.parseRenderArgs(['p.html']);
    expect(d).toMatchObject({ range: null, scene: null, scale: null, draft: false });
    expect(tool.parseRenderArgs(['p.html', '--range', '2:5']).range).toEqual([2, 5]);
    expect(tool.parseRenderArgs(['p.html', '--range', '1.5:']).range).toEqual([1.5, null]);          // to the end
    expect(tool.parseRenderArgs(['p.html', '--range', ':4']).range).toEqual([null, 4]);              // from the start
    expect(tool.parseRenderArgs(['p.html', '--scene', 'title']).scene).toBe('title');
    expect(tool.parseRenderArgs(['p.html', '--scale', '0.5']).scale).toBe(0.5);
    expect(tool.parseRenderArgs(['p.html', '--draft']).draft).toBe(true);
    expect(tool.parseRenderArgs(['p.html', '--draft']).qualityGiven).toBe(false);
    expect(tool.parseRenderArgs(['p.html', '--draft', '--quality', 'high']).qualityGiven).toBe(true);
  });

  it('parseRenderArgs: wrong ranges, scales and combinations say what to write', () => {
    expect(() => tool.parseRenderArgs(['p.html', '--range', '5'])).toThrow(/--range must look like 2:5/);
    expect(() => tool.parseRenderArgs(['p.html', '--range', '2:x'])).toThrow(/--range must look like 2:5/);
    expect(() => tool.parseRenderArgs(['p.html', '--range', '5:2'])).toThrow(/--range 5:2: it must start before it ends/);
    expect(() => tool.parseRenderArgs(['p.html', '--range', '3:3'])).toThrow(/must start before it ends/);
    expect(() => tool.parseRenderArgs(['p.html', '--scale', '0'])).toThrow(/--scale must be above 0 and at most 1/);
    expect(() => tool.parseRenderArgs(['p.html', '--scale', '2'])).toThrow(/--scale must be above 0 and at most 1/);
    expect(() => tool.parseRenderArgs(['p.html', '--range', '1:2', '--scene', 'a'])).toThrow(/--range and --scene cannot be used together/);
    expect(() => tool.parseRenderArgs(['d.html', '-o', 'x.pdf', '--range', '1:2'])).toThrow(/not for a PDF/);
    expect(() => tool.parseRenderArgs(['d.html', '--format', 'pdf', '--draft'])).toThrow(/not for a PDF/);
  });

  it('parseRenderArgs: --motion-blur SAMPLES and --shutter', () => {
    expect(tool.parseRenderArgs(['p.html']).motionBlur).toBeNull();
    expect(tool.parseRenderArgs(['p.html', '--motion-blur', '8', '--shutter', '0.25'])).toMatchObject({ motionBlur: 8, shutter: 0.25 });
    expect(() => tool.parseRenderArgs(['p.html', '--motion-blur', '1'])).toThrow(/2 to 64/);
    expect(() => tool.parseRenderArgs(['p.html', '--motion-blur', 'lots'])).toThrow(/--motion-blur/);
    expect(() => tool.parseRenderArgs(['p.html', '--motion-blur', '4', '--shutter', '2'])).toThrow(/--shutter/);
    expect(() => tool.parseRenderArgs(['p.html', '--shutter', '0.5'])).toThrow(/goes with --motion-blur/);
  });

  it('parseRenderArgs: clear errors for a typo, a bad value, or a missing value', () => {
    expect(() => tool.parseRenderArgs(['p.html', '--fast'])).toThrow(/unknown option --fast/);
    expect(() => tool.parseRenderArgs(['p.html', '--quality', 'ultra'])).toThrow(/very-low, low, medium, high or very-high/);
    expect(() => tool.parseRenderArgs(['p.html', '-o'])).toThrow(/needs a value/);
    expect(() => tool.parseRenderArgs(['a.html', 'b.html'])).toThrow(/unexpected argument/);
  });

  it('defaultOutput: next to where you run it, named after the page, with the format\'s extension', () => {
    expect(tool.defaultOutput('/x/my-video.html', 'webm')).toMatch(/my-video\.webm$/);
  });
});

const chrome = check.findChrome();
const built = existsSync(join(root, 'dist/index.js'));
describe.skipIf(!chrome || !built || process.env.SKIP_BROWSER_TESTS)('render.mjs — the command, run for real in Chrome', () => {
  it('a page whose movie cannot start exits 1 at once and names the failure, in either spelling ("init failed:" / "init:")', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'render-fail-'));
    for (const query of [[], ['--query', 'short']]) {
      const t0 = Date.now();
      const r = await promisify(execFile)('node', [join(root, 'ai/tools/render.mjs'), join(root, 'tests/fixtures/view-init-failed.html'), '-o', join(dir, 'x.mp4'), '--quiet', '--timeout', '150', ...query], { timeout: 170_000 })
        .catch((e: { stdout: string; stderr: string; code: number }) => e) as { stdout: string; stderr: string; code: number };
      expect(r.code).toBe(1);
      expect(Date.now() - t0).toBeLessThan(30_000);
      expect(r.stdout + r.stderr).toContain('the movie could not start: pixi-effects: image asset "scene-0" (http://127.0.0.1/thumbs/scene-0.jpg) could not be loaded');
    }
    rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  it("--hardware prefer-hardware for a webm: a codec this browser encodes in hardware, or a sentence that names the way out (not mediabunny's 'configuration is not supported')", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'render-hw-'));
    const r = await promisify(execFile)('node', [join(root, 'ai/tools/render.mjs'), join(root, 'tests/films/export-range.html'), '-o', join(dir, 'x.webm'), '--hardware', 'prefer-hardware', '--range', '0:0.5', '--quiet', '--timeout', '150'], { timeout: 170_000 })
      .then((x) => ({ ...x, code: 0 }), (e: { stdout: string; stderr: string; code: number }) => e);
    expect(r.stderr).not.toMatch(/configuration .* is not supported/);
    if (r.code !== 0) expect(r.stderr).toMatch(/no video encoder for webm with hardware: 'prefer-hardware'.*leave hardware out/s);
    rmSync(dir, { recursive: true, force: true });
  }, 200_000);

  it('--range / --scene / --draft write a smaller file for part of the movie (and --scene with an unknown name exits 1 saying so)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'render-range-'));
    const run = (args: string[]) => promisify(execFile)('node', [join(root, 'ai/tools/render.mjs'), join(root, 'tests/films/export-range.html'), ...args, '--quiet', '--timeout', '150'], { timeout: 170_000 });
    const full = join(dir, 'full.mp4'), part = join(dir, 'part.mp4'), scene = join(dir, 'scene.mp4');
    await run(['-o', full]);
    await run(['-o', part, '--range', '1:2.5', '--draft']);
    await run(['-o', scene, '--scene', 'title']);
    expect(statSync(part).size).toBeGreaterThan(1000);
    expect(statSync(part).size).toBeLessThan(statSync(full).size);
    expect(statSync(scene).size).toBeGreaterThan(1000);
    expect(statSync(scene).size).toBeLessThan(statSync(full).size);
    const bad = await run(['-o', join(dir, 'bad.mp4'), '--scene', 'nope']).then(() => null, (e: any) => e);
    expect(bad?.code).toBe(1);
    expect(String(bad?.stderr)).toMatch(/no layer named "nope"/);
    rmSync(dir, { recursive: true, force: true });
  }, 400_000);

  it('the line it prints says how long the FILE is: a range of 1 s is not announced as the whole 4 s movie', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'render-len-'));
    const run = (args: string[]) => promisify(execFile)('node', [join(root, 'ai/tools/render.mjs'), join(root, 'tests/films/export-range.html'), ...args, '--quiet', '--timeout', '150'], { timeout: 170_000 });
    const seconds = (stdout: string): number => Number(/· ([0-9.]+) s ·/.exec(stdout)?.[1]);
    const whole = await run(['-o', join(dir, 'whole.mp4')]);
    expect(whole.stdout, 'the result line gives the real bitrate and the quality it was made with').toMatch(/· [0-9.]+ Mbps \(quality high\) ·/);
    expect(seconds(whole.stdout)).toBeGreaterThan(3.8);
    expect(seconds(whole.stdout)).toBeLessThan(4.2);
    const part = await run(['-o', join(dir, 'part.mp4'), '--range', '1:2']);
    expect(seconds(part.stdout), part.stdout).toBeGreaterThan(0.9);
    expect(seconds(part.stdout), part.stdout).toBeLessThan(1.2);
    const scene = await run(['-o', join(dir, 'scene.mp4'), '--scene', 'title']);
    expect(seconds(scene.stdout), scene.stdout).toBeLessThan(3.5);
    rmSync(dir, { recursive: true, force: true });
  }, 400_000);

  it('renders a page to an mp4 file (a real file, with the page\'s duration and size) and exits 0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'render-test-'));
    const out = join(dir, 'clip.mp4');
    const { stdout } = await promisify(execFile)('node', [
      join(root, 'ai/tools/render.mjs'), join(root, 'tests/films/sfx-export.html'), '-o', out, '--quiet', '--timeout', '150',
    ], { timeout: 170_000 });
    expect(existsSync(out)).toBe(true);
    expect(statSync(out).size).toBeGreaterThan(2000);
    expect(readFileSync(out).subarray(4, 8).toString()).toBe('ftyp');      // an MP4 starts with an ftyp box
    expect(stdout).toMatch(/clip\.mp4/);
    expect(stdout).toMatch(/3\.5 s/);
  }, 190_000);

  it('--motion-blur renders every frame as an average of samples and still writes the file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'render-test-'));
    const out = join(dir, 'blur.mp4');
    await promisify(execFile)('node', [join(root, 'ai/tools/render.mjs'), join(root, 'tests/films/motion-blur.html'), '-o', out, '--motion-blur', '3', '--shutter', '0.5', '--quiet', '--timeout', '150'], { timeout: 170_000 });
    expect(statSync(out).size).toBeGreaterThan(2000);
    expect(readFileSync(out).subarray(4, 8).toString()).toBe('ftyp');
  }, 190_000);

  it('a .pdf output is the deck as pages: a real PDF with one page per page of the talk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'render-test-'));
    const out = join(dir, 'deck.pdf');
    const { stdout } = await promisify(execFile)('node', [join(root, 'ai/tools/render.mjs'), join(root, 'tests/films/presenter.html'), '-o', out, '--quiet', '--timeout', '150'], { timeout: 170_000 });
    const s = readFileSync(out).toString('latin1');
    expect(s.startsWith('%PDF-1.4')).toBe(true);
    expect((s.match(/\/Type \/Page\b(?!s)/g) ?? [])).toHaveLength(3);
    expect(stdout).toMatch(/deck\.pdf.*pdf/);
    const all = join(dir, 'all.pdf');
    await promisify(execFile)('node', [join(root, 'ai/tools/render.mjs'), join(root, 'tests/films/presenter.html'), '-o', all, '--all-stops', '--quiet', '--timeout', '150'], { timeout: 170_000 });
    expect((readFileSync(all).toString('latin1').match(/\/Type \/Page\b(?!s)/g) ?? [])).toHaveLength(4);
  }, 190_000);

  it('picks the container from the extension (webm)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'render-test-'));
    const out = join(dir, 'clip.webm');
    await promisify(execFile)('node', [join(root, 'ai/tools/render.mjs'), join(root, 'tests/films/sfx-export.html'), '-o', out, '--quiet', '--timeout', '150'], { timeout: 170_000 });
    expect(readFileSync(out).subarray(0, 4).toString('hex')).toBe('1a45dfa3');     // the EBML header of Matroska / WebM
  }, 190_000);

  it('exits 1 with the page\'s own message when it never becomes ready, and writes no file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'render-test-'));
    const out = join(dir, 'nope.mp4');
    const bad = join(root, 'tests/films/__bad-render-fixture.html');
    writeFileSync(bad, readFileSync(join(root, 'tests/films/sfx-export.html'), 'utf8').replace('await movie.init({', "throw new Error('boom'); await movie.init({"));
    try {
      await expect(promisify(execFile)('node', [join(root, 'ai/tools/render.mjs'), bad, '-o', out, '--timeout', '60', '--quiet'], { timeout: 90_000 }))
        .rejects.toMatchObject({ code: 1 });
      expect(existsSync(out)).toBe(false);
    } finally { rmSync(bad, { force: true }); }
  }, 90_000);

  it('--strict: a page warning still writes the file, but the exit code is 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'render-test-'));
    const out = join(dir, 'warned.mp4');
    const warn = join(root, 'tests/films/__warn-render-fixture.html');
    writeFileSync(warn, readFileSync(join(root, 'tests/films/sfx-export.html'), 'utf8').replace("['click', 0.5]", "['whoosh', 0.5]"));
    try {
      await expect(promisify(execFile)('node', [join(root, 'ai/tools/render.mjs'), warn, '-o', out, '--strict', '--timeout', '120', '--quiet'], { timeout: 150_000 }))
        .rejects.toMatchObject({ code: 1 });
      expect(statSync(out).size).toBeGreaterThan(2000);
    } finally { rmSync(warn, { force: true }); }
  }, 160_000);

  it('parseRenderArgs: --video-bitrate takes bits a second, and the sound-only formats refuse picture options', () => {
    expect(tool.parseRenderArgs(['p.html', '-o', 'mix.wav']).format).toBe('wav');
    expect(tool.parseRenderArgs(['p.html', '--format', 'ogg']).format).toBe('ogg');
    expect(tool.parseRenderArgs(['p.html', '--video-bitrate', '8M']).videoBitrate).toBe('8M');
    expect(() => tool.parseRenderArgs(['p.html', '--video-bitrate', 'loud'])).toThrow(/very-low.*8M/s);
    expect(() => tool.parseRenderArgs(['p.html', '-o', 'a.wav', '--scale', '0.5'])).toThrow(/wav.*sound/);
    expect(() => tool.parseRenderArgs(['p.html', '-o', 'a.ogg', '--draft'])).toThrow(/ogg.*sound/);
    expect(() => tool.parseRenderArgs(['p.html', '-o', 'a.wav', '--video-codec', 'avc'])).toThrow(/wav.*sound/);
  });
});
