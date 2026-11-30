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
 * (8.23: the slot emptied and the group keyed again, `_rekey(index, -1)`; an older PixiJS: the slot emptied, dirty) without calling `warn()`; at any other time, and for any other change, PixiJS's own handler runs. The handler is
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
  proto.onResourceChange = function (this: QuietBindGroup, resource: { destroyed?: boolean }): void {
    if (!quietDepth || !resource?.destroyed) { original.call(this, resource); return; }
    const resources = this.resources;
    if (!resources) return;
    if (Array.isArray(this._resourceKeys) && typeof this._rekey === 'function') {
      // PixiJS 8.23's own steps without the warning: the slot is emptied and the group keyed again, so it leaves the cached native bind
      // group that holds the destroyed resource (dropped by the streamer at once, or by PixiJS's GC later)
      for (const index of this._resourceKeys) {
        if (resources[index] !== resource) continue;
        resources[index] = null;
        this._rekey(index, -1);
      }
      return;
    }
    this._dirty = true;   // an older PixiJS: the slot is emptied and the group marked to be made again
    for (const i in resources) if (resources[i] === resource) resources[i] = null;
  };
}

/** What the quiet handler reads of a PixiJS BindGroup (8.23: `_resourceKeys`, `_rekey`; older: `_dirty`). */
interface QuietBindGroup { resources: Record<string, unknown> | null; _resourceKeys?: number[]; _rekey?: (index: number, id: number) => void; _dirty?: boolean }

/** Until the returned function is called, a destroyed resource leaves its bind groups without a warning. */
export function quietUnbind(): () => void {
  quietDepth++;
  let done = false;
  return () => { if (!done) { done = true; quietDepth--; } };
}
