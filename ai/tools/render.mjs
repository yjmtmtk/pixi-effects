#!/usr/bin/env node
/**
 * pixi-effects render — turn a composition page into a video file, headless, in ONE command.
 *
 *   node ai/tools/render.mjs my-video.html -o my-video.mp4        (or:  npx pixi-effects render my-video.html -o out.mp4)
 *
 * It starts a private static server and a private headless Chrome, opens the page, waits for `window.__ready === true`
 * (the contract of skills/pixi-effects/template.html), runs `movie.render()` in the page and streams the file to disk. Nothing is decoded or
 * reviewed: that is `pixi-effects check`'s job. Use this one to produce the file (a script, CI, a batch).
 *
 * Needs: Node >= 22 (built-in WebSocket), Chrome / Chromium installed (or CHROME_PATH / --chrome PATH). No npm dependencies.
 * Exit code: 0 = the file was written, 1 = the page or the render failed (no file), 2 = bad usage.
 *
 * Options: `pixi-effects render --help` lists every one (they are SPEC below, read by args.mjs as every command reads its line).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { findChrome, findRoot, serve, launchChrome, shown, sleep, LOAD_PRESENT, FORCE_WEBGL, wantsWebgl } from './check.mjs';
import { parseVar, parseSizes, applyToPage } from './varArgs.mjs';
import { readArgs, helpText, missing, exitWith, UsageError, nearest } from './args.mjs';

const FORMATS = ['mp4', 'webm', 'mov', 'mkv', 'wav', 'ogg', 'pdf'];
const SOUND_ONLY = ['wav', 'ogg'];
const QUALITIES = ['very-low', 'low', 'medium', 'high', 'very-high'];
const HARDWARE = ['prefer-hardware', 'prefer-software', 'no-preference'];

/** 'clip.WEBM' → 'webm'; no extension → null; any other extension is an error. */
export function formatFromPath(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (!ext) return null;
  if (!FORMATS.includes(ext)) throw new Error(`cannot tell the container from ".${ext}": use an output ending in mp4, webm, mov, mkv, wav, ogg or pdf (or --format)`);
  return ext;
}

/** The setting the file was made with, for the result line: `--quality` is relative to the picture (a flat one is small at 'high'), so the line says which one was used. */
export function qualityLabel(opts) {
  const hw = opts.hardware ? `, ${opts.hardware}` : '';
  if (opts.videoBitrate) return `video bitrate ${opts.videoBitrate}${hw}`;
  if (opts.draft && !opts.qualityGiven) return `draft: quality low${hw}`;
  return `quality ${opts.quality}${hw}`;
}

export function defaultOutput(page, format) {
  return path.resolve(path.basename(page).replace(/\.[^.]+$/, '') + '.' + format);
}

