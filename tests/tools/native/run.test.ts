// @vitest-environment node
// `pixi-effects render --native`, run as a command: a page becomes an mp4 without Chrome, and every way a page fails is said, with exit 1,
// no file, and a process that ends.
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pictureFrames } from '../../films/support/withFilm';
import { framemd5, frameCount, frameAt } from '../../films/support/native';
import { serveFolder } from './support/serveFolder';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';

const root = resolve(__dirname, '../../..');
const films = join(root, 'tests/films');
const dawn = spawnSync(process.execPath, ['-e', "import('webgpu').then(async w => { const a = await w.create([]).requestAdapter(); console.log(a ? 'yes' : 'no'); process.exit(0); }).catch(() => { console.log('no'); process.exit(0); })"], { encoding: 'utf8' }).stdout.trim() === 'yes';
const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const hasVideoToolbox = ffmpeg && / h264_videotoolbox /.test(spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout);
const enabled = dawn && ffmpeg && existsSync(join(root, 'dist/index.js'));
const template = readFileSync(join(root, 'skills/pixi-effects/template.html'), 'utf8');
const harness = template.match(/<script>\s*\/\/ Harness[\s\S]*?<\/script>/)![0];
const made: string[] = [];
let n = 0;

/** A page beside the films (hidden name); `body` is its module script. */
function page(body: string, importMap: Record<string, string> = { 'pixi-effects': '../../dist/index.js', 'pixi-effects/controller': '../../dist/controller.js' }) {
  const file = join(films, `.native-run-${process.pid}-${n++}.html`);
  writeFileSync(file, `<!DOCTYPE html><html><head><title>t</title></head><body><canvas id="stage" width="320" height="180"></canvas>\n${harness}\n<script type="importmap">${JSON.stringify({ imports: importMap })}</script>\n<script type="module">\n${body}\n</script></body></html>`);
  made.push(file);
  return file;
}
const movieScript = (composition: string, extra = '') => `import { Movie } from 'pixi-effects';
const movie = new Movie(); window.movie = movie;
try { await movie.init({ canvas: document.getElementById('stage'), width: 320, height: 180, duration: 1, frameRate: 30, keepAwake: false, ${extra} composition: ${composition} }); window.__ready = true; }
catch (e) { window.__logs.push('init failed: ' + (e && e.message || e)); }`;

/** The command, with a wall-clock bound: { code, stdout, stderr, ms }. */
function render(args: string[], limitMs = 120_000, env: Record<string, string> = {}, onStderr?: (chunk: string, kill: (sig: NodeJS.Signals) => void) => void, onSpawn?: (kill: (sig: NodeJS.Signals) => void) => void): Promise<{ code: number | null; stdout: string; stderr: string; ms: number }> {
  return new Promise((done) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [join(root, 'ai/tools/render.mjs'), '--native', ...args], { cwd: root, env: { ...process.env, ...env } });
    onSpawn?.((sig) => p.kill(sig));
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; }); p.stderr.on('data', (d) => { stderr += d; onStderr?.(String(d), (sig) => p.kill(sig)); });
    const t = setTimeout(() => p.kill('SIGKILL'), limitMs);
    p.on('close', (code) => { clearTimeout(t); done({ code, stdout, stderr, ms: Date.now() - t0 }); });
  });
}
const out = (name: string) => { const f = join(root, '.superpowers', `native-run-${process.pid}-${name}`); made.push(f); return f; };
const leftovers = () => readdirSync(join(root, '.superpowers')).filter((f) => f.startsWith(`.native-run-${process.pid}`) || f.includes('.native-') && f.includes(String(process.pid)));

afterAll(() => { for (const f of made) rmSync(f, { force: true }); for (const f of readdirSync(films)) if (f.startsWith(`..native-run-${process.pid}`) || f.startsWith(`.native-run-${process.pid}`)) rmSync(join(films, f), { force: true }); });

