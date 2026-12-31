// The steps of bin/drift-steps.mjs against the trips pinned in steps.json, which the Rust steps
// (crates/drift/src/steps.rs) have to give as well (crates/drift/tests/steps.rs).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { cellOf } from "../../../bin/drift-geo.mjs";
import {
  FORMULA,
  Need,
  STUCK_HOURS,
  currentAt,
  fieldOf,
  hourly,
  landOf,
  trip,
} from "../../../bin/drift-steps.mjs";
import { VECTORS, made } from "./pin-steps.mjs";

const file = JSON.parse(readFileSync(new URL("./steps.json", import.meta.url), "utf8"));
const named = (name) => file.vectors.find((v) => v.name === name);

test("steps.json is what the steps give, and the formula is the one that it was made with", () => {
  assert.equal(file.formula, FORMULA);
  assert.deepEqual(file.vectors, JSON.parse(JSON.stringify(made())));
  assert.equal(file.vectors.length, VECTORS.length);
});

test("in uniform water a bottle goes in a straight line at the speed of the water", () => {
  const v = named("uniform");
  assert.equal(v.track.length, 49);
  const [lat0, lon0] = v.track[0];
  const [lat1, lon1] = v.track.at(-1);
  // 48 hours at 0.5 m/s east and 0.2 m/s north
  const east = ((lon1 - lon0) / 1e6) * 111.195 * Math.cos((10.2 * Math.PI) / 180) * 1000;
  const north = ((lat1 - lat0) / 1e6) * 111.195 * 1000;
  assert.ok(Math.abs(east - 0.5 * 3600 * 48) < 300, `${east}`);
  assert.ok(Math.abs(north - 0.2 * 3600 * 48) < 300, `${north}`);
  assert.ok(Math.abs(v.meters - 3600 * 48 * Math.sqrt(0.29)) < 5, `${v.meters}`);
});

test("a bottle in a circle of water goes round it", () => {
  const v = named("circle");
  const [lat, lon] = v.track.at(-1);
  // The water turns about (20, -40) and the bottle starts a degree north of it.
  const radius = (lat / 1e6 - 20) ** 2 + (lon / 1e6 + 40) ** 2;
  assert.ok(Math.abs(Math.sqrt(radius) - 1) < 0.15, `${radius}`);
  assert.ok(lon < -40_000_000, "it goes west first");
});

test("a bottle goes across the date line, in both directions, and stays within -180 and 180", () => {
  for (const [name, side] of [["across 180", 1], ["across -180", -1]]) {
    const v = named(name);
    const lons = v.track.map(([, lon]) => lon);
    assert.ok(lons.every((lon) => lon >= -180e6 && lon < 180e6), name);
    assert.ok(Math.sign(lons[0]) === side && Math.sign(lons.at(-1)) === -side, name);
    // never a jump: each hour is a few km
    for (let i = 1; i < lons.length; i++) {
      assert.ok(Math.min(Math.abs(lons[i] - lons[i - 1]), 360e6 - Math.abs(lons[i] - lons[i - 1])) < 100_000);
    }
  }
});

test("at 79 north a degree of longitude is short", () => {
  const v = named("79 north");
  const [, lon0] = v.track[0];
  const [, lon1] = v.track.at(-1);
  // 0.6 m/s for 48 hours is 104 km, which is 5.5 degrees there and 0.94 at the equator
  assert.ok((lon1 - lon0) / 1e6 > 4.5);
});

test("a bottle that comes to land ends at the last point in the water", () => {
  const v = named("ashore");
  assert.equal(v.ended.kind, "ashore");
  assert.ok(v.ended.lonU < 1_000_000 && v.ended.lonU > 990_000, `${v.ended.lonU}`);
  assert.ok(v.track.length < 49);
  assert.ok(v.ended.at > v.hour * 3600);
});

test("the nearest cell with a current moves a bottle whose own cell has none", () => {
  const v = named("nearest cell with a current");
  const [, lon0] = v.track[0];
  const [, lon1] = v.track.at(-1);
  assert.ok(lon1 > lon0);
});

test("no current means no movement and a calm hour", () => {
  const v = named("no current");
  assert.deepEqual(v.track.at(0), v.track.at(-1));
  assert.equal(v.meters, 0);
  const out = hourly(fieldOf({ kind: "none" }), landOf([]), 0, 0, 1);
  assert.equal(out.calm, true);
  assert.equal(out.u, null);
});

test("the waves of the cell are kept with the hour", () => {
  assert.equal(named("wave").last.wave, 240);
});

test("a cell that the field does not know is asked for, with the hour", () => {
  const field = { look: () => undefined };
  assert.throws(() => currentAt(field, 41.28, -71.62, 12345, 0), (e) => {
    const [row, col] = cellOf(41.28, -71.62);
    return e instanceof Need && e.row === row && e.col === col && e.hour === 12345;
  });
});

test("a cell with nothing asks for the cells within 15 km, and a week without a current is stuck", () => {
  const seen = [];
  const field = {
    look(row, col) {
      seen.push([row, col]);
      return null;
    },
  };
  assert.equal(currentAt(field, 10, 10, 1, 0), null);
  // the cell and those within 15 km of the place, 9 to 12 of the grid of 9 km
  assert.ok(seen.length >= 9 && seen.length <= 12, `${seen.length}`);
  assert.equal(STUCK_HOURS, 168);
});

test("the steps use the two hours around the time", () => {
  const field = { look: (_r, _c, hour) => ({ u: hour === 5 ? 0 : 1200, v: 0, wave: null }) };
  assert.equal(currentAt(field, 0, 0, 5, 0).u, 0);
  assert.equal(currentAt(field, 0, 0, 5, 1800).u, 600);
  assert.equal(currentAt(field, 0, 0, 4, 1800).u, 600);
  const out = trip(field, landOf([]), 0, 0, 5, 1);
  assert.ok(out.track[1][1] > 0);
});
