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

/** `ffmpeg -encoders`' list, or null when there is no ffmpeg to run. */
export function ffmpegEncoders() {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  return r.error || r.status !== 0 ? null : r.stdout;
}

/** The hardware H.264 encoder native rendering uses (VideoToolbox, on macOS) when this ffmpeg has it, else null. */
export function hardwareEncoder(list = ffmpegEncoders) {
  return / h264_videotoolbox /.test(list() ?? '') ? 'h264_videotoolbox' : null;
}

const isNotFound = (e) => e && (e.code === 'ERR_MODULE_NOT_FOUND' || e.code === 'MODULE_NOT_FOUND');

/**
 * Find the packages and ffmpeg. `extra`: more packages the page imports (a pixi-filters filter, PixiJS 3D) that must be installed too;
 * `hardware`: --hardware prefer-hardware, which needs ffmpeg's VideoToolbox encoder.
 * Returns `{ ok, problems, webgpu, canvas }`: the loaded modules when they load, and one sentence per kind of problem.
 */
export async function findNativeDeps({ importer = (spec) => import(spec), ffmpegVersion: version = ffmpegVersion, extra = [], hardware = false, encoders = ffmpegEncoders } = {}) {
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
  else if (hardware && !hardwareEncoder(encoders)) problems.push('--hardware prefer-hardware: this ffmpeg has no hardware H.264 encoder (native rendering uses h264_videotoolbox, on macOS); leave --hardware out to encode with libx264');
  return { ok: problems.length === 0, problems, webgpu: loaded.webgpu, canvas: loaded['@napi-rs/canvas'] };
}
