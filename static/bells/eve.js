// New Year's Eve (BELLS-21, BELLS-23): the plan of the ringing around midnight, and where it is
// at any moment. Times are milliseconds since the epoch, from the visitor's clock.

import { DEFAULT_PULL, build, INTRO } from "./touch.js";
import { find, prepare } from "./methods.js";

const PULL_MS = DEFAULT_PULL * 1000;
/** The bells stand this long before midnight. */
const SILENCE_MS = 10_000;
/** The tenor strikes midnight this many times, this far apart. */
const STRIKES = 12;
const STRIKE_GAP_MS = 4000;
/** The ringing in of the new year starts this long after midnight. */
const IN_AT_MS = 60_000;
/** Whole pulls from the start of the hearing for `Hear how the year ends` to midnight, as near 45 s. */
const HEAR_PULLS = 9;

const minor = () => prepare(find("plain-bob-minor"), true);
const plain = (id) => prepare(find(id));

/** True on December 31 by the clock of the visitor. */
export function isEveDay(ms) {
  const day = new Date(ms);
  return day.getMonth() === 11 && day.getDate() === 31;
}

/** The midnight that ends the day of `ms`, by the clock of the visitor. */
export function midnightAfter(ms) {
  const day = new Date(ms);
  return new Date(day.getFullYear() + 1, 0, 1).getTime();
}

/**
 * The ringing around `midnight`. `parts` are in order: the old year out (`touch`, half-muffled),
 * the tenor's twelve (`strikes`), and the new year in (`touch`, open). A touch has `start`, the
 * time of its first blow, `end`, and `intro`, the times of the opening calls.
 */
export function plan(midnight, pull = DEFAULT_PULL) {
  const ms = pull * 1000;
  const out = build([{ rounds: 10 }, { method: minor() }], { muffled: "half" });
  const outStart = midnight - SILENCE_MS - out.pulls * ms;
  const tenor = out.n;
  const inn = build([
    { rounds: 8 },
    { method: plain("cambridge-surprise-minor") },
    { rounds: 4 },
    { method: plain("plain-bob-minor") },
    { rounds: 8 },
  ]);
  const inStart = midnight + IN_AT_MS;
  const touchPart = (id, touch, start, label) => ({
    id,
    kind: "touch",
    label,
    touch,
    start,
    pull: ms,
    end: start + touch.pulls * ms,
    intro: INTRO.map(({ at, text }) => ({ time: start + at * 1000, text })),
  });
  const parts = [
    touchPart("out", out, outStart, "The old year out"),
    {
      id: "twelve",
      kind: "strikes",
      label: "Midnight",
      bell: tenor,
      n: tenor,
      times: Array.from({ length: STRIKES }, (_, i) => midnight + i * STRIKE_GAP_MS),
      start: midnight,
      end: midnight + (STRIKES - 1) * STRIKE_GAP_MS + 2000,
    },
    touchPart("in", inn, inStart, "The new year in"),
  ];
  return { midnight, pull: ms, parts, start: parts[0].intro[0].time, end: parts[2].end };
}

/**
 * Where the ringing is at `now`: `before`, `ringing`, or `over`, and for `ringing` the part and,
 * in a touch, the whole pull that is being rung, or null between the parts.
 */
export function where(p, now) {
  if (now < p.start) return { state: "before" };
  if (now >= p.end) return { state: "over" };
  for (let i = 0; i < p.parts.length; i++) {
    const part = p.parts[i];
    if (now < part.start - (part.intro ? 4000 : 0) || now >= part.end) continue;
    if (part.kind === "touch" && now >= part.start) {
      return { state: "ringing", part: i, w: Math.floor((now - part.start) / part.pull) };
    }
    return { state: "ringing", part: i, w: null };
  }
  return { state: "ringing", part: null, w: null };
}

/**
 * Where to join the ringing when it is wanted from `now`, with `lead` ms to get ready: the part,
 * the whole pull of a touch or the number of the next strike, and the time that it starts at.
 * Null when it is over.
 */
export function join(p, now, lead = 0) {
  const at = now + lead;
  for (let i = 0; i < p.parts.length; i++) {
    const part = p.parts[i];
    if (at >= part.end) continue;
    if (part.kind === "strikes") {
      const next = part.times.findIndex((t) => t >= at);
      if (next < 0) continue;
      return { part: i, from: next, time: part.times[next] };
    }
    const w = at <= part.start ? 0 : Math.ceil((at - part.start) / part.pull);
    if (w >= part.touch.pulls) continue;
    return { part: i, from: w, time: part.start + w * part.pull };
  }
  return null;
}

/**
 * The plan for `Hear how the year ends`: a midnight, and the place to join, 45 seconds before it
 * (the whole pull that starts nearest after), when started at `now` with `lead` ms to get ready.
 */
export function hear(now, lead = 0) {
  const midnight = now + lead + SILENCE_MS + HEAR_PULLS * PULL_MS;
  const p = plan(midnight);
  const out = p.parts[0];
  return { plan: p, at: { part: 0, from: out.touch.pulls - HEAR_PULLS, time: now + lead } };
}

/** `ms` as a time of day, as `11:35 pm`. */
export function clock(ms) {
  const day = new Date(ms);
  const h = day.getHours();
  const m = String(day.getMinutes()).padStart(2, "0");
  return `${h % 12 || 12}:${m} ${h < 12 ? "am" : "pm"}`;
}
