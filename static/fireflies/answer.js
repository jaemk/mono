// What a male takes for an answer (FIREFLY-5) and what the female predator does (FIREFLY-6).

import { answerOf } from "./species.js";

/** The longest that the light stays on in one press, in seconds. */
export const MAX_HOLD = 1;
/** Presses within `FLICKER_SPAN` seconds, this many or more, are a light that is on and off all the time. */
export const FLICKER_PRESSES = 4;
export const FLICKER_SPAN = 6;

/** How far from the right moment a press may start: 20% of the delay or 0.25 s, whichever is more. */
export const tolerance = (delay) => Math.max(0.2 * delay, 0.25);

/**
 * The moment at which a female's answer belongs, after his last flash ended at `flashEnd`:
 * `{ center, tol, from, to, dur }`, or null for a kind whose answer the page does not know.
 */
export function answerWindow(kind, tempF, flashEnd) {
  const answer = answerOf(kind, tempF);
  if (!answer) return null;
  const tol = tolerance(answer.delay);
  const center = flashEnd + answer.delay;
  return { center, tol, from: center - tol, to: center + tol, dur: answer.dur };
}

/**
 * What a press that starts at `start` is to a male: `during` (his light was on), `unknown` (a
 * kind that cannot be answered), `early`, `late`, or `right`, with `by` seconds from the right
 * moment.
 */
export function judge({ kind, tempF, pulses, flashEnd, start }) {
  const window = answerWindow(kind, tempF, flashEnd);
  if (!window) return { verdict: "unknown", by: 0 };
  if (pulses.some((pulse) => start >= pulse.at && start <= pulse.at + pulse.dur)) {
    return { verdict: "during", by: 0, window };
  }
  const off = start - window.center;
  if (Math.abs(off) <= window.tol + 1e-9) return { verdict: "right", by: Math.abs(off), window };
  return { verdict: off < 0 ? "early" : "late", by: Math.abs(off), window };
}

/** Whether a press that overlaps a flash of his answers no one: any part of the press in a pulse. */
export const overlaps = (pulses, start, end) => pulses.some((pulse) => start < pulse.at + pulse.dur && end > pulse.at);

/**
 * Whether the light is on and off all the time: the starts of the presses so far, the last at `now`.
 * A male that flashes more often than every 3 s (warm evenings) is answered once for each flash, so
 * for him the span is two of his intervals at most.
 */
export function isFlicker(starts, now, interval = Infinity) {
  const span = Math.min(FLICKER_SPAN, 2 * interval);
  return starts.filter((s) => now - s <= span).length >= FLICKER_PRESSES;
}

/** `short` or `long` when a press is less than a third or more than three times her flash, else `ok`. */
export function lengthVerdict(kind, tempF, held) {
  const answer = answerOf(kind, tempF);
  if (!answer) return "ok";
  if (held < answer.dur / 3) return "short";
  if (held > answer.dur * 3) return "long";
  return "ok";
}

/** The chance that she answers a flash of a male in range that she has not answered yet. Once she has, she answers each. */
export const PREDATOR_CHANCE = 0.3;
/** How near, in meters, a male is to see her. */
export const PREDATOR_RANGE = 9;
