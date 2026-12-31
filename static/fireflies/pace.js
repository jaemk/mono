// Whether the frames come fast enough, and with how many pixels to draw when they do not.

/** Slower than this many milliseconds for each frame is too slow. */
export const SLOW = 26;
const FRAMES = 50;
/** Fewer pixels are only worth it when they make a frame at least this much shorter. */
const GAIN = 0.85;

/**
 * Takes the time between frames and gives the level of detail to draw with: 0 is the finest, up to
 * `levels - 1`. When a lower level makes no difference (a phone that saves power shows 30 frames a
 * second, whatever the page does) it goes back to the finer one and stays there.
 */
export class Pace {
  constructor(levels) {
    this.levels = levels;
    this.level = 0;
    this.times = [];
    this.before = 0;
    this.settled = false;
  }

  /** The new level after a frame that took `ms`, or null while nothing changes. */
  frame(ms) {
    // a second or more without a frame: the page was away
    if (this.settled || !(ms > 0) || ms > 1000) return null;
    this.times.push(ms);
    if (this.times.length < FRAMES) return null;
    const middle = this.times.sort((a, b) => a - b)[FRAMES >> 1];
    this.times = [];
    if (this.before && middle > this.before * GAIN) {
      this.settled = true;
      this.level--;
      return this.level;
    }
    this.before = 0;
    if (middle <= SLOW || this.level === this.levels - 1) return null;
    this.before = middle;
    this.level++;
    return this.level;
  }
}
