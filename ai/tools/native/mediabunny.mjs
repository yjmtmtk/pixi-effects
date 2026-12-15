/**
 * What `mediabunny` is under `render --native`: the module hooks give this file for the bare name, to the library's own `import('mediabunny')`
 * too. It does the few things the library asks of mediabunny to play a `video` layer (src/core/AssetLoader.ts, src/core/FrameCache.ts),
 * with ffprobe and ffmpeg: open the file, its primary video and audio track, the sound as a WAV, and the frames, one at a time or as a pass.
 *
 * What Chrome's export does, kept here (measured 2026-12-15): a frame's time is the file's own presentation time (a file that starts late
 * has no frame before its start); a layer draws the frame that starts at or before its time; the picture is the coded one, not turned by
 * a phone's rotation; non-square pixels are scaled to the display width; a file that does not say its colour matrix is BT.709. A frame is a canvas of the page (the napi canvas the shim gives),
 * with `displayWidth`, `displayHeight`, `allocationSize()` and `close()`, which `drawImage` takes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';

const EPS = 1e-6;
/** ffprobe's colour space names → the matrix ffmpeg's scale filter reads the picture by. */
const MATRIX = { bt709: 'bt709', bt470bg: 'bt601', smpte170m: 'bt601', bt2020nc: 'bt2020', bt2020c: 'bt2020', smpte240m: 'smpte240m', fcc: 'fcc' };
const live = new Set();
let tempDir = null;
let exitHooked = false;

/** How many ffmpeg processes are reading frames now (for tests). */
export function liveProcesses() { return live.size; }

/** End every ffmpeg this module started and remove its temporary files: the run calls it at its end (done, failed or Ctrl-C). */
export function endAll() {
  for (const p of live) { try { p.kill('SIGKILL'); } catch { /* gone */ } }
  live.clear();
  if (tempDir) { fs.rmSync(tempDir, { recursive: true, force: true }); tempDir = null; }
}

/** ffprobe's JSON for `file`; what it cannot read is said without the temporary path (the page's asset is what the reader knows). */
const ffprobe = (file, args) => new Promise((resolve, reject) => {
  execFile('ffprobe', ['-v', 'error', ...args, '-of', 'json', file], { maxBuffer: 1 << 28 }, (err, stdout, stderr) => {
    if (!err) { resolve(JSON.parse(stdout)); return; }
    const why = String(stderr || err.message).trim().split('\n').pop().split(`${file}: `).join('').replaceAll(file, 'the file');
    reject(new Error(`the video could not be read by ffprobe (${why || 'no reason given'})`));
  });
});
let copies = 0;

/** The Blob as a file ffmpeg can seek in: written once to this run's temporary folder (removed by endAll, or when the process exits). */
async function fileOf(blob) {
  if (!tempDir) {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-native-video-'));
    if (!exitHooked) { exitHooked = true; process.once('exit', () => { if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true }); }); }
  }
  const file = path.join(tempDir, `v${copies++}`);            // a number taken at once: videos loaded together each get their own
  const out = fs.createWriteStream(file);
  for await (const chunk of blob.stream()) if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
  await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  return file;
}

const ratio = (s) => { const [n, d] = String(s ?? '').split(/[/:]/).map(Number); return n > 0 && d > 0 ? n / d : null; };

/**
 * The first stream of a kind, from ffprobe: its packets' times in seconds (presentation order), the times of its key frames (where a
 * decode can start) and its end. A packet an edit list cuts (flag D) is decoded but never shown: it is not a frame; a key frame among them
 * is still a place to start.
 */
async function probeStream(file, kind) {
  const info = await ffprobe(file, ['-select_streams', `${kind}:0`, '-show_streams', '-show_entries', 'packet=pts,duration,flags']);
  const s = info.streams?.[0];
  if (!s) return null;
  const tb = ratio(s.time_base) ?? 1 / 90000;
  const packets = (info.packets ?? []).filter((p) => p.pts !== undefined && p.pts !== 'N/A')
    .map((p) => ({ t: Number(p.pts) * tb, d: Number(p.duration ?? 0) * tb, key: /K/.test(p.flags ?? ''), cut: /D/.test(p.flags ?? '') }))
    .sort((a, b) => a.t - b.t);
  const shown = packets.filter((p) => !p.cut);
  const last = shown[shown.length - 1];
  return { stream: s, times: shown.map((p) => p.t), keys: packets.filter((p) => p.key).map((p) => p.t), end: last ? last.t + last.d : Number(s.duration ?? 0) };
}

