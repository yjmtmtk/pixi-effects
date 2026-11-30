// The screen stays on while a movie plays or exports (movie.init({ keepAwake })): a canvas is not a <video>, so the browser lets the
// screen dim and lock (an iPhone did during a photo movie). One Screen Wake Lock per movie, held while anything wants it.

interface Sentinel { release(): Promise<void>; released?: boolean; addEventListener?(type: 'release', fn: () => void): void }
interface WakeLockLike { request(type: 'screen'): Promise<Sentinel> }
type DocumentLike = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;

/**
 * Holds `navigator.wakeLock.request('screen')` while any reason (`'play'`, `'export'`) is on. The browser lets go of the lock when the tab
 * is hidden: when the page is visible again and it is still wanted, it asks again. A browser without the API, a page that is not a secure
 * context, a refusal (low battery, a policy): nothing is said and nothing fails; the movie plays as it would.
 */
export class ScreenAwake {
  private readonly wakeLock: WakeLockLike | undefined;
  private readonly doc: DocumentLike | undefined;
  private readonly wants = new Set<'play' | 'export'>();
  private held: Sentinel | null = null;
  private asking = false;
  private listening = false;
  private destroyed = false;
  private letGoQueued = false;
  private readonly onVisibility = () => this.sync();

  constructor(env: { wakeLock?: WakeLockLike | undefined; document?: DocumentLike | undefined } = {
    wakeLock: (globalThis as { navigator?: { wakeLock?: WakeLockLike } }).navigator?.wakeLock,
    document: (globalThis as { document?: DocumentLike }).document,
  }) {
    this.wakeLock = env.wakeLock;
    this.doc = env.document;
  }

  /** `why` wants the screen on (`on`) or no longer does. */
  want(why: 'play' | 'export', on: boolean): void {
    if (on) this.wants.add(why); else this.wants.delete(why);
    if (on && !this.listening && this.doc && !this.destroyed) {
      this.listening = true;
      this.doc.addEventListener('visibilitychange', this.onVisibility);
    }
    this.sync();
  }

  /** Lets go of the lock and stops listening; nothing is asked from then on. */
  destroy(): void {
    this.destroyed = true;
    this.wants.clear();
    if (this.listening) { this.doc?.removeEventListener('visibilitychange', this.onVisibility); this.listening = false; }
    this.sync();
  }

  private sync(): void {
    if (this.held?.released) this.held = null;   // the browser let go (the tab was hidden)
    const wanted = this.wants.size > 0 && !this.destroyed;
    if (!wanted) {
      // at the end of the task: a loop pauses and plays in one go, and keeps the lock
      if (this.held && !this.letGoQueued) {
        this.letGoQueued = true;
        queueMicrotask(() => {
          this.letGoQueued = false;
          if (this.wants.size > 0 && !this.destroyed) return;
          const held = this.held;
          this.held = null;
          held?.release().catch(() => {});
        });
      }
      return;
    }
    if (this.held || this.asking || !this.wakeLock || this.doc?.visibilityState === 'hidden') return;
    this.asking = true;
    let asked: Promise<Sentinel>;
    try { asked = this.wakeLock.request('screen'); } catch { this.asking = false; return; }
    asked.then(
      (s) => {
        this.asking = false;
        if (this.wants.size === 0 || this.destroyed) { s.release().catch(() => {}); return; }
        this.held = s;
        s.addEventListener?.('release', () => { if (this.held === s) this.held = null; });
      },
      () => { this.asking = false; },
    );
  }
}
