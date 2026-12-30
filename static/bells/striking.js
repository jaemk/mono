// Ringing a bell by hand: which blow a pull counts for, and how even the blows are
// (BELLS-18, BELLS-19).

/** Blows needed before the two numbers are given. */
export const ENOUGH = 4;

/**
 * The index of the due blow that a blow at `t` counts for: the nearest of `blows` (`{ t, half }`
 * in order of time) when it is less than its `half` away and has none yet (`taken` is the set of
 * indexes with one). Otherwise -1.
 */
export function claim(blows, taken, t) {
  if (!blows.length) return -1;
  let lo = 0;
  let hi = blows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (blows[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  let best = -1;
  for (const i of [lo - 1, lo]) {
    if (i < 0 || i >= blows.length) continue;
    if (best < 0 || Math.abs(blows[i].t - t) < Math.abs(blows[best].t - t)) best = i;
  }
  if (Math.abs(blows[best].t - t) >= blows[best].half) return -1;
  return taken.has(best) ? -1 : best;
}

/**
 * The numbers of a set of blows: `offsets` are how late each blow was in milliseconds (early is
 * negative), `missed` how many had no pull. `mean` and `spread` (the standard deviation) are
 * null until there are `ENOUGH` blows.
 */
export function summary(offsets, missed) {
  const count = offsets.length;
  if (count < ENOUGH) return { count, missed, mean: null, spread: null };
  const mean = offsets.reduce((sum, x) => sum + x, 0) / count;
  const variance = offsets.reduce((sum, x) => sum + (x - mean) ** 2, 0) / (count - 1);
  return { count, missed, mean, spread: Math.sqrt(variance) };
}

/** The sentences for a summary: `{ line, note, missed }`, each empty when there is nothing to say. */
export function sentences({ mean, spread, missed }) {
  let line = "";
  let note = "";
  if (mean !== null) {
    const ms = Math.round(Math.abs(mean));
    const how = ms === 0 ? "on time" : `${ms} ms ${mean < 0 ? "early" : "late"}`;
    line = `Your blows are ${how} on average and vary by ${Math.round(spread)} ms.`;
    note = "A delay in your device's sound or keys can shift the average. The second number is your striking: below 50 ms sounds even.";
  }
  const lost = missed ? `${missed} ${missed === 1 ? "blow" : "blows"} missed.` : "";
  return { line, note, missed: lost };
}
