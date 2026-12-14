// One recorded track (1.8): its notes, collected while the score is read, then played through spessasynth_core into the scratch bus,
// where the effect chain and the mix take over exactly as for a synth voice.
import type { SpessasynthModule } from './player';
import type { RecordingEntry } from './sounds';
import type { Bus } from './synth';
import { VELOCITY_CURVE } from './catalog';

interface Note { on: number; off: number; key: number; vel: number; id: number }

/** How long a recording may ring after its last note is released (a cymbal, a piano's release) before it is cut. */
const TAIL_SECONDS = 4;
/** The player is fed in blocks of at most this many samples, split where a note starts or stops. */
const BLOCK = 128;
/** About this many samples are played between two yields of renderSteps. */
const SLICE = 65536;

export class RecordedTrack {
  private readonly notes: Note[] = [];

  constructor(private readonly player: SpessasynthModule, private readonly entry: RecordingEntry, private readonly sampleRate: number) {}

  /**
   * One note: MIDI `key`, from sample `start` for `length` samples, `velocity` 0..1. A kit ignores the length: its hits ring out,
   * as a drum does.
   */
  note(key: number, start: number, length: number, velocity: number): void {
    this.notes.push({ on: start, off: this.entry.kit ? Infinity : start + Math.max(1, length), key, vel: VELOCITY_CURVE(velocity), id: this.notes.length });
  }

  /** Adds the notes, times the recording's gain, into `bus` (samples past its end are dropped). */
  renderInto(bus: Bus): void {
    for (const _ of this.renderSteps(bus)) { /* all at once */ }
  }

  /** As renderInto, in slices of about SLICE samples: each `yield` is a moment the caller may give the page back (`renderMusicAsync`). */
  *renderSteps(bus: Bus): Generator<void, void, void> {
    if (this.notes.length === 0) return;
    const total = bus.L.length;
    const synth = new this.player.SpessaSynthProcessor(this.sampleRate, { effectsEnabled: false });
    synth.soundBankManager.addSoundBank(this.entry.bank, 'main');
    const ch = this.entry.kit ? 9 : 0;
    synth.programChange(ch, this.entry.program);

    type Ev = { at: number; on: boolean; n: Note };
    const events: Ev[] = [];
    let last = 0;
    for (const n of this.notes) {
      events.push({ at: n.on, on: true, n });
      if (n.off !== Infinity) events.push({ at: n.off, on: false, n });
      last = Math.max(last, n.off === Infinity ? n.on : n.off);
    }
    // in time order; at one moment a release goes before a new press, and notes keep the order they were written in
    events.sort((a, b) => a.at - b.at || Number(a.on) - Number(b.on) || a.n.id - b.n.id);
    const stop = Math.min(total, last + Math.round(TAIL_SECONDS * this.sampleRate));
    const first = events[0]!.at;
    if (first >= stop) return;
    const L = new Float32Array(BLOCK), R = new Float32Array(BLOCK);
    const g = this.entry.gain, oL = bus.L, oR = bus.R;
    // an instrument's key pressed again while it still sounds is released first, and the earlier note's own release is then skipped;
    // a drum struck again rings on, as a real one does (the bank's exclusive classes still let a closed hi-hat choke an open one)
    const holder = new Map<number, number>();
    let e = 0, sliced = 0;
    for (let i = first; i < stop; ) {
      while (e < events.length && events[e]!.at <= i) {
        const { on, n } = events[e++]!;
        if (on) {
          if (holder.has(n.key) && !this.entry.kit) synth.noteOff(ch, n.key);
          synth.noteOn(ch, n.key, n.vel);
          holder.set(n.key, n.id);
        } else if (holder.get(n.key) === n.id) {
          synth.noteOff(ch, n.key);
          holder.delete(n.key);
        }
      }
      const next = e < events.length ? events[e]!.at : stop;
      const len = Math.max(1, Math.min(BLOCK, next - i, stop - i));
      L.fill(0, 0, len); R.fill(0, 0, len);
      synth.process(L, R, 0, len);
      for (let k = 0; k < len; k++) { oL[i + k]! += L[k]! * g; oR[i + k]! += R[k]! * g; }
      i += len;
      if ((sliced += len) >= SLICE) { sliced = 0; yield; }
    }
  }
}
