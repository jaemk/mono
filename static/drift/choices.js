// What is chosen when a bottle is dropped, without the page: the arrow of the current, a name that is
// not in use, and the bottle of a drop whose answer was lost.

import { STILL_MS } from "./words.js";

/** The arrow is this long (in pixels) at a weak current, and this long from `FULL_MS` on. */
export const ARROW_MIN = 34;
export const ARROW_MAX = 90;
export const FULL_MS = 1.5;

/** The length of the arrow for a speed in m/s, or 0 where the water is hardly moving. */
export function arrowLength(ms) {
  if (!(ms >= STILL_MS)) return 0;
  const share = Math.min((ms - STILL_MS) / (FULL_MS - STILL_MS), 1);
  return ARROW_MIN + (ARROW_MAX - ARROW_MIN) * share;
}

/**
 * A name made of a word of each list that is not in `taken` (a Set) and is not `avoid`. `random()` gives
 * numbers in [0, 1). When `avoid` is the only name left, it is `avoid`; when every name is taken, any name.
 */
export function pickName({ first, second }, taken, random = Math.random, avoid = null) {
  const word = (list) => list[Math.floor(random() * list.length)];
  for (let i = 0; i < 200; i++) {
    const name = `${word(first)} ${word(second)}`;
    if (!taken.has(name) && name !== avoid) return name;
  }
  for (const a of first) {
    for (const b of second) if (!taken.has(`${a} ${b}`) && `${a} ${b}` !== avoid) return `${a} ${b}`;
  }
  if (avoid !== null && !taken.has(avoid)) return avoid;
  return `${word(first)} ${word(second)}`;
}

/** The bottle of the visitor that is in the sea with this name and glass, dropped at this place (the number of it), or null. */
export function findDropped(bottles, { lat, lon, glass, name }) {
  const near = (a, b) => Math.abs(a - b) < 2e-4;
  const found = bottles.find(
    (b) => b.id > 100 && b.name === name && b.glass === glass && b.from && near(b.from[0], lat) && Math.abs((((b.from[1] - lon) % 360) + 540) % 360 - 180) < 2e-4,
  );
  return found ? found.id : null;
}

/** Degrees rounded to 4 decimals, which is as exact as the server takes a place. */
export const fourDecimals = (x) => Math.round(x * 1e4) / 1e4;
