// The map on the page of the places API: its dots, and where a spot is on it.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { DATA, DOTS, GROUPS, pack, townsOf } from "../../../../bin/places-dots.mjs";
import { layOut, PANELS } from "../../../../static/places/panels.js";
import { unpack } from "../../../../static/places/towns.js";

const dots = new Uint8Array(await readFile(DOTS));

test("the dots are made of the places that the API has now", async () => {
  const bytes = pack(townsOf(await readFile(DATA, "utf8")));
  assert.ok(Buffer.from(bytes).equals(Buffer.from(dots)), "run node bin/places-dots.mjs");
});

test("a town is a dot of its group, less than a mile from where it is", () => {
  const towns = [
    { people: 25_163, lat: 41.49, long: -71.313 },
    { people: 61, lat: 52.196, long: -174.201 },
    { people: 19_685, lat: 13.488, long: 144.781 },
    { people: 8_336_817, lat: 40.714, long: -74.006 },
    { people: 3, lat: -14.27, long: -170.7 },
  ];
  const groups = unpack(pack(towns));
  assert.deepEqual(groups.map((g) => g.length), [2, 0, 2, 1]);
  for (const { people, lat, long } of towns) {
    const group = groups[GROUPS.findLastIndex((from) => people >= from)];
    assert.ok(group.some(([a, b]) => Math.abs(a - lat) <= 0.0101 && Math.abs(b - long) <= 0.0101), `${lat},${long}`);
  }
});

test("places without people are no dots, and towns in one cell are one", () => {
  const tsv = "# a comment\n@RI\tNewport County\nNewport\t25163\t41.49\t-71.313\nFort Adams\t\t41.478\t-71.337\n";
  assert.deepEqual(townsOf(tsv), [{ people: 25_163, lat: 41.49, long: -71.313 }]);
  const twice = [{ people: 5, lat: 40, long: -80 }, { people: 7, lat: 40.001, long: -80.001 }];
  assert.deepEqual(unpack(pack(twice)).map((g) => g.length), [1, 0, 0, 0]);
});

test("a file that is cut off is no map", () => {
  assert.throws(() => unpack(dots.slice(0, 1000)), /ends too soon/);
});

for (const width of [328, 748]) {
  test(`nearly every town is on a map of ${width} pixels, inside its panel, and a click there finds it`, () => {
    const map = layOut(width);
    const missing = [];
    for (const [lat, long] of unpack(dots).flat()) {
      const at = map.point(lat, long);
      if (!at) {
        missing.push([lat, long]);
        continue;
      }
      const [x, y] = at;
      assert.ok(x >= 0 && x <= map.width && y >= 0 && y <= map.height, `${lat},${long} is at ${x},${y}`);
      const [backLat, backLong] = map.spot(x, y);
      assert.ok(Math.abs(backLat - lat) < 1e-6 && Math.abs(backLong - long) < 1e-6, `${lat},${long} is ${backLat},${backLong}`);
    }
    assert.ok(missing.length <= 5, `${missing.length} are on no panel: ${missing.slice(0, 20).join(" ")}`);
  });
}

test("the panels don't overlap, and each has land in it", () => {
  const map = layOut(748);
  const rects = map.panels.map((p) => p.rect);
  for (const [i, a] of rects.entries()) {
    for (const b of rects.slice(i + 1)) {
      const apart = a.x + a.w <= b.x + 1e-6 || b.x + b.w <= a.x + 1e-6 || a.y + a.h <= b.y + 1e-6;
      assert.ok(apart, JSON.stringify([a, b]));
    }
  }
  assert.ok(Math.abs(PANELS.slice(1).reduce((sum, p) => sum + p.wide, 0) - 1) < 1e-9);
  for (const [lat, long, name] of [
    [41.49, -71.31, ""],
    [61.22, -149.9, "Alaska"],
    [52.9, 173.2, "Alaska"],
    [21.31, -157.86, "Hawaii"],
    [13.47, 144.75, "Guam"],
    [15.19, 145.75, "Guam"],
    [-14.28, -170.7, "Am. Samoa"],
    [18.47, -66.12, "Puerto Rico"],
    [18.34, -64.93, "Puerto Rico"],
  ]) {
    const [x, y] = map.point(lat, long);
    const panel = map.panels.find(({ rect: r }) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
    assert.equal(panel.name, name, `${lat},${long}`);
  }
  assert.equal(map.point(51.51, -0.13), null, "London is on none");
  assert.equal(map.spot(10, map.height + 5), null, "there is nothing under the map");
});

test("north is up and east is right", () => {
  const map = layOut(748);
  const [seattle, miami, boston] = [map.point(47.61, -122.33), map.point(25.77, -80.19), map.point(42.36, -71.06)];
  assert.ok(seattle[0] < miami[0] && miami[0] < boston[0]);
  assert.ok(seattle[1] < boston[1] && boston[1] < miami[1]);
});
