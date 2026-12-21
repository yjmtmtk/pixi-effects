// What the native films need: a page rendered by `pixi-effects render --native` (Dawn in Node, ffmpeg), the same page exported by Chrome,
// and ffmpeg's readings of both files (one frame as RGB, the frames' hashes, the sound's loudness and length).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { filmsEnabled, withFilm } from './withFilm';

const root = resolve(__dirname, '../../..');
const dawn = spawnSync(process.execPath, ['-e', "import('webgpu').then(async w => { const a = await w.create([]).requestAdapter(); console.log(a ? 'yes' : 'no'); process.exit(0); }).catch(() => { console.log('no'); process.exit(0); })"], { cwd: root, encoding: 'utf8' }).stdout.trim() === 'yes';
const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

/**
 * Chrome's exports made elsewhere (`node scripts/native-linux.mjs --references` on a Mac): `<dir>/<film>.mp4`. Where it is set (the Linux run
 * in Docker, which has no Chrome) `chromeFile` reads them instead of exporting.
 */
const reference = process.env.PE_NATIVE_REFERENCE || null;

/** The native films run where the other films run (a Chrome to compare with, a built dist/), or with references and a built dist/, and where Dawn finds an adapter and ffmpeg runs. */
export const nativeEnabled = (filmsEnabled || (!!reference && existsSync(join(root, 'dist/index.js')))) && dawn && ffmpeg;

const dir = () => mkdtempSync(join(tmpdir(), 'native-film-'));

function run(cmd: string, args: string[], o: { input?: Buffer } = {}): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
  return new Promise((done, fail) => {
    const p = spawn(cmd, args, { cwd: root });
    const out: Buffer[] = []; let stderr = '';
    p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => { stderr += d; });
    p.on('error', fail);
    p.on('close', (code) => done({ code, stdout: Buffer.concat(out), stderr }));
    if (o.input) p.stdin.end(o.input); else p.stdin.end();
  });
}

/** `pixi-effects render tests/films/<name>.html --native …args`: the mp4's path in a temp folder, and what the command printed. */
export async function renderNative(name: string, args: string[] = []): Promise<string> {
  const out = join(dir(), `${name}.mp4`);
  const r = await run(process.execPath, [join(root, 'ai/tools/pixi-effects.mjs'), 'render', `tests/films/${name}.html`, '--native', '-o', out, ...args]);
  if (r.code !== 0 || !existsSync(out)) throw new Error(`render --native ${name} ${args.join(' ')} exited ${r.code}:\n${r.stdout}\n${r.stderr}`);
  lastNative = r.stdout.toString();
  lastNativeAll = `${r.stdout}\n${r.stderr}`;
  return out;
}
/** What the last `renderNative` printed on its output (its result line holds the time it took). */
export let lastNative = '';
/** Everything the last `renderNative` printed, its error output too (the page's warnings, the notes). */
export let lastNativeAll = '';

/** Chrome's export of the same film (`movie.render(opts)` in the page) written to a temp file: its path. */
export async function chromeFile(name: string, opts: object = {}): Promise<string> {
  if (reference) {
    if (Object.keys(opts).length) throw new Error(`chromeFile(${name}) with options has no reference: the references are plain exports`);
    const file = join(reference, `${name}.mp4`);
    if (!existsSync(file)) throw new Error(`no reference ${file}: make them with node scripts/native-linux.mjs --references`);
    return file;
  }
  const bytes = await withFilm(name, (film) => film.render(opts));
  const file = join(dir(), `${name}-chrome.mp4`);
  writeFileSync(file, bytes);
  return file;
}

/** Frame `index` of a file as RGB (rgb24), decoded by ffmpeg. */
export async function frameAt(file: string, index: number): Promise<Buffer> {
  const r = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', `select=eq(n\\,${index})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  if (r.code !== 0 || !r.stdout.length) throw new Error(`no frame ${index} in ${file}: ${r.stderr}`);
  return r.stdout;
}

/** How far two RGB pictures are apart: the mean absolute difference of their values in /255, and the share of values off by more than 40/255. */
export function diff(a: Buffer, b: Buffer): { mean: number; over: number } {
  if (a.length !== b.length) throw new Error(`the pictures differ in size: ${a.length} and ${b.length} bytes`);
  let sum = 0, over = 0;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i]! - b[i]!); sum += d; if (d > 40) over++; }
  return { mean: sum / a.length, over: over / a.length };
}

/** The number of frames in a file's picture. */
export async function frameCount(file: string): Promise<number> {
  const r = await run('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file]);
  return Number(r.stdout.toString().trim());
}

/** A hash of every decoded frame (ffmpeg's framemd5, its header left out): equal for two files whose pictures are equal. */
export async function framemd5(file: string): Promise<string> {
  const r = await run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v', '-f', 'framemd5', 'pipe:1']);
  if (r.code !== 0) throw new Error(`framemd5 of ${file}: ${r.stderr}`);
  return r.stdout.toString().split('\n').filter((l) => l && !l.startsWith('#')).join('\n');
}

/** The sound's integrated loudness (EBU R128, LUFS) and its length in seconds. */
export async function loudness(file: string): Promise<{ integrated: number; seconds: number }> {
  const r = await run('ffmpeg', ['-nostats', '-i', file, '-map', '0:a', '-af', 'ebur128', '-f', 'null', '-']);
  const m = r.stderr.match(/Integrated loudness:\s*I:\s*(-?[\d.]+) LUFS/);
  if (!m) throw new Error(`no loudness read from ${file}: ${r.stderr.slice(-400)}`);
  const p = await run('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', file]);
  return { integrated: Number(m[1]), seconds: Number(p.stdout.toString().trim()) };
}
