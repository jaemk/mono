// The bell that the visitor rings: what the hand on its rope does, and the strokes that come of it
// (BELLS-18). Pure. Every time here is the time of what can be heard, in seconds.

import { TO_BLOW } from "./rope.js";
import { claim } from "./striking.js";

/** How long before a pull is due the bar starts to fill, in seconds. */
export const CUE = 1;

export class Ringer {
  /** `blows` gives the blows that are due for the bell, in order, and `rows` is how many rows there are. */
  constructor(blows, rows) {
    this.blows = blows;
    this.rows = rows;
    /** Whether the rope is in the hand. */
    this.held = false;
    /** What the bell did: `{ t, hand }`, the time of each blow and the stroke that it came on. */
    this.strokes = [];
    /** The indexes of the blows that have a pull, and of those that were missed. */
    this.taken = new Set();
    this.lost = new Set();
    /** How late each blow was in milliseconds, and the same by its row (null for a missed one). */
    this.offsets = [];
    this.press = new Map();
    /** The first blow that may still be waiting for its pull. */
    this.at = 0;
  }

  get missed() {
    return this.lost.size;
  }

  /** The next blow that waits for a pull at `t`, if it is known yet. */
  next(t) {
    const blows = this.blows();
    while (this.at < blows.length && (this.taken.has(this.at) || this.lost.has(this.at))) this.at += 1;
    for (let i = this.at; i < blows.length; i++) {
      if (!this.taken.has(i) && blows[i].t + blows[i].half > t + TO_BLOW) return blows[i];
    }
    return null;
  }

  /** True when the last blow of the touch has had its pull or was missed. */
  get over() {
    const blows = this.blows();
    const i = blows.length - 1;
    return i >= 0 && blows[i].r === this.rows - 1 && (this.taken.has(i) || this.lost.has(i));
  }

  /**
   * The hand closes on the rope (`held`) or lets go of it at `t`. Returns the stroke that this
   * starts, `{ t, hand }` with the time of its blow, or null when the bell does not move.
   */
  hand(held, t) {
    if (held === this.held) return null;
    this.held = held;
    const blows = this.blows();
    const first = blows[0];
    const last = this.strokes[this.strokes.length - 1];
    const strikes = t + TO_BLOW;
    if (!first || this.over) return null;
    // the bell stands on its stay until the first pull is due, and the hand only takes the rope
    if (!last && (strikes <= first.t - first.half || (held && strikes < first.t))) return null;
    // on its way to the blow
    if (last && t < last.t) return null;
    const stroke = { t: strikes, hand: last ? !last.hand : true };
    this.strokes.push(stroke);
    const i = claim(blows, this.taken, strikes);
    if (i >= 0) {
      const offset = (strikes - blows[i].t) * 1000;
      this.taken.add(i);
      this.offsets.push(offset);
      this.press.set(blows[i].r, offset);
    }
    return stroke;
  }

  /** The hand is gone from the rope without a pull, as when the page loses the keyboard. */
  drop() {
    this.held = false;
  }

  /** Counts the blows whose time for a pull was over at `t`. */
  miss(t) {
    const blows = this.blows();
    for (let i = this.at; i < blows.length; i++) {
      if (blows[i].t + blows[i].half >= t) break;
      if (this.taken.has(i) || this.lost.has(i)) continue;
      this.lost.add(i);
      this.press.set(blows[i].r, null);
    }
  }

  /**
   * What the visitor has to do at `t`: `say` is `"take"` (hold of the rope), `"go"` (let go), or
   * `"pull"`, and `fill` goes from 0 to 1 in the second before it is due.
   */
  cue(t) {
    const next = this.over ? null : this.next(t);
    const left = next ? next.t - TO_BLOW - t : Infinity;
    if (!this.held && !this.strokes.length && (left > 0 || !next)) return { say: "take", fill: 0 };
    return { say: this.held ? "go" : "pull", fill: Math.min(1, Math.max(0, 1 - left / CUE)) };
  }
}
