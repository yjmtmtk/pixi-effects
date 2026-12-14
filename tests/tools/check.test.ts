import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(__dirname, '../..');
// loaded by URL: the tool is a plain .mjs script outside src/
const tool: any = await import(/* @vite-ignore */ pathToFileURL(join(root, 'ai/tools/check.mjs')).href);

// the first-video page (tests/films) pins pixi-effects@<this version> on the CDN; just before a release it is not published yet.
// `check` needs a library with `movie.review()` (0.18+): a page pinned to an older release cannot be checked by this tool.
const [major, minor] = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version.split('.').map(Number);
const libraryHasReview = major > 0 || minor >= 18;                    // 0.18 and later (1.0's minor is 0: comparing the minor alone skipped this from 1.0.0 on)
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const onCdn = await fetch(`https://cdn.jsdelivr.net/npm/pixi-effects@${version}/dist/index.js`, { method: 'HEAD' })
  .then((r) => r.ok, () => false);

describe('check.mjs — pure helpers', () => {
  it('parseArgs: a page, options with values, and a clear error for a typo', () => {
    const o = tool.parseArgs(['my.html', '--frames', '6', '--format', 'mp4,webm', '--no-export', '--timeout', '90', '--out', 'o']);
    expect(o).toMatchObject({ page: 'my.html', frames: 6, formats: ['mp4', 'webm'], export: false, timeout: 90, out: 'o' });
    expect(tool.parseArgs(['p.html']).formats).toEqual(['mp4']);
    expect(() => tool.parseArgs(['p.html', '--fast'])).toThrow(/unknown option --fast/);
    expect(() => tool.parseArgs(['p.html', '--frames'])).toThrow(/needs a value/);
  });

  it('findChrome: CHROME alone is not read (one name for every command: CHROME_PATH, as chrome-launcher and Lighthouse) and one line says the new name', () => {
    const said: string[] = [];
    const say = (s: string) => said.push(s);
    expect(tool.findChrome({ CHROME: '/x/chrome' }, (p: string) => p === '/x/chrome', 'linux', say)).toBeNull();
    expect(said).toEqual(['CHROME is now CHROME_PATH (CHROME=/x/chrome is not read)']);
    said.length = 0;
    expect(tool.findChrome({ CHROME: '/x/old', CHROME_PATH: '/x/chrome' }, (p: string) => p === '/x/chrome', 'linux', say)).toBe('/x/chrome');
    expect(said).toEqual([]);
  });

  it('parseArgs: the names of render (--format, -o); the old --formats says the new one; --out is a folder, not a video', () => {
    expect(tool.parseArgs(['p.html', '--format', 'webm']).formats).toEqual(['webm']);
    expect(tool.parseArgs(['p.html', '-o', 'dir']).out).toBe('dir');
    expect(tool.parseArgs(['p.html', '-o=dir']).out).toBe('dir');
    expect(() => tool.parseArgs(['p.html', '--formats', 'mp4'])).toThrow(/--formats is now --format/);
    for (const v of ['x.mp4', 'out/clip.WEBM', 'a.mov']) {
      expect(() => tool.parseArgs(['p.html', '--out', v]), v).toThrow(/--out is a folder/);
    }
    expect(() => tool.parseArgs(['p.html', '-o', 'x.mp4'])).toThrow(/pixi-effects render p\.html -o x\.mp4/);
  });

  it('parseArgs: --strict', () => {
    expect(tool.parseArgs(['p.html', '--strict']).strict).toBe(true);
    expect(tool.parseArgs(['p.html']).strict).toBe(false);
  });

  it('findChrome: $CHROME_PATH wins, then the usual places; null when there is none', () => {
    expect(tool.findChrome({ CHROME_PATH: '/x/chrome' }, (p: string) => p === '/x/chrome', 'linux')).toBe('/x/chrome');
    expect(tool.findChrome({}, (p: string) => p === '/usr/bin/chromium', 'linux')).toBe('/usr/bin/chromium');
    expect(tool.findChrome({}, (p: string) => p.includes('Google Chrome.app'), 'darwin')).toContain('Google Chrome');
    expect(tool.findChrome({}, () => false, 'linux')).toBeNull();
  });

  it('findRoot: the nearest folder above the page that holds dist/index.js', () => {
    const has = (p: string) => p === '/proj/dist/index.js';
    expect(tool.findRoot('/proj/lab/pieces', has)).toBe('/proj');
    expect(tool.findRoot('/elsewhere/a', has)).toBe('/elsewhere/a');
  });

  it('exportLine: the real bitrate of check\'s own export, and that it is for looking, not the file to deliver (check writes a low bitrate; render has --video-bitrate)', () => {
    const l = tool.exportLine({ format: 'mp4', bytes: 2_225_000, video: { duration: 1, width: 1920, height: 1080 }, audio: null });
    expect(l).toContain('export    mp4 ok');
    expect(l).toContain('17.8 Mbps');
    expect(l).toMatch(/for looking.*render/);
    expect(l).toContain('no audio track');
    expect(tool.exportLine({ format: 'mp4', draft: true, bytes: 100_000, video: { duration: 2, width: 960, height: 540 }, audio: null })).toContain('(draft)');
    expect(tool.exportLine({ format: 'webm', error: 'no encoder' })).toBe('  export    webm: FAILED — no encoder');
    expect(tool.exportLine({ format: 'mp4', bytes: 5000, video: { error: 'no readable video' }, audio: null })).toContain('video: no readable video');
  });

  // movie.imageStats as the page gives it: photos stream over imageMemory (docs/superpowers/specs/2026-11-29-image-streaming-design.md §1, §5)
  const KB = 1024, MB = 1024 * KB;
  const stats = (o: Record<string, unknown>) => ({ budgetMB: 1024, from: 'desktop', streaming: false, totalBytes: 0, streamed: 0, pinned: [], peakBytes: 0, peakAt: null, neededPeakBytes: 0, neededPeakAt: null, ...o });

  it('formatImages: streaming — the photos, their total, the budget and where it came from, how many stream, the most the frames need at once and when', () => {
    // the most needed at once comes from the plan, not from what was loaded (init fills the budget: peakBytes says nothing of the frames)
    expect(tool.formatImages(stats({ streaming: true, from: 'written', budgetMB: 0.05, totalBytes: 192 * KB, streamed: 12, peakBytes: 48 * KB, neededPeakBytes: 32 * KB, neededPeakAt: 2.5 })))
      .toBe('12 photos, 192 KB if all loaded · imageMemory 0.05 MB (written): 12 stream, at most 32 KB needed at once (at 2.5 s)');
    // only kept-loaded ones need room: no time; sizes from a megabyte on as the warnings write them
    expect(tool.formatImages(stats({ streaming: true, totalBytes: 2.3 * 1024 * MB, streamed: 200, peakBytes: 1024 * MB, neededPeakBytes: 600 * MB })))
      .toBe('200 photos, 2.3 GB if all loaded · imageMemory 1024 MB (desktop default): 200 stream, at most 600 MB needed at once');
    expect(tool.formatImages(stats({ streaming: true, from: 'mobile', budgetMB: 384, totalBytes: 400 * MB, streamed: 1, neededPeakBytes: 4.2 * MB, neededPeakAt: 1 / 3 })))
      .toBe('1 photo, 400 MB if all loaded · imageMemory 384 MB (phone default): 1 stream, at most 4.2 MB needed at once (at 0.33 s)');
  });

  it('formatImages: what the frames need at once over imageMemory is the least imageMemory that holds them: the line says what to write', () => {
    expect(tool.formatImages(stats({ streaming: true, from: 'written', budgetMB: 0.05, totalBytes: 192 * KB, streamed: 12, neededPeakBytes: 128 * KB, neededPeakAt: 3.5 })))
      .toBe('12 photos, 192 KB if all loaded · imageMemory 0.05 MB (written): 12 stream, at most 128 KB needed at once (at 3.5 s), more than imageMemory: set it to 1 MB or more');
    expect(tool.formatImages(stats({ streaming: true, from: 'mobile', budgetMB: 384, totalBytes: 2 * 1024 * MB, streamed: 40, neededPeakBytes: 400.5 * MB, neededPeakAt: 12 })))
      .toMatch(/at most 401 MB needed at once \(at 12 s\), more than imageMemory: set it to 401 MB or more$/);
    expect(tool.formatImages(stats({ streaming: true, from: 'written', budgetMB: 1, totalBytes: 2 * MB, streamed: 3, neededPeakBytes: MB, neededPeakAt: 0 })), 'at the budget: it holds them')
      .not.toContain('more than imageMemory');
  });

  it('formatImages: the kept-loaded ones with their reason (a photo of them counts among the photos; a picture that is not a photo does not)', () => {
    const pinned = [
      { name: 'p1', reason: 'inside a composition with its own time' }, { name: 'p2', reason: 'a luma map' },
      { name: 'p3', reason: 'read by scene2d' }, { name: 'p4', reason: 'a luma map' }, { name: 'logo', reason: 'not a photo format' },
    ];
    expect(tool.formatImages(stats({ streaming: true, from: 'written', budgetMB: 0.1, totalBytes: 192 * KB, streamed: 8, pinned, neededPeakBytes: 96 * KB, neededPeakAt: 4 })))
      .toBe('12 photos, 192 KB if all loaded · imageMemory 0.1 MB (written): 8 stream, at most 96 KB needed at once (at 4 s) · '
        + 'kept loaded: p1 (inside a composition with its own time), p2, p4 (a luma map), p3 (read by scene2d), logo (not a photo format)');
    const many = Array.from({ length: 9 }, (_, i) => ({ name: `m${i}`, reason: 'a luma map' }));
    expect(tool.formatImages(stats({ streaming: true, from: 'written', budgetMB: 1, totalBytes: 2 * MB, streamed: 3, pinned: many, neededPeakBytes: MB })))
      .toMatch(/kept loaded: m0, m1, m2, m3, m4, m5 and 3 more \(a luma map\)$/);
  });

  it('formatImages: no streaming — one line only when this desktop default holds them and the phone default would not (photos held whole count twice)', () => {
    expect(tool.formatImages(stats({ totalBytes: 400 * MB })))
      .toBe("400 MB of photos: under this desktop's 1024 MB; on a phone (384 MB) they load near their turn");
    expect(tool.formatImages(stats({ totalBytes: 193 * MB })), 'twice them is over the phone default').not.toBeNull();
    expect(tool.formatImages(stats({ totalBytes: 192 * MB })), 'twice them is the phone default: whole there too').toBeNull();
    expect(tool.formatImages(stats({ totalBytes: 192 * KB }))).toBeNull();
    expect(tool.formatImages(stats({ from: 'written', budgetMB: 2048, totalBytes: 600 * MB })), 'a written budget is used on every device').toBeNull();
    expect(tool.formatImages(stats({ from: 'mobile', budgetMB: 384, totalBytes: 300 * MB }))).toBeNull();
    expect(tool.formatImages(null)).toBeNull();
  });

  it('formatImages: a movie with imageMaxSize says so', () => {
    expect(tool.formatImages(stats({ streaming: true, from: 'written', budgetMB: 0.05, totalBytes: 192 * KB, streamed: 12, neededPeakBytes: 32 * KB, neededPeakAt: 0.5, maxSize: 2048 })))
      .toBe('12 photos, 192 KB if all loaded · imageMemory 0.05 MB (written): 12 stream, at most 32 KB needed at once (at 0.5 s) · photos at most 2048 px');
  });

  it('formatImages: a capped movie (always in its streamer) with no photos says nothing; one whose photos all fit says "all loaded"', () => {
    expect(tool.formatImages(stats({ streaming: true, from: 'desktop', budgetMB: 1024, totalBytes: 0, streamed: 0, maxSize: 2048 }))).toBeNull();
    expect(tool.formatImages(stats({ streaming: true, from: 'written', budgetMB: 0.05, totalBytes: 12 * KB, streamed: 12, residentCount: 12, residentBytes: 12 * KB, neededPeakBytes: 2 * KB, neededPeakAt: 0.5, maxSize: 16 })))
      .toBe('12 photos, 12 KB · imageMemory 0.05 MB (written): all loaded · photos at most 16 px');
  });

  it('formatImages: the phone default it names is the library\'s', async () => {
    const { DEFAULT_IMAGE_MEMORY } = await import('../../src/core/imageBudget');
    expect(tool.PHONE_IMAGE_MEMORY).toBe(DEFAULT_IMAGE_MEMORY.mobile);
  });

  it('formatImages: a photo held whole counts as many times as the library counts it', async () => {
    const { WHOLE_COPIES } = await import('../../src/core/imageBudget');
    expect(tool.WHOLE_COPIES).toBe(WHOLE_COPIES);
  });
});

