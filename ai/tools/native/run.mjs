/**
 * `pixi-effects render page.html --native`: the page's own scripts run in Node behind the shim (`shim.mjs`), drawn by PixiJS on Dawn, and
 * the frames the movie's export plan names are piped into ffmpeg. No Chrome, no mediabunny encoding. The result has the shape
 * `runRender` (the Chrome path) returns, so the command prints it the same way, plus `adapter` and `notes` (what native rendering itself
 * has to say: a version the page pins that is not the one drawing it, a font it has no file for).
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { findRoot, shown, sleep } from '../check.mjs';
import { applyToPage } from '../varArgs.mjs';
import { UsageError } from '../args.mjs';
import { findNativeDeps, installLine } from './deps.mjs';
import { readPage, pinnedVersions, resolveInstalled, ORIGIN } from './page.mjs';
import { installShim, registerPageFonts } from './shim.mjs';
import { installHooks, inside } from './hooks.mjs';
import { openRemotePage, decodedPath } from './remote.mjs';
import { refusals, refusalsInTree } from './refuse.mjs';
import { endAll as endVideos } from './mediabunny.mjs';
import { drawFrames } from './frames.mjs';
import { ffmpegArgs, spawnEncoder, writeAudioFile, HARDWARE_ENCODER, encodeChoice, oddSides } from './encode.mjs';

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

/** pixi-effects' version where it is installed (its package.json, beside dist/); `distUrl` is the file: URL of its dist module. */
export function installedVersion(distUrl) {
  try { return JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(distUrl)), '..', 'package.json'), 'utf8')).version; } catch { return null; }
}

/** A package the library imports only when a page needs it (pixi-filters, the recorded-sound player …) and that is not installed: its name. */
const missingPackage = (text) => String(text).match(/Cannot find package '([^']+)'/)?.[1] ?? null;

/** Whether the page names pixi-effects anywhere it could load it from: an import-map line, a script's src, a module's code. */
const namesLibrary = (page) => [
  ...Object.entries(page.importMap ?? {}).flat(),
  ...page.moduleScripts.map((m) => m.code ?? m.src),
  ...page.classicScripts.map((c) => (typeof c === 'string' ? c : c.src)),
].some((t) => /pixi-effects/.test(String(t ?? '')));

const CONSOLE = ['log', 'info', 'debug', 'warn', 'error', 'trace', 'dir', 'table'];