export const ALL_FORMATS = [];
export class BlobSource { constructor(blob) { this.blob = blob; } }
export class WavOutputFormat {}
export class BufferTarget { constructor() { this.buffer = null; } }

export class Input {
  constructor({ source }) { this._blob = source?.blob; this._file = null; }
  _path() { return (this._file ??= fileOf(this._blob)); }
  async _start() {
    const file = await this._path();
    const fmt = await ffprobe(file, ['-show_entries', 'format=start_time']);
    return Number(fmt.format?.start_time ?? 0) || 0;
  }
  async getPrimaryVideoTrack() {
    const file = await this._path();
    const v = await probeStream(file, 'v');
    return v && v.times.length ? new VideoTrack(this, file, v) : null;
  }
  async getPrimaryAudioTrack() {
    const file = await this._path();
    const a = await probeStream(file, 'a');
    return a ? new AudioTrack(file, a) : null;
  }
}

class VideoTrack {
  constructor(input, file, probe) {
    this.input = input; this.file = file; this.times = probe.times; this.keys = probe.keys; this._end = probe.end;
    const s = probe.stream;
    const sar = ratio(s.sample_aspect_ratio) ?? 1;
    this.codedWidth = s.width; this.codedHeight = s.height;
    this.displayWidth = Math.max(1, Math.round(s.width * sar)); this.displayHeight = s.height;
    // the colour matrix and range the file says; a file that says none is read as BT.709 and limited range, as Chrome reads it (measured
    // 2026-12-15: every size but 640 × 360, which Chrome's hardware decoder reads as BT.601)
    this.matrix = MATRIX[s.color_space] ?? 'bt709';
    this.range = s.color_range === 'pc' || s.color_range === 'jpeg' || /^yuvj/.test(s.pix_fmt ?? '') ? 'full' : 'limited';
  }
  async canDecode() { return true; }
  async computeDuration() { return this._end; }
}

class AudioTrack {
  constructor(file, probe) { this.file = file; this._end = probe.end; }
  async computeDuration() { return this._end; }
}

