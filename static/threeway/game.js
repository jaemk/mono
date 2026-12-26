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

const kept = (plays, number) => solved(plays[number]) && plays[number].on === number;

/** Days in a row solved on the day itself, up to today or yesterday. */
export function streak(plays, today) {
  let number = kept(plays, today) ? today : today - 1;
  let length = 0;
  while (number > 0 && kept(plays, number)) {
    length++;
    number--;
  }
  return length;
}

/** The most days in a row there have been. */
export function longest(plays, today) {
  let [most, length] = [0, 0];
  for (let number = 1; number <= today; number++) {
    length = kept(plays, number) ? length + 1 : 0;
    most = Math.max(most, length);
  }
  return most;
}

/** Every way a day can stand, and what the page calls it. */
export const STANDINGS = {
  merged: "merged on the day",
  late: "merged later",
  shown: "answer shown",
  conflict: "in conflict",
  open: "not played",
};

export function standing(plays, number) {
  const play = plays[number];
  if (kept(plays, number)) return "merged";
  if (solved(play)) return "late";
  if (play?.gaveUp) return "shown";
  return play?.tries?.length ? "conflict" : "open";
}

/**
 * The months up to today, the last one first, each as `{ month, blank, numbers }`:
 * a date in it, how many days of its first week come before the first puzzle or
 * the 1st, and its puzzles. Weeks start on Monday.
 */
export function months(today) {
  const found = [];
  for (let number = 1; number <= today; number++) {
    const day = dayOf(number);
    if (number === 1 || day.getUTCDate() === 1)
      found.unshift({ month: day, blank: (day.getUTCDay() + 6) % 7, numbers: [] });
    found[0].numbers.push(number);
  }
  return found;
}
