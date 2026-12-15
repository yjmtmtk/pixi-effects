/**
 * `pixi-effects render page.html --native`: the page's own scripts run in Node behind the shim (`shim.mjs`), drawn by PixiJS on Dawn, and
 * the frames the movie's export plan names are piped into ffmpeg. No Chrome, no mediabunny encoding. The result has the shape
 * `runRender` (the Chrome path) returns, so the command prints it the same way, plus `adapter` and `notes` (what native rendering itself
 * has to say: a version the page pins that is not the one drawing it, a font it has no file for).
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import { findRoot, shown, sleep } from '../check.mjs';
import { applyToPage } from '../varArgs.mjs';
import { UsageError } from '../args.mjs';
import { findNativeDeps } from './deps.mjs';
import { readPage, pinnedVersions, rewriteSpecifiers, resolveInstalled, writeEntry } from './page.mjs';
import { installShim, registerPageFonts } from './shim.mjs';
import { refusals, refusalsInTree } from './refuse.mjs';
import { drawFrames } from './frames.mjs';
import { ffmpegArgs, spawnEncoder, writeAudioFile } from './encode.mjs';

const QUALITIES = ['very-low', 'low', 'medium', 'high', 'very-high'];
const GENERIC_FONTS = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'emoji', 'math', 'fangsong', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded']);

/** The font families text layers name (`style.fontFamily`, a string or a list), first choice of each. */
function fontFamilies(composition) {
  const out = new Set();
  const seen = new Set();
  const walk = (v) => {
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    const f = v.fontFamily;
    const first = Array.isArray(f) ? f[0] : typeof f === 'string' ? f.split(',')[0] : null;
    if (typeof first === 'string') { const name = first.trim().replace(/^['"]|['"]$/g, ''); if (name && !GENERIC_FONTS.has(name.toLowerCase())) out.add(name); }
    for (const k of Object.keys(v)) walk(v[k]);
  };
  walk(composition);
  return [...out];
}

/** pixi-effects' version where it is installed (its package.json, beside dist/). */
function installedVersion(distUrl) {
  try { return JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(distUrl).pathname), '..', 'package.json'), 'utf8')).version; } catch { return null; }
}

