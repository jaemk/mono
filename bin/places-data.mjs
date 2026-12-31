#!/usr/bin/env node
// Writes crates/places/data/places.tsv and zips.tsv from GeoNames files (spec/places.md, PLACE-1).
// The data is GeoNames' (CC BY 4.0, https://www.geonames.org/): a page that shows a place credits it.
//
//   node bin/places-data.mjs DIR
//
// Run bin/places-dots.mjs after it, which makes the map of the API's page from places.tsv.
//
// DIR holds files from https://download.geonames.org/export/ (the same three kinds for each of
// US, PR, GU, VI, AS, and MP), unzipped:
//
//   DIR/dump/US.txt             .../export/dump/US.zip           the gazetteer
//   DIR/zip/US.txt              .../export/zip/US.zip            postal codes
//   DIR/alternatenames/US.txt   .../export/dump/alternatenames/US.zip   other names
//   DIR/admin2Codes.txt         .../export/dump/admin2Codes.txt  county names
//
// US.txt in the gazetteer is 300 MB, so the files are streamed. The columns are in the readme next
// to each download. The state of a place is the admin1 code of the gazetteer for US and the file's
// country code for the others, and the same for a postal code.
//
// What is kept (the rules are PLACE-1, each is tested in bin/places-data.test.mjs):
// - Feature class P, but not the codes PPLQ, PPLH, PPLW, PPLCH, nor names with "(historical)".
// - Names with a link in them (http) are not places.
// - Of places with the same normalized name, state, and county, the one with the most people (then
//   the lowest id).
// - Other names: the English ones and abbreviations that are not historic, and not the same as the
//   name once normalized. Names with no language are left out, most are junk.
// - CORRECTIONS: people, and optionally name, county, and position, for ids that GeoNames has
//   wrong (a correction does not remove a place). ISLANDS: islands that are not
//   class P, with a plain name, the people to rank them by, and another name. The script fails when
//   an id of either is gone from the source, and prints the places that look wrong (`look at:`).
// - A postal code with no state (`APO AA`) is left out, and one that is listed twice is kept once.
// - A postal code goes to the nearest place of its town's name in the state within NEAR_MILES (names
//   are compared as they are, then with the spaces left out). A code farther than that goes to the
//   place that most of the town's other codes in the state went to (ties: the nearest). A town none
//   of whose codes is near a place is ONE new place for all its codes in the state, in the county
//   most of them are in, with no people and the average position of its codes, unless a place of
//   that name is in that county: then the codes go to it. ZIP_TOWN_PEOPLE gives people to such
//   towns, by state and name, and the script fails when one of them is not such a town.
// - When a code's town was matched with the spaces left out, the post office's spelling becomes
//   another name of the place unless it has it.
//
// places.tsv, after lines that start with # (a comment):
//
//   @STATE<TAB>COUNTY                 starts a group (the county is empty when not known)
//   NAME<TAB>POPULATION<TAB>LAT<TAB>LONG[<TAB>OTHER|OTHER...]
//
// A group is a state and county, in order of state code and county name, and has its places in order
// of name (by UTF-8 bytes). The population is empty when 0. A coordinate has up to three decimals.
// Names have no tab, `|`, or newline, and none starts with # or @.
//
// zips.tsv, after lines that start with # (a comment):
//
//   @STATE
//   ZIP<TAB>NAME<TAB>LAT<TAB>LONG<TAB>COUNTY[<TAB>CODE COUNTY]
//
// has the codes of one state in order of code. NAME and COUNTY are those of the place in places.tsv
// that the code belongs to; LAT and LONG are where the code is. CODE COUNTY is the county of the
// code, when it is not the place's; the field is left out when it is the same or not known, so no
// line ends in a tab.
//
// Normalizing (to compare names) must be the same as `normalize` in crates/places/src/text.rs.

import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

