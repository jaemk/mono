// The made up sea that the browser tests answer with: it has to be what the server would say.

import assert from "node:assert/strict";
import test from "node:test";
import { decodeTail } from "../../../static/drift/bottles.js";
import { parseFlow, flowAt } from "../../../static/drift/water.js";
import { DAYS, madeUpSea } from "./made-up-sea.mjs";

const sea = madeUpSea();

test("there are 70 bottles at sea and 30 ashore, of numbers 1 to 100", () => {
  const list = sea.sea().bottles;
  assert.equal(list.length, 100);
  assert.equal(list.filter((b) => b.state === "sea").length, 70);
  assert.equal(list.filter((b) => b.state === "ashore").length, 30);
  assert.equal(sea.atSea(), 70);
  assert.deepEqual(sea.ids, Array.from({ length: 100 }, (_, i) => i + 1));
});

test("some bottles at sea are in the North Atlantic, where the page opens", () => {
  const inside = sea.sea().bottles.filter((b) => b.state === "sea" && b.lat > 26 && b.lat < 50 && b.lon > -74 && b.lon < -6);
  assert.ok(inside.length >= 8, `${inside.length}`);
});

test("the same seed gives the same sea, another seed another", () => {
  assert.deepEqual(madeUpSea().sea(), sea.sea());
  assert.notDeepEqual(madeUpSea({ seed: 5 }).sea().bottles[0], sea.sea().bottles[0]);
});

test("a bottle at sea has a tail that ends near where its track ends", () => {
  for (const b of sea.sea().bottles.filter((x) => x.state === "sea")) {
    const places = decodeTail(b.tail);
    assert.ok(places.length >= 2 && places.length <= 31);
    const detail = sea.detail(b.id);
    const last = detail.track[detail.track.length - 1];
    assert.equal(last[1], b.lat);
    assert.ok(Math.abs(places.at(-1)[0] - b.lat) < 3, `bottle ${b.id}`);
  }
  assert.deepEqual(sea.sea().bottles.find((b) => b.state === "ashore").tail, []);
});

test("tracks run through hours that rise, for up to 5 years", () => {
  let longest = 0;
  for (const id of sea.ids) {
    const { track, dropped } = sea.detail(id);
    for (let i = 1; i < track.length; i++) assert.ok(track[i][0] > track[i - 1][0], `bottle ${id} at ${i}`);
    assert.equal(track[0][0] * 3600, dropped);
    longest = Math.max(longest, (track.at(-1)[0] - track[0][0]) / 24);
  }
  assert.ok(longest <= DAYS + 1);
  assert.ok(longest > 365, `${longest} days`);
  assert.equal(sea.detail(1000), null);
});

test("bottles at sea have a forecast of a week by the hour, ashore ones have none", () => {
  const at = sea.sea().bottles;
  assert.equal(sea.detail(at.find((b) => b.state === "sea").id).forecast.points.length, 168);
  assert.equal(sea.detail(at.find((b) => b.state === "ashore").id).forecast, null);
});

test("the flow has a current at sea and none on land or beyond 80 degrees", () => {
  const flow = parseFlow(sea.flow());
  assert.equal(flow.rows, 180);
  assert.equal(flowAt(flow, 40.4, -50.5) !== null, true);
  assert.equal(flowAt(flow, 40.5, -100.5), null);
  assert.equal(flowAt(flow, 85, 0), null);
});
