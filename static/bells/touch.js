// A touch: the rows that are rung, the calls, and the times of the blows (BELLS-7, BELLS-8).
//
// Rows are counted from 0. Even rows are handstrokes and odd rows backstrokes, and a whole pull
// is a handstroke row and the backstroke row after it. The rows before the first change end in
// the row that the course starts from, which is row 0 of the method.

import { rounds } from "./notation.js";
import { rows as methodRows } from "./methods.js";

/** The seconds in a whole pull when nothing else is chosen. */
export const DEFAULT_PULL = 3.9;
export const MIN_PULL = 3;
export const MAX_PULL = 8;

/** When the opening calls are made, in seconds before the first blow. */
export const INTRO = [
  { at: -4, text: "Look to" },
  { at: -2.5, text: "Treble's going" },
  { at: -1, text: "She's gone" },
];

/** The space between two blows, in a whole pull of `pull` seconds on `n` bells. */
export const space = (n, pull) => pull / (2 * n + 1);

/** The time of the blow at place `p` (from 0) of row `r` (from 0), from the start of row 0. */
export function blowTime(r, p, n, pull) {
  const gap = space(n, pull);
  return Math.floor(r / 2) * pull + (r % 2) * n * gap + p * gap;
}

/**
 * Builds a touch from `segments`: `{ rounds: pulls }` for whole pulls of rounds, and `{ method }`
 * (from `prepare` in methods.js) for the changes of a method that starts and ends in rounds. The
 * first segment is rounds. `muffled` is `"half"` to muffle the backstrokes.
 *
 * Returns `{ n, rows, pulls, marks, calls, muffled }`. `marks[r]` says what row `r` is:
 * `{ segment, change, leadEnd }`, where `change` is the number of the change that made the row
 * in its method, or 0 for rounds. `calls` are the texts of the conductor and the whole pull that
 * each is made in.
 */
export function build(segments, { muffled = "none" } = {}) {
  let n = 0;
  for (const segment of segments) if (segment.method) n = segment.method.n;
  if (!n) throw new Error("a touch needs a method");
  const rows = [];
  const marks = [];
  const calls = [];
  const rung = rounds(n);
  const push = (row, mark) => {
    rows.push(row);
    marks.push(mark);
  };
  segments.forEach((segment, index) => {
    if (segment.rounds) {
      for (let i = 0; i < segment.rounds * 2; i++) push(rung, { segment: index, change: 0, leadEnd: false });
      return;
    }
    const { method } = segment;
    if (rows.length < 2 || rows.length % 2 !== 0) throw new Error("changes start at a handstroke, after rounds");
    const { rows: course, calls: calling } = methodRows(method);
    const base = rows.length - 1;
    calls.push({ pull: Math.floor(rows.length / 2) - 1, text: `Go ${method.name}` });
    for (let c = 1; c < course.length; c++) {
      push(course[c], { segment: index, change: c, leadEnd: c % method.lead === 0 });
    }
    // The row of the changes that comes back to rounds is the last one.
    const last = base + course.length - 1;
    if (method.extent) {
      for (let k = 0; k < calling.length; k++) {
        const text = { b: "Bob", s: "Single" }[calling[k]];
        const row = base + (k + 1) * method.lead;
        if (text) calls.push({ pull: Math.floor(row / 2) - 1, text });
      }
    }
    calls.push({ pull: Math.floor(last / 2), text: "That's all" });
    // A whole pull that the changes did not fill is made up with rounds.
    if (rows.length % 2 === 1) push(rung, { segment: index, change: 0, leadEnd: false });
  });
  const pulls = rows.length / 2;
  calls.push({ pull: pulls - 1, text: "Stand" });
  calls.sort((a, b) => a.pull - b.pull);
  return { n, rows, pulls, marks, calls, muffled };
}

/** The touch that the page rings for a method (BELLS-7). */
export function standard(method) {
  return build([{ rounds: 2 }, { method }, { rounds: 2 }]);
}

/** True when row `r` of `touch` is struck muffled. */
export const isMuffled = (touch, r) => touch.muffled === "full" || (touch.muffled === "half" && r % 2 === 1);

/**
 * The blows of whole pull `w` that starts at `start` seconds and takes `pull` seconds:
 * `{ t, r, p, bell, w, half, hand }`. `half` is half a row, which a press may be away from the blow.
 */
export function pullBlows(touch, w, start, pull) {
  const n = touch.n;
  const gap = space(n, pull);
  const blows = [];
  for (let k = 0; k < 2; k++) {
    const r = w * 2 + k;
    for (let p = 0; p < n; p++) {
      blows.push({
        t: start + k * n * gap + p * gap,
        r,
        p,
        bell: touch.rows[r][p],
        w,
        half: (n * gap) / 2,
        hand: k === 0,
      });
    }
  }
  return blows;
}

/** Every blow of `touch` with the same pull throughout. */
export function allBlows(touch, pull, start = 0) {
  const out = [];
  for (let w = 0; w < touch.pulls; w++) out.push(...pullBlows(touch, w, start + w * pull, pull));
  return out;
}

/**
 * Hands out the whole pulls of a touch in order as time passes. A change of speed is for the
 * pulls that have not been handed out.
 */
export class Pacer {
  /** `start` is the time of the first blow of whole pull `from`. */
  constructor(touch, { start, pull = DEFAULT_PULL, from = 0 }) {
    this.touch = touch;
    this.pull = pull;
    this.next = from;
    this.nextStart = start;
    /** The pulls that have been handed out: `{ w, start, pull }`. */
    this.handed = [];
  }

  get done() {
    return this.next >= this.touch.pulls;
  }

  /** The seconds of every whole pull from now on. */
  speed(pull) {
    this.pull = Math.min(MAX_PULL, Math.max(MIN_PULL, pull));
  }

  /** The pulls that start before `horizon`, with their blows. */
  take(horizon) {
    const out = [];
    while (!this.done && this.nextStart < horizon) {
      const entry = { w: this.next, start: this.nextStart, pull: this.pull };
      this.handed.push(entry);
      out.push({ ...entry, blows: pullBlows(this.touch, entry.w, entry.start, entry.pull) });
      this.next += 1;
      this.nextStart += this.pull;
    }
    return out;
  }

  /** Forgets the pulls that start after `time`, to be handed out again. */
  takeBack(time) {
    while (this.handed.length && this.handed[this.handed.length - 1].start > time) {
      const entry = this.handed.pop();
      this.next = entry.w;
      this.nextStart = entry.start;
    }
  }

  /** The time of the end of the pull `w`, if it has been handed out. */
  endOf(w) {
    const entry = this.handed.find((e) => e.w === w);
    return entry ? entry.start + entry.pull : null;
  }
}