export const SPEC = {
  name: 'render',
  usage: '<page.html | https://…/page.html> [-o out.mp4] [options]',
  about: 'export the video: the page is drawn in a headless Chrome and the file streamed to disk (nothing is reviewed: that is pixi-effects check)',
  options: [
    { flag: '--out', short: '-o', value: 'FILE', help: 'the file to write (default ./<page name>.<format>; the container follows the extension)' },
    { flag: '--format', value: 'F', help: "mp4 webm mov mkv wav ogg pdf (wav / ogg: only the movie's sound; pdf: the deck, one page per page of a movie with stops)" },
    { flag: '--quality', value: 'Q', help: 'very-low low medium high very-high: video and audio bitrate (default high)' },
    { flag: '--range', value: 'A:B', help: 'only seconds A to B (2: runs to the end, :5 starts at the beginning)' },
    { flag: '--scene', value: 'NAME', help: "the span of a top-level layer: a movie's scene" },
    { flag: '--scale', value: 'S', help: 'output size, 0 < S <= 1: a smaller picture, a smaller file' },
    { flag: '--draft', help: 'for looking: half size, low quality, no motion blur (a --quality you give still wins)' },
    { flag: '--motion-blur', value: 'N', help: "2-64: each frame is drawn N times over the shutter and averaged (overrides the page's own motionBlur)" },
    { flag: '--shutter', value: 'F', help: 'with --motion-blur: how long the shutter is open, 0-1 of a frame (default 0.5)' },
    { flag: '--video-codec', value: 'C', help: 'avc hevc vp9 av1 vp8' },
    { flag: '--video-bitrate', value: 'B', help: 'a quality (very-low … very-high) or bits a second (8M, 800k)' },
    { flag: '--audio-codec', value: 'C', help: 'the audio codec (aac, opus, …)' },
    { flag: '--hardware', value: 'H', help: "prefer-hardware prefer-software no-preference: where the picture is encoded (with --native, prefer-hardware is ffmpeg's h264_videotoolbox on a Mac, a --quality on Apple silicon: less CPU, larger files; default libx264)" },
    { flag: '--no-antialias', help: 'with --native: draw without antialiasing (faster on a machine without a GPU; edges are harder)' },
    { flag: '--x264-preset', value: 'WORD', help: "with --native: libx264's speed (ultrafast … veryslow; default medium; veryfast is about as small and much faster on a few CPUs)" },
    { flag: '--all-stops', help: 'with a PDF: a page for every stop, not only the last of each page' },
    { flag: '--query', value: '"a=1&b=2"', help: 'added to the page address' },
    { flag: '--var', value: 'NAME=VALUE', help: 'a variable of the movie (repeatable)' },
    { flag: '--size', value: 'WxH', help: 'render at another size (one; check takes several)' },
    { flag: '--strict', help: 'exit 1 when the page logged a warning (the file is still written)' },
    { flag: '--quiet', help: 'no progress line' },
    { flag: '--webgl', help: 'draw with WebGL, as a browser without WebGPU does (PE_BACKEND=webgl does the same)' },
    { flag: '--timeout', value: 'SECONDS', help: 'give up after that long (default 900)' },
    { flag: '--root', value: 'DIR', help: 'the folder served (default: the nearest folder above the page with dist/)' },
    { flag: '--chrome', value: 'PATH', help: 'the Chrome / Chromium to use (or set CHROME_PATH)' },
    { flag: '--native', help: 'experimental: render without Chrome (Node + Dawn + ffmpeg; mp4, wav, ogg; video layers by ffmpeg; no glsl shaders; macOS, or Linux with Vulkan or Mesa lavapipe; the page may be its https URL; needs npm i -D webgpu @napi-rs/canvas and ffmpeg)' },
  ],
  renamed: { '--fail-on-warn': '--strict (the same word as in check: a warning, or anything it would only list, fails the run)' },
};
export const USAGE = helpText(SPEC);

/** libx264's presets, fastest first (`--x264-preset`). */
export const X264_PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'];