/** The 50 states, DC, and the five territories, by code. */
export const STATES = new Set(
  (
    "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY " +
    "NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR GU VI AS MP"
  ).split(" "),
);
export const FILES = ["US", "PR", "GU", "VI", "AS", "MP"];

const EXCLUDED_CODES = new Set(["PPLQ", "PPLH", "PPLW", "PPLCH"]);

// Letters with accents, and what they are written as. Same table as crates/places/src/text.rs.
const FOLD = [
  ["a", "àáâãäåāăąǎ"], ["c", "çćĉċč"], ["d", "ďđð"], ["e", "èéêëēĕėęě"], ["g", "ĝğġģ"],
  ["h", "ĥħ"], ["i", "ìíîïĩīĭįıǐ"], ["j", "ĵ"], ["k", "ķĸ"], ["l", "ĺļľŀł"], ["n", "ñńņňŉŋ"],
  ["o", "òóôõöøōŏőǒ"], ["r", "ŕŗř"], ["s", "śŝşšſ"], ["t", "ţťŧ"], ["u", "ùúûüũūŭůűųǔ"],
  ["w", "ŵ"], ["y", "ýÿŷ"], ["z", "źżž"], ["ss", "ß"], ["ae", "æ"], ["oe", "œ"], ["th", "þ"],
  ["ij", "ĳ"],
];
const FOLDED = new Map(FOLD.flatMap(([base, chars]) => [...chars].map((c) => [c, base])));
const APOSTROPHES = new Set(["'", "\u2019", "\u2018", "\u02bb", "\u02bc", "`"]);
const ALNUM = /^[\p{Alphabetic}\p{N}]$/u;

const SAME_WORD_NEXT = new Set(["mc"]);
const SHORT = new Map([["st", "saint"], ["ste", "sainte"], ["ft", "fort"], ["mt", "mount"]]);
const DIRECTIONS = new Map([["n", "north"], ["s", "south"], ["e", "east"], ["w", "west"]]);

/**
 * Words of `text` for comparing: no case, accents, or punctuation; `St`, `Ft`, `Mt` written out, and
 * `N`, `S`, `E`, `W` at the start when more follows; `Mc` joined to the word after it. An apostrophe
 * is dropped (`O'Fallon` is `ofallon`) unless `apostropheJoins` is false, when it separates words.
 * A dot after a single letter, before a letter, is dropped (`D.C.` is `dc`).
 */
export function normalize(text, { apostropheJoins = true } = {}) {
  const chars = [];
  for (const c of text) chars.push(...c.toLowerCase());
  const words = [];
  let word = "";
  let segment = 0;
  const end = () => {
    if (word) words.push(word);
    word = "";
    segment = 0;
  };
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const code = c.codePointAt(0);
    if (code >= 0x300 && code <= 0x36f) continue;
    if (APOSTROPHES.has(c)) {
      if (!apostropheJoins) end();
    } else if (c === ".") {
      if (segment === 1 && i + 1 < chars.length && ALNUM.test(chars[i + 1])) segment = 0;
      else end();
    } else if (FOLDED.has(c)) {
      const base = FOLDED.get(c);
      word += base;
      segment += base.length;
    } else if (ALNUM.test(c)) {
      word += c;
      segment += 1;
    } else {
      end();
    }
  }
  end();
  const joined = [];
  for (let i = 0; i < words.length; i++) {
    if (SAME_WORD_NEXT.has(words[i]) && i + 1 < words.length) {
      joined.push(words[i] + words[i + 1]);
      i++;
    } else {
      joined.push(words[i]);
    }
  }
  return joined
    .map((w, i) => SHORT.get(w) ?? (i === 0 && joined.length > 1 ? DIRECTIONS.get(w) : undefined) ?? w)
    .join(" ");
}

/** The ways a name is known by, to compare with: with an apostrophe joining, and with one splitting. */
export function nameKeys(name) {
  const keys = [normalize(name)];
  const split = normalize(name, { apostropheJoins: false });
  if (split !== keys[0]) keys.push(split);
  return keys.filter((k) => k !== "");
}

