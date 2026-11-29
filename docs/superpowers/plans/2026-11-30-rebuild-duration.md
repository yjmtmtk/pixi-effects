# rebuild({ duration }) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `movie.rebuild()` changes the movie's length in place, by the rule the size already follows, and everything that follows the length (frames, timeline, moments, stops, poster, sound, player bar) follows it.

**Architecture:** A pure helper in `src/core/rootSize.ts` picks the rebuild's length. `Movie._doRebuild` builds the new tree with that length passed as an argument (`_construct`, `_stopsOf`, `_mixSound` take `duration` instead of reading `this._duration`), and the swap commits the length with the tree. The Controller's `rebuilt` handler refreshes the bar.

**Tech Stack:** TypeScript, PixiJS 8.23, vitest, test films in real Chrome (`tests/films/support/withFilm.ts`).

**Spec:** `docs/superpowers/specs/2026-11-30-rebuild-duration-design.md`

## Global Constraints

- The size's rule: `rebuild({ duration })` sets the length and makes it written from then on; without it, a written length (`init({ duration })` or an earlier `rebuild({ duration })`) stays and a differing composition `duration` is warned about; an unwritten length follows the new composition's `duration` (the current length when it has none).
- `duration` must be a finite number > 0, else the rebuild rejects (and emits `error` with `where: 'rebuild'`, the old movie untouched).
- A failed rebuild leaves the old length, totalFrames, stops and poster.
- A length change with sound always mixes again (`audio: 'mixed'`).
- No frame-rate change; no new event; `RebuildReport` unchanged.
- Repo docs and code comments in English; library wording style: plain sentences, "pixi-effects: movie.rebuild(): …".
- Rebuild `dist/` (`npm run build`) before running a film.

## Review Focus

