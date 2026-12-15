import { QUALITY_NAMES } from './renderOptions';

/**
 * Chrome's hardware H.264 encoder takes about 4 s to start its constant-quality mode (WebCodecs `bitrateMode: 'quantizer'`,
 * what mediabunny uses for a quality word), once per browser: measured 2026-12-16 on an M1 Pro, 4.4 s the first time, 0.3 s after.
 * One 16 × 16 frame through such an encoder starts it, whatever the size of the export's own frames, so render() sends one
 * at its first line, while mediabunny loads and the sound is encoded, and the export's own encoder starts sooner.
 * Measured with Chrome on a Mac; where the mode is not offered (WebKit, some Chromium builds) the warm-up does nothing.
 * The file is the same either way: the warm-up encoder writes nowhere.
 */
export const WARM_FLAG = '__pixiEffectsEncoderWarm';

/**
 * Start the H.264 encoder of this browser in constant-quality mode: fire and forget, once per page, never an error.
 * The page's `globalThis.__pixiEffectsEncoderWarm` holds a promise that settles when the warm-up encoder is closed
 * (`pixi-effects render` sets the same one as the page opens).
 */
export function warmH264Encoder(): void {
  const g = globalThis as Record<string, unknown>;
  if (g[WARM_FLAG]) return;
  g[WARM_FLAG] = new Promise<void>((done) => {
    let encoder: VideoEncoder | null = null;
    const close = () => { try { encoder?.close(); } catch { /* closed already */ } done(); };
    try {
      const W = g as unknown as { VideoEncoder?: typeof VideoEncoder; VideoFrame?: typeof VideoFrame; OffscreenCanvas?: typeof OffscreenCanvas };
      if (!W.VideoEncoder || !W.VideoFrame || !W.OffscreenCanvas) return done();
      const canvas = new W.OffscreenCanvas(16, 16);
      (canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | null)?.fillRect(0, 0, 16, 16);
      encoder = new W.VideoEncoder({ output: () => {}, error: () => {} });
      encoder.configure({ codec: 'avc1.42001f', width: 16, height: 16, framerate: 30, bitrateMode: 'quantizer' } as VideoEncoderConfig);
      const frame = new W.VideoFrame(canvas, { timestamp: 0 });
      try { encoder.encode(frame, { keyFrame: true, avc: { quantizer: 30 } } as VideoEncoderEncodeOptions); } finally { frame.close(); }
      encoder.flush().then(close, close);
    } catch { close(); /* an encoder this browser refuses: the export says so itself */ }
  });
}

/**
 * Wait until the warm-up encoder is closed (at most `limitMs`), so the export's own encoder never runs beside it:
 * a machine with few hardware encoder sessions could otherwise give the export the software encoder, or none.
 * The export's encoder would wait for the same start anyway, so this costs no time.
 */
export async function encoderWarm(limitMs = 10_000): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  const w = g[WARM_FLAG] as { then?: unknown } | undefined;
  if (!w || typeof w.then !== 'function') return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([w as Promise<void>, new Promise<void>((r) => { timer = setTimeout(r, limitMs); })]).catch(() => {});
  clearTimeout(timer);
  g[WARM_FLAG] = true;   // waited once: a warm-up that never ends is not waited for again
}

/**
 * Whether an export will use that mode: H.264 (mp4 or mov, codec unset or avc) at a quality word.
 * Not webm or mkv (VP9), not a bitrate in bits a second (bitrate mode starts at once), not the software encoder.
 */
export function warmsEncoder(format: string, video?: { codec?: string; bitrate?: unknown; hardware?: string }): boolean {
  if (format !== 'mp4' && format !== 'mov') return false;
  if (video?.codec != null && video.codec !== 'avc') return false;
  if (video?.hardware === 'prefer-software') return false;
  const b = video?.bitrate;
  return b === undefined || (typeof b === 'string' && (QUALITY_NAMES as readonly string[]).includes(b));
}