/** Strings in order of their UTF-8 bytes, which is not that of UTF-16 for some letters. */
export const byBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// A name with a link in it is a note that got in as a name (`Redford DUPLICATE OF https://...`).
const usable = (name) => name !== "" && !/[\t|\n\r]/.test(name) && !/^[#@]/.test(name) && !/https?:/i.test(name);

/** A row of a gazetteer file as an object, or null when it has too few columns. */
export function parseDumpRow(line) {
  const f = line.split("\t");
  if (f.length < 15) return null;
  return {
    id: Number(f[0]),
    name: f[1].trim(),
    lat: Number(f[4]),
    long: Number(f[5]),
    cls: f[6],
    code: f[7],
    cc: f[8],
    admin1: f[10],
    admin2: f[11],
    pop: Number(f[14]) || 0,
  };
}

/** The place in a row, or null when it is not one that is kept. `counties` maps `US.RI.009` to a name. */
export function placeFromRow(row, counties) {
  if (!row || row.cls !== "P" || EXCLUDED_CODES.has(row.code)) return null;
  if (row.name.includes("(historical)") || !usable(row.name)) return null;
  const state = row.cc === "US" ? row.admin1 : row.cc;
  if (!STATES.has(state) || !Number.isFinite(row.lat) || !Number.isFinite(row.long)) return null;
  const county = row.admin2 ? (counties.get(`${row.cc}.${row.admin1}.${row.admin2}`) ?? "") : "";
  return { id: row.id, name: row.name, state, county, lat: row.lat, long: row.long, pop: row.pop, code: row.code, aliases: [] };
}

/** Of places with the same name (once normalized), state, and county, the one with the most people, then the lowest id. */
export function dedupe(places) {
  const best = new Map();
  for (const p of places) {
    const key = `${p.state}\0${p.county}\0${normalize(p.name) || p.name}`;
    const old = best.get(key);
    if (!old || p.pop > old.pop || (p.pop === old.pop && p.id < old.id)) best.set(key, p);
  }
  return [...best.values()];
}

/** A row of the other names: `{id, lang, name}` when it is English or an abbreviation, and not historic. */
export function parseAlternateRow(line) {
  const f = line.split("\t");
  if (f.length < 4 || (f[2] !== "en" && f[2] !== "abbr") || f[7] === "1") return null;
  return { id: Number(f[1]), name: f[3].trim() };
}

/** The other names of a place from the `names` given for it, as written, in order of bytes. */
export function otherNames(place, names) {
  const own = normalize(place.name);
  const found = new Map();
  for (const name of [...names].sort(byBytes)) {
    if (!usable(name)) continue;
    const key = normalize(name);
    if (key === "" || key === own || found.has(key)) continue;
    found.set(key, name);
  }
  return [...found.values()];
}

/** A row of a postal code file, or null when there is no state we know or the code is not five digits. */
export function parseZipRow(line, counties) {
  const f = line.split("\t");
  if (f.length < 11) return null;
  const cc = f[0];
  const state = cc === "US" ? f[4] : cc;
  const lat = Number(f[9]);
  const long = Number(f[10]);
  const town = f[2].trim();
  if (!STATES.has(state) || !/^\d{5}$/.test(f[1]) || !usable(town)) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(long) || f[9] === "" || f[10] === "") return null;
  const county = cc === "US" && f[6] ? (counties.get(`US.${state}.${f[6]}`) ?? "") : "";
  return { zip: f[1], town, state, county, lat, long };
}

const round3 = (v) => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
};

/**
 * Populations that are plainly wrong in GeoNames, by id: a neighborhood that has the people of its
 * city. The value is what to use instead (0 for a hamlet). The script fails if an id is gone, so that
 * a refresh shows it.
 */