export function parseRenderArgs(argv) {
  const o = { native: false, antialias: true, x264Preset: null, range: null, scene: null, scale: null, draft: false, qualityGiven: false, page: null, out: null, format: null, quality: 'high', videoCodec: null, videoBitrate: null, audioCodec: null, hardware: null, allStops: false, motionBlur: null, shutter: null, query: null, vars: [], size: null, strict: false, quiet: false, timeout: 900, root: null, chrome: null };
  const r = readArgs(argv, SPEC);
  if (r.help) return { ...o, help: true };
  const bad = (m) => { throw new UsageError(`render: ${m}`); };
  for (const { flag: a, value: v } of r.options) {
    if (a === '--out') o.out = v;
    else if (a === '--format') {
      o.format = v.toLowerCase();
      if (!FORMATS.includes(o.format)) bad(`--format must be mp4, webm, mov, mkv, wav, ogg or pdf (got "${o.format}")`);
    } else if (a === '--quality') {
      o.qualityGiven = true;
      o.quality = v;
      if (!QUALITIES.includes(o.quality)) bad(`--quality must be very-low, low, medium, high or very-high (got "${o.quality}")`);
    } else if (a === '--video-bitrate') {
      o.videoBitrate = v;
      if (!/^(very-low|low|medium|high|very-high|\d+(\.\d+)?\s*[kKmM]?)$/.test(o.videoBitrate)) bad(`--video-bitrate must be a quality (very-low, low, medium, high, very-high) or bits a second (8000000, 8M, 800k), got "${o.videoBitrate}"`);
    } else if (a === '--video-codec') o.videoCodec = v;
    else if (a === '--hardware') {
      o.hardware = v;
      if (!HARDWARE.includes(v)) bad(`--hardware must be prefer-hardware, prefer-software or no-preference (got "${v}")`);
    }
    else if (a === '--audio-codec') o.audioCodec = v;
    else if (a === '--motion-blur') {
      o.motionBlur = Number(v);
      if (!(Number.isInteger(o.motionBlur) && o.motionBlur >= 2 && o.motionBlur <= 64)) bad(`--motion-blur must be a whole number of samples from 2 to 64 (got "${v}")`);
    } else if (a === '--shutter') {
      o.shutter = Number(v);
      if (!(o.shutter > 0 && o.shutter <= 1)) bad(`--shutter must be above 0 and at most 1 (0.5 is a 180° shutter), got "${v}"`);
    } else if (a === '--range') {
      const m = v.match(/^(\d+(?:\.\d+)?)?:(\d+(?:\.\d+)?)?$/);
      if (!m || (m[1] === undefined && m[2] === undefined)) bad(`--range must look like 2:5 (seconds; 2: runs to the end, :5 starts at the beginning), got "${v}"`);
      o.range = [m[1] === undefined ? null : Number(m[1]), m[2] === undefined ? null : Number(m[2])];
      if (o.range[0] !== null && o.range[1] !== null && !(o.range[0] < o.range[1])) bad(`--range ${v}: it must start before it ends (2:5 is seconds 2 to 5)`);
    } else if (a === '--scene') o.scene = v;
    else if (a === '--scale') {
      o.scale = Number(v);
      if (!(o.scale > 0 && o.scale <= 1)) bad(`--scale must be above 0 and at most 1 (0.5 is half size), got "${v}"`);
    } else if (a === '--draft') o.draft = true;
    else if (a === '--query') o.query = v.replace(/^\?/, '');
    else if (a === '--var') o.vars.push(parseVar(v));
    else if (a === '--size') {
      const sizes = parseSizes(v);
      if (sizes.length > 1) bad('render writes one file: one --size (1080x1920); check takes several');
      o.size = sizes[0];
    }
    else if (a === '--all-stops') o.allStops = true;
    else if (a === '--strict') o.strict = true;
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--webgl') o.webgl = true;
    else if (a === '--timeout') o.timeout = Math.max(10, Number(v) || 900);
    else if (a === '--root') o.root = v;
    else if (a === '--chrome') o.chrome = v;
    else if (a === '--native') o.native = true;
    else if (a === '--no-antialias') o.antialias = false;
    else if (a === '--x264-preset') {
      if (!X264_PRESETS.includes(v)) { const n = nearest(v, X264_PRESETS); bad(`--x264-preset ${v}: one of ${X264_PRESETS.join(' ')}${n ? ` (did you mean ${n}?)` : ''}`); }
      o.x264Preset = v;
    }
  }
  if (r.positional.length > 1) bad(`unexpected argument ${r.positional[1]} (one page at a time; a path with spaces needs quotes)`);
  o.page = r.positional[0] ?? null;
  if (o.page && /^https?:\/\//i.test(o.page)) {
    if (!o.native) bad('a page given by its URL renders only with --native (the Chrome render serves a folder: download the page, or add --native)');
    if (o.root) bad('--root is for a page on disk; a URL page is read from its own site');
  }
  try {
    if (o.shutter !== null && o.motionBlur === null) bad('--shutter goes with --motion-blur SAMPLES');
    if (o.allStops && o.format !== 'pdf' && !(o.out && formatFromPath(o.out) === 'pdf')) bad('--all-stops goes with a PDF (-o deck.pdf)');
    o.format ??= (o.out ? formatFromPath(o.out) : null) ?? 'mp4';
  } catch (e) { throw e instanceof UsageError ? e : new UsageError(`render: ${e.message}`); }
  if (o.range && o.scene !== null) bad('--range and --scene cannot be used together: a scene is a range');
  if (SOUND_ONLY.includes(o.format) && (o.scale !== null || o.draft || o.motionBlur !== null || o.videoCodec || o.videoBitrate || o.hardware)) bad(`--scale, --draft, --motion-blur, --video-codec, --video-bitrate and --hardware are for a picture: ${o.format} writes only the sound`);
  if (o.format === 'pdf' && (o.range || o.scene !== null || o.scale !== null || o.draft || o.hardware)) bad('--range, --scene, --scale, --draft and --hardware are not for a PDF (a PDF is the pages of a deck)');
  if (!o.native) {
    if (!o.antialias) bad("--no-antialias is for --native (Chrome's export draws as the browser does)");
    if (o.x264Preset) bad("--x264-preset is for --native (Chrome's export has its own encoder)");
  }
  if (SOUND_ONLY.includes(o.format) && (!o.antialias || o.x264Preset)) bad('--no-antialias and --x264-preset are for a picture (a wav or ogg is only the sound)');
  if (o.x264Preset && o.hardware === 'prefer-hardware') bad('--x264-preset is for libx264; --hardware prefer-hardware encodes with VideoToolbox');
  if (o.native) {
    const chrome = (what) => bad(`${what} is for the Chrome render (without --native): native rendering writes mp4, wav and ogg`);
    if (!['mp4', 'wav', 'ogg'].includes(o.format)) chrome(`${o.format}`);
    if (o.webgl) chrome('--webgl');
    if (o.chrome) chrome('--chrome');
    if (o.allStops) chrome('--all-stops');
    if (o.videoCodec && !['avc', 'h264'].includes(o.videoCodec.toLowerCase())) chrome(`--video-codec ${o.videoCodec} (native encodes H.264: avc)`);
    const audioCodec = { mp4: 'aac', ogg: 'opus', wav: 'pcm-s16' }[o.format];
    if (o.audioCodec && o.audioCodec.toLowerCase() !== audioCodec) chrome(`--audio-codec ${o.audioCodec} (native writes ${audioCodec} in ${o.format})`);
  }
  return o;
}

