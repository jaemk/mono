// The bottles that the visitor dropped, kept in the browser (`localStorage`, "drift-yours"):
// [{ id, km, at, vkm, vat }]. `km` and `at` (seconds) are those of the last visit that was more than
// 6 hours before this one, so that the page can say how far a bottle went since then; `vkm` and
// `vat` are those of this visit, which become `km` and `at` at the first visit after 6 hours.

export const KEY = "drift-yours";
export const VISIT_SECONDS = 6 * 3600;
const MOST = 200;

const number = (x) => typeof x === "number" && Number.isFinite(x);

function clean(raw) {
  let list;
  try {
    list = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const e of list) {
    if (!e || !Number.isInteger(e.id) || e.id < 1 || seen.has(e.id)) continue;
    seen.add(e.id);
    const km = number(e.km) ? e.km : 0;
    const at = number(e.at) ? e.at : 0;
    out.push({ id: e.id, km, at, vkm: number(e.vkm) ? e.vkm : km, vat: number(e.vat) ? e.vat : at });
  }
  return out.slice(0, MOST);
}

/**
 * The visitor's bottles, newest first. `storage` is anything with getItem and setItem; with none, or
 * one that throws, the bottles are kept until the page is closed.
 */
export function createYours(storage = null) {
  let list = [];
  try {
    const raw = storage?.getItem(KEY);
    if (raw) list = clean(raw);
  } catch {
    list = [];
  }
  const save = () => {
    try {
      storage?.setItem(KEY, JSON.stringify(list));
    } catch {
      // not allowed: the list lasts until the page is closed
    }
  };
  return {
    get list() {
      return list.map((e) => ({ ...e }));
    },
    get ids() {
      return list.map((e) => e.id);
    },
    has: (id) => list.some((e) => e.id === id),
    /** Adds a bottle that was just dropped, at `seconds` since 1970. It goes first. */
    add(id, seconds, km = 0) {
      list = [{ id, km, at: seconds, vkm: km, vat: seconds }, ...list.filter((e) => e.id !== id)].slice(0, MOST);
      save();
    },
    remove(id) {
      list = list.filter((e) => e.id !== id);
      save();
    },
    /**
     * Starts a visit at `seconds`. `kmOf(id)` gives how far a bottle has gone, or null when it is not known.
     * A visit more than 6 hours after the last one makes that one the point to compare with.
     */
    visit(seconds, kmOf) {
      for (const e of list) {
        const km = kmOf(e.id);
        if (km === null || km === undefined) continue;
        if (seconds - e.vat > VISIT_SECONDS) {
          [e.km, e.at] = [e.vkm, e.vat];
          [e.vkm, e.vat] = [km, seconds];
        }
      }
      save();
    },
    /** `{ km, at }` to compare a bottle's distance with, or null when there is no earlier visit. */
    since(id) {
      const e = list.find((x) => x.id === id);
      return e && e.at !== e.vat ? { km: e.km, at: e.at } : null;
    },
  };
}
