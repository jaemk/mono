// The bottles of the chart: tails, moving on between hours, and what is under a press.

import assert from "node:assert/strict";
import test from "node:test";
import {
  MOVE_ON_SECONDS,
  PICK_RADIUS,
  bottleHeight,
  crowdAt,
  tagBox,
  decodeTail,
  movedOn,
  pickAt,
  tailWithEnd,
  unit,
} from "../../../static/drift/bottles.js";
import { encodeTail } from "./made-up-sea.mjs";

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

test("a tail is the first place and the steps after it, in thousandths of a degree", () => {
  const places = decodeTail([35144, -45144, 12, -30, -5, 7]);
  assert.equal(places.length, 3);
  near(places[0][0], 35.144);
  near(places[0][1], -45.144);
  near(places[1][0], 35.156);
  near(places[1][1], -45.174);
  near(places[2][0], 35.151);
  near(places[2][1], -45.167);
  assert.deepEqual(decodeTail([]), []);
});

test("a tail that goes round the date line is not cut, and the bottle's own place follows it", () => {
  // from 179.9 east over 180: the server gives the steps the short way round
  const tail = encodeTail([[10, 179.9], [10.2, -179.9], [10.4, -179.7]]);
  const places = decodeTail(tail);
  near(places[0][1], 179.9);
  near(places[1][1], 180.1);
  near(places[2][1], 180.3);
  const full = tailWithEnd(tail, 10.6, -179.5);
  near(full[3][1], 180.5);
  near(full[3][0], 10.6);
  assert.equal(tailWithEnd([], 5, 6).length, 1);
});

test("a bottle moves on with its current from the hour of its position, for 90 minutes at most", () => {
  const b = { state: "sea", lat: 0, lon: 0, current: [1, 0] };
  const [lat, lon] = movedOn(b, 3600);
  near(lat, 0);
  near(lon, 3600 / 111194.9, 1e-9);
  const capped = movedOn(b, 10 * 3600);
  near(capped[1], MOVE_ON_SECONDS / 111194.9, 1e-9);
  assert.deepEqual(movedOn(b, -50), [0, 0]);
  assert.deepEqual(movedOn({ ...b, state: "ashore" }, 3600), [0, 0]);
  assert.deepEqual(movedOn({ ...b, current: null }, 3600), [0, 0]);
  const north = movedOn({ state: "sea", lat: 60, lon: 10, current: [0.5, -0.5] }, 1800);
  assert.ok(north[0] < 60);
  // a degree of longitude is shorter at 60 N, so the same current moves it further
  const [, lon60] = movedOn({ state: "sea", lat: 60, lon: 0, current: [1, 0] }, 3600);
  near(lon60, 2 * (3600 / 111194.9), 1e-4);
  const over = movedOn({ state: "sea", lat: 0, lon: 179.99, current: [1, 0] }, 5400);
  assert.ok(over[1] < 0, "wrapped past 180");
});

test("a bottle is 20 pixels high at the opening and 30 when zoomed in", () => {
  assert.equal(bottleHeight(1.5), 13);
  assert.equal(bottleHeight(4.6), 20);
  assert.ok(bottleHeight(2.8) > 13 && bottleHeight(2.8) < 16);
  assert.equal(bottleHeight(8), 30);
  assert.equal(bottleHeight(12), 30);
  assert.ok(bottleHeight(5) > 20 && bottleHeight(5) < 30);
});

test("the number made from an id is the same each time and spread over [0, 1)", () => {
  assert.equal(unit(7, 1), unit(7, 1));
  assert.notEqual(unit(7, 1), unit(8, 1));
  assert.notEqual(unit(7, 1), unit(7, 2));
  let [lo, hi] = [1, 0];
  for (let id = 0; id < 500; id++) {
    const u = unit(id, 3);
    assert.ok(u >= 0 && u < 1);
    [lo, hi] = [Math.min(lo, u), Math.max(hi, u)];
  }
  assert.ok(lo < 0.05 && hi > 0.95);
});

const item = (id, x, y) => ({ bottle: { id }, x, y });

test("a press picks the bottles within 24 pixels, the nearest first", () => {
  const items = [item(1, 100, 100), item(2, 110, 100), item(3, 100, 123), item(4, 100, 125), item(5, 300, 300)];
  const hits = pickAt(items, 104, 100);
  assert.deepEqual(hits.map((h) => h.bottle.id), [1, 2, 3]);
  assert.equal(PICK_RADIUS, 24);
  assert.deepEqual(pickAt(items, 100, 124).map((h) => h.bottle.id), [3, 4, 1]);
  assert.deepEqual(pickAt(items, 500, 500), []);
  // at the same distance, the lower number first
  assert.deepEqual(pickAt([item(9, 90, 100), item(4, 110, 100)], 100, 100).map((h) => h.bottle.id), [4, 9]);
  assert.deepEqual(pickAt(items, 100, 100, 5).map((h) => h.bottle.id), [1]);
});

test("the bottles that are close together at a press are those near it and those that are linked to them", () => {
  const items = [item(1, 100, 100), item(2, 112, 100), item(3, 124, 100), item(4, 136, 100), item(5, 250, 100), item(6, 100, 400)];
  assert.deepEqual(crowdAt(items, 100, 100, 24, 16).map((h) => h.bottle.id), [1, 2, 3, 4]);
  assert.deepEqual(crowdAt(items, 250, 100).map((h) => h.bottle.id), [5]);
  assert.deepEqual(crowdAt(items, 600, 600), []);
  assert.deepEqual(crowdAt(items, 100, 100, 24, 5).map((h) => h.bottle.id), [1, 2, 3]);
});

test("the name of a bottle stands where it covers the least, inside the window", () => {
  const window = { w: 800, h: 600 };
  const at = (x, y, others = [], more = {}) => tagBox({ x, y }, 100, 24, 20, others, { ...window, ...more });
  assert.equal(at(400, 300).side, "right");
  assert.equal(at(720, 300).side, "left");
  assert.equal(at(400, 300, [{ x: 460, y: 300 }]).side, "left");
  assert.equal(at(400, 300, [{ x: 460, y: 300 }, { x: 340, y: 300 }]).side, "above");
  assert.equal(at(400, 300, [], { covered: [{ x0: 430, y0: 280, x1: 700, y1: 320 }] }).side, "left");
  // it does not jump for one more bottle on its side, only for two
  assert.equal(at(400, 300, [{ x: 460, y: 300 }], { now: "right" }).side, "right");
  assert.equal(at(400, 300, [{ x: 460, y: 300 }, { x: 480, y: 300 }], { now: "right" }).side, "left");
  const { x0, x1, y0, y1 } = at(400, 300);
  assert.deepEqual([x0, x1, y0, y1], [420, 520, 288, 312]);
});