const UPLOAD = '/__pixi_effects_out';
const kb = n => (n >= 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The page's side: render, and PUT the Blob to our server (so a long video never goes through base64). */
const renderScript = (format, quality, videoCodec, audioCodec, motionBlur, shutter, allStops, part = {}, videoBitrate = null) => `(() => {
  window.__r = { state: 'running', progress: 0 };
  movie.on('renderprogress', e => { window.__r.progress = Math.round(e.progress * 100); });
  (async () => {
    try {
      const video = { ${[videoBitrate ? `bitrate: ${JSON.stringify(/^\d+(\.\d+)?$/.test(videoBitrate) ? Number(videoBitrate) : videoBitrate)}` : part.draft && !part.qualityGiven ? null : `bitrate: ${JSON.stringify(quality)}`, videoCodec ? `codec: ${JSON.stringify(videoCodec)}` : null, part.hardware ? `hardware: ${JSON.stringify(part.hardware)}` : null].filter(Boolean).join(', ')} };
      const audio = { bitrate: ${JSON.stringify(quality)}${audioCodec ? `, codec: ${JSON.stringify(audioCodec)}` : ''} };
      const blob = ${JSON.stringify(format)} === 'pdf'
        ? await (${LOAD_PRESENT}).catch(e => { throw new Error('a PDF needs pixi-effects/present in the page (add "pixi-effects/present": ".../dist/present.js" to its import map, from the same version as the library): ' + ((e && e.message) || e)); }).then(p => p.exportPDF(movie, { which: ${allStops ? "'stops'" : "'pages'"}, title: document.title }))
        : await movie.render({ format: ${JSON.stringify(format)}, ${SOUND_ONLY.includes(format) ? '' : 'video, '}audio${part.range ? `, range: [${part.range[0] ?? 0}, ${part.range[1] ?? 'movie.duration'}]` : ''}${part.scene ? `, scene: ${JSON.stringify(part.scene)}` : ''}${part.scale ? `, scale: ${part.scale}` : ''}${part.draft ? ', draft: true' : ''}${motionBlur ? `, motionBlur: { samples: ${motionBlur}${shutter ? `, shutter: ${shutter}` : ''} }` : ''} });
      const res = await fetch(${JSON.stringify(UPLOAD)}, { method: 'PUT', body: blob });
      if (!res.ok) throw new Error('could not hand the file to the command (' + res.status + ')');
      // how long the FILE is (a range or a scene is shorter than the movie): ask a media element, which reads the metadata of what was written; null when it cannot
      let length = null;
      try {
        if (${JSON.stringify(format)} !== 'pdf') {
          const el = document.createElement(${SOUND_ONLY.includes(format) ? "'audio'" : "'video'"}); el.preload = 'metadata'; el.muted = true; el.src = URL.createObjectURL(blob);
          length = await new Promise(res => { el.onloadedmetadata = () => res(Number.isFinite(el.duration) ? Math.round(el.duration * 10) / 10 : null); el.onerror = () => res(null); setTimeout(() => res(null), 5000); });
          URL.revokeObjectURL(el.src);
        }
      } catch { /* the length stays unknown: the command falls back to the movie's */ }
      window.__r = { state: 'done', bytes: blob.size, type: blob.type, length };
    } catch (e) { window.__r = { state: 'error', message: String((e && e.message) || e) }; }
  })();
  return 0;
})()`;

/** The script the Chrome render runs in the page, from the parsed command (what the tests read: every option reaches movie.render). */
// Chrome's H.264 encoder takes about 4 s to start its constant-quality mode, once per browser (src/core/encoderWarmup.ts):
// one 16 × 16 frame at the page's first line starts it while the page loads. The same as the library's warmH264Encoder, which then does nothing.
const WARM_ENCODER = `(() => { if (typeof VideoEncoder === 'undefined' || window !== window.top || globalThis.__pixiEffectsEncoderWarm) return;
  globalThis.__pixiEffectsEncoderWarm = new Promise((done) => { let enc = null; const close = () => { try { enc && enc.close(); } catch (e) {} done(); };
    try { const c = new OffscreenCanvas(16, 16); const g = c.getContext('2d'); if (g) g.fillRect(0, 0, 16, 16);
      enc = new VideoEncoder({ output: () => {}, error: () => {} });
      enc.configure({ codec: 'avc1.42001f', width: 16, height: 16, framerate: 30, bitrateMode: 'quantizer' });
      const f = new VideoFrame(c, { timestamp: 0 }); try { enc.encode(f, { keyFrame: true, avc: { quantizer: 30 } }); } finally { f.close(); }
      enc.flush().then(close, close); } catch (e) { close(); } }); })();`;
/** The warm-up script for a Chrome render that will use that mode (H.264 at a quality word, not the software encoder), else null. */
export const warmScript = (opts) => {
  if (opts.native || !['mp4', 'mov'].includes(opts.format)) return null;
  if (opts.videoCodec && opts.videoCodec !== 'avc') return null;
  if (opts.hardware === 'prefer-software') return null;
  if (opts.videoBitrate && !/^(very-low|low|medium|high|very-high)$/.test(opts.videoBitrate)) return null;
  return WARM_ENCODER;
};

export const chromeRenderScript = (opts) => renderScript(opts.format, opts.quality, opts.videoCodec, opts.audioCodec, opts.motionBlur, opts.shutter, opts.allStops,
  { range: opts.range, scene: opts.scene, scale: opts.scale, draft: opts.draft, qualityGiven: opts.qualityGiven, hardware: opts.hardware }, opts.videoBitrate);

/** The length to print: the file's own (read in the page); when that could not be read, the range asked for, and only then the whole movie's. */
export function fileSeconds(r, opts) {
  if (r.length != null) return r.length;
  if (opts.range && r.duration != null) return Math.round(((opts.range[1] ?? r.duration) - (opts.range[0] ?? 0)) * 10) / 10;
  return r.duration;
}

/**
 * The progress of a render. A terminal gets one line that is rewritten; a command whose stderr is not a terminal (an agent, a script, CI) used to get NOTHING,
 * so a render that took minutes (a heavy shader, a busy GPU) looked hung: it gets a line at once and then one every `every` ms. `--quiet` gets none.
 */
export function makeProgress({ quiet = false, isTTY = false, write, now = Date.now, every = 15000 }) {
  if (quiet) return () => {};
  let last = -1, start = null, lastAt = 0;
  return p => {
    const pct = Math.min(100, Math.round(p));
    if (isTTY) { if (pct !== last) { last = pct; write(`\rrendering ${pct}%`); } return; }
    const t = now();
    if (start === null) { start = t; lastAt = t; write(`rendering ${pct}%\n`); return; }
    if (t - lastAt >= every) { lastAt = t; write(`rendering ${pct}% (${Math.round((t - start) / 1000)} s)\n`); }
  };
}

/** The real bitrate of a written file, and a sentence when `--video-bitrate` asked for far more than the encoder spent (55M gave 17.8 Mbps on a mostly black picture: it is not a target). */
export function bitrateLine(bytes, seconds, asked) {
  const mbps = seconds > 0 ? Math.round(bytes * 8 / seconds / 1e5) / 10 : null;
  let note = '';
  const m = typeof asked === 'string' ? asked.trim().match(/^(\d+(?:\.\d+)?)\s*([kKmM]?)$/) : null;
  if (m && mbps !== null) {
    const askedMbps = Number(m[1]) * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] ?? 1) / 1e6;
    if (askedMbps > 0 && mbps < askedMbps * 0.5) note = `asked ${asked}, got ${mbps} Mbps: the encoder used fewer bits than asked (a quiet or mostly black picture needs fewer; grain and fine detail need more). Read the real rate with probe, and ask for more if a platform needs it`;
  }
  return { mbps, note };
}

