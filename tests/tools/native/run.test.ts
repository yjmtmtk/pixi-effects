// @vitest-environment node
// `pixi-effects render --native`, run as a command: a page becomes an mp4 without Chrome, and every way a page fails is said, with exit 1,
// no file, and a process that ends.
import { describe, it, expect, afterAll } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pictureFrames } from '../../films/support/withFilm';

const root = resolve(__dirname, '../../..');
const films = join(root, 'tests/films');
const dawn = spawnSync(process.execPath, ['-e', "import('webgpu').then(async w => { const a = await w.create([]).requestAdapter(); console.log(a ? 'yes' : 'no'); process.exit(0); }).catch(() => { console.log('no'); process.exit(0); })"], { encoding: 'utf8' }).stdout.trim() === 'yes';
const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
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
function render(args: string[], limitMs = 120_000): Promise<{ code: number | null; stdout: string; stderr: string; ms: number }> {
  return new Promise((done) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [join(root, 'ai/tools/render.mjs'), '--native', ...args], { cwd: root });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; }); p.stderr.on('data', (d) => { stderr += d; });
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
    expect(r.code).toBe(1); expect(r.stderr).toContain('npm i -D left-pad-not-installed'); expect(existsSync(o)).toBe(false);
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
});
