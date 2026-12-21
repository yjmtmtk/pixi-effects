/**
 * What native rendering (`pixi-effects render --native`) needs besides pixi-effects itself: Dawn (the `webgpu` package) for WebGPU, the
 * napi canvas (`@napi-rs/canvas`) for 2D drawing, images and fonts, and an `ffmpeg` on the PATH to encode. None of them is a dependency
 * of pixi-effects: a page that renders natively installs them beside it. When one is missing this says the single line that installs it.
 */
import { spawnSync } from 'node:child_process';

const PACKAGES = ['webgpu', '@napi-rs/canvas'];
const BASE = ['pixi-effects', 'pixi.js', ...PACKAGES];

/**
 * The sentence for packages native rendering cannot find: the whole install line, base packages included. Where pixi-effects ran from the
 * npx cache (no local install) the packages are looked for there, so installing only the missing ones beside the page would not help:
 * installed together in the page's folder, `npx pixi-effects` runs that copy and finds them.
 */
export function installLine(missing) {
  const extra = missing.filter((p) => !BASE.includes(p));
  return `native rendering needs ${missing.join(', ')} installed beside pixi-effects: npm i -D ${[...BASE, ...extra].join(' ')} (in the page's folder; npx pixi-effects then runs that copy)`;
}

/** `ffmpeg -version`'s first line, or null when there is no ffmpeg to run. */
export function ffmpegVersion() {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-version'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) return null;
  return r.stdout.split('\n')[0] ?? 'ffmpeg';
}

/**
 * Whether ffmpeg's VideoToolbox encoder works here, asked as the render will ask it (`-q:v`, or a bitrate): one 64 × 64 frame. Being listed
 * by `ffmpeg -encoders` is not enough: an Intel Mac has no constant quality, a Mac VM no encoder session. null when it works, else what
 * ffmpeg said (its last line).
 */
export function probeHardwareEncoder({ bitrate = false } = {}) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=30', '-frames:v', '1',
    '-pix_fmt', 'yuv420p', '-c:v', 'h264_videotoolbox', ...(bitrate ? ['-b:v', '1000000'] : ['-q:v', '77']), '-f', 'null', '-'], { encoding: 'utf8' });
  if (!r.error && r.status === 0) return null;
  return (r.error?.message ?? r.stderr.trim().split('\n').filter(Boolean).pop() ?? `exit ${r.status}`).slice(0, 300);
}

const isNotFound = (e) => e && (e.code === 'ERR_MODULE_NOT_FOUND' || e.code === 'MODULE_NOT_FOUND');

/**
 * Find the packages and ffmpeg. `extra`: more packages the page imports (a pixi-filters filter, PixiJS 3D) that must be installed too;
 * `hardware`: --hardware prefer-hardware, which needs ffmpeg's VideoToolbox encoder to work here (`bitrate`: asked at a bitrate, not a quality);
 * on another `platform` than macOS it is said without asking ffmpeg.
 * Returns `{ ok, problems, webgpu, canvas }`: the loaded modules when they load, and one sentence per kind of problem.
 */
export async function findNativeDeps({ importer = (spec) => import(spec), ffmpegVersion: version = ffmpegVersion, extra = [], hardware = false, bitrate = false, probe = probeHardwareEncoder, platform = process.platform } = {}) {
  const problems = [];
  const missing = [];
  const loaded = {};
  for (const spec of PACKAGES) {
    try { loaded[spec] = await importer(spec); }
    catch (e) {
      if (isNotFound(e)) missing.push(spec);
      else problems.push(`native rendering could not load ${spec}: ${e && e.message ? e.message : e}`);
    }
  }
  for (const spec of extra) if (!missing.includes(spec)) missing.push(spec);
  if (missing.length) problems.unshift(installLine(missing));
  if (!version()) problems.push('native rendering needs ffmpeg on the PATH (macOS: brew install ffmpeg; Debian/Ubuntu: apt install ffmpeg)');
  else if (hardware && platform !== 'darwin') problems.push('--hardware prefer-hardware uses VideoToolbox, which only macOS has: leave --hardware out to encode with libx264');
  else if (hardware) {
    const said = probe({ bitrate });
    if (said) problems.push(`--hardware prefer-hardware: this ffmpeg cannot encode with h264_videotoolbox here (${said}): it needs macOS, and a --quality needs Apple silicon (on an Intel Mac give --video-bitrate, e.g. 8M); leave --hardware out to encode with libx264`);
  }
  return { ok: problems.length === 0, problems, webgpu: loaded.webgpu, canvas: loaded['@napi-rs/canvas'] };
}
