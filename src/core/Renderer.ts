import type { Quality } from 'mediabunny';
import { loadMediabunny, type MediabunnyModule } from './mediabunny';   // fetched on the first export, never by a page that only plays
import type { Movie, RenderOptions } from './Movie';
import { resolveMotionBlur } from './motionBlur';
import type { MotionBlurSpec, ResolvedMotionBlur } from './motionBlur';
import { resolveRange, resolveRenderOptions, sliceChannels } from './renderRange';
import { parseBitrate, chooseVideoCodec, isAudioFormat, type AudioFormat } from './renderOptions';
import { warnUnknownOptions } from './options';
import { warmH264Encoder, warmsEncoder, encoderWarm } from './encoderWarmup';

/** Audio codecs to try for each container, best first (the first one the browser can encode wins). */
const AUDIO_PREFERENCE = {
  mp4: ['aac', 'opus', 'mp3', 'flac'],
  mov: ['aac', 'mp3'],
  webm: ['opus', 'vorbis'],
  mkv: ['opus', 'vorbis', 'aac', 'flac', 'mp3'],
  ogg: ['opus', 'vorbis', 'flac'],
} as const;

/**
 * The audio codec to write. Not every browser can encode every codec: Chrome on Linux has no AAC encoder, which used to make every
 * mp4 / mov with sound fail with a message about encoder configurations. Unless the caller named a codec, use the first one in
 * `AUDIO_PREFERENCE` that this browser can encode (and say so); a codec the caller named is never swapped, but a failure says which would work.
 */
async function chooseAudioCodec(
  M: MediabunnyModule, fmt: 'mp4' | 'mov' | 'webm' | 'mkv' | 'ogg', requested: string | undefined, container: unknown, audio: AudioBuffer, bitrate: Quality | number,
): Promise<string> {
  const supported = (container as { getSupportedAudioCodecs?: () => string[] }).getSupportedAudioCodecs?.();
  const preferred = AUDIO_PREFERENCE[fmt].filter(c => !supported || supported.includes(c));
  const canEncode = (list: readonly string[]): Promise<string | null> =>
    M.getFirstEncodableAudioCodec(list as never, { numberOfChannels: audio.numberOfChannels ?? 2, sampleRate: audio.sampleRate, bitrate }) as Promise<string | null>;
  if (requested) {
    if (await canEncode([requested])) return requested;
    const alt = await canEncode(preferred.filter(c => c !== requested));
    throw new Error(`pixi-effects: this browser cannot encode "${requested}" audio for ${fmt}` +
      (alt ? `; "${alt}" would work: render({ format: '${fmt}', audio: { codec: '${alt}' } }), or leave audio.codec out and the best one is chosen.` : '; it has no audio encoder for this format at all (try another browser, or a movie without sound).'));
  }
  const chosen = await canEncode(preferred);
  if (!chosen) throw new Error(`pixi-effects: this browser has no audio encoder for ${fmt} (it tried ${preferred.join(', ')}): try another browser, or render a movie without sound.`);
  if (chosen !== preferred[0]) {
    console.warn(`pixi-effects: this browser cannot encode ${preferred[0]!.toUpperCase()} audio (Chrome on Linux has no AAC encoder), so the ${fmt} carries ${chosen} instead; current players play it. A webm export needs no AAC.`);
  }
  return chosen;
}

/** Samples of silence an AAC encoder puts in front of the audio (its priming / encoder delay). */
const AAC_PRIMING_SAMPLES = 2112;

function qualityOf(M: MediabunnyModule, name: string): Quality {
  switch (name) {
    case 'very-low': return M.QUALITY_VERY_LOW;
    case 'low': return M.QUALITY_LOW;
    case 'medium': return M.QUALITY_MEDIUM;
    case 'very-high': return M.QUALITY_VERY_HIGH;
    default: return M.QUALITY_HIGH;
  }
}

/** A bitrate option (a quality name, bits a second, '8M') as what mediabunny takes ('high' when it is left out). */
function bitrateOf(M: MediabunnyModule, v: unknown): Quality | number {
  const b = parseBitrate(v);
  return b.bps ?? qualityOf(M, b.quality ?? 'high');
}

