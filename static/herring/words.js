// The sentences of the page, from numbers. No page, so they can be tested.

import { MONTHS, monthDay } from "./season.js";

export const fahrenheit = (c) => (c * 9) / 5 + 32;
export const number = (n) => Math.round(n).toLocaleString("en-US");

/** How the stream runs, from its flow in cubic feet a second (of this stream, not the gauge's). */
export function flowWord(q, past = false) {
  const verb = past ? "ran" : "runs";
  if (q < 3) return `${verb} very low`;
  if (q < 6) return `${verb} low`;
  if (q < 15) return past ? "ran at its usual level" : "runs at its usual level";
  if (q < 40) return `${verb} high`;
  return `${verb} very high`;
}

/** `h` (0-23) and `mi` as in "4 pm" or "9:12 am". */
export function clock(h, mi = null) {
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const minutes = mi === null ? "" : `:${String(mi).padStart(2, "0")}`;
  return `${h12}${minutes} ${h < 12 ? "am" : "pm"}`;
}

/** "December 30, 2026, 9:12 am" from local parts. Minutes are left out when `mi` is null. */
export function when({ y, m, d, h, mi }) {
  return `${MONTHS[m - 1]} ${d}, ${y}, ${clock(h, mi)}`;
}

/** How long ago, in plain words, for a number of seconds. */
export function age(seconds) {
  if (seconds < 90) return "a minute";
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
}

const span = (first, last) => {
  if (first === last) return `on ${monthDay(first)}`;
  return `between ${monthDay(first)} and ${monthDay(last)}`;
};

/** A calculated number in words: as it is below 100, and "about 3,000" from there on. */
export function about(n) {
  const whole = Math.round(n);
  if (whole < 100) return String(whole);
  const step = 10 ** (Math.floor(Math.log10(whole)) - 1);
  return `about ${number(Math.round(whole / step) * step)}`;
}

const sentence = (text) => text[0].toUpperCase() + text.slice(1);

/**
 * The part of the line about the herring. `c` has:
 * `present` (it is the present), `phase` ('before', 'run', 'over', 'summer'), `waiting`, `up` (that
 * day so far), `last` (the day on which the last ones went up), and `coming`, the first and the
 * last day on which the first ones come. At the present those are the days of the springs that are
 * over, with `late` when they have passed.
 */
export function herringLine(c) {
  const have = c.present ? "have" : "had";
  if (c.phase === "summer") {
    return `The grown herring ${have} gone back to sea. The young ones leave the pond from July to November.`;
  }
  if (c.phase === "before") {
    if (c.present) return `There are no herring now. The first ones are ${c.late ? "later than in other years" : `expected ${span(...c.coming)}`}.`;
    if (c.coming) return `There were no herring yet. The first ones came around ${monthDay(c.coming[0])}.`;
    return "There were no herring. They come from the middle of March.";
  }
  if (c.phase === "over") {
    return `The herring ${have} gone. The last ones went up around ${monthDay(c.last)}.`;
  }
  const w = Math.round(c.waiting);
  const u = Math.round(c.up);
  const day = c.present ? "today" : "that day";
  const wait = c.present ? (w === 1 ? "waits" : "wait") : w === 1 ? "was waiting" : "were waiting";
  const went = c.present ? (u === 1 ? "has" : "have") : "had";
  return `${w === 0 ? "No" : sentence(about(w))} herring ${wait} at the foot of the ladder, and ${u === 0 ? "none" : about(u)} ${went} gone up ${day}.`;
}

/** The whole line: the water, the stream, and the herring. The page has the time above the scene. */
export function line({ temp, flow, present, herring }) {
  return `The water ${present ? "is" : "was"} ${Math.round(fahrenheit(temp))} F and the stream ${flowWord(flow, !present)}. ${herring}`;
}
