// Corrections of a letter (PLUME-26). A span counts characters as the server does, by code point and
// not by what a string of this language counts, so `from` and `to` are never string offsets here.

/** How many characters `text` has. */
export const count = (text) => Array.from(text).length;

/**
 * A letter's `body` in pieces, in order: `{ text }` as it was written, and `{ text, correction }` for
 * each of `corrections`, which don't overlap.
 */
export function pieces(body, corrections) {
  const letters = Array.from(body);
  const cut = (from, to) => letters.slice(from, to).join("");
  const out = [];
  let at = 0;
  for (const correction of [...corrections].sort((a, b) => a.from - b.from)) {
    if (correction.from > at) out.push({ text: cut(at, correction.from) });
    out.push({ text: cut(correction.from, correction.to), correction });
    at = correction.to;
  }
  if (at < letters.length) out.push({ text: cut(at) });
  return out;
}

/** Whether `from` to `to` has a character in common with one of `taken`. */
export const overlaps = (from, to, taken) => taken.some((c) => from < c.to && c.from < to);

/** `from` to `to` of `body` without the spaces at its ends, or null if nothing else is in it. */
export function trim(body, from, to) {
  const letters = Array.from(body);
  const blank = (i) => /\s/u.test(letters[i]);
  while (from < to && blank(from)) from += 1;
  while (to > from && blank(to - 1)) to -= 1;
  return from < to ? { from, to } : null;
}

/**
 * `text` as it's shown: French has a space before some marks, and inside its quotation marks, and a line
 * never ends there. Each space stays one character, so spans are the same in both.
 */
export const unbroken = (text) => text.replace(/ (?=[»?!:;])|(?<=«) /gu, "\u00a0");

/** Where `text` is first in `body` without touching one of `taken`, or null. */
export function find(body, text, taken) {
  // what is copied from a letter on the page has the spaces of `unbroken`
  const plain = (c) => (c === "\u00a0" || c === "\u202f" ? " " : c);
  const wanted = Array.from(text.trim(), plain);
  const letters = Array.from(body, plain);
  if (!wanted.length) return null;
  for (let from = 0; from + wanted.length <= letters.length; from += 1) {
    const to = from + wanted.length;
    if (overlaps(from, to, taken)) continue;
    if (wanted.every((c, i) => letters[from + i] === c)) return { from, to };
  }
  return null;
}

/**
 * The characters of a letter that a selection is in, or null if it isn't in the letter or touches a
 * correction. `root` holds the letter's pieces, each in an element with its start as `data-from`, and
 * corrected ones without.
 */
export function selected(root, selection) {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const start = place(root, range.startContainer, range.startOffset);
  // three clicks on the last paragraph select up to what comes after the letter
  const past = !root.contains(range.endContainer);
  const end = past
    ? place(root, root, root.childNodes.length)
    : place(root, range.endContainer, range.endOffset);
  return start === null || end === null || start >= end ? null : { from: start, to: end };
}

/** Where in the letter a place in the document is, or null if it's in none of the plain pieces. */
function place(root, node, offset) {
  if (!root.contains(node)) return null;
  if (node.nodeType !== 3) {
    // between two pieces: the start of the one after it, or the end of the last
    const after = node.childNodes[offset];
    const piece = after ?? node.childNodes[offset - 1];
    const element = piece?.nodeType === 3 ? piece.parentElement : piece;
    if (element?.dataset?.from === undefined) return null;
    const from = Number(element.dataset.from);
    return after ? from : from + count(element.textContent);
  }
  const from = node.parentElement?.dataset.from;
  return from === undefined ? null : Number(from) + count(node.data.slice(0, offset));
}
