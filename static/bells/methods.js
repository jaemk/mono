// The methods that the page offers (BELLS-4) and the callings of their extents (BELLS-5).

import { apply, course, parse, rounds } from "./notation.js";

/**
 * `id` is what the address holds. `changes` is the length of a plain course and `head` the first
 * lead head, as the tables of the spec give them.
 */
export const METHODS = [
  { id: "plain-hunt-five", name: "Plain Hunt on five", bells: 5, notation: "5.1", changes: 10, head: null },
  { id: "plain-bob-doubles", name: "Plain Bob Doubles", bells: 5, notation: "&5.1.5.1.5,125", changes: 40, head: "13524" },
  { id: "grandsire-doubles", name: "Grandsire Doubles", bells: 5, notation: "3,&1.5.1.5.1", changes: 30, head: "12534" },
  { id: "stedman-doubles", name: "Stedman Doubles", bells: 5, notation: "3.1.5.3.1.3.1.3.5.1.3.1", changes: 60, head: "53412" },
  { id: "plain-hunt-six", name: "Plain Hunt on six", bells: 6, notation: "-16", changes: 12, head: null },
  { id: "plain-bob-minor", name: "Plain Bob Minor", bells: 6, notation: "&-16-16-16,12", changes: 60, head: "135264" },
  { id: "kent-treble-bob-minor", name: "Kent Treble Bob Minor", bells: 6, notation: "&34-34.16-12-16-12-16,16", changes: 120, head: "142635" },
  { id: "oxford-treble-bob-minor", name: "Oxford Treble Bob Minor", bells: 6, notation: "&-34-16-12-16-12-16,16", changes: 120, head: "142635" },
  { id: "st-clements-college-bob-minor", name: "St Clement's College Bob Minor", bells: 6, notation: "&-16-36-36,12", changes: 60, head: "142635" },
  { id: "double-oxford-bob-minor", name: "Double Oxford Bob Minor", bells: 6, notation: "&-14-36-56,12", changes: 60, head: "142635" },
  { id: "cambridge-surprise-minor", name: "Cambridge Surprise Minor", bells: 6, notation: "&-36-14-12-36-14-56,12", changes: 120, head: "156342" },
  { id: "plain-bob-triples", name: "Plain Bob Triples", bells: 7, notation: "&7.1.7.1.7.1.7,127", changes: 84, head: "1352746" },
  { id: "grandsire-triples", name: "Grandsire Triples", bells: 7, notation: "3,&1.7.1.7.1.7.1", changes: 70, head: "1253746" },
  { id: "stedman-triples", name: "Stedman Triples", bells: 7, notation: "3.1.7.3.1.3.1.3.7.1.3.1", changes: 84, head: "6347251" },
  { id: "plain-bob-major", name: "Plain Bob Major", bells: 8, notation: "&-18-18-18-18,12", changes: 112, head: "13527486" },
  { id: "cambridge-surprise-major", name: "Cambridge Surprise Major", bells: 8, notation: "&-38-14-1258-36-14-58-16-78,12", changes: 224, head: "15738264" },
];

/** The methods with an extent, by id: what ends a lead, and the calling. */
export const EXTENTS = {
  "plain-bob-doubles": {
    changes: 120,
    ends: { p: [0, 1, 4], b: [0, 3, 4] },
    calling: "pppb".repeat(3),
  },
  "plain-bob-minor": {
    changes: 720,
    ends: { p: [0, 1], b: [0, 3], s: [0, 1, 2, 3] },
    calling: `${"bpppbbpppp".repeat(3).slice(0, -1)}s`.repeat(2),
  },
};

export const DEFAULT_ID = "plain-bob-minor";

export const find = (id) => METHODS.find((method) => method.id === id);

/** The bells that sound: an odd number of changing bells is rung with a cover. */
export const sounding = (bells) => bells + (bells % 2);

/** The bell that the visitor can follow, among those that sound. */
export const tenor = (bells) => sounding(bells);

/**
 * Everything the rest of the page needs of a method: `changes` is a lead, `lead` the number of
 * changes in it, `n` the bells that sound. `extent` is true when the whole extent is to be rung.
 */
export function prepare(method, extent = false) {
  const parsed = parse(method.notation, method.bells);
  if (!parsed.ok) throw new Error(`${method.name}: ${parsed.message}`);
  const n = sounding(method.bells);
  const out = { ...method, n, changes: parsed.changes, lead: parsed.changes.length };
  if (extent && EXTENTS[method.id]) out.extent = EXTENTS[method.id];
  return out;
}

/**
 * The rows of `method` (from `prepare`), numbered from 0 for rounds, and for each lead end the
 * call made there. A method with `extent` is rung to it: the calling decides the last change of
 * each lead. The calls are `p`, `b` and `s`, one for each lead.
 */
export function rows(method) {
  const n = method.n;
  if (!method.extent) {
    const { rows: all, returned } = course(method.changes, method.bells, n);
    return { rows: all, calls: "", returned };
  }
  const { ends, calling } = method.extent;
  const lead = method.changes.slice(0, -1);
  const all = [rounds(n)];
  for (const call of calling) {
    for (const places of lead) all.push(apply(all[all.length - 1], places, method.bells));
    all.push(apply(all[all.length - 1], ends[call], method.bells));
  }
  return { rows: all, calls: calling, returned: true };
}
