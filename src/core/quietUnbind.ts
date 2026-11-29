// The bind-group warning of a teardown, kept quiet (see below). Used by Movie and by the image streamer.
import { BindGroup } from 'pixi.js';

/**
 * PixiJS warns "a <resource> was destroyed while still bound to a shader" when a texture, sampler or buffer that a bind group still holds is
 * destroyed. Tearing down a movie does exactly that: a rebuild to the composition it replaces (the renderer builds its bind groups again on the
 * next draw), `destroy()` to the whole movie (it never draws again; PixiJS's own renderer teardown warns too, for a filter's buffers), and so
 * does the image streamer when it releases a photo that is off screen. The warning says nothing there. Hiding the console line is not
 * enough: PixiJS's `warn()` counts every warning before it prints and stops for good at 500, so a page that closed a few movies lost its
 * real PixiJS warnings.
 *
 * So while a teardown runs (`quietUnbind()` … the function it returns), a bind group unbinds a destroyed resource as PixiJS does
 * (`resources[i] = null`, dirty) without calling `warn()`; at any other time, and for any other change, PixiJS's own handler runs. The handler is
 * put on `BindGroup.prototype` once, before the first renderer exists: a bind group registers the function it finds there as its listener and
 * removes that same function in its `destroy()`, so swapping it only for the teardown would miss the listeners and leave them behind.
 */
let quietDepth = 0;
let quietInstalled = false;

/** Puts the quiet handler on `BindGroup.prototype`, once, before the first renderer exists. */
export function installQuietUnbind(): void {
  if (quietInstalled) return;
  quietInstalled = true;
  const proto = BindGroup.prototype as unknown as { onResourceChange: (resource: { destroyed?: boolean }) => void };
  const original = proto.onResourceChange;
  if (typeof original !== 'function') return;
  proto.onResourceChange = function (this: { resources: Record<string, unknown> | null; _dirty: boolean }, resource: { destroyed?: boolean }): void {
    if (!quietDepth || !resource?.destroyed) { original.call(this, resource); return; }
    this._dirty = true;
    const resources = this.resources;
    if (resources) for (const i in resources) if (resources[i] === resource) resources[i] = null;
  };
}

/** Until the returned function is called, a destroyed resource leaves its bind groups without a warning. */
export function quietUnbind(): () => void {
  quietDepth++;
  let done = false;
  return () => { if (!done) { done = true; quietDepth--; } };
}
