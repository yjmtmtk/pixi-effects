import { QUALITY_NAMES } from './renderOptions';

/**
 * Chrome's hardware H.264 encoder takes about 4 s to start its constant-quality mode (WebCodecs `bitrateMode: 'quantizer'`,
 * what mediabunny uses for a quality word), once per browser: measured 2026-12-16 on an M1 Pro, 4.4 s the first time, 0.3 s after.
 * One 16 × 16 frame through such an encoder starts it, whatever the size of the export's own frames, so render() sends one
 * at its first line, while mediabunny loads and the sound is encoded, and the export's own encoder starts sooner.
 * The file is the same either way: the warm-up encoder writes nowhere.
 */
export const WARM_FLAG = '__pixiEffectsEncoderWarm';

/** Start the H.264 encoder of this browser in constant-quality mode: fire and forget, once per page, never an error. */
export function warmH264Encoder(): void {
  const g = globalThis as Record<string, unknown>;
  if (g[WARM_FLAG]) return;
  g[WARM_FLAG] = true;
  try {
    const W = g as unknown as { VideoEncoder?: typeof VideoEncoder; VideoFrame?: typeof VideoFrame; OffscreenCanvas?: typeof OffscreenCanvas };
    if (!W.VideoEncoder || !W.VideoFrame || !W.OffscreenCanvas) return;
    const canvas = new W.OffscreenCanvas(16, 16);
    (canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | null)?.fillRect(0, 0, 16, 16);
    const encoder = new W.VideoEncoder({ output: () => {}, error: () => {} });
    encoder.configure({ codec: 'avc1.42001f', width: 16, height: 16, framerate: 30, bitrateMode: 'quantizer' } as VideoEncoderConfig);
    const frame = new W.VideoFrame(canvas, { timestamp: 0 });
    try { encoder.encode(frame, { keyFrame: true, avc: { quantizer: 30 } } as VideoEncoderEncodeOptions); } finally { frame.close(); }
    encoder.flush().then(() => encoder.close(), () => {});
  } catch { /* an encoder this browser refuses: the export says so itself */ }
}

/**
 * Whether an export will use that mode: H.264 (mp4 or mov, codec unset or avc) at a quality word.
 * Not webm or mkv (VP9), not a bitrate in bits a second (bitrate mode starts at once), not the software encoder.
 */
export function warmsEncoder(format: string, video?: { codec?: string; bitrate?: unknown; hardware?: string }): boolean {
  if (format !== 'mp4' && format !== 'mov') return false;
  if (video?.codec !== undefined && video.codec !== 'avc') return false;
  if (video?.hardware === 'prefer-software') return false;
  const b = video?.bitrate;
  return b === undefined || (typeof b === 'string' && (QUALITY_NAMES as readonly string[]).includes(b));
}