export async function runNativeRender(opts, log = console.log, progress = () => {}) {
  // a page given by its URL is mirrored into a temporary root as it asks for its files (remote.mjs); a page on disk is read from its folder
  const isUrl = /^https?:\/\//i.test(opts.page);
  let pagePath = null, root = null, remotePage = null;
  if (!isUrl) {
    pagePath = path.resolve(opts.page);
    if (!fs.existsSync(pagePath)) throw new Error(`page not found: ${opts.page}`);
    root = path.resolve(opts.root ?? findRoot(path.dirname(pagePath)));
    if (!inside(root, pagePath)) throw new UsageError(`the page must be inside the root (${root}); use --root`);
  }
  const deadline = Date.now() + opts.timeout * 1000;
  const left = () => { if (Date.now() > deadline) throw new Error(`timed out after ${opts.timeout} s`); };
  const result = { page: isUrl ? opts.page : shown(pagePath), file: null, logs: [], problems: [], notes: [] };
  const t0 = Date.now();

  const choice = encodeChoice(opts);
  const { hardware } = choice;
  const deps = await findNativeDeps({ hardware, bitrate: Boolean(choice.videoBitrate) });
  if (!deps.ok) { result.problems.push(...deps.problems); return result; }
  if (isUrl) {
    try { remotePage = await openRemotePage(opts.page, { signal: AbortSignal.timeout(Math.max(1000, deadline - Date.now())) }); }
    catch (e) {
      if (e?.name === 'TimeoutError') throw new Error(`timed out after ${opts.timeout} s`);
      result.problems.push(String(e?.message ?? e)); return result;
    }
    ({ pagePath, root } = remotePage);
  }
  const notMovie = isUrl ? " (a URL must answer with the page's own HTML, not a share or preview page)" : '';
  const out = path.resolve(opts.out ?? path.basename(pagePath).replace(/\.[^.]+$/, '') + '.' + opts.format);
  const query = [remotePage?.query, opts.query].filter(Boolean).join('&');
  const audioFile = path.join(path.dirname(out), `.${path.basename(out)}.native-${process.pid}.f32`);
  const partial = path.join(path.dirname(out), `.${path.basename(out, path.extname(out))}.native-${process.pid}${path.extname(out)}`);

  // from here every way out goes through the finally below: the mirror, ffmpeg and the temporary files go, and what was put in place is put back
  let encoder = null, api = null, pixi = null, appInit = null, Movie = null, movieInit = null, movieRebuild = null, removeHooks = () => {};
  const cleanUp = () => {
    encoder?.kill();
    endVideos();                                   // the ffmpeg processes reading video layers, and their temporary copies
    remotePage?.close();                           // a URL page's mirror
    for (const f of [audioFile, partial]) { try { fs.rmSync(f, { force: true }); } catch { /* gone */ } }
  };
  // Ctrl-C or a kill, at any step (a download that never comes included): ffmpeg stopped and the temporary files removed, as at any other end
  const onSignal = (sig) => { cleanUp(); process.exit(sig === 'SIGINT' ? 130 : 143); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const closeMirror = () => remotePage?.close();
  process.once('exit', closeMirror);               // whatever way the process ends, the mirror goes with it (close is idempotent)
  // the page's failures reach its own listeners, as in a browser (the template's harness logs them); its console says nothing here: what
  // it warns reaches the harness and is printed as its own lines
  const fire = (type, init) => { const e = { type, ...init, preventDefault() {}, stopPropagation() {} }; globalThis.dispatchEvent(e); };
  const onRejection = (reason) => fire('unhandledrejection', { reason });
  const onException = (error) => fire('error', { message: error?.message ?? String(error), error });
  const realConsole = Object.fromEntries(CONSOLE.map((k) => [k, console[k]]));
  try {
    const page = readPage(fs.readFileSync(pagePath, 'utf8'));
    if (!page.moduleScripts.length && !page.classicScripts.length) { result.problems.push(`the page has no scripts, so no movie${notMovie}`); return result; }
    // a URL that is not a pixi-effects page (a share or preview page that wraps one) is said at once, not when the time runs out
    if (isUrl && !namesLibrary(page)) { result.problems.push(`the page does not load pixi-effects (no import-map line or script names it), so no movie${notMovie}`); return result; }

    const peUrl = resolveInstalled('pixi-effects');
    pixi = await import(resolveInstalled('pixi.js'));
    const pinned = pinnedVersions(page.importMap);
    const drawnWith = { 'pixi-effects': installedVersion(peUrl), 'pixi.js': pixi.VERSION };
    for (const name of ['pixi-effects', 'pixi.js']) {
      if (pinned[name] && drawnWith[name] && pinned[name] !== drawnWith[name]) result.notes.push(`this page pins ${name} ${pinned[name]}; it is drawn with ${drawnWith[name]} (native rendering uses the installed packages)`);
    }

    try { api = await installShim({ webgpu: deps.webgpu, canvas: deps.canvas, pixi, pageFile: pagePath, root, query, canvases: page.canvases, remote: remotePage?.remote ?? null, deadline }); }
    catch (e) { if (/^native rendering/.test(e?.message)) { result.problems.push(e.message); return result; } throw e; }
    globalThis.document.title = page.title;
    result.adapter = api.adapterLabel + (hardware ? `; ${HARDWARE_ENCODER}` : '') + (opts.antialias === false ? '; no antialiasing' : '') + (opts.x264Preset ? `; x264 ${opts.x264Preset}` : '');
    result.notes.push(...await registerPageFonts(page.stylesheets, page.inlineStyles, api));
    left();

    // every module of the page gets its address on the page origin and goes through the import map (hooks.mjs)
    const pageUrl = api.pageUrl.split('#')[0];
    const modules = page.moduleScripts.map((m, i) => (m.code !== undefined ? { url: `${pageUrl}#pe-module-${i}`, code: m.code } : { url: new URL(m.src, pageUrl).href }));
    removeHooks = installHooks({ root, pageUrl, importMap: page.importMap, inline: modules.filter((m) => m.code !== undefined).map((m) => [m.url, m.code]), remote: remotePage?.remote ?? null, deadline });

    // --no-antialias: the movie's renderer is made without it (the one pixi.js the library uses; put back at the end)
    appInit = pixi.Application.prototype.init;
    if (opts.antialias === false) pixi.Application.prototype.init = function (options = {}) { return appInit.call(this, { ...options, antialias: false }); };

    // what native cannot draw stops init (and a rebuild) with its sentence, before anything is drawn
    ({ Movie } = await import(peUrl));
    const init = movieInit = Movie.prototype.init, rebuild = movieRebuild = Movie.prototype.rebuild;
    const refuse = (found) => { if (found.length) throw new Error(found.join('; ')); };
    Movie.prototype.init = async function (options = {}) { refuse(refusals(options.composition)); await init.call(this, options); refuse(refusalsInTree(this._rootSequence)); };
    Movie.prototype.rebuild = async function (...args) { const r = await rebuild.apply(this, args); refuse(refusalsInTree(this._rootSequence)); return r; };

    process.on('unhandledRejection', onRejection);
    process.on('uncaughtException', onException);
    for (const k of CONSOLE) console[k] = () => {};
    const consoleLines = [];
    const nativeProblems = [];
    const lateModules = [];                        // a module of a URL page that did not come in time (the loader's 'timed out: …')
    fs.mkdirSync(path.dirname(out), { recursive: true });
    for (const s of page.classicScripts) {
      let code = s, filename = pagePath;
      if (typeof s !== 'string') {
        const url = new URL(s.src, pageUrl);
        if (url.origin === ORIGIN && !remotePage) {
          filename = path.join(root, decodedPath(url.pathname) ?? url.pathname);
          if (!inside(root, filename) || !fs.existsSync(filename)) { result.notes.push(`the page's script ${s.src} was not found (looked for ${filename}): a browser goes on without it too`); continue; }
          code = fs.readFileSync(filename, 'utf8');
        } else {
          // another site's script, or a URL page's own (its site through the mirror): the page's fetch, within the deadline
          const res = await globalThis.fetch(url.href).catch((e) => ({ ok: false, status: e.message }));
          left();
          if (!res.ok) { result.notes.push(`the page's script ${url.href} could not be loaded (${res.status}): a browser goes on without it too`); continue; }
          code = await res.text(); filename = url.href;
        }
      }
      try { vm.runInThisContext(code, { filename }); } catch (e) { onException(e); }
    }
    // module scripts start in document order and run as a browser runs them: one that fails or awaits does not hold the next
    for (const m of modules) {
      import(m.url).catch((e) => {
        const message = e?.message ?? String(e);
        if (/^timed out: /.test(message)) { lateModules.push(message.replace(/^timed out: /, '')); return; }
        // a module from the network: on a URL that is not the page's own (a share page loads its viewer so), that is the likelier reason
        if (/^native rendering/.test(message)) { nativeProblems.push(message + (/from the network/.test(message) ? notMovie : '')); return; }
        onException(e); consoleLines.push(`uncaught: ${message}`);
      });
    }

    for (const started = Date.now(); ;) {
      left();
      await sleep(100);
      const logs = globalThis.__logs ?? [];
      if (lateModules.length) {
        // at the deadline it is the render's timeout; before it, the module's own minute ran out
        if (Date.now() >= deadline - 2000) throw new Error(`timed out after ${opts.timeout} s`);
        nativeProblems.push(`${lateModules[0]} within a minute`);
      }
      if (globalThis.__ready === true || logs.some((l) => /^(init|uncaught)/.test(l)) || consoleLines.length || nativeProblems.length) break;
      if (Date.now() - started > 60000) break;
    }
    const m = globalThis.movie;
    const collect = () => { result.logs = [...new Set([...(globalThis.__logs ?? []), ...consoleLines])]; };
    collect();
    if (nativeProblems.length) { result.problems.push(...new Set(nativeProblems)); return result; }
    if (globalThis.__ready !== true || !m) {
      const lazy = [...new Set(result.logs.map(missingPackage).filter(Boolean))];
      if (lazy.length) result.problems.push(installLine(lazy));
      const initFailure = result.logs.find((l) => /^(init failed|init:|uncaught)/.test(String(l)));
      if (initFailure) result.problems.push(`the movie could not start: ${String(initFailure).replace(/^(init( failed)?:|uncaught:?)\s*/, '')}`);
      else result.problems.push(`the page did not become ready (window.__ready !== true${m ? '' : '; window.movie is missing'})${result.logs.length ? ': ' + result.logs[0] : ''}${notMovie}`);
      return result;
    }
    if (opts.vars.length || opts.size) {
      try { await applyToPage({ eval: async (expr) => (0, eval)(expr) }, opts.vars, opts.size); }
      catch (e) {
        // what native cannot draw, made by a variable: a refusal (exit 1), not a mistake in the command line
        if (/native rendering/.test(e?.message)) { result.problems.push(e.message.replace(/ \(while applying [^)]*\)$/, '')); return result; }
        throw e;
      }
      collect();
    }
    for (const family of fontFamilies(m.composition ?? m._composition)) {
      if (!api.GlobalFonts.has(family)) result.notes.push(`native rendering has no font file for "${family}": it falls back to a system font; give the font as an asset with a src`);
    }
    Object.assign(result, { duration: m.duration, frames: m.totalFrames, width: m.width, height: m.height, frameRate: m.frameRate });

    // the frames and the sound the export plan names, as movie.render() would take them
    const { quality } = choice;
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
      const odd = oddSides(renderer.canvas.width, renderer.canvas.height, plan.scale);
      if (odd) { result.problems.push(odd); return result; }
      await drawFrames(m, plan, async (pixels, format) => {
        left();
        encoder ??= spawnEncoder(ffmpegArgs({ format: 'mp4', width: renderer.canvas.width, height: renderer.canvas.height, frameRate: m.frameRate, pixFmt: format, scale: plan.scale, quality, videoBitrate: choice.videoBitrate, audioFile: plan.audio ? audioFile : null, sampleRate, frames, out: partial, hardware, x264Preset: opts.x264Preset ?? null }));
        await encoder.write(pixels);
      }, (done, total) => progress((done / total) * 100));
      await encoder.finish();
    }
    fs.renameSync(partial, out);
    result.file = out;
    result.bytes = fs.statSync(out).size;
    result.length = soundOnly ? Math.round(plan.audio.length / plan.audio.sampleRate * 10) / 10 : Math.round((plan.range.toFrame - plan.range.fromFrame) / m.frameRate * 10) / 10;
    result.seconds = Math.round((Date.now() - t0) / 100) / 10;
    collect();
    return result;
  } catch (e) {
    if (e instanceof UsageError || /^timed out/.test(e?.message)) throw e;
    result.problems.push(String(e?.message ?? e));
    return result;
  } finally {
    cleanUp();
    await api?.releaseGpu();
    for (const k of CONSOLE) console[k] = realConsole[k];
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('exit', closeMirror);
    process.off('unhandledRejection', onRejection);
    process.off('uncaughtException', onException);
    removeHooks();
    if (appInit) pixi.Application.prototype.init = appInit;
    if (movieInit) Object.assign(Movie.prototype, { init: movieInit, rebuild: movieRebuild });
  }
}