const chrome = tool.findChrome();
const built = existsSync(join(root, 'dist/index.js'));
describe.skipIf(!chrome || !built || process.env.SKIP_BROWSER_TESTS)('check.mjs — the command, run for real in Chrome', () => {
  it('checks tests/films/sfx-export.html: exit 0, no warnings, sheet.png and a decoded mp4 with its audio', async () => {
    const out = mkdtempSync(join(tmpdir(), 'check-test-'));
    const { stdout } = await promisify(execFile)('node', [
      join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/sfx-export.html'), '--out', out, '--frames', '4', '--timeout', '150',
    ], { timeout: 170_000 });                                  // a non-zero exit would reject
    expect(stdout).toContain('RESULT: OK');
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    expect(report.version).toBe(1);                                              // report.json is a contract: version, ok, problems, files, exports, logs, audio
    expect(Object.keys(report).slice(0, 2)).toEqual(['version', 'page']);
    expect(report.ok).toBe(true);
    expect(report.problems).toEqual([]);
    expect(report.logs).toEqual([]);
    expect(report.hasAudio).toBe(true);
    expect(readFileSync(join(out, 'sheet.png')).subarray(1, 4).toString()).toBe('PNG');
    expect(readFileSync(join(out, 'poster.jpg')).subarray(0, 2).toString('hex')).toBe('ffd8');        // a JPEG: the picture that stands for the movie
    const timeline = readFileSync(join(out, 'timeline.html'), 'utf8');         // every layer as a bar on a time axis, for a human to open
    expect(timeline).toContain('<svg');
    expect(report.files.timeline).toMatch(/timeline\.html$/);
    const ex = report.exports[0];
    expect(ex.format).toBe('mp4');
    expect(ex.video.duration).toBeGreaterThan(3.3);
    expect(ex.audio.duration).toBeGreaterThan(3.3);
    expect(Math.max(...ex.audio.rmsDbPerSecond)).toBeGreaterThan(-40);
    expect(existsSync(join(out, 'sfx-export.mp4'))).toBe(true);
  }, 190_000);

  it('a picture that hides or cuts through text is listed for review (an opaque card over it, a rule through it) and a shadow, a glow, a ring and a backdrop are not', async () => {
    const out = mkdtempSync(join(tmpdir(), 'check-overlap-'));
    await promisify(execFile)('node', [join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/overlap-picture.html'), '--no-export', '--out', out, '--timeout', '150'], { timeout: 170_000 });
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    const said = report.inspect.review.map((g: { message: string }) => g.message).join('\n');
    expect(said).toMatch(/"hidden-text" and shape layer "card-over" overlap/);
    expect(said).toMatch(/"struck-text" and shape layer "rule-through" overlap/);
    for (const quiet of ['shadow-under', 'glow', 'ring', 'panel']) expect(said, quiet).not.toContain(`layer "${quiet}"`);
    expect(report.problems).toEqual([]);                                       // a review item, not a failure
  }, 190_000);

  it('--crop X,Y,W,H (with --at) writes each picture as that part of the canvas, enlarged, so a 40 px figure can be judged; a bad crop or --crop without --at exits 2', async () => {
    const run = (args: string[]) => promisify(execFile)('node', [join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/export-range.html'), ...args, '--timeout', '150'], { timeout: 170_000 });
    const out = mkdtempSync(join(tmpdir(), 'check-crop-'));
    await run(['--out', out, '--no-export', '--at', '1,2', '--crop', '0,0,160,90']);
    const png = (f: string) => { const b = readFileSync(join(out, f)); return { sig: b.subarray(1, 4).toString(), w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };
    expect(png('frames/1.00s.png')).toEqual({ sig: 'PNG', w: 640, h: 360 });                  // 160 x 90 enlarged 4x
    expect(png('frames/2.00s.png')).toEqual({ sig: 'PNG', w: 640, h: 360 });
    expect(png('at.png').sig).toBe('PNG');
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    expect(report.crop).toEqual({ x: 0, y: 0, width: 160, height: 90, scale: 4 });
    for (const bad of [['--crop', '0,0,160,90'], ['--at', '1', '--crop', '10,10'], ['--at', '1', '--crop', '0,0,0,50'], ['--at', '1', '--crop', '5000,0,100,100']]) {
      await expect(run(['--out', out, '--no-export', ...bad]), bad.join(' ')).rejects.toMatchObject({ code: 2 });
    }
  }, 280_000);

  it('--at writes the pictures you name (and a sheet); --draft makes the export a half-size draft; a bad --at exits 2 naming the layers', async () => {
    const run = (args: string[]) => promisify(execFile)('node', [join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/export-range.html'), ...args, '--timeout', '150'], { timeout: 170_000 });
    const out = mkdtempSync(join(tmpdir(), 'check-at-'));
    await run(['--out', out, '--no-export', '--at', '1,50%,f12,title@end']);
    for (const f of ['frames/1.00s.png', 'frames/50pct.png', 'frames/f12.png', 'frames/title-end.png', 'at.png']) {
      expect(readFileSync(join(out, f)).subarray(1, 4).toString(), f).toBe('PNG');
    }
    const r1 = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    expect(r1.at.map((x: any) => x.frame)).toEqual([30, 60, 12, 89]);
    expect(r1.inspect.checkedFrames).toBeGreaterThan(14);                     // the 0.25 s grid (4 s), not the old ~60-frame stride
    await run(['--out', out, '--no-export', '--at', '2']);                    // a second run into the same folder: the pictures of the first are not left beside the new one
    expect(existsSync(join(out, 'frames/2.00s.png'))).toBe(true);
    for (const f of ['frames/1.00s.png', 'frames/50pct.png', 'frames/f12.png', 'frames/title-end.png']) expect(existsSync(join(out, f)), f).toBe(false);

    const out2 = mkdtempSync(join(tmpdir(), 'check-draft-'));
    await run(['--out', out2, '--draft', '--frames', '4']);
    const r2 = JSON.parse(readFileSync(join(out2, 'report.json'), 'utf8'));
    expect(r2.exports[0].draft).toBe(true);
    expect([r2.exports[0].video.width, r2.exports[0].video.height]).toEqual([160, 90]);
    expect(r2.exports[0].video.duration).toBeGreaterThan(3.8);                 // a draft is smaller, not shorter

    const bad = await run(['--out', mkdtempSync(join(tmpdir(), 'check-bad-')), '--no-export', '--at', 'nope@end']).then(() => null, (e: any) => e);
    expect(bad?.code).toBe(2);
    expect(String(bad?.stderr)).toMatch(/no layer named "nope".*title/s);
    // a mistake in --at is reported before any of the slow work: no sheet, no report
    const dir = mkdtempSync(join(tmpdir(), 'check-early-'));
    const banana = await run(['--out', dir, '--no-export', '--at', 'banana']).then(() => null, (e: any) => e);
    expect(banana?.code).toBe(2);
    expect(String(banana?.stderr)).toMatch(/cannot read "banana"/);
    expect(String(banana?.stderr), 'one clean line, not a stack trace from the page').not.toMatch(/\n\s+at /);
    expect(existsSync(join(dir, 'sheet.png'))).toBe(false);
    expect(existsSync(join(dir, 'report.json'))).toBe(false);
  }, 400_000);

  it('--at: a threeD scene with depth of field gets each moment\'s blur in the printout and in report.at (so a focus pull can be read, not only seen)', async () => {
    const out = mkdtempSync(join(tmpdir(), 'check-dof-'));
    const { stdout } = await promisify(execFile)('node', [join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/rack-focus.html'), '--no-export', '--frames', '2', '--at', '0.5,2.4', '--out', out, '--timeout', '150'], { timeout: 170_000 });
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    expect(report.at).toHaveLength(2);
    const early = report.at[0].depthBlur, later = report.at[1].depthBlur;
    expect(Object.keys(early).length).toBeGreaterThan(2);
    // the focus is on the badge at 0.5 s and on the title at 2.4 s: the sharp one is 0 px, the other is not
    const named = (o: Record<string, number>, part: string) => Object.entries(o).find(([k]) => k.includes(part))![1];
    expect(named(early, 'badge')).toBe(0);
    expect(named(early, 'title')).toBeGreaterThan(3);
    expect(named(later, 'title')).toBe(0);
    expect(named(later, 'badge')).toBeGreaterThan(3);
    expect(stdout).toMatch(/depth\s+0\.50s.*badge 0 px/);
  }, 200_000);

  it('--at: a scene with lights gets each moment\'s light level in the printout (the most lit first) and in report.at', async () => {
    const out = mkdtempSync(join(tmpdir(), 'check-light-'));
    const { stdout } = await promisify(execFile)('node', [join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/spotlight-room.html'), '--no-export', '--frames', '2', '--at', '1.5,4.4', '--out', out, '--timeout', '150'], { timeout: 170_000 });
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    const early = report.at[0].light, later = report.at[1].light;
    const named = (o: Record<string, number>, part: string) => Object.entries(o).find(([k]) => k.includes(part))![1];
    // the lamp is on the first picture at 1.5 s and on the second at 4.4 s: the lit one is near 1, the others are only ambient
    expect(named(early, 'dusk-frame')).toBeGreaterThan(0.8);
    expect(named(early, 'tide-frame')).toBeLessThan(0.3);
    expect(named(later, 'tide-frame')).toBeGreaterThan(0.8);
    expect(named(later, 'dusk-frame')).toBeLessThan(0.3);
    expect(stdout).toMatch(/light\s+1\.50s — dusk-/);              // sorted: the most lit layer is named first
  }, 200_000);

  it('audio: the report gives loudness, scenes and cues, the printout says LUFS and dBTP, waveform.png is a real picture; a silent movie has no waveform', async () => {
    const run = (page: string, out: string) => promisify(execFile)('node', [join(root, 'ai/tools/check.mjs'), join(root, page), '--no-export', '--out', out, '--timeout', '150'], { timeout: 170_000 });
    const out = mkdtempSync(join(tmpdir(), 'check-wave-'));
    const { stdout } = await run('tests/films/export-range.html', out);
    expect(stdout).toMatch(/LUFS/);
    expect(stdout).toMatch(/dBTP/);
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    expect(typeof report.audio.loudness.truePeakDb).toBe('number');
    expect(report.audio.scenes.length).toBeGreaterThan(0);
    expect(report.audio.cues.length).toBeGreaterThan(0);
    const png = readFileSync(join(out, 'waveform.png'));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(600);                         // the PNG header's width
    expect(report.files.waveform).toMatch(/waveform\.png$/);

    const quietOut = mkdtempSync(join(tmpdir(), 'check-nowave-'));
    await run('tests/films/determinism-poster.html', quietOut);
    expect(existsSync(join(quietOut, 'waveform.png'))).toBe(false);
  }, 200_000);

  it('--onion A:B writes onion.png, one picture of the movement; past the end exits 2', async () => {
    const run = (args: string[]) => promisify(execFile)('node', [join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/onion.html'), '--no-export', ...args, '--timeout', '150'], { timeout: 170_000 });
    const out = mkdtempSync(join(tmpdir(), 'check-onion-'));
    await run(['--out', out, '--onion', '0:2']);
    const png = readFileSync(join(out, 'onion.png'));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(1280);
    expect(JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')).files.onion).toMatch(/onion\.png$/);
    const bad = await run(['--out', mkdtempSync(join(tmpdir(), 'check-onion-')), '--onion', '1:9']).then(() => null, (e: any) => e);
    expect(bad?.code).toBe(2);
    expect(String(bad?.stderr)).toMatch(/goes past the end: the movie is 2 s/);
  }, 200_000);

  it('fonts: a web font that failed to load fails the check; a layer with no available font is listed for review (and fails with --strict)', async () => {
    const run = (args: string[]) => promisify(execFile)('node', [join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/fonts.html'), '--no-export', ...args, '--timeout', '150'], { timeout: 170_000 });
    const out = mkdtempSync(join(tmpdir(), 'check-fonts-'));
    const failed = await run(['--out', out]).then(() => null, (e: any) => e);
    expect(failed?.code).toBe(1);                                                    // the web font that cannot load is a problem
    expect(String(failed?.stdout)).toMatch(/1 web font\(s\) failed to load: Broken/);
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    expect(report.fonts.missing.map((m: any) => m.layer)).toEqual(['missing']);
    expect(report.inspect.review.map((r: any) => r.message).join('\n')).toMatch(/layer "missing": none of the fonts "ThisFontDoesNotExist123, NopeNope" is available/);
    expect(report.problems.join('\n')).not.toMatch(/layer "missing"/);               // not a failure without --strict
    expect(report.problems.join('\n')).not.toMatch(/Unused/);                         // a failed font nothing uses is not a failure ...
    expect(report.inspect.review.map((r: any) => r.message).join('\n')).toMatch(/web font "Unused" failed to load, but no text layer uses it/);   // ... only a note
    const strict = await run(['--out', mkdtempSync(join(tmpdir(), 'check-fonts-')), '--strict']).then(() => null, (e: any) => e);
    expect(strict?.code).toBe(1);
    expect(String(strict?.stdout)).toMatch(/none of the fonts "ThisFontDoesNotExist123, NopeNope" is available/);
  }, 200_000);

  it.skipIf(!onCdn || !libraryHasReview)('the first-video page (loaded from the CDN, as a reader would) passes the check, sound included', async () => {
    const out = mkdtempSync(join(tmpdir(), 'check-test-'));
    const { stdout } = await promisify(execFile)('node', [
      join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/first-video.html'), '--out', out, '--frames', '4', '--timeout', '150',
    ], { timeout: 170_000 });
    expect(stdout).toContain('RESULT: OK');
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    expect(report.logs).toEqual([]);
    expect(report.hasAudio).toBe(true);
  }, 190_000);

  it('a movie whose only sound is `music` (a tune written as text) has that sound in the mix and in the exported file', async () => {
    const out = mkdtempSync(join(tmpdir(), 'check-test-'));
    const { stdout } = await promisify(execFile)('node', [
      join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/music.html'), '--out', out, '--frames', '4', '--timeout', '150',
    ], { timeout: 170_000 });
    expect(stdout).toContain('RESULT: OK');
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    expect(report.logs).toEqual([]);
    expect(report.hasAudio).toBe(true);
    expect(report.audio.sources.map((s: { source: string }) => s.source)).toEqual(['music']);
    const ex = report.exports[0];
    expect(ex.audio.duration).toBeGreaterThan(9.5);
    expect(Math.max(...ex.audio.rmsDbPerSecond.slice(0, 9))).toBeGreaterThan(-35);      // sound in nearly every second of the file
    expect(ex.audio.rmsDbPerSecond.slice(0, 9).every((db: number) => db > -60)).toBe(true);
  }, 190_000);

  for (const query of ['', 'short'])
  it(`a page whose movie cannot start says why at once${query ? ' (written "init:")' : ''}, not after waiting out the minute`, async () => {
    const out = mkdtempSync(join(tmpdir(), 'check-test-'));
    const t0 = Date.now();
    const r = await promisify(execFile)('node', [
      join(root, 'ai/tools/check.mjs'), join(root, 'tests/fixtures/view-init-failed.html'), '--out', out, '--no-export', '--timeout', '150', ...(query ? ['--query', query] : []),
    ], { timeout: 170_000 }).catch((e: { stdout: string; code: number }) => e);
    expect(r.code).toBe(1);
    expect(Date.now() - t0).toBeLessThan(30_000);
    expect(r.stdout).toContain('the movie could not start: pixi-effects: image asset "scene-0" (http://127.0.0.1/thumbs/scene-0.jpg) could not be loaded');
    expect(r.stdout).not.toContain('within 60 s');
  }, 190_000);

  it('a movie with no sound says "no audio track", not a decoding error', async () => {
    const out = mkdtempSync(join(tmpdir(), 'check-test-'));
    const { stdout } = await promisify(execFile)('node', [
      join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/determinism-poster.html'), '--out', out, '--frames', '4', '--timeout', '150',
    ], { timeout: 170_000 });
    expect(stdout).toContain('RESULT: OK');
    expect(stdout).toContain('no audio track');
    expect(stdout).not.toContain('Unable to decode');
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    expect(report.exports[0].audio).toBeNull();
  }, 190_000);

  it('a presentation (tests/films/quiet-hours) gets stops.png and a stops section in the report', async () => {
    const out = mkdtempSync(join(tmpdir(), 'check-test-'));
    const { stdout } = await promisify(execFile)('node', [
      join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/quiet-hours.html'), '--out', out, '--frames', '4', '--no-export', '--timeout', '150',
    ], { timeout: 170_000 });
    expect(stdout).toMatch(/stops\s+\d+ stop\(s\) on 5 page\(s\)/);
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    expect(report.stops.pages).toBe(5);
    expect(report.stops.count).toBe(report.stops.items.length);
    expect(report.stops.items[0].pageStart).toBe(true);
    expect(readFileSync(join(out, 'stops.png')).subarray(1, 4).toString()).toBe('PNG');
    expect(stdout).toContain('every stop is a settled picture');
    expect(report.stops.review).toEqual([]);
  }, 190_000);

  it('a deck with a stop that lands mid-animation is listed for review, and fails with --strict', async () => {
    const dir = join(root, 'tests/films');
    const out = mkdtempSync(join(tmpdir(), 'check-test-'));
    const run = (args: string[]) => promisify(execFile)('node', [join(root, 'ai/tools/check.mjs'), join(dir, 'presenter.html'), '--out', out, '--no-export', '--timeout', '120', ...args], { timeout: 150_000 });
    const { stdout } = await run([]);                                           // the white square slides all the time: its stops are never still
    expect(stdout).toMatch(/review\s+\d+ stop\(s\) where the picture is still changing/);
    expect(stdout).toContain('RESULT: OK');
    await expect(run(['--strict'])).rejects.toMatchObject({ code: 1 });
  }, 300_000);

  it('exits 1 and names the problem when the page has one', async () => {
    const out = mkdtempSync(join(tmpdir(), 'check-test-'));
    const dir = join(root, 'tests/films');
    const bad = join(dir, '__bad-check-fixture.html');
    writeFileSync(bad, readFileSync(join(dir, 'sfx-export.html'), 'utf8').replace("['click', 0.5]", "['whoosh', 0.5]"));
    try {
      await expect(promisify(execFile)('node', [join(root, 'ai/tools/check.mjs'), bad, '--out', out, '--no-export', '--timeout', '90'], { timeout: 110_000 }))
        .rejects.toMatchObject({ code: 1 });
      const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
      expect(report.ok).toBe(false);
      expect(report.logs.join('\n')).toContain('whoosh');
      expect(report.problems.join('\n')).toMatch(/console warning/);
    } finally { rmSync(bad, { force: true }); }
  }, 130_000);
});

describe('check: where the time went while the page loaded', () => {
  it('formatMusic reads a music layer back: length in bars per track (a short one is named), what starts in each bar, and the drum span', () => {
    const lines = tool.formatMusic([
      { layer: 'layer "bed"', source: 'music', music: {
        bpm: 90, meter: 4, meterSet: true, beats: 16, bars: 4, seconds: 10.7, tail: 2.5,
        tracks: [
          { inst: 'pad', beats: 16, bars: 4, events: 4, perBar: ['C', 'Am', 'F', 'G'] },
          { inst: 'lead', beats: 12, bars: 3, events: 3, perBar: ['', '', 'e4 g4(2) a4(3)'] },
          { inst: 'bass', beats: 14, bars: 3.5, events: 4, perBar: ['c2', 'a1', 'f1', 'g1'] },
        ],
        drums: [{ from: 8, to: 16, kinds: ['kick', 'snare'] }],
      } },
      { layer: 'layer "pop"', source: 'sfx "pop"' },
    ]);
    expect(lines).toEqual([
      '  music     layer "bed" · 90 bpm · 16 beats = 4 bars of 4 beats · 10.7 s (+ 2.5 s tail)',
      '            pad    4 bars | C | Am | F | G',
      '            lead   3 bars (ends early: silent from beat 12) | – | – | e4 g4(2) a4(3)',
      '            bass   3.5 bars (ends early: silent from beat 14) | c2 | a1 | f1 | g1',
      '            drums  kick, snare · beats 8–16 (bars 3–4)',
    ]);
    // no meter in the score: a bar is assumed to be 4 beats, and a length that is not a multiple of 4 is not called a mistake (it may be a waltz)
    const noMeter = tool.formatMusic([{ layer: 'layer "w"', source: 'music', music: {
      bpm: 100, meter: 4, meterSet: false, beats: 27.000000000000004, bars: 6.75, seconds: 16.2, tail: 1.5,
      tracks: [{ inst: 'pad', beats: 27, bars: 6.75, events: 2, perBar: ['[c3 e3 g3] [c3 e3 g4](2) [a2 c3 e3](3) [a2 c3 e3](3.5) [a2 c3 e3](4)', 'G(2)'] }], drums: [],
    } }]);
    expect(noMeter).toEqual([
      '  music     layer "w" · 100 bpm · 27 beats = 6.75 bars of 4 beats (no meter set: 4 assumed; a waltz is meter: 3) · 16.2 s (+ 1.5 s tail)',
      '            pad    6.75 bars | [c3 e3 g3] [c3 e3 g4](2) [a2 c3 e3](3) [a2 c3 e3](3.5) … | G(2)',
    ]);
    // a track that stops early is named as that, whether or not its length is a whole number of bars; a SHORT BAR is only named on the longest track, and only when the author set a meter
    const early = tool.formatMusic([{ layer: 'layer "e"', source: 'music', music: {
      bpm: 90, meter: 4, meterSet: false, beats: 16, bars: 4, seconds: 10, tail: 2,
      tracks: [{ inst: 'pad', beats: 16, bars: 4, events: 1, perBar: ['C', '', '', ''] }, { inst: 'lead', beats: 10, bars: 2.5, events: 1, perBar: ['c4', '', ''] }], drums: [],
    } }]);
    expect(early[2]).toBe('            lead   2.5 bars (ends early: silent from beat 10) | c4 | – | –');
    // decimal note lengths add up with float noise (13.000002 against 13): a gap of a few millionths of a beat is not "ends early"
    const noise = tool.formatMusic([{ layer: 'layer "n"', source: 'music', music: {
      bpm: 90, meter: 4, meterSet: true, beats: 13.000002, bars: 3.25, seconds: 8.7, tail: 2,
      tracks: [{ inst: 'pad', beats: 13, bars: 3.25, events: 1, perBar: ['C', '', '', ''] }, { inst: 'lead', beats: 13.000002, bars: 3.25, events: 1, perBar: ['c4', '', '', ''] }], drums: [],
    } }]);
    expect(noise.join('\n')).not.toContain('ends early');
    const waltz = (meterSet: boolean) => tool.formatMusic([{ layer: 'layer "w"', source: 'music', music: {
      bpm: 90, meter: 3, meterSet, beats: 10, bars: 3.333, seconds: 6, tail: 2,
      tracks: [{ inst: 'pad', beats: 10, bars: 3.333, events: 1, perBar: ['C', '', '', ''] }], drums: [],
    } }]);
    expect(waltz(true)[1]).toBe('            pad    3.33 bars (not a whole number of bars: a bar is short) | C | – | – | –');
    expect(waltz(false)[1]).toBe('            pad    3.33 bars | C | – | – | –');
    expect(tool.formatMusic([{ layer: 'layer "pop"', source: 'sfx "pop"' }])).toEqual([]);
    // recorded instruments: the recording a track plays (and why, when the score did not name it), the recorded kit, and what the page downloads
    const recorded = tool.formatMusic([{ layer: 'layer "r"', source: 'music', music: {
      bpm: 100, meter: 4, meterSet: true, beats: 8, bars: 2, seconds: 4.8, tail: 2,
      tracks: [
        { inst: 'piano', recording: 'acoustic-grand-piano', recordingNote: null, beats: 8, bars: 2, events: 2, perBar: ['C', 'G'] },
        { inst: 'guitar', recording: 'distortion-guitar', recordingNote: 'distortion-guitar (drive 0.7 chose it, so it is not driven again)', beats: 8, bars: 2, events: 1, perBar: ['E5', ''] },
        { inst: 'cello', recording: 'cello', recordingNote: null, beats: 8, bars: 2, events: 1, perBar: ['c3', ''] },
        { inst: 'bass', recording: null, recordingNote: null, beats: 8, bars: 2, events: 2, perBar: ['c2', 'g1'] },
      ],
      drums: [{ from: 0, to: 8, kinds: ['kick'], recordedKit: 'standard' }],
      recordings: ['acoustic-grand-piano', 'cello', 'distortion-guitar', 'standard'],
      downloads: { base: 'https://cdn.example/s/', files: { 'acoustic-grand-piano': 300_000, cello: 100_000, 'distortion-guitar': 50_000, standard: 250_000 } },
    } }, { layer: 'layer "r2"', source: 'music', music: {
      bpm: 100, meter: 4, meterSet: true, beats: 4, bars: 1, seconds: 2.4, tail: 2,
      tracks: [{ inst: 'cello', recording: 'cello', recordingNote: null, beats: 4, bars: 1, events: 1, perBar: ['c3'] }], drums: [],
      recordings: ['cello'], downloads: { base: 'https://cdn.example/s/', files: { cello: 100_000 } },
    } }]);
    expect(recorded.slice(1, 6)).toEqual([
      '            recorded acoustic-grand-piano (piano) 2 bars | C | G',
      '            recorded distortion-guitar (drive 0.7 chose it, so it is not driven again) 2 bars | E5 | –',
      '            recorded cello 2 bars | c3 | –',
      '            synth bass 2 bars | c2 | g1',
      '            drums  recorded kit standard · kick · beats 0–8 (bars 1–2)',
    ]);
    // the same file in two layers is downloaded once: one line for the page
    expect(recorded.filter((l: string) => l.includes('downloads'))).toEqual(['  downloads 4 recordings, 0.70 MB from https://cdn.example/s/']);
    expect(tool.formatMusic(undefined)).toEqual([]);
  });

  it('formatLoadStages names every stage in seconds and marks the slowest one when the load was long', () => {
    expect(tool.formatLoadStages({ assets: 100, build: 2400, sound: 600, frames: 200 })).toBe('assets 0.1 s · build 2.4 s (slowest) · sound 0.6 s · frames 0.2 s');
    expect(tool.formatLoadStages({ assets: 10, build: 80, sound: 0, frames: 0 })).toBe('assets 0 s · build 0.1 s · sound 0 s · frames 0 s');   // a quick load names no culprit
    expect(tool.formatLoadStages(null)).toBe('');
  });
});