export const CORRECTIONS = new Map([
  [4645421, { label: "New South Memphis, TN", pop: 0 }],
  [4951305, { label: "South Boston, MA", pop: 35000 }],
  [4498303, { label: "West Raleigh, NC", pop: 0 }],
  // the island of St John, with the people of the census that GeoNames' number for St Croix is of
  [4796527, { label: "Saint John, VI", pop: 4200 }],
  [4300488, { label: "Meads, KY", pop: 0 }],
  [4780011, { label: "Portsmouth Heights, VA", pop: 0 }],
  [4333190, { label: "Metairie Terrace, LA", pop: 0 }],
  [4385018, { label: "East Independence, MO", pop: 0 }],
  [7839240, { label: "Enchanted Hills, NM", pop: 0 }],
  // the township of Ocean County, on the spot of a hamlet in Camden County
  [4502434, { label: "Jackson, NJ", pop: 58000, county: "Ocean County", lat: 40.098, long: -74.358 }],
  // West Chester Township, Butler County
  [4528097, { label: "Westchester, OH", pop: 62000, name: "West Chester" }],
]);

/**
 * People for towns that only the postal codes name (no place of GeoNames has them), by state and
 * name. The script fails if one of them is a place of GeoNames, or is not a town of the codes.
 */
export const ZIP_TOWN_PEOPLE = [
  { state: "NJ", name: "Voorhees", pop: 31000 },
  { state: "PA", name: "Whitehall", pop: 29000 },
  { state: "VA", name: "Henrico", pop: 334000 },
  // the island of St Thomas
  { state: "VI", name: "St Thomas", pop: 51600 },
];

/**
 * Islands and capes that people search for like towns, by id: the name to show (plain ASCII), the
 * people to rank by (when GeoNames has none, or too many), and other names. They are not populated
 * places in GeoNames, so they are read from any feature class.
 */
export const ISLANDS = [
  { id: 5850862, name: "Maui" },
  { id: 5851609, name: "Oahu" },
  { id: 5848511, name: "Kauai", pop: 73000 },
  { id: 5851218, name: "Molokai" },
  { id: 5850056, name: "Lanai" },
  { id: 5855799, name: "Island of Hawaii", others: ["Big Island"] },
  { id: 4943231, name: "Martha's Vineyard", pop: 20000 },
  { id: 4933508, name: "Cape Cod", pop: 230000 },
  { id: 4972735, name: "Mount Desert Island", pop: 10500 },
  { id: 4483663, name: "Outer Banks" },
  { id: 4155701, name: "Florida Keys" },
  { id: 5393012, name: "Santa Catalina Island", others: ["Catalina Island"] },
  { id: 5815711, name: "Whidbey Island", pop: 70000 },
  { id: 5125123, name: "Long Island", pop: 400000 },
];

/** The place for an island of the table in a gazetteer row of any class, or null for another row. */
export function islandFromRow(row, counties, islands = ISLANDS) {
  const spec = row && islands.find((i) => i.id === row.id);
  if (!spec) return null;
  const state = row.cc === "US" ? row.admin1 : row.cc;
  if (!STATES.has(state)) throw new Error(`island ${spec.name} is in no state we know`);
  const county = row.admin2 ? (counties.get(`${row.cc}.${row.admin1}.${row.admin2}`) ?? "") : "";
  const pop = spec.pop ?? row.pop;
  if (!pop) throw new Error(`island ${spec.name} has no people to rank by`);
  return {
    id: row.id, name: spec.name, state, county, lat: row.lat, long: row.long, pop, code: row.code,
    aliases: spec.others ?? [], island: true,
  };
}

/** Sets the populations of the table, and fails if an id of it is not among `places`. */
export function applyCorrections(places, corrections = CORRECTIONS) {
  const byId = new Map(places.map((p) => [p.id, p]));
  for (const [id, fix] of corrections) {
    const p = byId.get(id);
    if (!p) throw new Error(`correction ${id} is for a place that is not in the data`);
    p.pop = fix.pop;
    for (const field of ["name", "county", "lat", "long"]) if (fix[field] !== undefined) p[field] = fix[field];
  }
}

