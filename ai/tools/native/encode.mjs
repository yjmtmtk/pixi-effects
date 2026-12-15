/**
 * Encoding for native rendering: one ffmpeg reads the raw frames on stdin and the movie's mix from a float file, and writes the mp4 (H.264
 * yuv420p tagged bt709, AAC), or only the sound (wav, ogg). The quality words are the ones `movie.render()` takes: for the picture they
 * become an x264 CRF (or, with `hardware`, VideoToolbox's constant quality), for the sound mediabunny's own bitrates (what Chrome's export uses).
 */
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const CRF = { 'very-low': 32, low: 28, medium: 23, high: 18, 'very-high': 14 };
// --hardware prefer-hardware: VideoToolbox's constant quality (-q:v), each word the value whose SSIM matched the x264 CRF above on motion
// graphics and on camera footage (2026-12-16; the files are about three times larger at the same SSIM: the hardware encoder spends more bits)
const VT_QUALITY = { 'very-low': 47, low: 57, medium: 67, high: 77, 'very-high': 82 };
export const HARDWARE_ENCODER = 'h264_videotoolbox';
// mediabunny's Quality(q)._toAudioBitrate(codec), pinned (tests/tools/native/encode.test.ts checks them against it)
const AUDIO_BITRATE = {
  aac: { 'very-low': 96000, low: 96000, medium: 128000, high: 192000, 'very-high': 192000 },
  opus: { 'very-low': 19000, low: 36000, medium: 69000, high: 130000, 'very-high': 247000 },
};

export function audioBitrate(codec, quality = 'high') {
  const b = AUDIO_BITRATE[codec]?.[quality];
  if (!b) throw new Error(`no ${codec} bitrate for the quality "${quality}"`);
  return b;
}

/** '8M' → '16M', '800k' → '1600k', '8000000' → '16000000': twice a bitrate written as ffmpeg reads it. */
const twice = (b) => { const m = String(b).match(/^(\d+(?:\.\d+)?)([kKmM]?)$/); return m ? `${Number(m[1]) * 2}${m[2]}` : String(b); };

/** The ffmpeg arguments for one native render (pure: the tests read them). */
export function ffmpegArgs({ format, width, height, frameRate, pixFmt = 'rgba', scale = 1, quality = 'high', videoBitrate = null, audioFile = null, sampleRate = 48000, frames, out, hardware = false }) {
  const head = ['-hide_banner', '-loglevel', 'error', '-y'];
  const audioIn = audioFile ? ['-f', 'f32le', '-ar', String(sampleRate), '-ac', '2', '-i', audioFile] : [];
  if (format === 'wav') return [...head, ...audioIn, '-c:a', 'pcm_s16le', out];
  if (format === 'ogg') return [...head, ...audioIn, '-c:a', 'libopus', '-b:a', String(audioBitrate('opus', quality)), out];
  if (format !== 'mp4') throw new Error(`native rendering writes mp4, wav or ogg, not ${format}`);
  // a smaller picture has even sides (H.264 needs them), rounded as the library rounds them
  const size = scale < 1 ? `${Math.max(2, Math.round((width * scale) / 2) * 2)}:${Math.max(2, Math.round((height * scale) / 2) * 2)}:` : '';
  const video = hardware
    ? ['-c:v', HARDWARE_ENCODER, ...(videoBitrate ? ['-b:v', String(videoBitrate)] : ['-q:v', String(VT_QUALITY[quality] ?? VT_QUALITY.high)])]
    : ['-c:v', 'libx264', '-preset', 'medium', ...(videoBitrate ? ['-b:v', String(videoBitrate), '-maxrate', String(videoBitrate), '-bufsize', twice(videoBitrate)] : ['-crf', String(CRF[quality] ?? CRF.high)])];
  return [
    ...head,
    '-f', 'rawvideo', '-pix_fmt', pixFmt, '-s', `${width}x${height}`, '-r', String(frameRate), '-i', 'pipe:0',
    ...audioIn,
    '-vf', `scale=${size}out_color_matrix=bt709:out_range=tv,format=yuv420p`,
    '-map', '0:v', ...(audioFile ? ['-map', '1:a'] : []),
    ...video, '-g', String(Math.max(1, Math.round(2 * frameRate))),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    ...(audioFile ? ['-c:a', 'aac', '-b:a', String(audioBitrate('aac', quality))] : []),
    '-frames:v', String(frames), '-movflags', '+faststart', out,
  ];
}

/** The mix as interleaved 32-bit float stereo (a mono buffer on both sides), for ffmpeg's `-f f32le -ac 2`. */
export function writeAudioFile(buffer, file) {
  const l = buffer.getChannelData(0), r = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : l;
  const out = new Float32Array(buffer.length * 2);
  for (let i = 0; i < buffer.length; i++) { out[2 * i] = l[i]; out[2 * i + 1] = r[i]; }
  fs.writeFileSync(file, Buffer.from(out.buffer));
}

/** One ffmpeg: `write` a frame (waits while the pipe is full), `finish` when the last is written, `kill` on failure. */
export function spawnEncoder(args) {
  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  ff.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-10000); });
  const closed = new Promise((resolve) => ff.on('close', (code, signal) => resolve({ code, signal })));
  let spawnError = null;
  ff.on('error', (e) => { spawnError = e; });
  ff.stdin.on('error', () => { /* EPIPE when ffmpeg is gone: write() reports it */ });
  const said = () => (spawnError ? spawnError.message : err.trim().split('\n').slice(-6).join(' ').slice(-600) || 'no message');
  const failed = async () => { const { code, signal } = await closed; return new Error(`ffmpeg stopped (${signal ?? `exit ${code}`}): ${said()}`); };
  return {
    write(buf) {
      return new Promise((resolve, reject) => {
        if (ff.exitCode !== null || spawnError) { failed().then(reject); return; }
        ff.stdin.write(buf, (e) => (e ? failed().then(reject) : resolve()));
      });
    },
    async finish() {
      ff.stdin.end();
      const { code, signal } = await closed;
      if (code !== 0) throw new Error(`ffmpeg stopped (${signal ?? `exit ${code}`}): ${said()}`);
    },
    kill() { if (ff.exitCode === null) ff.kill('SIGKILL'); },
  };
}
