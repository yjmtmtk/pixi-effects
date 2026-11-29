/**
 * The size and the length of a movie, from `init({ width, height, duration })` and the composition's own `width` / `height` / `duration`.
 * Either place is enough (the other follows); when both are written and differ, init's wins and it is said (the composition used to be cut
 * silently to init's length, or drawn at its own size inside a canvas of another).
 */
/** `v` when it is a finite number above 0 (a size, a length), else undefined. */
export const positiveNumber = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);

export function rootSize(options: { width?: number; height?: number; duration?: number; composition?: { width?: unknown; height?: unknown; duration?: unknown } }): { width: number; height: number; duration: number; warnings: string[] } {
  const num = positiveNumber;
  const c = options.composition ?? {};
  const cw = num(c.width), ch = num(c.height), cd = num(c.duration);
  const warnings: string[] = [];
  const duration = options.duration ?? cd ?? 10;
  if (options.duration !== undefined && cd !== undefined && cd !== options.duration) {
    warnings.push(`pixi-effects: movie.init(): duration ${options.duration} and the composition's duration ${cd} differ: the movie is ${options.duration} s (write the length in one place)`);
  }
  const width = options.width ?? cw ?? 1920, height = options.height ?? ch ?? 1080;
  const initSized = options.width !== undefined || options.height !== undefined;
  if (initSized && (cw !== undefined || ch !== undefined) && ((cw ?? width) !== width || (ch ?? height) !== height)) {
    warnings.push(`pixi-effects: movie.init(): width × height ${width} × ${height} and the composition's ${cw ?? width} × ${ch ?? height} differ: the movie is ${width} × ${height} (write the size in one place)`);
  }
  return { width, height, duration, warnings };
}

/**
 * The length a `movie.rebuild()` gives the movie, by the size's rule. `rebuild({ duration })` sets it and makes it written from then on;
 * otherwise a written length (`init({ duration })`, or an earlier `rebuild({ duration })`) stays, and a composition whose own `duration`
 * differs is said; a length nobody wrote follows the new composition's `duration` (the current length when it has none, or one that is
 * not a positive number). `given` is checked by the caller; a `composition` is passed only when the rebuild brings a new one (the one on
 * stage was said when it came).
 */
export function rebuildDuration(o: { current: number; written: boolean; given?: number; composition?: { duration?: unknown } }): { duration: number; written: boolean; warning: string | null } {
  const cd = positiveNumber(o.composition?.duration);
  if (o.given !== undefined) {
    const warning = cd !== undefined && cd !== o.given
      ? `pixi-effects: movie.rebuild(): duration ${o.given} and the composition's duration ${cd} differ: the movie is ${o.given} s (write the length in one place)`
      : null;
    return { duration: o.given, written: true, warning };
  }
  if (!o.written) return { duration: cd ?? o.current, written: false, warning: null };
  const warning = cd !== undefined && cd !== o.current
    ? `pixi-effects: movie.rebuild(): the movie's duration ${o.current} and the composition's duration ${cd} differ: the movie stays ${o.current} s (write the length in one place, or rebuild({ duration }))`
    : null;
  return { duration: o.current, written: true, warning };
}
