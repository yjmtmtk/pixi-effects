/**
 * Web Audio for Node, as much as pixi-effects' own sound needs and no more. The movie mixes its sound offline before the first frame
 * (`src/core/AudioMixer.ts`): buffers, buffer sources (`start(when, offset)`, `stop`, `loop`), gains automated with `setValueAtTime` and
 * `linearRampToValueAtTime`, and `startRendering`. Sound files are decoded by ffmpeg. With these classes installed as the globals, the
 * library's mix, loudness and limiter run unchanged in Node, so a natively rendered file carries the sound Chrome's export carries.
 * Nothing here plays: an `AudioContext` only decodes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';

export class NodeAudioBuffer {
  constructor({ numberOfChannels = 1, length, sampleRate }) {
    if (!(length >= 0) || !(sampleRate > 0)) throw new RangeError(`NotSupportedError: an AudioBuffer needs a length and a sample rate (got ${length}, ${sampleRate})`);
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this._data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  get duration() { return this.length / this.sampleRate; }
  getChannelData(channel) {
    const d = this._data[channel];
    if (!d) throw new RangeError(`IndexSizeError: channel ${channel} of ${this.numberOfChannels}`);
    return d;
  }
  copyToChannel(source, channel, start = 0) { this.getChannelData(channel).set(source.subarray(0, Math.max(0, this.length - start)), start); }
  copyFromChannel(dest, channel, start = 0) { dest.set(this.getChannelData(channel).subarray(start, start + dest.length)); }
}

/** An AudioParam: a value and its automation events, evaluated per sample (a-rate). */
class Param {
  constructor(value) { this.defaultValue = value; this.value = value; this._events = []; }
  _add(e) {
    // events are kept in time order; equal times keep the order they were made in, as Web Audio does
    let i = this._events.length;
    while (i > 0 && this._events[i - 1].time > e.time) i--;
    this._events.splice(i, 0, e);
    return this;
  }
  setValueAtTime(value, time) { return this._add({ kind: 'set', value, time }); }
  linearRampToValueAtTime(value, time) { return this._add({ kind: 'ramp', value, time }); }
  cancelScheduledValues(time) { this._events = this._events.filter(e => e.time < time); return this; }
  /** The value at time t (seconds). A ramp runs from the previous event's time and value to its own; before any event: `value`. */
  valueAt(t) {
    let prevTime = 0, prevValue = this.value;
    for (const e of this._events) {
      if (e.kind === 'set') {
        if (t < e.time) return prevValue;
        prevTime = e.time; prevValue = e.value;
      } else {
        if (t < e.time) return e.time > prevTime ? prevValue + (e.value - prevValue) * (t - prevTime) / (e.time - prevTime) : prevValue;
        prevTime = e.time; prevValue = e.value;
      }
    }
    return prevValue;
  }
}

class Node {
  constructor(context) { this.context = context; this._outputs = []; }
  connect(node) { this._outputs.push(node); return node; }
  disconnect() { this._outputs = []; }
}

class Destination extends Node {
  constructor(context, channels) { super(context); this.channelCount = channels; this.maxChannelCount = channels; }
}

class Gain extends Node {
  constructor(context) { super(context); this.gain = new Param(1); }
}

class BufferSource extends Node {
  constructor(context) {
    super(context);
    this.buffer = null;
    this.loop = false;
    this.loopStart = 0;
    this.loopEnd = 0;
    this.playbackRate = new Param(1);
    this.onended = null;
    this._start = null;
    this._stop = Infinity;
  }
  start(when = 0, offset = 0) {
    if (this._start) throw new Error('InvalidStateError: start() was already called on this source');
    this._start = { when: Math.max(0, when), offset: Math.max(0, offset) };
  }
  stop(when = 0) { this._stop = Math.max(0, when); }
}

/** Render one source into `out` (2 channels of `length` samples at `rate`), through its chain of gains to the destination. */
function renderSource(src, out, rate) {
  const buf = src.buffer;
  if (!buf || !src._start) return;
  const length = out[0].length;
  const first = Math.round(src._start.when * rate);
  const last = Math.min(length, src._stop === Infinity ? length : Math.round(src._stop * rate));
  if (first >= last) return;
  const step = buf.sampleRate / rate;                        // buffer frames per output sample
  const left = buf.getChannelData(0);
  const right = buf.numberOfChannels > 1 ? buf.getChannelData(1) : left;
  const n = buf.length;
  if (n === 0) return;
  const startPos = src._start.offset * buf.sampleRate;
  const tmpL = new Float32Array(last - first), tmpR = new Float32Array(last - first);
  for (let i = 0; i < tmpL.length; i++) {
    let p = startPos + i * step;
    if (src.loop) p %= n;
    else if (p >= n) break;
    const k = Math.floor(p), f = p - k;
    const k1 = k + 1 < n ? k + 1 : (src.loop ? 0 : k);       // past the last frame: hold it (or wrap when looping)
    tmpL[i] = f === 0 ? left[k] : left[k] + (left[k1] - left[k]) * f;
    tmpR[i] = f === 0 ? right[k] : right[k] + (right[k1] - right[k]) * f;
  }
  const send = (node, l, r) => {
    if (node instanceof Destination) {
      for (let i = 0; i < l.length; i++) { out[0][first + i] += l[i]; out[1][first + i] += r[i]; }
      return;
    }
    if (node instanceof Gain) {
      const gl = new Float32Array(l.length), gr = new Float32Array(r.length);
      for (let i = 0; i < l.length; i++) { const g = node.gain.valueAt((first + i) / rate); gl[i] = l[i] * g; gr[i] = r[i] * g; }
      for (const o of node._outputs) send(o, gl, gr);
    }
  };
  for (const o of src._outputs) send(o, tmpL, tmpR);
}

