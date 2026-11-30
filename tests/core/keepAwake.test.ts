import { describe, it, expect, vi } from 'vitest';
import { ScreenAwake } from '../../src/core/keepAwake';

/** A fake Screen Wake Lock: each request gives a sentinel; `drop()` is the browser letting go of the held one (the tab was hidden). */
function fakeLock(opts: { refuse?: boolean; slow?: boolean } = {}) {
  const sentinels: Array<{ released: boolean; release: ReturnType<typeof vi.fn>; listeners: Array<() => void> }> = [];
  let pending: Array<() => void> = [];
  const wakeLock = {
    request: vi.fn((type: 'screen') => {
      expect(type).toBe('screen');
      if (opts.refuse) return Promise.reject(Object.assign(new Error('not allowed'), { name: 'NotAllowedError' }));
      const s = { released: false, listeners: [] as Array<() => void>, release: vi.fn(async () => { s.released = true; }), addEventListener: (_: 'release', f: () => void) => { s.listeners.push(f); } };
      sentinels.push(s);
      if (opts.slow) return new Promise(resolve => { pending.push(() => resolve(s)); });
      return Promise.resolve(s);
    }),
  };
  const drop = () => { const s = sentinels[sentinels.length - 1]!; s.released = true; for (const f of s.listeners) f(); };
  const resolvePending = () => { for (const f of pending) f(); pending = []; };
  return { wakeLock, sentinels, drop, resolvePending };
}
function fakeDocument() {
  const listeners = new Map<string, Set<() => void>>();
  return {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (t: string, f: () => void) => { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t)!.add(f); },
    removeEventListener: (t: string, f: () => void) => { listeners.get(t)?.delete(f); },
    fire(t: string) { for (const f of listeners.get(t) ?? []) f(); },
    count: (t: string) => listeners.get(t)?.size ?? 0,
  };
}
const settle = () => new Promise(r => setTimeout(r, 0));

describe('ScreenAwake: one screen wake lock while the movie plays or exports', () => {
  it('asks once while anything wants it, and lets go when nothing does', async () => {
    const l = fakeLock(), doc = fakeDocument();
    const a = new ScreenAwake({ wakeLock: l.wakeLock, document: doc as never });
    a.want('play', true);
    await settle();
    expect(l.wakeLock.request).toHaveBeenCalledOnce();
    a.want('export', true);
    a.want('play', false);
    await settle();
    expect(l.wakeLock.request).toHaveBeenCalledOnce();
    expect(l.sentinels[0]!.release).not.toHaveBeenCalled();
    a.want('export', false);
    await settle();
    expect(l.sentinels[0]!.release).toHaveBeenCalledOnce();
  });

  it('asks again when the page is visible again after the browser let go (the tab was hidden), only while it is wanted', async () => {
    const l = fakeLock(), doc = fakeDocument();
    const a = new ScreenAwake({ wakeLock: l.wakeLock, document: doc as never });
    a.want('play', true);
    await settle();
    doc.visibilityState = 'hidden';
    l.drop();
    doc.fire('visibilitychange');
    await settle();
    expect(l.wakeLock.request).toHaveBeenCalledOnce();
    doc.visibilityState = 'visible';
    doc.fire('visibilitychange');
    await settle();
    expect(l.wakeLock.request).toHaveBeenCalledTimes(2);
    a.want('play', false);
    await settle();
    l.drop();
    doc.fire('visibilitychange');
    await settle();
    expect(l.wakeLock.request).toHaveBeenCalledTimes(2);
  });

  it('a refusal and a browser without the API: nothing thrown, nothing unhandled', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const refused = new ScreenAwake({ wakeLock: fakeLock({ refuse: true }).wakeLock, document: fakeDocument() as never });
      expect(() => refused.want('play', true)).not.toThrow();
      const none = new ScreenAwake({ wakeLock: undefined, document: fakeDocument() as never });
      expect(() => { none.want('play', true); none.want('play', false); none.destroy(); }).not.toThrow();
      await settle(); await settle();
      expect(unhandled).not.toHaveBeenCalled();
    } finally { process.off('unhandledRejection', unhandled); }
  });

  it('a lock that arrives after it stopped being wanted is let go at once', async () => {
    const l = fakeLock({ slow: true });
    const a = new ScreenAwake({ wakeLock: l.wakeLock, document: fakeDocument() as never });
    a.want('play', true);
    a.want('play', false);
    l.resolvePending();
    await settle();
    expect(l.sentinels[0]!.release).toHaveBeenCalledOnce();
  });

  it('destroy() lets go and stops listening', async () => {
    const l = fakeLock(), doc = fakeDocument();
    const a = new ScreenAwake({ wakeLock: l.wakeLock, document: doc as never });
    a.want('play', true);
    await settle();
    expect(doc.count('visibilitychange')).toBe(1);
    a.destroy();
    await settle();
    expect(l.sentinels[0]!.release).toHaveBeenCalledOnce();
    expect(doc.count('visibilitychange')).toBe(0);
    a.want('play', true);
    await settle();
    expect(l.wakeLock.request).toHaveBeenCalledOnce();
  });
});
