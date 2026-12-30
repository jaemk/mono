// Place notation and the rows it makes (BELLS-3, BELLS-6).

/** The names of the places, from the 1st to the 12th. */
export const PLACE_NAMES = "1234567890ET";

/** The most changes that a course is followed for. */
export const LIMIT = 5040;

const place = (c) => PLACE_NAMES.indexOf(c);

/** `row` as digits: bell 1 is `1`, bell 10 is `0`. */
export function rowName(row) {
  return row.map((bell) => PLACE_NAMES[bell - 1]).join("");
}

/** Rounds on `n` bells. */
export function rounds(n) {
  return Array.from({ length: n }, (_, i) => i + 1);
}

const refuse = (message, at) => ({ ok: false, message, at });

/**
 * Parses place notation for `bells` changing bells. Returns `{ ok: true, changes }`, where each
 * change is the list of places that are made, counted from 0, or `{ ok: false, message, at }`
 * where `at` is the index in `text` that the message is about.
 */
export function parse(text, bells) {
  const parts = [];
  let part = { start: 0, mirror: false, items: [] };
  let word = null;
  let afterCross = false;
  /** Where a '.' is that still waits for the change after it, or -1. */
  let dotAt = -1;

  const closeWord = () => {
    if (word) part.items.push(word);
    word = null;
  };
  const closePart = (at) => {
    closeWord();
    if (dotAt >= 0) return refuse("A '.' has to come between two changes", dotAt);
    if (part.items.length === 0) return refuse("This part has no changes in it", at);
    parts.push(part);
    return null;
  };

  let i = 0;
  let atPartStart = true;
  for (; i < text.length; i++) {
    const c = text[i];
    if (atPartStart && (c === "&" || c === "+")) {
      part.mirror = c === "&";
      part.start = i + 1;
      atPartStart = false;
      continue;
    }
    atPartStart = false;
    if (c === ",") {
      const problem = closePart(i);
      if (problem) return problem;
      part = { start: i + 1, mirror: false, items: [] };
      atPartStart = true;
      afterCross = false;
      dotAt = -1;
    } else if (c === "-") {
      closeWord();
      part.items.push({ places: [], at: i });
      afterCross = true;
      dotAt = -1;
    } else if (c === ".") {
      if (!word && !afterCross) return refuse("A '.' has to come between two changes", i);
      closeWord();
      afterCross = false;
      dotAt = i;
    } else if (place(c) >= 0) {
      afterCross = false;
      dotAt = -1;
      const p = place(c);
      if (!word) word = { places: [], at: i };
      if (p >= bells) {
        return refuse(`Place ${c} is higher than the ${bells} bells`, i);
      }
      const last = word.places[word.places.length - 1];
      if (last !== undefined && p <= last) {
        return refuse(`Places are out of order at ${c}`, i);
      }
      word.places.push(p);
    } else {
      return refuse(`'${c}' is not part of place notation`, i);
    }
  }
  const problem = closePart(i);
  if (problem) return problem;

  const changes = [];
  for (const { mirror, items } of parts) {
    const run = mirror ? [...items, ...items.slice(0, -1).reverse()] : items;
    changes.push(...run);
  }
  // Bells that are not kept in place swap in pairs, so the gaps have to be even.
  for (const change of changes) {
    const made = change.places;
    let gap = 0;
    for (let b = 0; b <= bells; b++) {
      if (b < bells && !made.includes(b)) {
        gap++;
        continue;
      }
      if (gap % 2 === 1) {
        const where = b < bells ? `before place ${PLACE_NAMES[b]}` : "after the last place";
        return refuse(`An odd number of bells is left to swap ${where}`, change.at);
      }
      gap = 0;
    }
  }
  return { ok: true, changes: changes.map((change) => change.places) };
}

/**
 * The row after a change that makes `places`. Only the first `bells` bells change, so that a
 * cover stays where it is.
 */
export function apply(row, places, bells = row.length) {
  const next = row.slice();
  let i = 0;
  while (i < bells) {
    if (places.includes(i)) {
      i += 1;
    } else {
      [next[i], next[i + 1]] = [next[i + 1], next[i]];
      i += 2;
    }
  }
  return next;
}

/**
 * The rows of a plain course on `bells` changing bells with `sounding` bells in all, from rounds
 * (row 0) to the next lead end that is rounds, or `LIMIT` changes. `changes` is a lead.
 */
export function course(changes, bells, sounding = bells, limit = LIMIT) {
  const start = rounds(sounding);
  const rows = [start];
  let row = start;
  let returned = false;
  while (rows.length - 1 < limit) {
    for (const places of changes) {
      row = apply(row, places, bells);
      rows.push(row);
    }
    if (same(row, start)) {
      returned = true;
      break;
    }
  }
  if (rows.length - 1 > limit) {
    rows.length = limit + 1;
    returned = false;
  }
  return { rows, returned };
}

const same = (a, b) => a.every((bell, i) => bell === b[i]);

/**
 * The first row that comes twice in `rows` (row 0 is rounds), as `{ row, first, second }` with
 * the positions of both, or null. The last row may be the rounds that the course ends in.
 */
export function firstRepeat(rows) {
  const seen = new Map();
  const closing = same(rows[rows.length - 1], rows[0]) ? rows.length - 1 : -1;
  for (let i = 0; i < rows.length; i++) {
    if (i === closing) break;
    const key = rows[i].join(",");
    if (seen.has(key)) return { row: rows[i], first: seen.get(key), second: i };
    seen.set(key, i);
  }
  return null;
}

/** The text that says that a course is not true. */
export function falseText(repeat, bells) {
  const name = rowName(repeat.row.slice(0, bells));
  return `Row ${name} comes twice, as rows ${repeat.first} and ${repeat.second}, so this is not a true method. You can still ring it.`;
}

/** The lead head rows of a course: the rows after each whole lead. */
export function leadHeads(rows, leadLength) {
  const heads = [];
  for (let i = leadLength; i < rows.length; i += leadLength) heads.push(rows[i]);
  return heads;
}