/**
 * Places that may have the people of another place, to look at when the data is refreshed: exactly
 * the people of another place of the state, with 30,000 or more, or a neighborhood-like code with more
 * than 100,000. Gives lines to print.
 */
export function suspicious(places) {
  const lines = [];
  const big = places.filter((p) => p.pop >= 30000 && !p.island);
  const byState = new Map();
  for (const p of big) {
    if (!byState.has(p.state)) byState.set(p.state, []);
    byState.get(p.state).push(p);
  }
  for (const list of byState.values()) {
    list.sort((a, b) => b.pop - a.pop || a.id - b.id);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length && list[j].pop === list[i].pop; j++) {
        if (list[i].county === list[j].county && list[i].name === list[j].name) continue;
        lines.push(`${list[j].id} ${list[j].name}, ${list[j].state} (${list[j].county}) has ${list[j].pop}, like ${list[i].name} (${list[i].county})`);
      }
    }
  }
  for (const p of places) {
    if (p.pop > 100000 && (p.code === "PPLX" || p.code === "PPLL")) {
      lines.push(`${p.id} ${p.name}, ${p.state} (${p.county}) is a ${p.code} with ${p.pop}`);
    }
  }
  return lines;
}

const squashed = (name) => normalize(name).replaceAll(" ", "");