1. Joined rebuilds (a slider): two `rebuild({ duration })` calls while one runs: the latest duration wins (the join merges `change` with spread; `duration` must survive it).
2. `setVars()` / `resize()` on a movie whose length was changed by a rebuild keep the new length (they must not fall back to init's).
3. A composition `duration` that is not a positive number (`0`, `'5'`, `NaN`) is treated like none, as `rootSize` does: no error, the current length.
4. A shorter length while playing a movie with no sound (the clock goes on, `goOn`): it ends at the new end (`ended`), or a looping one goes on from 0, and no frame past `totalFrames` is drawn.
5. The poster given to init as a negative time (counted from the end) is recomputed from the new end, not left at the old frame.

---

### Task 1: The length changes with a rebuild (Movie)

**Files:**
- Modify: `src/core/rootSize.ts` (add `rebuildDuration`)
- Modify: `src/core/Movie.ts` (`RebuildOptions.duration`; init keeps whether the length was written and the poster option; `_construct`, `_stopsOf`, `_mixSound` take `duration`; `_doRebuild` uses and commits it)
- Test: `tests/core/rootSize.test.ts` (helper units)
- Create: `tests/films/rebuild-duration.html`, `tests/films/rebuild-duration.test.ts`
- Modify: `tests/films/COVERAGE.md` (group 12 lists the new film)

**Interfaces:**
- Produces: `rebuildDuration(o: { current: number; written: boolean; given?: number; composition?: { duration?: unknown } }): { duration: number; written: boolean; warning: string | null }` in `src/core/rootSize.ts`. `given` invalid is not this helper's job (Movie validates first).
- Produces: `RebuildOptions.duration?: number` (JSDoc: the movie's new length in seconds; from then on the length is the one written).
- Produces for Task 2: after a successful rebuild that changed the length, `movie.duration` / `movie.totalFrames` are the new ones when `rebuilt` is emitted.

- [ ] **Step 1: Write the failing unit tests** in `tests/core/rootSize.test.ts`:

```ts
describe('rebuildDuration', () => {
  it('a given duration wins and is written from then on', () => {
    expect(rebuildDuration({ current: 10, written: false, given: 24, composition: { duration: 5 } })).toEqual({ duration: 24, written: true, warning: null });
  });
  it('an unwritten length follows the composition, or stays when it has none or a bad one', () => {
    expect(rebuildDuration({ current: 10, written: false, composition: { duration: 18 } })).toEqual({ duration: 18, written: false, warning: null });
    expect(rebuildDuration({ current: 10, written: false, composition: {} }).duration).toBe(10);
    for (const bad of [0, -3, '5', NaN]) expect(rebuildDuration({ current: 10, written: false, composition: { duration: bad } }).duration).toBe(10);
  });
  it('a written length stays and a differing composition duration is said', () => {
    const r = rebuildDuration({ current: 10, written: true, composition: { duration: 18 } });
    expect(r.duration).toBe(10); expect(r.written).toBe(true);
    expect(r.warning).toBe("pixi-effects: movie.rebuild(): the movie's duration 10 and the composition's duration 18 differ: the movie stays 10 s (write the length in one place, or rebuild({ duration }))");
    expect(rebuildDuration({ current: 10, written: true, composition: { duration: 10 } }).warning).toBeNull();
  });
});
```

- [ ] **Step 2:** `npx vitest run tests/core/rootSize.test.ts` → FAIL (`rebuildDuration` is not exported).

- [ ] **Step 3: Implement `rebuildDuration`** in `src/core/rootSize.ts` (reuse the `num` check `rootSize` uses: finite and > 0).

- [ ] **Step 4:** `npx vitest run tests/core/rootSize.test.ts` → PASS.

- [ ] **Step 5: Write the film** `tests/films/rebuild-duration.html` (copy the head, log capture and importmap of `tests/films/controller.html`; `window.movie`, `window.__ready`; a Controller on the canvas for Task 2). The page builds its composition with a function so the test can call `window.make(seconds, opts)`:
  - `make(d, { sound })` returns `{ duration: d, stops: [{ at: 1 }, { at: 3.5 }], layers: [a 'rect' shape named 'box', `initial: { x: 0, … }`, `keyframes: [{ at: -0.5, to: { x: 300 }, duration: 0.5 }]` (negative `at` counts back from the end, docs/dsl.md line ~234), plus, when `sound`, `{ type: 'audio', asset: 'tone' }`] }`. Read the box's x through the sequence tree by its name (the way an existing film reads a layer's property; `grep -n "target.x\|position.x" tests/films/*.test.ts` first).
  - `init({ canvas, width: 320, height: 180, frameRate: 30, poster: -0.5, assets: [{ name: 'tone', src: './media/tone.wav' }], composition: make(4, { sound: query 'sound' }) })` — no `duration` in init (the length is not written). A query `?written=1` adds `duration: 4` to init.

- [ ] **Step 6: Write the film tests** in `tests/films/rebuild-duration.test.ts` (`runFilms` / `withFilm` as in `tests/films/controller.test.ts`; 90 s timeouts). Each `it`, with its assertions:
  1. **longer by the composition (unwritten):** `await movie.rebuild({ composition: make(6) })` → `movie.duration === 6`, `movie.totalFrames === 180`, `movie.timeline.duration() >= 6`, `movie.posterFrame === Math.round(5.5 * 30)`, `movie.stops.length === 2`; `await movie.gotoFrame(120)` → the box's x is 0 (the move now starts at 5.5 s); `await movie.gotoFrame(180)` → x ≈ 300 (±1).
  2. **shorter by `rebuild({ duration })`:** from frame 100, `await movie.rebuild({ duration: 2 })` → `duration 2`, `totalFrames 60`, `stops.length === 1` and `__logs` has the stops "outside the movie" warning, `report.frame` is what it was but `movie.currentFrame === 60`, `posterFrame === 45`.
  3. **written length stays:** `?written=1`, `rebuild({ composition: make(6) })` → `duration 4` and `__logs` contains exactly one copy of the Task-1 warning sentence after two such rebuilds.
  4. **`rebuild({ duration })` is then written:** unwritten page, `rebuild({ duration: 5 })`, then `rebuild({ composition: make(7) })` → stays 5 with the warning; `setVars` / `resize(400, 200)` after → still 5.
  5. **bad duration:** `rebuild({ duration: 0 })` and `({ duration: NaN })` reject with `/duration must be a length in seconds/`, an `error` event with `where: 'rebuild'` fires, `movie.duration` and `totalFrames` unchanged.
  6. **joined:** `Promise.all([movie.rebuild({ duration: 3 }), movie.rebuild({ duration: 5 }), movie.rebuild({ duration: 8 })])` → after all settle `movie.duration === 8`.
  7. **sound:** `?sound=1`, `rebuild({ duration: 6 })` → `report.audio === 'mixed'`, `movie.audioBuffer.duration` ≈ 6 (±0.05).
  8. **shorter while playing, no sound:** `play()`, wait until `currentFrame > 90`, `rebuild({ duration: 2 })` → an `ended` event arrives within 2 s and `movie.currentFrame <= movie.totalFrames`; with `movie.loop = true` instead (a fresh load), `currentFrame < 60` and still playing after 1 s.

- [ ] **Step 7:** `npm run build && npx vitest run tests/films/rebuild-duration.test.ts` → the cases that change the length FAIL (duration stays 4).

- [ ] **Step 8: Implement in `src/core/Movie.ts`:**
  - `warnUnknownOptions('movie.rebuild()', …)` list gains `'duration'`; validate `change.duration` beside width/height: not finite or `<= 0` → `throw new Error(\`pixi-effects: movie.rebuild(): duration must be a length in seconds (more than 0), got ${JSON.stringify(v)}\`)`.
  - init keeps `this._lengthWritten = options.duration !== undefined` and `this._posterOption = options.poster`.
  - `_construct(…)` gains a `duration` parameter (init passes `this._duration`) used for `resolveMoments`, `rootShape.duration`, the seeded and root spec `duration`; `_stopsOf(composition, vars, duration)`; `_mixSound(sequence, ctx, duration, lp?)` uses it for `mixKey` and `mixdown`.
  - `_doRebuild`: `const length = rebuildDuration({ current: this._duration, written: this._lengthWritten, given: change.duration, composition })`; print `length.warning` once per sentence (a `Set` like `_saidMoments`); `changed ||= length.duration !== this._duration`; the new timeline is `lengthen`ed to `length.duration`; the build, stops and mix use it. In the swap block, before the put-back: `_duration`, `_totalFrames = Math.round(d * fr)`, `_lengthWritten = length.written`, `stops` (already there: pass the new duration), and the poster from `normalizePoster(this._posterOption, d, fr)` → `poster` / `_posterFrame`. Nothing of it is set before the swap, so a failure leaves the old length.
  - The joined change (`next.change = { ...next.change, ...change, vars }`) already keeps the latest `duration`; confirm with test 6.

- [ ] **Step 9:** `npm run build && npx vitest run tests/films/rebuild-duration.test.ts tests/core/rootSize.test.ts` → PASS; then `npx vitest run tests/films/media-image-streaming.test.ts tests/films/scene3d-reuse.test.ts tests/films/components.test.ts tests/core` → PASS (the rebuild paths that already existed).

- [ ] **Step 10:** add `rebuild-duration` to group 12 of `tests/films/COVERAGE.md` (its guarantee in one clause) and commit:

```bash
git add src/core/rootSize.ts src/core/Movie.ts tests/core/rootSize.test.ts tests/films/rebuild-duration.html tests/films/rebuild-duration.test.ts tests/films/COVERAGE.md
git commit -m "feat(rebuild): rebuild({ duration }) and a composition's new duration change the movie's length in place, by the size's rule"
```

### Task 2: The player bar and the docs follow the length

**Files:**
- Modify: `src/Controller.ts:418` (the `rebuilt` handler)
- Modify: `docs/api.md` (rebuild section, lines ~85-107), `docs/api-surface.txt`, `CHANGELOG.md` (`## Unreleased`), then `npm run build:ai` (regenerates `llms-full.txt` and the other generated docs)
- Test: `tests/films/rebuild-duration.test.ts` (one more `it`)

**Interfaces:**
- Consumes: Task 1's `movie.duration` / `movie.totalFrames` already new when `rebuilt` fires; the film page from Task 1 with its Controller.

- [ ] **Step 1: Write the failing film test** `the player bar follows the new length`: `await movie.gotoFrame(30)`, `await movie.rebuild({ duration: 8 })` → `.mc-progress`'s `aria-valuemax === '240'`, `aria-valuenow === '30'`, `.mc-time` text is `0:01 / 0:08`.
- [ ] **Step 2:** `npm run build && npx vitest run tests/films/rebuild-duration.test.ts -t "player bar"` → FAIL (`aria-valuemax` still 120).
- [ ] **Step 3:** the `rebuilt` handler also sets `aria-valuemax` and calls `refreshTime(this.movie.currentFrame)` and `refreshProgress(this.movie.currentFrame)`.
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Docs.** `docs/api.md`: the general form line becomes `await movie.rebuild({ composition, vars, width, height, duration, assets });` and one bullet states the rule (the spec's Design 1), that the length follows into frames, stops, poster and sound (a length change with sound mixes again), and that the playhead past the new end lands on the last frame. `docs/api-surface.txt`: `duration` in `RebuildOptions`. CHANGELOG Unreleased: one entry. `npm run build:ai`, then `npx vitest run tests/docs` → PASS.
- [ ] **Step 6: Commit**

```bash
git add src/Controller.ts docs/api.md docs/api-surface.txt CHANGELOG.md llms-full.txt tests/films/rebuild-duration.test.ts
git add -u   # the other files build:ai regenerated
git commit -m "feat(controller,docs): the player bar follows a rebuild's new length; rebuild({ duration }) documented"
```
