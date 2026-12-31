// What the visitor has done with each kind, kept in localStorage (FIREFLY-9). A storage that
// throws loses only this.

import { KINDS } from "./species.js";

export const KEY = "fireflies.notes";
export const FIELDS = ["seen", "named", "called"];

const empty = () => ({ kinds: Object.fromEntries(KINDS.map((kind) => [kind.id, { seen: false, named: false, called: false }])), eaten: false });

/** The notes in `storage`, or empty ones when it has none, throws, or holds something else. */
export function loadNotes(storage) {
  const notes = empty();
  try {
    const saved = JSON.parse(storage.getItem(KEY));
    if (saved && typeof saved === "object") {
      for (const kind of KINDS) {
        for (const field of FIELDS) notes.kinds[kind.id][field] = saved.kinds?.[kind.id]?.[field] === true;
      }
      notes.eaten = saved.eaten === true;
    }
  } catch {
    // nothing kept, or storage is off
  }
  return notes;
}

/** Sets a field of a kind. Returns whether it was new. */
export function mark(notes, storage, kindId, field) {
  const one = notes.kinds[kindId];
  if (!one || one[field]) return false;
  one[field] = true;
  save(notes, storage);
  return true;
}

/** Remembers that the visitor has been told what the female predator does. */
export function markEaten(notes, storage) {
  if (notes.eaten) return false;
  notes.eaten = true;
  save(notes, storage);
  return true;
}

function save(notes, storage) {
  try {
    storage.setItem(KEY, JSON.stringify(notes));
  } catch {
    // storage is off or full: the notes last until the page is closed
  }
}
