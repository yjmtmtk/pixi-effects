/**
 * The frames of a native render. The movie draws each one itself (`_drawExportFrame`, the same call `movie.render()` makes), and the
 * picture is copied out of the GPU texture the canvas renders into. The copy of a frame is queued before the next frame draws, so reading
 * one overlaps drawing the next. With motion blur the movie's own `_exposeFrame` draws the samples into a 2D canvas it averages with
 * `globalAlpha`; here that canvas is a recorder that copies each sample out of the GPU and averages them the same way, in 8 bits.
 */

/** Fold `sample` into `out` with weight `alpha`, byte by byte, rounded: what a 2D canvas does drawing an opaque picture with globalAlpha. */
export function blendInto(out, sample, alpha) {
  if (alpha >= 1) { out.set(sample); return; }
  const keep = 1 - alpha;
  for (let i = 0; i < out.length; i++) out[i] = Math.round(sample[i] * alpha + out[i] * keep);
}

/** Read-back of the renderer's canvas texture: `enqueue()` queues a copy now, `finish(p)` waits for it and returns the pixels (a copy). */
export function makeReader(renderer) {
  const pool = [];
  const device = renderer.gpu.device;
  return {
    enqueue() {
      const tex = renderer.canvas.getContext('webgpu').texture;
      const w = tex.width, h = tex.height, bpr = Math.ceil((w * 4) / 256) * 256;
      let buf = pool.find((b) => b.size === bpr * h && !b.busy);
      if (!buf) { buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }); pool.push(buf); }
      buf.busy = true;
      const enc = device.createCommandEncoder();
      enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [w, h]);
      device.queue.submit([enc.finish()]);
      const mapped = buf.mapAsync(GPUMapMode.READ);
      mapped.catch(() => { /* a failed render destroys the buffer before the map settles */ });
      return { buf, w, h, bpr, format: tex.format.startsWith('bgra') ? 'bgra' : 'rgba', mapped };
    },
    async finish({ buf, w, h, bpr, format, mapped }) {
      await mapped;
      const src = new Uint8Array(buf.getMappedRange());
      const data = new Uint8Array(w * h * 4);
      if (bpr === w * 4) data.set(src.subarray(0, w * h * 4));
      else for (let y = 0; y < h; y++) data.set(src.subarray(y * bpr, y * bpr + w * 4), y * w * 4);
      buf.unmap();
      buf.busy = false;
      return { data, format };
    },
    destroy() { for (const b of pool.splice(0)) b.destroy(); },
  };
}

/** The canvas `movie._exposeFrame` averages its samples into: each `drawImage(stage)` is a GPU copy, `result()` the 8-bit running mean. */
export function blurTarget(renderer, reader) {
  let samples = [];
  const ctx = {
    globalAlpha: 1,
    clearRect() { samples = []; },
    drawImage() { samples.push({ pending: reader.enqueue(), alpha: ctx.globalAlpha }); },
  };
  return {
    width: renderer.canvas.width,
    height: renderer.canvas.height,
    getContext: () => ctx,
    async result() {
      let out = null, format = 'rgba';
      for (const s of samples) {
        const px = await reader.finish(s.pending);
        format = px.format;
        if (!out) out = px.data;
        else blendInto(out, px.data, s.alpha);
      }
      samples = [];
      return { data: out, format };
    },
  };
}

/**
 * Draw the frames of `plan` (from `movie._exportPlan`) in order and hand each to `onFrame(pixels, format, frame)`. The movie's ticker is
 * stopped meanwhile (nothing else draws) and started again afterwards.
 */
export async function drawFrames(movie, plan, onFrame, progress = () => {}) {
  const renderer = movie.app.renderer;
  const ticker = movie.app.ticker;
  const wasRunning = ticker.started;
  ticker.stop();
  const reader = makeReader(renderer);
  const { fromFrame, toFrame } = plan.range;
  const total = Math.max(1, toFrame - fromFrame);
  try {
    if (plan.motionBlur) {
      const target = blurTarget(renderer, reader);
      for (let f = fromFrame; f < toFrame; f++) {
        await movie._exposeFrame(f, plan.motionBlur, target, false, true);
        const px = await target.result();
        await onFrame(px.data, px.format, f);
        progress(f - fromFrame + 1, total);
      }
      return;
    }
    const pending = [];
    const flush = async () => { const { f, p } = pending.shift(); const px = await reader.finish(p); await onFrame(px.data, px.format, f); progress(f - fromFrame + 1, total); };
    for (let f = fromFrame; f < toFrame; f++) {
      await movie._drawExportFrame(f);
      pending.push({ f, p: reader.enqueue() });         // the copy is queued after this frame's draw; the next frame starts at once
      if (pending.length >= 2) await flush();
    }
    while (pending.length) await flush();
  } finally {
    reader.destroy();
    if (wasRunning) ticker.start();
  }
}