describe.skipIf(!enabled)('render --native', () => {
  it('the template, unchanged but for its import map: an mp4 of every frame, said with the adapter', async () => {
    const file = join(films, `.native-run-${process.pid}-template.html`); made.push(file);
    writeFileSync(file, template.replace(/"pixi-effects":\s*"[^"]+"/, '"pixi-effects": "../../dist/index.js"'));
    const o = out('template.mp4');
    const r = await render([file, '-o', o]);
    expect(r.code, r.stderr).toBe(0);
    expect((await pictureFrames(readFileSync(o))).frames).toBe(180);
    expect(r.stdout).toMatch(/1280×720 @ 30 fps · mp4 · rendered in [\d.]+ s · native \(Dawn [^)]+\)/);
    expect(leftovers()).toEqual([]);
  }, 180_000);
  it("a page whose import map points at a CDN, with the hooks off-thread (an older Node's way): the installed packages", async () => {
    const file = join(films, `.native-run-${process.pid}-cdn-register.html`); made.push(file);
    writeFileSync(file, template.replace(/<\/title>/, '</title>').replace(/(<script type="module">)[\s\S]*?(<\/script>\s*<\/body>)/, `$1\n${movieScript("{ layers: [{ type: 'shape', shape: 'rect', width: 100, height: 100, fill: '#ff0000' }] }")}\n$2`));
    expect(readFileSync(file, 'utf8')).toMatch(/"pixi-effects":\s*"https:/);
    const o = out('cdn-register.mp4');
    const r = await render([file, '-o', o], 120_000, { PE_NATIVE_HOOKS: 'register' });
    expect(r.code, r.stderr).toBe(0);
    expect((await pictureFrames(readFileSync(o))).frames).toBe(30);
  }, 120_000);
  it("mediabunny given by a URL (useMediabunny('https://…')): the native stand-in plays the video layer", async () => {
    const o = out('usemb.mp4');
    const body = movieScript("{ layers: [{ type: 'video', name: 'v', asset: 'clip', audio: false }] }", "assets: [{ name: 'clip', src: 'assets/native-clip.mp4' }],")
      .replace("import { Movie } from 'pixi-effects';", "import { Movie, useMediabunny } from 'pixi-effects';\nuseMediabunny('https://cdn.jsdelivr.net/npm/mediabunny@1/+esm');");
    const r = await render([page(body), '-o', o]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).not.toMatch(/page: (warn|error)/);
    expect((await pictureFrames(readFileSync(o))).frames).toBe(30);
  }, 120_000);
  it.skipIf(!hasVideoToolbox)('--hardware prefer-hardware: encoded by VideoToolbox, every frame there, said on the result line', async () => {
    const file = page(movieScript("{ layers: [{ type: 'shape', shape: 'rect', width: 320, height: 180, initial: { x: 160, y: 90, fill: '#2040ff' } }] }"));
    const o = out('hw.mp4');
    const r = await render([file, '--hardware', 'prefer-hardware', '-o', o]);
    expect(r.code, r.stderr).toBe(0);
    expect((await pictureFrames(readFileSync(o))).frames).toBe(30);
    expect(r.stdout).toMatch(/· native \(Dawn .+; h264_videotoolbox\)$/m);
    expect(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream_tags=encoder', '-of', 'csv=p=0', o], { encoding: 'utf8' }).stdout).toMatch(/h264_videotoolbox/);
  }, 120_000);
  it('a movie with an odd side: the sentence before any frame, no file (it crashed libx264 and VideoToolbox cropped it)', async () => {
    for (const extra of [[], ['--hardware', 'prefer-hardware']]) {
      if (extra.length && !hasVideoToolbox) continue;
      const o = out(`odd${extra.length}.mp4`);
      const r = await render([page(movieScript("{ layers: [{ type: 'shape', shape: 'rect', width: 100, height: 100, initial: { x: 160, y: 90, fill: '#2040ff' } }] }", 'width: 321, height: 181,')), '-o', o, ...extra]);
      expect(r.code, r.stderr).toBe(1);
      expect(r.stderr).toContain('needs even sides: this picture is 321 × 181');
      expect(existsSync(o)).toBe(false);
    }
  }, 120_000);
  it('a module that throws: its message, exit 1, no file', async () => {
    const o = out('throws.mp4');
    const r = await render([page("import { Movie } from 'pixi-effects';\nthrow new Error('boom');"), '-o', o]);
    expect(r.code).toBe(1); expect(r.stderr).toContain('boom'); expect(existsSync(o)).toBe(false);
    expect(r.ms).toBeLessThan(30_000);
  }, 60_000);
  it('a glsl shader: the sentence, before any frame', async () => {
    const o = out('glsl.mp4');
    const r = await render([page(movieScript("{ layers: [{ type: 'shader', name: 'sky', width: 320, height: 180, glsl: 'void mainImage(out vec4 c, in vec2 p) { c = vec4(1.0); }' }] }")), '-o', o]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('native rendering has no WebGL: the shader layer "sky" is GLSL; write it as wgsl');
    expect(r.stderr).not.toMatch(/rendering \d+%/); expect(existsSync(o)).toBe(false);
  }, 60_000);
  it('a --var that makes a layer a glsl shader: refused after the rebuild', async () => {
    const o = out('var.mp4');
    const r = await render([page(movieScript("{ layers: [{ type: '{kind}', name: 'sky', shape: 'rect', width: 320, height: 180, glsl: 'void mainImage(out vec4 c, in vec2 p) { c = vec4(1.0); }' }] }", "vars: { kind: 'shape' },")), '-o', o, '--var', 'kind=shader']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('the shader layer "sky" is GLSL'); expect(existsSync(o)).toBe(false);
  }, 60_000);
  it('a package the page imports that is not installed: the install line', async () => {
    const o = out('missing.mp4');
    const r = await render([page("import pad from 'left-pad-not-installed';\nwindow.__ready = true;", { 'left-pad-not-installed': 'https://example.invalid/x.js' }), '-o', o]);
    expect(r.code).toBe(1); expect(r.stderr).toContain('npm i -D pixi-effects pixi.js webgpu @napi-rs/canvas left-pad-not-installed'); expect(existsSync(o)).toBe(false);
  }, 60_000);
  it('a page that never becomes ready: said when the time runs out, and the process ends', async () => {
    const o = out('never.mp4');
    const r = await render([page("import { Movie } from 'pixi-effects';\nawait new Promise(() => {});"), '-o', o, '--timeout', '10'], 30_000);
    expect(r.code).toBe(1); expect(r.stderr).toMatch(/timed out after 10 s|did not become ready/); expect(r.ms).toBeLessThan(15_000);
  }, 40_000);
  it('sound only: a wav of the mix', async () => {
    const o = out('sound.wav');
    const r = await render([page(movieScript("{ layers: [{ type: 'audio', sfx: 'pop', at: 0.2 }] }")), '-o', o]);
    expect(r.code, r.stderr).toBe(0);
    const s = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate', '-of', 'json', o], { encoding: 'utf8' }).stdout).streams[0];
    expect(s).toMatchObject({ codec_name: 'pcm_s16le', sample_rate: '48000' });
  }, 60_000);

  it('an output folder that does not exist yet is made, as the Chrome render makes it', async () => {
    const dir = join(root, '.superpowers', `native-run-${process.pid}-newdir`); made.push(dir);
    const o = join(dir, 'deeper', 'x.wav');
    const r = await render([page(movieScript("{ layers: [{ type: 'audio', sfx: 'pop', at: 0.2 }] }")), '-o', o]);
    expect(r.code, r.stderr).toBe(0); expect(existsSync(o)).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  // a page as people write them: a module script by a root-relative src with a query, which imports another module, which imports a
  // local line of the import map and pixi-effects and names an image by import.meta.url; a classic script by src with a query
  const site = (pid = process.pid) => {
    const dir = join(films, `.native-run-${pid}-site`);
    mkdirSync(join(dir, 'js'), { recursive: true });
    writeFileSync(join(dir, 'js/helpers.js'), "export const color = '#ff0000';\n");
    writeFileSync(join(dir, 'js/flag.js'), "window.__classicRan = location.search;\n");
    writeFileSync(join(dir, 'js/scene.js'), `import { Movie } from 'pixi-effects';
import { color } from 'helpers';
export async function start() {
  if (window.__classicRan === undefined) throw new Error('the classic script did not run');
  const movie = new Movie(); window.movie = movie;
  await movie.init({ canvas: document.getElementById('stage'), width: 320, height: 180, duration: 1, frameRate: 30, keepAwake: false,
    assets: [{ name: 'p', src: new URL('../../assets/native-photo.png', import.meta.url).href }],
    composition: { layers: [
      { type: 'shape', shape: 'rect', width: 160, height: 180, initial: { x: 80, y: 90, fill: color } },
      { type: 'image', asset: 'p', initial: { x: 240, y: 90, anchorX: 0.5, anchorY: 0.5, scale: 0.4 } },
    ] } });
  window.__ready = true;
}
`);
    writeFileSync(join(dir, 'js/main.js'), "import { start } from './scene.js';\ntry { await start(); } catch (e) { window.__logs.push('init failed: ' + (e && e.message || e)); }\n");
    const file = join(dir, 'index.html');
    writeFileSync(file, `<!DOCTYPE html><html><head><title>site</title></head><body><canvas id="stage" width="320" height="180"></canvas>
${harness}
<script type="importmap">${JSON.stringify({ imports: { 'pixi-effects': '../../../dist/index.js', helpers: './js/helpers.js' } })}</script>
<script src="js/flag.js?v=3"></script>
<script type="module" src="/tests/films/.native-run-${pid}-site/js/main.js?v=2"></script>
</body></html>`);
    return { dir, file };
  };
  const pixelAt = (file: string, x: number, y: number) => {
    const raw = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 1 << 26 }).stdout as Buffer;
    const i = (y * 320 + x) * 3; return [raw[i], raw[i + 1], raw[i + 2]];
  };
  for (const mode of ['auto', 'register']) {
    it(`a page of modules by src, a local import-map line, import.meta.url and a classic script by src (hooks: ${mode})`, async () => {
      const { dir, file } = site();
      try {
        const o = out(`site-${mode}.mp4`);
        const r = await render([file, '-o', o], 120_000, mode === 'register' ? { PE_NATIVE_HOOKS: 'register' } : {});
        expect(r.code, r.stderr).toBe(0);
        expect((await pictureFrames(readFileSync(o))).frames).toBe(30);
        const red = pixelAt(o, 40, 90); expect(red[0]).toBeGreaterThan(200); expect(red[1]).toBeLessThan(60);
        const photo = pixelAt(o, 240, 90); expect(photo).not.toEqual(pixelAt(o, 300, 10));
        expect(readdirSync(dir).filter((f) => f.startsWith('.'))).toEqual([]);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }, 120_000);
  }
  it("a package the library loads only when needed and that is not installed (pixi-filters): the install line, not the browser's import-map advice", async () => {
    const o = out('lazy.mp4');
    const r = await render([page("window.__logs.push(\"init failed: pixi-effects: the filter \\\"glow\\\" comes from the pixi-filters package (Cannot find package 'pixi-filters' imported from /x/dist/index.js). Add it to your import map or run npm i pixi-filters\");")], 60_000);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('native rendering needs pixi-filters installed beside pixi-effects: npm i -D pixi-effects pixi.js webgpu @napi-rs/canvas pixi-filters');
    expect(existsSync(o)).toBe(false);
  }, 60_000);
  it('a failure right after init exits 1, five times in a row: the GPU is let go before the process ends (lavapipe crashed the exit while it still compiled)', async () => {
    const p = page(movieScript("{ layers: [{ type: 'text', text: 'odd', style: { fontSize: 40, fill: '#ffffff' } }, { type: 'shape', shape: 'circle', radius: 40, initial: { fill: '#ff0000' } }] }", 'width: 321, height: 181,'));
    for (let i = 0; i < 5; i++) {
      const r = await render([p, '-o', out(`oddexit${i}.mp4`)]);
      expect(r.code, `run ${i}: ${r.stderr}`).toBe(1);
    }
  }, 180_000);
  it('no GPU adapter: said before the page runs, exit 1', async () => {
    const r = await render([page(movieScript("{ layers: [] }")), '-o', out('noadapter.mp4')], 60_000, { DAWN_OPTS: process.platform === 'darwin' ? 'backend=vulkan' : 'backend=metal' });   // a backend this OS lacks
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('native rendering found no GPU adapter (Dawn)');
    expect(r.stderr).not.toMatch(/Cannot read properties/);
  }, 60_000);
  it("the page's console: its warnings once, as page lines; its console.log not on the command's output", async () => {
    const r = await render([page("console.warn('only-once-xyz'); console.log('log-line-abc');\n" + movieScript("{ layers: [{ type: 'shape', shape: 'rect', width: 10, height: 10 }] }")), '-o', out('console.mp4')]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr.split('only-once-xyz').length - 1).toBe(1);
    expect(r.stderr).toContain('page: warn: only-once-xyz');
    expect(r.stdout + r.stderr).not.toContain('log-line-abc');
  }, 60_000);
  it('a note and a failure are said with one prefix each', async () => {
    const r = await render([page(movieScript("{ layers: [{ type: 'text', text: 'x', style: { fontFamily: 'NoSuchFontXyz' } }] }")), '-o', out('note.mp4')]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toContain('note: native rendering has no font file for "NoSuchFontXyz"');
    expect(r.stderr).not.toContain('native: native');
    const dir = join(root, '.superpowers', `native-run-${process.pid}-isdir.mp4`); made.push(dir); mkdirSync(join(dir, 'inside'), { recursive: true });
    const f = await render([page(movieScript("{ layers: [{ type: 'shape', shape: 'rect', width: 10, height: 10 }] }")), '-o', dir]);
    expect(f.code).toBe(1);
    expect(f.stderr).toMatch(/pixi-effects render failed: /);
    expect(f.stderr).not.toMatch(/render failed: render failed/);
    rmSync(dir, { recursive: true, force: true });
  }, 60_000);
  it('Ctrl-C while drawing: ffmpeg stopped, no hidden file left beside the page or the output, exit 130', async () => {
    const o = out('interrupted.mp4');
    const file = page(movieScript("{ layers: [{ type: 'shape', shape: 'rect', width: 100, height: 100, keyframes: [{ at: 0, duration: 20, to: { x: 300 } }] }] }").replace('duration: 1, frameRate: 30', 'duration: 20, frameRate: 60'));
    let sent = false;
    const r = await render([file, '-o', o], 60_000, {}, (chunk, kill) => { if (!sent && /rendering \d+%/.test(chunk)) { sent = true; setTimeout(() => kill('SIGINT'), 300); } });
    expect(sent).toBe(true);
    expect(r.code).toBe(130);
    expect(existsSync(o)).toBe(false);
    expect(readdirSync(join(root, '.superpowers')).filter((f) => f.startsWith(`.native-run-${process.pid}-interrupted`))).toEqual([]);
    expect(readdirSync(films).filter((f) => f.includes('.native-') && f.endsWith('.mjs'))).toEqual([]);
    expect(spawnSync('pgrep', ['-f', `native-run-${process.pid}-interrupted.native-`]).stdout.toString().trim(), 'no ffmpeg left').toBe('');
  }, 90_000);
  it('a nomodule script is not run; a module that fails does not stop the next one (said as a page line, as Chrome says it); a top-level await does not hold the next', async () => {
    const file = join(films, `.native-run-${process.pid}-order.html`); made.push(file);
    writeFileSync(file, `<!DOCTYPE html><html><head><title>t</title></head><body><canvas id="stage" width="320" height="180"></canvas>
${harness}
<script type="importmap">${JSON.stringify({ imports: { 'pixi-effects': '../../dist/index.js' } })}</script>
<script nomodule>window.__logs.push('nomodule ran');</script>
<script type="module">await new Promise((ok) => setTimeout(ok, 20000)); window.__logs.push('first finished');</script>
<script type="module">${movieScript("{ layers: [{ type: 'shape', shape: 'rect', width: 10, height: 10 }] }")}</script>
</body></html>`);
    const r = await render([file, '-o', out('order.mp4')], 60_000);
    expect(r.code, r.stderr).toBe(0);
    expect(r.ms).toBeLessThan(15_000);
    expect(r.stderr).not.toContain('nomodule ran');
    const bad = join(films, `.native-run-${process.pid}-order2.html`); made.push(bad);
    writeFileSync(bad, readFileSync(file, 'utf8').replace("await new Promise((ok) => setTimeout(ok, 20000)); window.__logs.push('first finished');", "window.__logs.push('first ran'); throw new Error('first fails');").replace("import { Movie } from 'pixi-effects';", "window.__logs.push('second ran'); import { Movie } from 'pixi-effects';"));
    const b = await render([bad, '-o', out('order2.mp4')], 60_000);
    // the second module ran although the first failed, and the failure is said; whether the render then goes on depends on which comes
    // first, the error or __ready, exactly as on the Chrome render (it stops waiting at the first of them): the exit code is not pinned
    expect(b.stderr).toContain('first fails');
    expect(b.stderr).toContain('page: second ran');
  }, 120_000);
});

describe('installedVersion', () => {
  it('reads the version beside dist/ in a folder whose name has a space or non-ASCII letters', async () => {
    const { installedVersion } = await import(pathToFileURL(join(root, 'ai/tools/native/run.mjs')).href);
    const base = mkdtempSync(join(tmpdir(), 'native ver é-'));
    mkdirSync(join(base, 'pkg', 'dist'), { recursive: true });
    writeFileSync(join(base, 'pkg', 'package.json'), '{"version":"9.9.9"}'); writeFileSync(join(base, 'pkg', 'dist', 'index.js'), '');
    try { expect(installedVersion(pathToFileURL(join(base, 'pkg', 'dist', 'index.js')).href)).toBe('9.9.9'); }
    finally { rmSync(base, { recursive: true, force: true }); }
  });
});


describe.skipIf(!enabled)('render --native, the speed settings', () => {
  /** How many values of a frame sit between dark and light: the antialiased edges of a rotated white square on black. */
  const soft = (rgb: Buffer) => { let n = 0; for (let i = 0; i < rgb.length; i += 3) if (rgb[i]! > 30 && rgb[i]! < 225) n++; return n; };
  const square = () => page(movieScript("{ layers: [{ type: 'shape', shape: 'rect', width: 120, height: 120, initial: { x: 160, y: 90, rotation: 0.3, fill: '#ffffff' } }] }", "background: '#000000',"));
  it('--no-antialias draws hard edges', async () => {
    const p = square();
    const a = out('aa-on.mp4'), b = out('aa-off.mp4');
    expect((await render([p, '-o', a, '--quality', 'very-high'])).code).toBe(0);
    const r = await render([p, '-o', b, '--quality', 'very-high', '--no-antialias']);
    expect(r.code, r.stderr).toBe(0);
    const on = soft(await frameAt(a, 0)), off = soft(await frameAt(b, 0));
    expect(off, `soft values: ${off} without antialiasing, ${on} with`).toBeLessThan(on / 2);
  }, 120_000);
  it('defaults are unchanged: no option is --x264-preset medium, the same frames', async () => {
    const p = square();
    const a = out('preset-default.mp4'), b = out('preset-medium.mp4');
    expect((await render([p, '-o', a])).code).toBe(0);
    expect((await render([p, '-o', b, '--x264-preset', 'medium'])).code).toBe(0);
    expect(await framemd5(a)).toBe(await framemd5(b));
  }, 120_000);
});

// ── a page given by its URL: its site served over HTTP (a child process, see support/serveFolder.ts)
describe.skipIf(!enabled)('render <URL> --native', () => {
  const cdnMap = template.match(/<script type="importmap">([\s\S]*?)<\/script>/)![1];
  const sitePage = (body: string) => `<!DOCTYPE html><html><head><title>t</title></head><body><canvas id="stage" width="320" height="180"></canvas>\n${harness}\n<script type="importmap">${cdnMap}</script>\n<script type="module">\n${body}\n</script></body></html>`;
  let site: string;
  let s: Awaited<ReturnType<typeof serveFolder>>;
  let tmp: string;   // the commands' TMPDIR: the mirror (pe-native-url-*) must be gone from it when a command ends
  const mirrors = () => readdirSync(tmp).filter((f) => f.startsWith('pe-native-url-'));
  const urlRender = (args: string[], limitMs = 120_000, onStderr?: Parameters<typeof render>[3], onSpawn?: Parameters<typeof render>[4]) => render(args, limitMs, { TMPDIR: tmp }, onStderr, onSpawn);

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'native-url-site-'));
    tmp = mkdtempSync(join(tmpdir(), 'native-url-tmp-'));
    mkdirSync(join(site, 'dir'));
    copyFileSync(join(films, 'assets/native-photo.png'), join(site, 'dir/img.png'));
    copyFileSync(join(films, 'assets/native-clip.mp4'), join(site, 'dir/clip.mp4'));
    writeFileSync(join(site, 'dir/data.json'), '{"word":"from json"}');
    writeFileSync(join(site, 'dir/part.js'), "export const layers = [{ type: 'image', asset: 'img', initial: { x: 80, y: 90, anchorX: 0.5, anchorY: 0.5, scale: 0.3 } }, { type: 'video', asset: 'clip', audio: false, initial: { x: 160, y: 10, scale: 0.3 } }];");
    writeFileSync(join(site, 'dir/index.html'), sitePage(`import { layers } from './part.js';
const data = await (await fetch('data.json')).json();
window.__logs.push('query ' + location.search);
${movieScript("{ layers: [...layers, { type: 'text', text: data.word, style: { fontSize: 30, fill: '#ffffff' }, initial: { x: 20, y: 140 } }] }", "assets: [{ name: 'img', src: 'img.png' }, { name: 'clip', src: 'clip.mp4' }],")}`));
    writeFileSync(join(site, 'dir/gone.html'), sitePage(`import './gone.js';\n${movieScript("{ layers: [] }")}`));
    writeFileSync(join(site, 'dir/hang.html'), sitePage(`import './hang.js';\n${movieScript("{ layers: [] }")}`));
    writeFileSync(join(site, 'dir/long.html'), sitePage(movieScript("{ layers: [{ type: 'shape', shape: 'rect', width: 100, height: 100, keyframes: [{ at: 0, duration: 20, to: { x: 300 } }] }] }").replace('duration: 1, frameRate: 30', 'duration: 20, frameRate: 60')));
    writeFileSync(join(site, 'dir/plain.html'), '<!DOCTYPE html><html><head><title>a share page</title></head><body><p>hello</p></body></html>');
    writeFileSync(join(site, 'dir/wrapper.html'), '<!DOCTYPE html><html><head><title>a preview page</title></head><body><script>document.title = "wrapped";</script><script type="module">window.x = 1;</script></body></html>');
    writeFileSync(join(site, 'dir/netmod.html'), sitePage(`import 'https://cdn.example.com/viewer.js';\n${movieScript("{ layers: [] }")}`));
    writeFileSync(join(site, 'dir/hang-css.html'), sitePage(movieScript("{ layers: [] }")).replace('<title>t</title>', '<title>t</title><link rel="stylesheet" href="hang.css">'));
    writeFileSync(join(site, 'dir/hang-classic.html'), sitePage(movieScript("{ layers: [] }")).replace('<canvas', '<script src="hang-classic.js"></script><canvas'));
    s = await serveFolder(site, { redirects: { '/old': '/dir/' }, hang: ['/dir/hang.js', '/dir/hang.css', '/dir/hang-classic.js'] });
  });
  afterAll(async () => { await s?.close(); rmSync(site, { recursive: true, force: true }); rmSync(tmp, { recursive: true, force: true }); });

  it('a URL page renders as the same page from disk, and leaves no mirror', async () => {
    const a = out('url-a.mp4'), b = out('url-b.mp4');
    const ra = await urlRender([`${s.origin}/dir/`, '-o', a]);
    expect(ra.code, ra.stderr).toBe(0);
    expect(mirrors()).toEqual([]);
    const rb = await render([join(site, 'dir/index.html'), '--root', site, '-o', b]);
    expect(rb.code, rb.stderr).toBe(0);
    expect(await frameCount(a)).toBe(30);
    expect(await framemd5(a)).toBe(await framemd5(b));
  }, 180_000);
  it('a redirected URL resolves files from the final address', async () => {
    const r = await urlRender([`${s.origin}/old`, '-o', out('url-redirect.mp4')]);
    expect(r.code, r.stderr).toBe(0);
  }, 120_000);
  it('a 404 page, a non-HTML answer and a page that is not a movie are said', async () => {
    const missing = await urlRender([`${s.origin}/missing.html`, '-o', out('url-missing.mp4')]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain(`the page ${s.origin}/missing.html could not be loaded (404)`);
    const json = await urlRender([`${s.origin}/dir/data.json`, '-o', out('url-json.mp4')]);
    expect(json.code).toBe(1);
    expect(json.stderr).toContain('not HTML: give the address of the page itself');
    const plain = await urlRender([`${s.origin}/dir/plain.html`, '-o', out('url-plain.mp4')], 30_000);
    expect(plain.code).toBe(1);
    expect(plain.stderr).toContain('(a URL must answer with the page\'s own HTML, not a share or preview page)');
    const wrapper = await urlRender([`${s.origin}/dir/wrapper.html`, '-o', out('url-wrapper.mp4')], 30_000);
    expect(wrapper.code).toBe(1);
    expect(wrapper.stderr).toContain("the page does not load pixi-effects (no import-map line or script names it), so no movie (a URL must answer with the page's own HTML, not a share or preview page)");
    expect(wrapper.ms, 'said at once, not when the time runs out').toBeLessThan(20_000);
    const netmod = await urlRender([`${s.origin}/dir/netmod.html`, '-o', out('url-netmod.mp4')], 60_000);
    expect(netmod.code).toBe(1);
    expect(netmod.stderr).toContain("cannot load the module https://cdn.example.com/viewer.js from the network");
    expect(netmod.stderr).toContain("(a URL must answer with the page's own HTML, not a share or preview page)");
    expect(mirrors()).toEqual([]);
  }, 120_000);
  it('a module that 404s names its URL', async () => {
    const r = await urlRender([`${s.origin}/dir/gone.html`, '-o', out('url-gone.mp4')]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`${s.origin}/dir/gone.js answered 404`);
  }, 120_000);
  it('a file that never comes is bounded by --timeout, and leaves no mirror', async () => {
    const r = await urlRender([`${s.origin}/dir/hang.html`, '-o', out('url-hang.mp4'), '--timeout', '10'], 40_000);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('timed out after 10 s');
    expect(r.ms).toBeLessThan(30_000);
    expect(mirrors()).toEqual([]);
  }, 60_000);
  it('a stylesheet or a classic script that never comes is bounded by --timeout too, and leaves no mirror', async () => {
    for (const name of ['hang-css', 'hang-classic']) {
      const r = await urlRender([`${s.origin}/dir/${name}.html`, '-o', out(`url-${name}.mp4`), '--timeout', '10'], 40_000);
      expect(r.code, `${name}: ${r.stderr}`).toBe(1);
      expect(r.stderr).toContain('timed out after 10 s');
      expect(r.ms).toBeLessThan(25_000);
      expect(mirrors()).toEqual([]);
    }
  }, 90_000);
  it('a kill while a stylesheet is still coming leaves no mirror', async () => {
    const before = await s.hits('/dir/hang.css');
    const r = await urlRender([`${s.origin}/dir/hang-css.html`, '-o', out('url-hang-kill.mp4'), '--timeout', '60'], 40_000, undefined, (kill) => {
      const poll = setInterval(async () => { if (await s.hits('/dir/hang.css') > before) { clearInterval(poll); setTimeout(() => kill('SIGTERM'), 200); } }, 100);
    });
    expect(r.code).toBe(143);
    expect(mirrors()).toEqual([]);
  }, 60_000);
  it('the mirror is removed after Ctrl-C', async () => {
    let sent = false;
    const r = await urlRender([`${s.origin}/dir/long.html`, '-o', out('url-long.mp4')], 60_000, (chunk, kill) => { if (!sent && /rendering \d+%/.test(chunk)) { sent = true; setTimeout(() => kill('SIGINT'), 300); } });
    expect(sent).toBe(true);
    expect(r.code).toBe(130);
    expect(mirrors()).toEqual([]);
  }, 90_000);
  it("the URL's query and --query reach the page", async () => {
    const r = await urlRender([`${s.origin}/dir/index.html?a=1`, '--query', 'b=2', '-o', out('url-query.mp4')]);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toContain('page: query ?a=1&b=2');
  }, 120_000);
});