function makeOutputFormat(M: MediabunnyModule, name: 'mp4' | 'mov' | 'webm' | 'mkv') {
  switch (name) {
    case 'mp4': return new M.Mp4OutputFormat({ fastStart: 'in-memory' });
    case 'mov': return new M.MovOutputFormat({ fastStart: 'in-memory' });
    case 'webm': return new M.WebMOutputFormat();
    case 'mkv': return new M.MkvOutputFormat();
  }
}

/** The audio of `buffer` between two times as a new buffer (see `sliceChannels`). */
function sliceAudio(buffer: AudioBuffer, fromSec: number, toSec: number, fadeIn: boolean, fadeOut: boolean): AudioBuffer {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const cut = sliceChannels(channels, buffer.sampleRate, fromSec, toSec, { fadeIn, fadeOut });
  const out = new AudioBuffer({ length: cut[0]!.length, numberOfChannels: cut.length, sampleRate: buffer.sampleRate });
  cut.forEach((data, c) => out.copyToChannel(data as Float32Array<ArrayBuffer>, c));
  return out;
}

/**
 * What a render of `movie` covers, decided once from its options: the frames ([from, to)), the motion blur (the render's, else the movie's;
 * a draft has none), the size and bitrate the options ask for, and the sound cut to the range. `movie.render()` encodes it with mediabunny;
 * the native renderer (`pixi-effects render --native`) reads it through `movie._exportPlan()` so its file covers exactly the same.
 */
export interface ExportPlan {
  range: ReturnType<typeof resolveRange>;
  motionBlur: ResolvedMotionBlur | null;
  scale: number;
  bitrate: unknown;
  audio: AudioBuffer | null;
  format: string;
}

export function planExport(movie: Movie, options: RenderOptions = {}): ExportPlan {
  const format = options.format ?? 'mp4';
  const eff = resolveRenderOptions(options);                         // `draft` expanded, `scale` checked
  const range = resolveRange(options.range, { frameRate: movie.frameRate, totalFrames: movie.totalFrames, duration: movie.duration, rows: options.scene !== undefined ? movie.timelineData().rows : undefined }, options.scene);
  // sound only draws no picture: no motion blur, and its option is not read (as render() did before the plan)
  const motionBlur = isAudioFormat(format) ? null : eff.motionBlur !== undefined ? resolveMotionBlur(eff.motionBlur as MotionBlurSpec, 'movie.render()') : (movie.motionBlur ?? null);
  // a range cuts the audio the same way (with a short fade on a cut edge, not on the movie's own start or end)
  const audio = movie.audioBuffer && range.partial ? sliceAudio(movie.audioBuffer, range.fromSec, range.toSec, range.fromFrame > 0, range.toFrame < movie.totalFrames) : movie.audioBuffer;
  return { range, motionBlur, scale: eff.scale, bitrate: eff.bitrate, audio: audio ?? null, format };
}

/** The audio of the movie as a file of its own (`format: 'wav' | 'ogg'`): no picture is drawn. */
async function exportAudioOnly(movie: Movie, options: RenderOptions, fmt: AudioFormat, plan: ExportPlan): Promise<Blob> {
  const { range } = plan;
  if (!movie.audioBuffer) {
    throw new Error(`pixi-effects: render({ format: '${fmt}' }): this movie has no sound to export (add an audio layer, an sfx or a music score); for the picture use mp4, webm, mov or mkv`);
  }
  if (options.video) console.warn(`pixi-effects: render({ format: '${fmt}' }): video options are ignored, only the sound is written`);
  const M = await loadMediabunny();
  const audio = plan.audio!;
  const container = fmt === 'wav' ? new M.WavOutputFormat() : new M.OggOutputFormat();
  let codec: string;
  if (fmt === 'wav') {
    codec = options.audio?.codec ?? 'pcm-s16';
    const held = (container as unknown as { getSupportedAudioCodecs(): string[] }).getSupportedAudioCodecs();
    if (!held.includes(codec)) throw new Error(`pixi-effects: render({ format: 'wav', audio: { codec: "${codec}" } }): wav holds ${held.join(', ')} (the usual is pcm-s16)`);
  } else {
    codec = await chooseAudioCodec(M, 'ogg', options.audio?.codec, container, audio, bitrateOf(M, options.audio?.bitrate));
  }
  const output = new M.Output({ format: container, target: new M.BufferTarget() });
  const source = new M.AudioBufferSource({ codec: codec as never, ...(fmt === 'wav' ? {} : { bitrate: bitrateOf(M, options.audio?.bitrate) }) });
  output.addAudioTrack(source);
  movie.emit('renderprogress', { progress: 0, frame: range.fromFrame, totalFrames: movie.totalFrames });
  await output.start();
  await source.add(audio);
  await source.close();
  await output.finalize();
  movie.emit('renderprogress', { progress: 1, frame: range.toFrame, totalFrames: movie.totalFrames });
  return new Blob([output.target.buffer as ArrayBuffer], { type: output.format.mimeType });
}

