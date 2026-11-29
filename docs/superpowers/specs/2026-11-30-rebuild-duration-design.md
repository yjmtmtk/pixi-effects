# `rebuild({ duration })`: a movie whose length changes in place

Short design (a small change). Approved by the owner on 2026-11-30 ("オススメでGO").

## Intent

The owner's app pixi-express lets a user pick photos; the movie's length follows the number of photos. `movie.rebuild()` keeps the
length `init` fixed, so the app makes a new `Movie` every time the length changes. A new composition whose `duration` differs is
silently ignored today (no warning). Goal: the length changes with a rebuild, like the size does, and nothing that follows the length
is left stale.

Non-goals: changing the frame rate; a new event (`rebuilt` already says a rebuild happened, and `movie.duration` / `movie.totalFrames`
are readable).

## Today

The length is fixed in `init` (`rootSize`: `init({ duration })`, else the composition's `duration`, else 10 s) and read from
`this._duration` by: `_totalFrames`, the timeline (`lengthen`), the root sequence spec and shape (`_construct`), the moments by name
(`resolveMoments` in `_construct` and `_stopsOf`), the stops (`normalizeStops`), the poster (`normalizePoster`), the sound mix
(`mixKey` / `mixdown`), and `_timeOf` / END_MARGIN. The Controller's `rebuilt` handler refreshes only the stops and the thumbnail cache.

## Approaches

1. **The size's rule (chosen).** `rebuild({ duration })` sets it; otherwise the new composition's `duration` counts unless `init` (or an
   earlier `rebuild({ duration })`) wrote the length, the same rule as width/height after `init({ width })` / `resize()`. pixi-express's
   layout function already returns a composition with its `duration`: `rebuild({ assets, composition })` just works.
2. Only an explicit `rebuild({ duration })`. Simpler, but a composition's new `duration` stays silently ignored, which is the trap the
   app fell into.
3. Always the composition's `duration`. Breaks a page that wrote `init({ duration })` and composes without one.

## Design

1. **Where the length comes from.** `RebuildOptions.duration?: number` (seconds, finite, > 0, else the rebuild rejects with a sentence
   like the width/height one). Without it: when the movie's length was written (`init({ duration })`, or an earlier
   `rebuild({ duration })`), it stays, and a new composition whose `duration` differs gets the same "write the length in one place"
   warning `init` gives (said once per distinct pair, so a slider does not repeat it); when it was not written, the new composition's
   `duration` (or the current length when the composition has none) is the new length. `rebuild({ duration })` makes the length written
   from then on (like `resize()` for the size).
2. **What follows the length.** The new tree is built with the new length while the old one plays (the build reads a `duration`
   argument, not `this._duration`): moments by name, root spec and shape, stops, sound mix, timeline length. At the swap
   `_duration`, `_totalFrames`, `stops`, `poster` / `_posterFrame` (from the poster `init` was given, kept for this; a poster past the
   new end is clamped to the last frame and said, as in `init`) change together. A failed rebuild leaves the old length.
3. **The playhead past the new end.** The put-back seeks to the old frame, clamped to the new last frame. A playing movie then ends
   there as at any end (a looping one goes on from 0).
4. **Sound.** A length change with sound always mixes again (`audio: 'mixed'`), so a playing movie stops and plays on from the same
   frame, as for any sound change. Without sound it is not stopped.
5. **Player.** The Controller's `rebuilt` handler also updates the seek bar's maximum (`aria-valuemax`), the progress and the time text.
6. **Docs.** `docs/api.md` rebuild section (`duration` in the general form, the rule in one bullet), `docs/api-surface.txt`,
   `llms-full.txt` (generated), CHANGELOG Unreleased.

## Tests

A test film case per point above: a longer and a shorter length by `rebuild({ duration })` (totalFrames, timeline, a keyframe at a
negative time lands at the new end, stops past the end dropped with a warning, poster recomputed); the composition's `duration` taking
effect when init wrote none, and kept with a warning when init wrote one; the playhead clamped; a playing movie with sound mixed again;
a failed rebuild keeping the old length; the Controller's seek bar after the rebuild; joined rebuilds (the latest duration wins).

## Left to the builder

Names of the private fields and the helper that picks the length; where the poster option is kept; how the film checks the
Controller's bar.
