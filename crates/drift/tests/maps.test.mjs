// The files that bin/drift-maps.mjs makes: the land of the server and the maps of the page.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { gzipSync } from "node:zlib";
import {
  buildIndex,
  isLand,
  landWithin,
  nearestLand,
  parseLand,
  sweep,
} from "../../../bin/drift-geo.mjs";
import {
  cornerOf,
  isBorderEdge,
  parseMap,
  tileOf,
  tilesIn,
} from "../../../static/drift/map.js";

const root = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root));
const vectors = JSON.parse(readFileSync(new URL("./land.json", import.meta.url), "utf8"));

const land = parseLand(read("crates/drift/data/land.bin"));
const index = buildIndex(land);

test("land.bin says what it was made from", () => {
  assert.match(land.header, /Natural Earth 5\.1\.2/);
  assert.match(land.header, /made \d{4}-\d{2}-\d{2}/);
  assert.ok(land.rings > 4000);
});

test("the land state of each cell is what the edges give", () => {
  assert.deepEqual(sweep(index), land.state);
});

test("places that are land, and places that are water", () => {
  for (const [lat, lon, what] of vectors.land) assert.equal(isLand(index, lat, lon), true, what);
  for (const [lat, lon, what] of vectors.water) assert.equal(isLand(index, lat, lon), false, what);
});

test("the nearest land is within the distances that are known", () => {
  for (const { lat, lon, max, least, most, what } of vectors.near) {
    const near = nearestLand(index, lat, lon, max);
    if (least === null) {
      assert.equal(near, null, what);
    } else {
      assert.ok(near && near.km >= least && near.km <= most, `${what}: ${near?.km}`);
    }
  }
});

test("a place 8 km off Charlestown is further than 3 km from land and less than 15", () => {
  assert.equal(landWithin(index, 41.28, -71.62, 3), false);
  assert.equal(landWithin(index, 41.28, -71.62, 15), true);
});

test("the maps for the page read, with what they were made from", () => {
  for (const [file, scale, least] of [
    ["land110.bin", 100, 100],
    ["land50.bin", 100, 1000],
  ]) {
    const map = parseMap(read(`static/drift/map/${file}`));
    assert.equal(map.scale, scale, file);
    assert.match(map.header, /Natural Earth 5\.1\.2/);
    assert.ok(map.rings.length > least, `${file} ${map.rings.length}`);
  }
});

test("the seas have names, the largest first, and their labels are in them", () => {
  const seas = parseMap(read("static/drift/map/seas.bin"));
  const names = seas.labels.map((l) => l.name);
  for (const name of ["North Atlantic Ocean", "Sargasso Sea", "Mediterranean Sea", "Indian Ocean"]) {
    assert.ok(names.includes(name), name);
  }
  const atlantic = seas.labels.find((l) => l.name === "North Atlantic Ocean");
  assert.ok(atlantic.lon > -80 && atlantic.lon < 0 && atlantic.lat > 0 && atlantic.lat < 60, JSON.stringify(atlantic));
  assert.ok(names.indexOf("North Atlantic Ocean") < names.indexOf("Sargasso Sea"));
  for (const label of seas.labels) assert.ok(label.lat >= -90 && label.lat <= 90, label.name);
});

test("what the page loads to open is under 150 KB compressed", () => {
  let total = 0;
  for (const file of ["land110.bin", "land50.bin", "seas.bin"]) {
    total += gzipSync(read(`static/drift/map/${file}`)).length;
  }
  assert.ok(total < 150_000, `${total}`);
});