export async function exportFrames(movie: Movie, options: RenderOptions = {}): Promise<Blob> {
  const fmt = options.format ?? 'mp4';
  const plan = planExport(movie, options);
  const { range } = plan;
  const eff = { scale: plan.scale, bitrate: plan.bitrate };
  if (isAudioFormat(fmt)) return exportAudioOnly(movie, options, fmt, plan);
  if (!['mp4', 'mov', 'webm', 'mkv'].includes(fmt)) throw new Error(`pixi-effects: render({ format: "${String(fmt)}" }): use mp4, mov, webm, mkv (a picture) or wav, ogg (only the sound)`);
  warnUnknownOptions('movie.render({ video })', options.video, ['codec', 'bitrate', 'hardware', 'keyFrameInterval']);
  warnUnknownOptions('movie.render({ audio })', options.audio, ['codec', 'bitrate']);
  // start Chrome's H.264 encoder now (about 4 s, once per browser) while mediabunny loads: see encoderWarmup.ts
  if (warmsEncoder(fmt, { ...options.video, bitrate: eff.bitrate ?? undefined })) warmH264Encoder();
  const M = await loadMediabunny();
  const videoBitrate = bitrateOf(M, eff.bitrate ?? 'high');
  const opts = {
    format: fmt,
    video: { codec: '' as string, bitrate: videoBitrate },
    audio: {
      codec: options.audio?.codec ?? (fmt === 'mp4' || fmt === 'mov' ? 'aac' : 'opus'),
      bitrate: bitrateOf(M, options.audio?.bitrate),
    },
  };

  const container = makeOutputFormat(M, opts.format);
  const audio = plan.audio;
  if (audio) opts.audio.codec = await chooseAudioCodec(M, fmt, options.audio?.codec, container, audio, opts.audio.bitrate) as never;
  const output = new M.Output({
    format: container,
    target: new M.BufferTarget(),
  });
  // With motion blur every frame is drawn several times and averaged into this canvas, which is what gets encoded.
  const mb = plan.motionBlur;
  const stage = movie.app!.canvas as HTMLCanvasElement;
  const blurCanvas = mb ? Object.assign(document.createElement('canvas'), { width: stage.width, height: stage.height }) : null;
  // `scale` < 1: each frame is copied smaller into this canvas and that is what gets encoded (even sides: H.264 needs them)
  const small = eff.scale < 1
    ? Object.assign(document.createElement('canvas'), { width: Math.max(2, Math.round((stage.width * eff.scale) / 2) * 2), height: Math.max(2, Math.round((stage.height * eff.scale) / 2) * 2) })
    : null;
  const smallCtx = small?.getContext('2d') ?? null;
  const picture = small ?? blurCanvas ?? stage;
  const hardware = options.video?.hardware;
  if (hardware !== undefined && !['no-preference', 'prefer-hardware', 'prefer-software'].includes(hardware)) {
    throw new Error(`pixi-effects: render({ video: { hardware: "${String(hardware)}" } }): use 'prefer-hardware', 'prefer-software' or 'no-preference'`);
  }
  const chosen = await chooseVideoCodec({
    fmt, requested: options.video?.codec,
    supported: (container as unknown as { getSupportedVideoCodecs(): string[] }).getSupportedVideoCodecs(),
    canEncode: c => M.canEncodeVideo(c as never, { width: picture.width, height: picture.height, bitrate: opts.video.bitrate as never, ...(hardware ? { hardwareAcceleration: hardware } : {}) } as never),
    hardware,
  });
  if (chosen.fellBackFrom) console.warn(`pixi-effects: this browser cannot encode ${chosen.fellBackFrom.toUpperCase()} video, so the ${fmt} carries ${chosen.codec.toUpperCase()} instead (name a codec with render({ video: { codec } }) to choose yourself).`);
  opts.video.codec = chosen.codec;
  const canvasSource = new M.CanvasSource(picture, {
    codec: opts.video.codec as any,
    bitrate: opts.video.bitrate,
    ...(hardware ? { hardwareAcceleration: hardware } : {}),
  });
  output.addVideoTrack(canvasSource, { frameRate: movie.frameRate });

  if (audio) {
    // AAC encoders emit AAC_PRIMING_SAMPLES of silence first. Starting the track that much earlier makes
    // mediabunny write an edit list that trims them, so the file's audio starts where the browser's does
    // (without it every sound in an MP4 / MOV was ~45 ms late). Opus signals its own pre-skip.
    const audioSource = new M.AudioBufferSource({
      codec: opts.audio.codec as any,
      bitrate: opts.audio.bitrate,
    }, { startTimestamp: opts.audio.codec === 'aac' ? -AAC_PRIMING_SAMPLES / audio.sampleRate : 0 });
    output.addAudioTrack(audioSource);
    await output.start();
    await audioSource.add(audio);
    await audioSource.close();
  } else {
    await output.start();
  }

  await encoderWarm();   // the warm-up encoder closed: the export's own one never runs beside it
  movie.app!.ticker.stop();
  // Force a keyframe every `keyFrameInterval` seconds, 2 by default (and at frame 0). Improves seek
  // responsiveness in players without inflating bitrate appreciably.
  const interval = options.video?.keyFrameInterval ?? 2;
  if (!(typeof interval === 'number' && Number.isFinite(interval) && interval > 0)) throw new Error(`pixi-effects: render({ video: { keyFrameInterval: ${String(interval)} } }): seconds between keyframes, above 0 (default 2)`);
  const keyframeIntervalFrames = Math.max(1, Math.round(interval * movie.frameRate));
  try {
    const count = Math.max(1, range.toFrame - range.fromFrame);
    // [from, to): the moment `to` belongs to the NEXT frame, so a movie of 10 s at 30 fps is 300 frames and a file of exactly 10 s (it was 301: the end moment was written as an extra frame)
    for (let frame = range.fromFrame; frame < range.toFrame; frame++) {
      // (in order: the photos left behind are not kept for an ahead load)
      if (mb && blurCanvas) await movie._exposeFrame(frame, mb, blurCanvas, false, true);
      else await movie._drawExportFrame(frame);
      if (small && smallCtx) smallCtx.drawImage(blurCanvas ?? stage, 0, 0, small.width, small.height);
      const rel = frame - range.fromFrame;
      const isKey = rel === 0 || rel % keyframeIntervalFrames === 0;
      const addOpts = isKey ? { keyFrame: true } : undefined;
      await canvasSource.add(rel / movie.frameRate, 1 / movie.frameRate, addOpts);
      const progress = Math.floor((rel / count) * 1000) / 1000;
      movie.emit('renderprogress', { progress, frame, totalFrames: movie.totalFrames });
    }
    movie.emit('renderprogress', { progress: 1, frame: range.toFrame, totalFrames: movie.totalFrames });   // the frames are [from, to): the last one drawn is below 1, the finished file is 1
    await canvasSource.close();
    await output.finalize();
    if (mb) await movie.gotoFrame(range.toFrame - 1, true);          // the stage shows the last exported frame itself, not its last sample
    return new Blob([output.target.buffer as ArrayBuffer], { type: output.format.mimeType });
  } finally {
    movie.app!.ticker.start();
  }
}
