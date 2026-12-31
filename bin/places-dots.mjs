// Write static/places/towns.bin, the dots of the map on the page of the places API (PLACE-11), from
// crates/places/data/places.tsv. Run it after bin/places-data.mjs:
//
//   node bin/places-dots.mjs
//
// The file has four groups of towns, by how many people they have (`GROUPS`). Each is a count and then,
// for each town, how many cells it is after the one before it. The cells are 0.02 degrees wide and
// high, counted from the north pole and the antimeridian, east and then south. All numbers are varints
// (seven bits a byte, the lowest first). static/places/towns.js reads it.

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** Where a town's group starts, in people. Places without people are left out. */
export const GROUPS = [1, 1_000, 10_000, 100_000];

/** The towns in the rows of places.tsv: `NAME, PEOPLE, LAT, LONG`, with tabs between them. */
export function townsOf(tsv) {
  return tsv
    .split("\n")
    .filter((line) => line && !/^[#@]/.test(line))
    .map((line) => line.split("\t"))
    .map(([, people, lat, long]) => ({ people: Number(people), lat: Number(lat), long: Number(long) }))
    .filter((town) => town.people > 0);
}

const cellOf = ({ lat, long }) => Math.round((90 - lat) * 50) * 18_000 + (Math.round((long + 180) * 50) % 18_000);

function varint(n) {
  const bytes = [];
  for (; n > 127; n = Math.floor(n / 128)) bytes.push((n % 128) + 128);
  return [...bytes, n];
}

/** The bytes of the file. Towns of one group in one cell are one dot. */
export function pack(towns) {
  const bytes = GROUPS.flatMap((from, i) => {
    const group = towns.filter(({ people }) => people >= from && people < (GROUPS[i + 1] ?? Infinity));
    const cells = [...new Set(group.map(cellOf))].sort((a, b) => a - b);
    return [cells.length, ...cells.map((cell, k) => cell - (cells[k - 1] ?? 0))].flatMap(varint);
  });
  return Uint8Array.from(bytes);
}

const root = new URL("..", import.meta.url);
export const DATA = new URL("crates/places/data/places.tsv", root);
export const DOTS = new URL("static/places/towns.bin", root);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bytes = pack(townsOf(await readFile(DATA, "utf8")));
  await writeFile(DOTS, bytes);
  console.log(`${bytes.length} bytes`);
}