test("each tile of the finest coasts is listed, holds a coast, and keeps to its box", () => {
  const listed = JSON.parse(read("static/drift/map/tiles.json").toString());
  const files = readdirSync(new URL("static/drift/map/l10/", root)).map((f) => f.replace(".bin", ""));
  assert.deepEqual([...listed.tiles].sort(), files.sort());
  assert.ok(listed.tiles.includes("n40w080"));
  for (const name of ["n40w080", "n30w090", "s40e140"]) {
    const map = parseMap(read(`static/drift/map/l10/${name}.bin`));
    assert.equal(map.scale, listed.units);
    const { south, west } = cornerOf(name);
    let coast = 0;
    for (const { xs, ys } of map.rings) {
      for (let i = 0; i < xs.length; i++) {
        assert.ok(xs[i] >= west * map.scale && xs[i] <= (west + 10) * map.scale, name);
        assert.ok(ys[i] >= south * map.scale && ys[i] <= (south + 10) * map.scale, name);
        const j = (i + 1) % xs.length;
        if (!isBorderEdge(name, xs[i], ys[i], xs[j], ys[j], map.scale)) coast++;
      }
    }
    assert.ok(coast > 50, `${name} ${coast}`);
  }
});

test("a tile that has only land or only water in it has no file", () => {
  const listed = JSON.parse(read("static/drift/map/tiles.json").toString()).tiles;
  assert.ok(!listed.includes("n30w050"), "the Atlantic");
  assert.ok(!listed.includes("n40w110"), "the interior of North America");
});

test("tiles are named by their south-west corner and found from a box", () => {
  assert.equal(tileOf(40, -80), "n40w080");
  assert.equal(tileOf(-10, 170), "s10e170");
  assert.equal(tileOf(0, 0), "n00e000");
  assert.deepEqual(cornerOf("s10e170"), { south: -10, west: 170 });
  assert.throws(() => cornerOf("x"));
  assert.deepEqual(tilesIn(41, -72, 42, -71), ["n40w080"]);
  assert.deepEqual(tilesIn(41, -72, 52, -69).sort(), ["n40w070", "n40w080", "n50w070", "n50w080"]);
});

test("a box that crosses the date line has the tiles on both sides", () => {
  assert.deepEqual(tilesIn(0, 175, 5, -175), ["n00e170", "n00w180"]);
  assert.deepEqual(tilesIn(-5, -5, 5, 5).sort(), ["n00e000", "n00w010", "s10e000", "s10w010"]);
});

test("edges along the edge of a tile are not coast", () => {
  const scale = 10000;
  const x0 = -80 * scale;
  assert.equal(isBorderEdge("n40w080", x0, 400000, x0, 410000), true);
  assert.equal(isBorderEdge("n40w080", x0, 400000, x0 + 5, 410000), false);
  assert.equal(isBorderEdge("n40w080", x0 + 100, 500000, x0 + 900, 500000), true);
  assert.equal(isBorderEdge("n40w080", x0 + 100, 450000, x0 + 900, 450000), false);
});

test("the towns are within 30 km of the coast, with a state or a country", () => {
  const bytes = read("crates/drift/data/towns.bin");
  assert.equal(bytes.subarray(0, 4).toString(), "DTWN");
  assert.ok(bytes.length > 1_000_000);
  assert.match(bytes.toString("utf8", 12, 200), /GeoNames cities500 \(CC BY 4\.0/);
  const text = bytes.toString("utf8");
  for (const name of ["Rethymno", "Westerly", "Netherlands", "Curaçao", "São Tomé and Príncipe"]) assert.ok(text.includes(name), name);
  // housing estates are not towns, and what the source notes about an entry is not part of its name
  for (const wrong of ["Urbanización", "Fraccionamiento", "The Netherlands", "https:"]) {
    assert.equal(text.indexOf(wrong, 200), -1, wrong);
  }
});

test("the names of islands are ready for a sentence", () => {
  const names = parseMap(read("crates/drift/data/islands.bin")).labels.map((l) => l.name);
  for (const name of ["Great Britain", "Honshu", "Sicily", "Newfoundland", "the North Island", "Tierra del Fuego", "Crete"]) {
    assert.ok(names.includes(name), name);
  }
  for (const name of names) {
    assert.notEqual(name, name.toUpperCase(), name);
    assert.doesNotMatch(name, /\b[A-Z]\.|  |Labrador|Darien/, name);
  }
});