export async function runRender(opts, log = console.log, progress = () => {}) {
  const pagePath = path.resolve(opts.page);
  if (!fs.existsSync(pagePath)) throw new Error(`page not found: ${opts.page}`);
  const out = path.resolve(opts.out ?? defaultOutput(pagePath, opts.format));
  const chrome = opts.chrome ?? findChrome();
  if (!chrome) throw new Error('Chrome / Chromium not found: install it, or set CHROME_PATH=/path/to/chrome (or --chrome PATH)');
  const root = path.resolve(opts.root ?? findRoot(path.dirname(pagePath)));
  if (!pagePath.startsWith(root)) throw new UsageError(`the page must be inside the server root (${root}); use --root`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const part = out + '.part';
  const deadline = Date.now() + opts.timeout * 1000;
  const left = () => { if (Date.now() > deadline) throw new Error(`timed out after ${opts.timeout} s`); };

  let written = 0;
  const upload = (req, res) => {
    if (req.method !== 'PUT' || !req.url.startsWith(UPLOAD)) return false;
    const ws = fs.createWriteStream(part);
    req.pipe(ws);
    ws.on('finish', () => { written = ws.bytesWritten; res.writeHead(204).end(); });
    ws.on('error', () => res.writeHead(500).end());
    return true;
  };

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixi-effects-render-'));
  const { server, port } = await serve(root, upload);
  let chromeProc = null;
  const result = { page: shown(pagePath), file: null, logs: [], problems: [] };
  try {
    const { proc, cdp } = await launchChrome(chrome, userDataDir);
    chromeProc = proc;
    const consoleLines = [];
    cdp.on(m => { if (m.method === 'Runtime.exceptionThrown') consoleLines.push(`uncaught: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`); });
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    const url = `http://127.0.0.1:${port}/${path.relative(root, pagePath).split(path.sep).join('/')}${opts.query ? '?' + opts.query : ''}`;
    if (wantsWebgl(opts)) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: FORCE_WEBGL });
    const warm = warmScript(opts);
    if (warm) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: warm });
    const t0 = Date.now();
    await cdp.send('Page.navigate', { url });

    let info = null;
    for (;;) {
      left();
      await sleep(300);
      try {
        const ready = await cdp.eval('window.__ready === true');
        info = await cdp.eval(`(() => { const m = window.movie; return { hasMovie: !!m, logs: window.__logs || [], duration: m && m.duration, totalFrames: m && m.totalFrames, width: m && m.width, height: m && m.height, frameRate: m && m.frameRate }; })()`);
        if (ready || (info.logs || []).some(l => /^(init|uncaught)/.test(l)) || consoleLines.length) break;
      } catch { /* the page is still loading */ }
      if (Date.now() - t0 > 60000) break;
    }
    const ready = await cdp.eval('window.__ready === true').catch(() => false);
    result.logs = [...new Set([...(info?.logs ?? []), ...consoleLines])];
    if (!ready || !info?.hasMovie) {
      const initFailure = result.logs.find(l => /^(init failed|init:|uncaught)/.test(String(l)));          // both ways pages write it (the template: 'init failed:')
      if (initFailure) result.problems.push(`the movie could not start: ${String(initFailure).replace(/^(init( failed)?:|uncaught:?)\s*/, '')}`);
      else result.problems.push(`the page did not become ready (window.__ready !== true${info?.hasMovie ? '' : '; window.movie is missing'})${result.logs.length ? ': ' + result.logs[0] : ''}`);
      return result;
    }
    // --var / --size: the page is built again with them before anything is drawn
    if (opts.vars.length || opts.size) {
      await applyToPage(cdp, opts.vars, opts.size);
      info = await cdp.eval(`(() => { const m = window.movie; return { logs: window.__logs || [], duration: m.duration, totalFrames: m.totalFrames, width: m.width, height: m.height, frameRate: m.frameRate }; })()`);
      result.logs = [...new Set([...info.logs, ...consoleLines])];
    }
    Object.assign(result, { duration: info.duration, frames: info.totalFrames, width: info.width, height: info.height, frameRate: info.frameRate });

    await cdp.eval(chromeRenderScript(opts));
    let state;
    for (;;) {
      left();
      await sleep(400);
      const r = await cdp.eval('window.__r');
      state = r.state;
      progress(r.progress ?? 0);
      if (state !== 'running') { result.render = r; break; }
    }
    result.logs = [...new Set([...result.logs, ...(await cdp.eval('window.__logs || []').catch(() => []))])];
    if (state === 'error') { result.problems.push(`render failed: ${result.render.message}`); return result; }
    if (!written) { result.problems.push('the render finished but no file reached the command'); return result; }
    fs.renameSync(part, out);
    result.file = out;
    result.bytes = written;
    result.length = result.render?.length ?? null;                   // the file's own length; a range or a scene is not the whole movie
    result.seconds = Math.round((Date.now() - t0) / 100) / 10;
    return result;
  } finally {
    try { chromeProc?.kill(); } catch { /* already gone */ }
    server.close();
    await sleep(200);
    try { fs.rmSync(part, { force: true }); } catch { /* nothing to clean */ }
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* chrome may still hold files */ }
  }
}

