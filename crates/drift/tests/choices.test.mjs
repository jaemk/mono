import assert from "node:assert/strict";
import test from "node:test";
import { ARROW_MAX, ARROW_MIN, arrowLength, findDropped, fourDecimals, pickName } from "../../../static/drift/choices.js";

test("the arrow is 34 px at a weak current, 90 at 1.5 m/s and more, and none where the water is hardly moving", () => {
  assert.equal(arrowLength(0), 0);
  assert.equal(arrowLength(0.049), 0);
  assert.equal(arrowLength(0.05), ARROW_MIN);
  assert.equal(ARROW_MIN, 34);
  assert.equal(arrowLength(1.5), ARROW_MAX);
  assert.equal(arrowLength(3), 90);
  const mid = arrowLength(0.8);
  assert.ok(mid > 34 && mid < 90);
  assert.ok(arrowLength(0.3) < arrowLength(0.6));
  assert.equal(arrowLength(NaN), 0);
});

const words = { first: ["Quiet", "Brave"], second: ["Heron", "Anchor", "Pebble"] };

test("a name is two words and is not one that a bottle has", () => {
  const taken = new Set(["Quiet Heron", "Quiet Anchor", "Brave Heron", "Brave Anchor", "Brave Pebble"]);
  for (let i = 0; i < 20; i++) assert.equal(pickName(words, taken), "Quiet Pebble");
  assert.match(pickName(words, new Set()), /^(Quiet|Brave) (Heron|Anchor|Pebble)$/);
});

test("another name is a different one, also when the random numbers are the same", () => {
  const same = () => 0;
  assert.equal(pickName(words, new Set(), same), "Quiet Heron");
  const another = pickName(words, new Set(), same, "Quiet Heron");
  assert.notEqual(another, "Quiet Heron");
  assert.match(another, /^(Quiet|Brave) (Heron|Anchor|Pebble)$/);
  assert.equal(pickName({ first: ["A"], second: ["B"] }, new Set(["A B"]), same), "A B");
});

test("another name is never a name in use, so the only free one stays", () => {
  const two = { first: ["Brand"], second: ["New", "Old"] };
  const taken = new Set(["Brand New"]);
  for (let i = 0; i < 20; i++) assert.equal(pickName(two, taken, Math.random, "Brand Old"), "Brand Old");
});

test("a bottle that was dropped at a place is found by name, glass, and place, among the visitors' bottles", () => {
  const list = [
    { id: 4, name: "Quiet Heron", glass: "green", from: [41.28, -71.62] },
    { id: 1003, name: "Quiet Heron", glass: "blue", from: [41.28, -71.62] },
    { id: 1004, name: "Quiet Heron", glass: "green", from: [41.5, -71.62] },
    { id: 1005, name: "Brave Pebble", glass: "green", from: [41.28, -71.62] },
    { id: 1006, name: "Quiet Heron", glass: "green", from: [41.28, -71.62] },
  ];
  assert.equal(findDropped(list, { lat: 41.28, lon: -71.62, glass: "green", name: "Quiet Heron" }), 1006);
  assert.equal(findDropped(list, { lat: 41.28, lon: -71.62, glass: "amber", name: "Quiet Heron" }), null);
  assert.equal(findDropped(list, { lat: 41.2801, lon: -71.62, glass: "green", name: "Quiet Heron" }), 1006);
  assert.equal(findDropped(list, { lat: 41.3, lon: -71.62, glass: "green", name: "Quiet Heron" }), null);
  assert.equal(findDropped([], { lat: 0, lon: 0, glass: "green", name: "x" }), null);
});

test("a place across the date line is found too", () => {
  const list = [{ id: 1003, name: "Quiet Heron", glass: "clear", from: [10, -179.9999] }];
  assert.equal(findDropped(list, { lat: 10, lon: -179.9999, glass: "clear", name: "Quiet Heron" }), 1003);
  assert.equal(findDropped(list, { lat: 10, lon: 180.0001, glass: "clear", name: "Quiet Heron" }), 1003);
  assert.equal(findDropped(list, { lat: 10, lon: 179, glass: "clear", name: "Quiet Heron" }), null);
});

test("degrees are rounded to the 4 decimals that the server takes", () => {
  assert.equal(fourDecimals(41.123456), 41.1235);
  assert.equal(fourDecimals(-71.6), -71.6);
});
