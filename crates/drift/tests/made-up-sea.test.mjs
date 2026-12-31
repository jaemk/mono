// The made up sea that the browser tests answer with: it has to be what the server would say.

import assert from "node:assert/strict";
import test from "node:test";
import { decodeTail } from "../../../static/drift/bottles.js";
import { parseFlow, flowAt } from "../../../static/drift/water.js";
import { DAYS, FLEET_HOUR, VISITORS, madeUpSea, previewAt, weekFrom } from "./made-up-sea.mjs";

const sea = madeUpSea();

test("the fleet has 26 at sea and 74 ashore, numbered 1 to 100, and a visitor has two", () => {
  const list = sea.sea().bottles;
  const fleet = list.filter((b) => b.id <= 100);
  assert.equal(fleet.length, 100);
  assert.equal(fleet.filter((b) => b.state === "sea").length, 26);
  assert.equal(fleet.filter((b) => b.state === "ashore").length, 74);
  assert.deepEqual(sea.ids, [...Array.from({ length: 100 }, (_, i) => i + 1), ...VISITORS]);
  assert.equal(sea.atSea(), 27);
  assert.equal(list.find((b) => b.id === 1001).state, "sea");
  assert.equal(list.find((b) => b.id === 1002).state, "ashore");
});

test("the fleet was dropped on January 1, 2022, and the ashore ones ended some time since", () => {
  for (const b of sea.sea().bottles.filter((x) => x.id <= 100)) {
    assert.equal(b.dropped, FLEET_HOUR * 3600);
    assert.equal(b.dropped, Date.UTC(2022, 0, 1) / 1000);
    if (b.state === "ashore") assert.ok(b.ended > b.dropped && b.ended <= sea.now, `bottle ${b.id}`);
  }
});

test("the visitor's bottles are 20 days old and four days ashore", () => {
  const [at, ashore] = VISITORS.map((id) => sea.sea().bottles.find((b) => b.id === id));
  assert.equal(Math.round((sea.now - at.dropped) / 86400), 20);
  assert.equal(Math.floor((sea.now - ashore.ended) / 86400), 4);
  assert.equal(sea.detail(1001).from_place, "8 km from Charlestown, Rhode Island");
});

test("some bottles at sea are in the North Atlantic, where the page opens", () => {
  const inside = sea.sea().bottles.filter((b) => b.state === "sea" && b.lat > 26 && b.lat < 50 && b.lon > -74 && b.lon < -6);
  assert.ok(inside.length >= 5, `${inside.length}`);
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

test("a preview of a place at sea has a current, and one on land refuses it and suggests a place that works", () => {
  const sea = previewAt(30, -50);
  assert.equal(sea.status, 200);
  assert.deepEqual(Object.keys(sea.body.current), ["u", "v"]);
  const land = previewAt(41.8, -71.4);
  assert.equal(land.status, 422);
  assert.match(land.body.error, /^That place is on land\. The nearest place that works is marked\.$/);
  assert.equal(previewAt(land.body.suggest.lat, land.body.suggest.lon).status, 200);
  assert.equal(weekFrom(30, -50).length, 168);
});

test("the flow has a current at sea and none on land or beyond 80 degrees", () => {
  const flow = parseFlow(sea.flow());
  assert.equal(flow.rows, 180);
  assert.equal(flowAt(flow, 40.4, -50.5) !== null, true);
  assert.equal(flowAt(flow, 40.5, -100.5), null);
  assert.equal(flowAt(flow, 85, 0), null);
});