/** Mediabunny's writer. Under --native only the sound of a video is converted (to a WAV, by Conversion); the file is written by ffmpeg. */
export class Output {
  constructor({ format, target } = {}) { this.format = format; this.target = target; }
  #refuse() { throw new Error("native rendering writes the file with ffmpeg: mediabunny's Output (an export from the page) is not available under --native"); }
  addVideoTrack() { this.#refuse(); }
  addAudioTrack() { this.#refuse(); }
  start() { this.#refuse(); }
  finalize() { this.#refuse(); }
}

export class Conversion {
  constructor(input, output) { this.input = input; this.output = output; }
  static async init({ input, output }) {
    if (!(output?.format instanceof WavOutputFormat) || !(output.target instanceof BufferTarget)) {
      throw new Error("native rendering converts only a video's sound (to a WAV): mediabunny's Conversion is not available for anything else under --native");
    }
    return new Conversion(input, output);
  }
  async execute() {
    const file = await this.input._path();
    const wav = await new Promise((resolve, reject) => {
      const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:a:0', '-vn', '-c:a', 'pcm_f32le', '-f', 'wav', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
      live.add(p);
      const chunks = []; let err = '';
      p.stdout.on('data', (c) => chunks.push(c));
      p.stderr.on('data', (d) => { err = (err + d).slice(-800); });
      p.on('error', (e) => { live.delete(p); reject(e); });
      p.on('close', (code) => (live.delete(p), code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg could not read the sound of the video: ${err.trim() || `exit ${code}`}`))));
    });
    // ffmpeg writes the RIFF sizes as unknown (0xFFFFFFFF) on a pipe: set them, as a file's header has them
    wav.writeUInt32LE(wav.length - 8, 4);
    const data = wav.indexOf('data', 12);
    if (data > 0) wav.writeUInt32LE(wav.length - data - 8, data + 4);
    this.output.target.buffer = wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.length);
  }
}

// ── frames

const pool = new Map();   // canvases of a size, given back by close(): a pass makes no new canvas once it runs

/** A frame of the page: a canvas holding the RGBA bytes ffmpeg wrote. */
function frameOf(rgba, w, h) {
  const key = `${w}x${h}`;
  const c = pool.get(key)?.pop() ?? globalThis.document.createElement('canvas');
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  c.getContext('2d').putImageData(new globalThis.ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), w, h), 0, 0);
  let open = true;
  Object.assign(c, {
    displayWidth: w, displayHeight: h, codedWidth: w, codedHeight: h,
    allocationSize: () => w * h * 4,
    close: () => { if (!open) return; open = false; const list = pool.get(key) ?? []; if (list.length < 8) list.push(c); pool.set(key, list); },
  });
  return c;
}

/** Frames of exactly `size` bytes from ffmpeg's output, one per call; null at the end. */
function reader(stream, size) {
  let chunks = [], have = 0, ended = false, waiting = null;
  const wake = () => { if (waiting && (have >= size || ended)) { const w = waiting; waiting = null; w(); } };
  stream.on('data', (d) => { chunks.push(d); have += d.length; if (have >= size * 2) stream.pause(); wake(); });
  stream.on('end', () => { ended = true; wake(); });
  stream.on('error', () => { ended = true; wake(); });
  return async () => {
    if (have < size && !ended) await new Promise((r) => { waiting = r; });
    if (have < size) return null;
    const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
    const frame = Buffer.from(all.subarray(0, size));
    chunks = all.length > size ? [all.subarray(size)] : []; have -= size;
    if (have < size * 2) stream.resume();
    return frame;
  };
}

/**
 * The presentation times (seconds) of the frames ffmpeg writes, in order, from its showinfo lines on stderr (each line comes before its
 * frame's bytes); the other warnings and errors are kept for a message.
 */
function frameTimes(stream) {
  let text = '', base = null, ended = false, waiting = null, err = '';
  const queue = [];
  const wake = () => { if (waiting && (queue.length || ended)) { const w = waiting; waiting = null; w(); } };
  const line = (l) => {
    const config = /\[Parsed_showinfo_\d+ @ [^\]]+\] \[info\] config in time_base: (\d+)\/(\d+)/.exec(l);
    if (config) { base = Number(config[1]) / Number(config[2]); return; }
    const frame = /\[Parsed_showinfo_\d+ @ [^\]]+\] \[info\] n:\s*\d+ pts:\s*(-?\d+)/.exec(l);
    if (frame) { queue.push(Number(frame[1]) * base); return; }
    if (/\[(warning|error|fatal|panic)\]/.test(l)) err = `${err}${l.replace(/^(\[[^\]]+ @ [^\]]+\] )?\[\w+\] /, '')}\n`.slice(-800);
  };
  stream.setEncoding('utf8');
  stream.on('data', (d) => { text += d; const lines = text.split(/\r?\n/); text = lines.pop(); lines.forEach(line); wake(); });
  stream.on('end', () => { if (text) line(text); ended = true; wake(); });
  stream.on('error', () => { ended = true; wake(); });
  return {
    next: async () => { if (!queue.length && !ended) await new Promise((r) => { waiting = r; }); return queue.length ? queue.shift() : null; },
    error: () => err.trim(),
  };
}

export class VideoSampleSink {
  constructor(track) { this.track = track; this._start = null; }

  /** The index of the frame that covers `time` (the last that starts at or before it); -1 before the first. */
  _covering(time) {
    const t = this.track.times;
    let lo = 0, hi = t.length - 1, k = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (t[m] <= time + EPS) { k = m; lo = m + 1; } else hi = m - 1; }
    return k;
  }

  /**
   * One ffmpeg that writes the frames from frame `k` on (`count` of them, or to the end), and a function that reads the next frame and
   * its index. It starts decoding at a key frame (`back` key frames before the last one at or before frame k; past the first, at the
   * file's start) and drops the frames before frame k by their times, so a frame is known by its own time, never by counting: an open
   * GOP's leading frames, which the decoder drops when it starts at their key frame, and a frame it cannot decode do not shift the others.
   */
  async _open(k, count, back = 0) {
    const tr = this.track;
    this._start ??= tr.input._start();
    const fileStart = await this._start;
    const w = tr.displayWidth, h = tr.displayHeight;
    let j = -1;
    for (let i = 0; i < tr.keys.length && tr.keys[i] <= tr.times[k] + EPS; i++) j = i;
    const key = j - back >= 0 ? tr.keys[j - back] : null;
    // a fast seek lands on a key frame at or before the time (it may land later: the caller then starts one key frame earlier)
    const at = key === null ? 0 : key - fileStart - 0.0005;
    const from = tr.times[k] - EPS;
    const args = ['-hide_banner', '-loglevel', 'level+info', '-nostats', '-noautorotate', ...(at > 0 ? ['-noaccurate_seek', '-ss', at.toFixed(6)] : []),
      '-copyts', '-i', tr.file, '-map', '0:v:0', '-an', '-sn', '-fps_mode', 'passthrough', ...(count ? ['-frames:v', String(count)] : []),
      '-vf', `select=gte(t\\,${from.toFixed(9)}),showinfo,scale=${w}:${h}:flags=bicubic:in_color_matrix=${tr.matrix}:in_range=${tr.range},format=rgba`,
      '-f', 'rawvideo', 'pipe:1'];
    const p = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    live.add(p);
    const times = frameTimes(p.stderr);
    const exited = new Promise((r) => { p.on('close', (code) => { live.delete(p); r({ code, err: times.error() }); }); p.on('error', (e) => { live.delete(p); r({ code: -1, err: e.message }); }); });
    const bytes = reader(p.stdout, w * h * 4);
    const next = async () => {
      const rgba = await bytes();
      if (!rgba) return null;
      const t = await times.next();
      return { rgba, index: t === null ? -1 : this._covering(t) };
    };
    const end = () => { if (live.has(p)) { live.delete(p); p.kill('SIGKILL'); } };
    return { next, exited, end, w, h, fromStart: key === null };
  }

  /** A pass from frame k whose first frame is frame k when it can be decoded: when the seek landed after it, one key frame earlier. */
  async _passFrom(k, count) {
    for (let back = 0; ; back++) {
      const pass = await this._open(k, count, back);
      const first = await pass.next();
      if (!first || first.index <= k || pass.fromStart) return { pass, first };
      pass.end();
    }
  }

  _sample(k, rgba, w, h) {
    return { timestamp: this.track.times[k], duration: (this.track.times[k + 1] ?? this.track._end) - this.track.times[k], toVideoFrame: () => frameOf(rgba, w, h), close() {} };
  }

  /** The frame that covers `time`; null before the first. */
  async getSample(time) {
    const k = this._covering(time);
    if (k < 0) return null;
    const { pass, first } = await this._passFrom(k, 1);
    try {
      if (!first) { const { code, err } = await pass.exited; throw new Error(`ffmpeg could not decode the video at ${time} s: ${err || `exit ${code}`}`); }
      return this._sample(Math.max(k, first.index), first.rgba, pass.w, pass.h);
    } finally { pass.end(); }
  }

  /** The frames in order, from the one that covers `start` (the first frame when `start` is before it). */
  async *samples(start = 0) {
    const k0 = Math.max(0, this._covering(start));
    const { pass, first } = await this._passFrom(k0);
    try {
      for (let frame = first; ; frame = await pass.next()) {
        if (!frame) {
          const { code, err } = await pass.exited;
          if (code !== 0 && code !== null) throw new Error(`ffmpeg failed while decoding the video from ${this.track.times[k0]} s: ${err || `exit ${code}`}`);
          return;                              // the file is a little shorter than its packets said
        }
        yield this._sample(Math.max(k0, frame.index), frame.rgba, pass.w, pass.h);
      }
    } finally { pass.end(); }
  }
}