// ───────────────────────────── CLI ─────────────────────────────

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {   // the real path: npm starts a bin through a symlink
  try {
    if (typeof WebSocket === 'undefined') throw new Error('Node >= 22 is needed (built-in WebSocket)');
    const opts = parseRenderArgs(process.argv.slice(2));
    if (opts.help) { console.log(USAGE); process.exit(0); }
    if (!opts.page) throw missing(SPEC, 'the page to render: pixi-effects render my-video.html -o my-video.mp4');
    const progress = makeProgress({ quiet: opts.quiet, isTTY: !!process.stderr.isTTY, write: s => process.stderr.write(s) });
    const r = opts.native
      ? await (await import('./native/run.mjs')).runNativeRender(opts, console.log, progress)      // (loaded only here: the Chrome path needs none of it)
      : await runRender(opts, console.log, progress);
    if (!opts.quiet && process.stderr.isTTY) process.stderr.write('\r              \r');
    for (const w of r.notes ?? []) console.error(`note: ${w}`);
    for (const w of r.logs) console.error(`page: ${w.length > 300 ? w.slice(0, 297) + '…' : w}`);
    if (r.problems.length || !r.file) {
      console.error(`pixi-effects render failed: ${r.problems.join('; ') || 'no file written'}`);
      process.exit(1);
    }
    const picture = !SOUND_ONLY.includes(opts.format) && opts.format !== 'pdf';
    const rate = picture ? bitrateLine(r.bytes, fileSeconds(r, opts), opts.videoBitrate) : { mbps: null, note: '' };
    console.log(`${shown(r.file)}  ${kb(r.bytes)} · ${fileSeconds(r, opts)} s${rate.mbps !== null ? ` · ${rate.mbps} Mbps (${qualityLabel(opts)})` : ''} · ${SOUND_ONLY.includes(opts.format) ? 'sound only' : `${r.width}×${r.height} @ ${r.frameRate} fps`} · ${opts.format} · rendered in ${r.seconds} s${r.adapter ? ` · native (Dawn ${r.adapter})` : ''}`);
    if (rate.note) console.error(`note: ${rate.note}`);
    process.exit(opts.strict && r.logs.length ? 1 : 0);
  } catch (e) {
    exitWith(e, 'render');
  }
}