class BaseContext {
  constructor(sampleRate, channels) {
    this.sampleRate = sampleRate;
    this.currentTime = 0;
    this.destination = new Destination(this, channels);
    this._sources = [];
  }
  createBuffer(numberOfChannels, length, sampleRate) { return new NodeAudioBuffer({ numberOfChannels, length, sampleRate }); }
  createBufferSource() { const s = new BufferSource(this); this._sources.push(s); return s; }
  createGain() { return new Gain(this); }
  decodeAudioData(data, ok, fail) {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const p = decodeWithFfmpeg(bytes, this.sampleRate);
    p.then(b => ok?.(b), e => fail?.(e));
    return p;
  }
}

export class NodeOfflineAudioContext extends BaseContext {
  constructor(a, length, sampleRate) {
    const o = typeof a === 'object' ? a : { numberOfChannels: a, length, sampleRate };
    super(o.sampleRate, o.numberOfChannels ?? 1);
    this.length = o.length;
    this._channels = o.numberOfChannels ?? 1;
    this.oncomplete = null;
  }
  async startRendering() {
    const out = new NodeAudioBuffer({ numberOfChannels: this._channels, length: this.length, sampleRate: this.sampleRate });
    const work = [new Float32Array(this.length), new Float32Array(this.length)];
    for (const s of this._sources) renderSource(s, work, this.sampleRate);
    out.copyToChannel(work[0], 0);
    if (this._channels > 1) out.copyToChannel(work[1], 1);
    this.oncomplete?.({ renderedBuffer: out });
    return out;
  }
}

/** A context that decodes and never plays (native rendering only writes files). 48 kHz, as Chrome's usual output. */
export class NodeAudioContext extends BaseContext {
  constructor(options = {}) { super(options.sampleRate ?? 48000, 2); this.state = 'suspended'; this.baseLatency = 0; }
  resume() { return Promise.resolve(); }
  suspend() { return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
}

/**
 * Decode a sound file to float samples at `sampleRate` with ffmpeg. What ffmpeg cannot read rejects as an `EncodingError`.
 * A mono file stays one channel at its own level, as a browser's decodeAudioData gives it (the mix plays one channel on both sides at full
 * level; ffmpeg's own up-mix to two would be 3 dB down). Anything with more channels becomes stereo: ffmpeg's down-mix of 5.1 is the Web
 * Audio speaker rule (L + 0.7071 (C + SL), the LFE left out).
 */
export async function decodeWithFfmpeg(bytes, sampleRate) {
  // a file, not a pipe: an mp4 / m4a with its index at the end needs to seek. Nothing here waits in place: the page runs on meanwhile.
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pe-decode-'));
  try {
    const file = path.join(dir, 'in');
    await fs.promises.writeFile(file, bytes);
    // the first sound stream, as a browser decodes it: its channel count, and that stream decoded (not the one ffmpeg would pick)
    const probed = await new Promise((resolve) => {
      execFile('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=channels', '-of', 'csv=p=0', file], { encoding: 'utf8' }, (e, stdout) => resolve(e ? '' : stdout));
    });
    const channels = Number(String(probed).trim()) === 1 ? 1 : 2;
    return await new Promise((resolve, reject) => {
      const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:a:0', '-vn', '-f', 'f32le', '-ac', String(channels), '-ar', String(sampleRate), 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
      const chunks = [];
      let err = '';
      ff.stdout.on('data', c => chunks.push(c));
      ff.stderr.on('data', d => { err += d; });
      ff.on('error', e => reject(new Error(`EncodingError: ffmpeg could not be run (${e.message})`)));
      ff.on('close', code => {
        const all = Buffer.concat(chunks);
        if (code !== 0 || all.length === 0) { reject(new Error(`EncodingError: ffmpeg could not decode the audio (${err.trim().split('\n').pop() || `exit ${code}`})`)); return; }
        const frames = Math.floor(all.length / (4 * channels));
        const f = new Float32Array(all.buffer.slice(all.byteOffset, all.byteOffset + frames * channels * 4));
        const out = new NodeAudioBuffer({ numberOfChannels: channels, length: frames, sampleRate });
        for (let c = 0; c < channels; c++) { const d = out.getChannelData(c); for (let i = 0; i < frames; i++) d[i] = f[channels * i + c]; }
        resolve(out);
      });
    });
  } finally { await fs.promises.rm(dir, { recursive: true, force: true }); }
}