/** Miles between two points on the earth. */
export function miles(a, b) {
  const rad = Math.PI / 180;
  const dlat = (b.lat - a.lat) * rad;
  const dlong = (b.long - a.long) * rad;
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dlong / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The most that a code can be from the place that has its town's name. */
export const NEAR_MILES = 20;

/** The nearest of `list` to `point`, with how far. */
function nearest(list, point) {
  let best = null;
  let far = Infinity;
  for (const p of list) {
    const d = miles(p, point);
    if (d < far || (d === far && p.id < best.id)) {
      best = p;
      far = d;
    }
  }
  return { place: best, miles: far };
}

/**
 * Gives each postal code its place. `places` are those from the gazetteer, with their other names;
 * a town that only the codes name is added to them. Returns `{places, zips}` with the zips sorted by code,
 * as `{zip, state, name, county, lat, long}`.
 */
export function withZips(places, rows, towns = []) {
  // Names are compared with their spaces left out too, as the post office writes `LaGrange` and
  // `La Place` where GeoNames has `La Grange` and `LaPlace`.
  const primary = new Map();
  const other = new Map();
  const add = (index, state, name, place) => {
    for (const key of new Set(nameKeys(name).map((k) => k.replaceAll(" ", "")))) {
      const k = `${state}\0${key}`;
      if (!index.has(k)) index.set(k, []);
      if (!index.get(k).includes(place)) index.get(k).push(place);
    }
  };
  for (const p of places) {
    add(primary, p.state, p.name, p);
    for (const a of p.aliases) add(other, p.state, a, p);
  }

  const seen = new Set();
  const sorted = rows
    .filter((r) => !seen.has(r.zip) && seen.add(r.zip))
    .sort((a, b) => (a.zip < b.zip ? -1 : a.zip > b.zip ? 1 : 0));

  // The post office has a name once in a state. A code goes to the nearest place of its name within
  // `NEAR_MILES` (a name is often had by several in a state, and the largest can be far off).
  // Spelled the same comes before the same with the spaces left out (`West Chester`, `Westchester`).
  const placed = [];
  const far = new Map();
  for (const r of sorted) {
    const key = squashed(r.town);
    if (key === "") continue;
    const named = primary.get(`${r.state}\0${key}`) ?? [];
    const alias = other.get(`${r.state}\0${key}`) ?? [];
    const plain = normalize(r.town);
    const spelled = (p) => nameKeys(p.name).includes(plain) || p.aliases.some((a) => nameKeys(a).includes(plain));
    let choice = null;
    for (const list of [named.filter(spelled), named, alias.filter(spelled), alias]) {
      const { place, miles: away } = nearest(list, r);
      if (place && away <= NEAR_MILES) {
        choice = place;
        break;
      }
    }
    const entry = { row: r, place: choice, key, named };
    placed.push(entry);
    if (!choice) {
      const gk = `${r.state}\0${key}`;
      if (!far.has(gk)) far.set(gk, []);
      far.get(gk).push(entry);
    }
  }

  // A code that is farther goes to the place that most of the town's other codes went to (a tie to
  // the nearest of them). A town with none near any of its codes is one new place for all of them,
  // in the county that most of them are in, unless a place of its name is in that county.
  const made = [];
  for (const [gk, entries] of far) {
    const counts = new Map();
    for (const e of placed) {
      if (e.place && `${e.row.state}\0${e.key}` === gk) counts.set(e.place, (counts.get(e.place) ?? 0) + 1);
    }
    if (counts.size > 0) {
      const top = Math.max(...counts.values());
      const tied = [...counts].filter(([, n]) => n === top).map(([p]) => p);
      for (const e of entries) e.place = nearest(tied, e.row).place;
      continue;
    }
    const n = entries.length;
    const inCounty = new Map();
    for (const e of entries) inCounty.set(e.row.county, (inCounty.get(e.row.county) ?? 0) + 1);
    const county = [...inCounty].sort((a, b) => b[1] - a[1] || byBytes(a[0], b[0]))[0][0];
    // a place of the name in that county is the town, as a county has one of a name
    const inside = entries[0].named.filter((p) => p.county === county);
    if (county !== "" && inside.length > 0) {
      for (const e of entries) e.place = nearest(inside, e.row).place;
      continue;
    }
    const place = {
      id: 0,
      name: entries[0].row.town,
      state: entries[0].row.state,
      county,
      lat: round3(entries.reduce((s, e) => s + e.row.lat, 0) / n),
      long: round3(entries.reduce((s, e) => s + e.row.long, 0) / n),
      pop: 0,
      aliases: [],
      zipOnly: true,
    };
    made.push(place);
    for (const e of entries) e.place = place;
  }

  // A code that the post office writes another way is another name of its place (`Rio Medina`).
  for (const { row, place } of placed) {
    const plain = normalize(row.town);
    const has = nameKeys(place.name).includes(plain) || place.aliases.some((a) => nameKeys(a).includes(plain));
    if (!has) {
      place.aliases.push(row.town);
      place.aliases.sort(byBytes);
    }
  }

  for (const t of towns) {
    const place = made.find((p) => p.state === t.state && squashed(p.name) === squashed(t.name));
    if (!place) throw new Error(`${t.name}, ${t.state} is not a town that only the postal codes name`);
    place.pop = t.pop;
  }

  const zips = placed.map(({ row, place }) => {
    const p = place;
    return {
      zip: row.zip,
      state: p.state,
      name: p.name,
      county: p.county,
      zipCounty: row.county,
      lat: row.lat,
      long: row.long,
    };
  });
  return { places: [...places, ...made], zips };
}

const num = (v) => String(round3(v));

/** The text of places.tsv. */
export function formatPlaces(places) {
  const groups = new Map();
  for (const p of places) {
    const k = `${p.state}\t${p.county}`;
    if (!groups.has(k)) groups.set(k, { state: p.state, county: p.county, places: [] });
    groups.get(k).places.push(p);
  }
  const lines = [
    "# Places of the United States and its territories, from GeoNames (https://www.geonames.org/, CC BY 4.0).",
    "# Written by bin/places-data.mjs, which has the format. Do not edit.",
  ];
  const ordered = [...groups.values()].sort((a, b) => byBytes(a.state, b.state) || byBytes(a.county, b.county));
  for (const g of ordered) {
    lines.push(g.county ? `@${g.state}\t${g.county}` : `@${g.state}`);
    for (const p of g.places.sort((a, b) => byBytes(a.name, b.name))) {
      const fields = [p.name, p.pop ? String(p.pop) : "", num(p.lat), num(p.long)];
      if (p.aliases.length) fields.push(p.aliases.join("|"));
      lines.push(fields.join("\t"));
    }
  }
  return lines.join("\n") + "\n";
}

/** The text of zips.tsv. */
export function formatZips(zips) {
  const lines = [
    "# Postal codes of the United States and its territories, from GeoNames (https://www.geonames.org/, CC BY 4.0).",
    "# Written by bin/places-data.mjs, which has the format. Do not edit.",
  ];
  const states = [...new Set(zips.map((z) => z.state))].sort(byBytes);
  for (const state of states) {
    lines.push(`@${state}`);
    for (const z of zips.filter((z) => z.state === state)) {
      const fields = [z.zip, z.name, num(z.lat), num(z.long), z.county];
      // the county of the code itself, when it is not that of the place
      // (left out when it is not known: then the place's county is used)
      if (z.zipCounty && z.zipCounty !== z.county) fields.push(z.zipCounty);
      // no line ends in a tab
      while (fields[fields.length - 1] === "") fields.pop();
      lines.push(fields.join("\t"));
    }
  }
  return lines.join("\n") + "\n";
}

async function eachLine(path, fn) {
  const lines = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of lines) if (line !== "") fn(line);
}

