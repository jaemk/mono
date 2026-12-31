// Writes steps.json, the trips in made up water that the steps of both languages have to give.
//   node crates/drift/tests/pin-steps.mjs
// Run it only when a formula changes on purpose (and then FORMULA in bin/drift-steps.mjs and
// crates/drift/src/steps.rs goes up): what a past hour came to is never worked out again.

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fieldOf, landOf, trip } from "../../../bin/drift-steps.mjs";

const HOUR = 490_000;
const HOURS = 48;

export const VECTORS = [
  { name: "uniform", water: { kind: "uniform", u: 500, v: 200 }, start: [10, -30] },
  { name: "circle", water: { kind: "circle", lat: 20, lon: -40, k: 1000 }, start: [21, -40] },
  {
    name: "tide",
    water: { kind: "tide", u: 800, v: 300, drift_u: 50, drift_v: -20, period: 12 },
    start: [35, -60],
  },
  { name: "across 180", water: { kind: "uniform", u: 900, v: -100 }, start: [-5, 179.9] },
  { name: "across -180", water: { kind: "uniform", u: -900, v: 100 }, start: [5, -179.9] },
  { name: "79 north", water: { kind: "uniform", u: 600, v: 300 }, start: [79, 10] },
  {
    name: "ashore",
    water: { kind: "uniform", u: 1000, v: 0 },
    land: [[-10, 1, 10, 10]],
    start: [0, 0],
  },
  {
    name: "nearest cell with a current",
    water: { kind: "uniform", u: 400, v: 0, only: [9.8, -25, 10, -15] },
    start: [10.03, -20],
  },
  { name: "no current", water: { kind: "none" }, start: [0, 0] },
  { name: "wave", water: { kind: "uniform", u: 300, v: 300, wave: 240 }, start: [-40, 100] },
];

export function made() {
  return VECTORS.map((vector) => {
    const field = fieldOf(vector.water);
    const land = landOf(vector.land ?? []);
    const [latU, lonU] = vector.start.map((x) => Math.floor(x * 1e6 + 0.5));
    const out = trip(field, land, latU, lonU, HOUR, HOURS);
    const { track, meters, ended, last } = out;
    return { ...vector, hour: HOUR, hours: HOURS, track, meters, ended, last };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = fileURLToPath(new URL("./steps.json", import.meta.url));
  writeFileSync(file, `${JSON.stringify({ formula: 1, vectors: made() })}\n`);
  console.log(`wrote ${file}`);
}
