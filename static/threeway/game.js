// The game around the puzzles: which day has which, what was played, and what
// gets shared. No DOM in here.

/** Puzzle 1 came out on this day. */
const FIRST_DAY = Date.UTC(2026, 11, 14);
const DAY = 86_400_000;

/** The number of the puzzle for the day it is where the player is. */
export function numberOn(date) {
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.max(1, Math.round((day - FIRST_DAY) / DAY) + 1);
}

/** The day of a puzzle, as midnight UTC. */
export function dayOf(number) {
  return new Date(FIRST_DAY + (number - 1) * DAY);
}

/** Puzzles come around again once they have all been. */
export function pick(puzzles, number) {
  return puzzles[(number - 1) % puzzles.length];
}

/** A try as a line of a diff: + for a test that passes, - for one that fails. */
export function pattern(results) {
  return results.map((r) => (r.ok ? "+" : "-")).join("");
}

export const solved = (play) => Boolean(play?.done && !play.gaveUp);

export function tries(n) {
  return n === 1 ? "1 try" : `${n} tries`;
}

export function shareText(number, play, url) {
  const head = solved(play)
    ? `Threeway ${number}: merged in ${tries(play.tries.length)}`
    : `Threeway ${number}: still in conflict`;
  return [head, ...play.tries, url].join("\n");
}

/** Days in a row solved on the day itself, up to today or yesterday. */
export function streak(plays, today) {
  const kept = (number) => solved(plays[number]) && plays[number].on === number;
  let number = kept(today) ? today : today - 1;
  let length = 0;
  while (number > 0 && kept(number)) {
    length++;
    number--;
  }
  return length;
}