export async function runNativeRender(opts, log = console.log, progress = () => {}) {
  const pagePath = path.resolve(opts.page);
  if (!fs.existsSync(pagePath)) throw new Error(`page not found: ${opts.page}`);
  const out = path.resolve(opts.out ?? path.basename(pagePath).replace(/\.[^.]+$/, '') + '.' + opts.format);
  const root = path.resolve(opts.root ?? findRoot(path.dirname(pagePath)));
  if (!pagePath.startsWith(root)) throw new UsageError(`the page must be inside the root (${root}); use --root`);
  const deadline = Date.now() + opts.timeout * 1000;
  const left = () => { if (Date.now() > deadline) throw new Error(`timed out after ${opts.timeout} s`); };
  const result = { page: shown(pagePath), file: null, logs: [], problems: [], notes: [] };
  const t0 = Date.now();

  // the page, its module scripts pointed at the installed packages
  const page = readPage(fs.readFileSync(pagePath, 'utf8'));
  const modules = page.moduleScripts.map((m) => (m.code !== undefined ? { code: m.code, beside: pagePath } : { code: fs.readFileSync(path.resolve(path.dirname(pagePath), m.src), 'utf8'), beside: path.resolve(path.dirname(pagePath), m.src) }));
  const rewritten = modules.map((m) => ({ ...m, ...rewriteSpecifiers(m.code, page.importMap, resolveInstalled) }));
  const missing = [...new Set(rewritten.flatMap((m) => m.missing))];
  const deps = await findNativeDeps({ extra: missing });
  if (!deps.ok) { result.problems.push(...deps.problems); return result; }

  const peUrl = resolveInstalled('pixi-effects');
  const pixi = await import(resolveInstalled('pixi.js'));
  const pinned = pinnedVersions(page.importMap);
  const drawnWith = { 'pixi-effects': installedVersion(peUrl), 'pixi.js': pixi.VERSION };
  for (const name of ['pixi-effects', 'pixi.js']) {
    if (pinned[name] && drawnWith[name] && pinned[name] !== drawnWith[name]) result.notes.push(`this page pins ${name} ${pinned[name]}; it is drawn with ${drawnWith[name]} (native rendering uses the installed packages)`);
  }

  const api = await installShim({ webgpu: deps.webgpu, canvas: deps.canvas, pixi, pageFile: pagePath, root, query: opts.query ?? '', canvases: page.canvases });
  globalThis.document.title = page.title;
  result.adapter = api.adapterLabel;
  result.notes.push(...await registerPageFonts(page.stylesheets, page.inlineStyles, api));

  // what native cannot draw stops init (and a rebuild) with its sentence, before anything is drawn
  const { Movie } = await import(peUrl);
  const init = Movie.prototype.init, rebuild = Movie.prototype.rebuild;
  const refuse = (found) => { if (found.length) throw new Error(found.join('; ')); };
  Movie.prototype.init = async function (options = {}) { refuse(refusals(options.composition)); await init.call(this, options); refuse(refusalsInTree(this._rootSequence)); };
  Movie.prototype.rebuild = async function (...args) { const r = await rebuild.apply(this, args); refuse(refusalsInTree(this._rootSequence)); return r; };

  // the page's failures reach its own listeners, as in a browser (the template's harness logs them)
  const fire = (type, init) => { const e = { type, ...init, preventDefault() {}, stopPropagation() {} }; globalThis.dispatchEvent(e); };
  const onRejection = (reason) => fire('unhandledrejection', { reason });
  const onException = (error) => fire('error', { message: error?.message ?? String(error), error });
  process.on('unhandledRejection', onRejection);
  process.on('uncaughtException', onException);
  const consoleLines = [];
  const entries = [];
  const audioFile = path.join(path.dirname(out), `.${path.basename(out)}.native-${process.pid}.f32`);
  const partial = path.join(path.dirname(out), `.${path.basename(out, path.extname(out))}.native-${process.pid}${path.extname(out)}`);
  let encoder = null;
  try {
    for (const s of page.classicScripts) {
      const code = typeof s === 'string' ? s : fs.readFileSync(path.resolve(path.dirname(pagePath), s.src), 'utf8');
      try { vm.runInThisContext(code, { filename: pagePath }); } catch (e) { onException(e); }
    }
    // module scripts run in order, as a browser runs them; a top-level await that never ends is the page's business: the wait below ends it
    const loading = (async () => {
      for (const [i, m] of rewritten.entries()) {
        const file = writeEntry(m.beside, m.code, i);
        entries.push(file);
        try { await import(pathToFileURL(file).href); } catch (e) { onException(e); consoleLines.push(`uncaught: ${e?.message ?? e}`); return; }
      }
    })();
    loading.catch(() => {});

    let info = null;
    for (const started = Date.now(); ;) {
      left();
      await sleep(100);
      const logs = globalThis.__logs ?? [];
      if (globalThis.__ready === true || logs.some((l) => /^(init|uncaught)/.test(l)) || consoleLines.length) break;
      if (Date.now() - started > 60000) break;
    }
    const m = globalThis.movie;
    result.logs = [...new Set([...(globalThis.__logs ?? []), ...consoleLines])];
    if (globalThis.__ready !== true || !m) {
      const initFailure = result.logs.find((l) => /^(init failed|init:|uncaught)/.test(String(l)));
      if (initFailure) result.problems.push(`the movie could not start: ${String(initFailure).replace(/^(init( failed)?:|uncaught:?)\s*/, '')}`);
      else result.problems.push(`the page did not become ready (window.__ready !== true${m ? '' : '; window.movie is missing'})${result.logs.length ? ': ' + result.logs[0] : ''}`);
      return result;
    }
    if (opts.vars.length || opts.size) {
      try { await applyToPage({ eval: async (expr) => (0, eval)(expr) }, opts.vars, opts.size); }
      catch (e) {
        // what native cannot draw, made by a variable: a refusal (exit 1), not a mistake in the command line
        if (/native rendering/.test(e?.message)) { result.problems.push(e.message.replace(/ \(while applying [^)]*\)$/, '')); return result; }
        throw e;
      }
      result.logs = [...new Set([...(globalThis.__logs ?? []), ...consoleLines])];
    }
    for (const family of fontFamilies(m.composition ?? m._composition)) {
      if (!api.GlobalFonts.has(family)) result.notes.push(`native rendering has no font file for "${family}": it falls back to a system font; give the font as an asset with a src`);
    }
    Object.assign(result, { duration: m.duration, frames: m.totalFrames, width: m.width, height: m.height, frameRate: m.frameRate });

    // the frames and the sound the export plan names, as movie.render() would take them
    const bitrateWord = opts.videoBitrate && QUALITIES.includes(opts.videoBitrate) ? opts.videoBitrate : null;
    const quality = bitrateWord ?? (opts.draft && !opts.qualityGiven ? 'low' : opts.quality);
    const plan = m._exportPlan({
      format: opts.format,
      ...(opts.range ? { range: [opts.range[0] ?? 0, opts.range[1] ?? m.duration] } : {}),
      ...(opts.scene !== null && opts.scene !== undefined ? { scene: opts.scene } : {}),
      ...(opts.scale ? { scale: opts.scale } : {}),
      ...(opts.draft ? { draft: true } : {}),
      ...(opts.motionBlur ? { motionBlur: { samples: opts.motionBlur, ...(opts.shutter ? { shutter: opts.shutter } : {}) } } : {}),
    });
    const sampleRate = plan.audio?.sampleRate ?? 48000;
    if (plan.audio) writeAudioFile(plan.audio, audioFile);
    const soundOnly = opts.format === 'wav' || opts.format === 'ogg';
    if (soundOnly) {
      if (!plan.audio) { result.problems.push(`this movie has no sound to export (add an audio layer, an sfx or a music score); for the picture use mp4`); return result; }
      encoder = spawnEncoder(ffmpegArgs({ format: opts.format, audioFile, sampleRate, quality, out: partial }));
      await encoder.finish();
    } else {
      const renderer = m.app.renderer;
      const frames = plan.range.toFrame - plan.range.fromFrame;
      await drawFrames(m, plan, async (pixels, format) => {
        left();
        encoder ??= spawnEncoder(ffmpegArgs({ format: 'mp4', width: renderer.canvas.width, height: renderer.canvas.height, frameRate: m.frameRate, pixFmt: format, scale: plan.scale, quality, videoBitrate: bitrateWord ? null : opts.videoBitrate, audioFile: plan.audio ? audioFile : null, sampleRate, frames, out: partial }));
        await encoder.write(pixels);
      }, (done, total) => progress((done / total) * 100));
      await encoder.finish();
    }
    fs.renameSync(partial, out);
    result.file = out;
    result.bytes = fs.statSync(out).size;
    result.length = soundOnly ? Math.round(plan.audio.length / plan.audio.sampleRate * 10) / 10 : Math.round((plan.range.toFrame - plan.range.fromFrame) / m.frameRate * 10) / 10;
    result.seconds = Math.round((Date.now() - t0) / 100) / 10;
    result.logs = [...new Set([...(globalThis.__logs ?? []), ...consoleLines])];
    return result;
  } catch (e) {
    if (e instanceof UsageError || /^timed out/.test(e?.message)) throw e;
    result.problems.push(`render failed: ${e?.message ?? e}`);
    return result;
  } finally {
    encoder?.kill();
    for (const f of [...entries, audioFile, partial]) { try { fs.rmSync(f, { force: true }); } catch { /* gone */ } }
    process.off('unhandledRejection', onRejection);
    process.off('uncaughtException', onException);
  }
}