async function counties(dir) {
  const map = new Map();
  await eachLine(`${dir}/admin2Codes.txt`, (line) => {
    const [code, name] = line.split("\t");
    if (name) map.set(code, name);
  });
  return map;
}

async function build(dir) {
  const names = await counties(dir);
  let found = [];
  const islands = [];
  const wanted = new Set(ISLANDS.map((i) => i.id));
  for (const cc of FILES) {
    await eachLine(`${dir}/dump/${cc}.txt`, (line) => {
      const row = parseDumpRow(line);
      const island = row && wanted.has(row.id) ? islandFromRow(row, names) : null;
      if (island) islands.push(island);
      const p = placeFromRow(row, names);
      if (p) found.push(p);
    });
  }
  for (const i of ISLANDS) {
    if (!islands.some((p) => p.id === i.id)) throw new Error(`island ${i.name} (${i.id}) is not in the data`);
  }
  applyCorrections(found);
  for (const line of suspicious(found)) console.error("look at:", line);
  found = dedupe([...found, ...islands]);
  const byId = new Map(found.map((p) => [p.id, p]));

  const alternates = new Map();
  for (const cc of FILES) {
    await eachLine(`${dir}/alternatenames/${cc}.txt`, (line) => {
      const row = parseAlternateRow(line);
      if (!row || !byId.has(row.id)) return;
      if (!alternates.has(row.id)) alternates.set(row.id, []);
      alternates.get(row.id).push(row.name);
    });
  }
  for (const p of found) if (!p.island) p.aliases = otherNames(p, alternates.get(p.id) ?? []);

  const rows = [];
  for (const cc of FILES) {
    await eachLine(`${dir}/zip/${cc}.txt`, (line) => {
      const row = parseZipRow(line, names);
      if (row) rows.push(row);
    });
  }
  const result = withZips(found, rows, ZIP_TOWN_PEOPLE);
  for (const p of result.places.filter((p) => p.zipOnly)) {
    console.error(`added: ${p.name}, ${p.state} (${p.county || "no county"}) ${p.pop || ""}`);
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: node bin/places-data.mjs DIR");
    process.exit(2);
  }
  const { places, zips } = await build(dir);
  const out = new URL("../crates/places/data/", import.meta.url);
  await mkdir(out, { recursive: true });
  await writeFile(new URL("places.tsv", out), formatPlaces(places));
  await writeFile(new URL("zips.tsv", out), formatZips(zips));
  console.log(places.length, "places,", zips.length, "postal codes");
}
