// The player of recorded instruments, `spessasynth_core` (1.8): imported the first time a score uses a recording, never at the top of a
// module. Its own small file so the main entry can export useSpessasynth() without the music chunk.
// The version is pinned exactly (package.json, the templates' import maps); its own dependency stb-vorbis is asked for as "latest", so the
// jsDelivr +esm bundle carries whichever stb-vorbis it was built with (0.0.8 when 1.8 was made): tests/films/music-recorded.html checks a
// recorded score in three browsers, and post-publish:check plays one from the CDN.
import type * as Spessasynth from 'spessasynth_core';

/** The `spessasynth_core` module, as `import * as s from 'spessasynth_core'` gives it. */
export type SpessasynthModule = typeof Spessasynth;
/** Where the player comes from, for {@link useSpessasynth}: the module, a URL to `import()`, or a function that returns the module. */
export type SpessasynthSource = SpessasynthModule | string | (() => Promise<SpessasynthModule>);

let source: SpessasynthSource | null = null;
let pending: Promise<SpessasynthModule> | null = null;
let loaded: SpessasynthModule | null = null;

/**
 * Says where `spessasynth_core` (the player of recorded instruments) comes from. Without it, the bare name `'spessasynth_core'` is imported
 * the first time a score uses a recording, which your bundler or the page's import map resolves. A page whose music uses no recording needs
 * neither this nor an import map entry for it.
 */
export function useSpessasynth(from: SpessasynthSource): void {
  if (from == null || (typeof from !== 'string' && typeof from !== 'function' && typeof from !== 'object')) {
    throw new TypeError(`pixi-effects: useSpessasynth() takes the spessasynth_core module, a URL or a function that returns the module; it got ${String(from)}`);
  }
  source = from;
  pending = null;
}

const HOW_PLAYER = 'spessasynth_core plays the recorded instruments of music (sound: \'recorded\', or an instrument such as cello); a synthesised score needs nothing. '
  + 'Add it to the import map ("spessasynth_core": "https://cdn.jsdelivr.net/npm/spessasynth_core@4.4.16/+esm"), install it next to pixi-effects, '
  + 'or call useSpessasynth(module | url | () => import(...)) before init.';

/** The player, fetched once (a failed load is tried again on the next call). */
export function loadPlayer(): Promise<SpessasynthModule> {
  if (!pending) {
    const from = source;
    const p = (from === null ? import('spessasynth_core')
      : typeof from === 'string' ? import(/* @vite-ignore */ /* webpackIgnore: true */ from) as Promise<SpessasynthModule>
        : typeof from === 'function' ? from() : Promise.resolve(from)).then(
      (mod) => {
        if (!mod || typeof (mod as { SoundBankLoader?: unknown }).SoundBankLoader !== 'function') throw new Error(`pixi-effects: ${describe(from)} did not give the spessasynth_core module (no SoundBankLoader in it). ${HOW_PLAYER}`);
        return mod.BasicSoundBank.ready.then(() => { loaded = mod; return mod; });   // the Ogg decoder, once: then banks load and play synchronously
      },
      (err: unknown) => { throw new Error(`pixi-effects: could not load spessasynth_core from ${describe(from)} (${err instanceof Error ? err.message : String(err)}). ${HOW_PLAYER}`, { cause: err }); },
    );
    pending = p;
    p.catch(() => { if (pending === p) pending = null; });
  }
  return pending;
}
const describe = (from: SpessasynthSource | null): string => (from === null ? 'the import "spessasynth_core"' : typeof from === 'string' ? from : typeof from === 'function' ? 'the function given to useSpessasynth()' : 'the module given to useSpessasynth()');

/** The player, once {@link loadRecordings} has loaded it (the renderer is synchronous: it asks for what is already there). */
export function loadedPlayer(): SpessasynthModule {
  if (!loaded) throw new Error('pixi-effects: the recorded instruments are not loaded yet (loadRecordings first)');
  return loaded;
}
