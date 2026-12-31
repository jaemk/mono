import assert from "node:assert/strict";
import test from "node:test";
import { PLACES } from "../../../bin/drift-fleet.mjs";
import { DEGREES_HELP, GROUPS, parseDegrees } from "../../../static/drift/places.js";

test("degrees are read with or without a sign or a letter, and with a comma", () => {
  assert.equal(parseDegrees("41.3", "lat"), 41.3);
  assert.equal(parseDegrees("-71.6", "lon"), -71.6);
  assert.equal(parseDegrees("41.3 N", "lat"), 41.3);
  assert.equal(parseDegrees("41.3N", "lat"), 41.3);
  assert.equal(parseDegrees("33 s", "lat"), -33);
  assert.equal(parseDegrees("71.6 W", "lon"), -71.6);
  assert.equal(parseDegrees("71.6 e", "lon"), 71.6);
  assert.equal(parseDegrees("41,3", "lat"), 41.3);
  assert.equal(parseDegrees("71,6 W", "lon"), -71.6);
  assert.equal(parseDegrees("  12 \u00b0 N ", "lat"), 12);
  assert.equal(parseDegrees("+5", "lat"), 5);
  assert.equal(parseDegrees("0", "lon"), 0);
  assert.equal(parseDegrees(".5", "lat"), 0.5);
});

test("the ends of the axes are taken and nothing past them", () => {
  assert.equal(parseDegrees("90", "lat"), 90);
  assert.equal(parseDegrees("90 S", "lat"), -90);
  assert.equal(parseDegrees("90.1", "lat"), null);
  assert.equal(parseDegrees("-91", "lat"), null);
  assert.equal(parseDegrees("180", "lon"), 180);
  assert.equal(parseDegrees("180 W", "lon"), -180);
  assert.equal(parseDegrees("180.5 E", "lon"), null);
  assert.equal(parseDegrees("200", "lon"), null);
});

test("anything else is not degrees, also a letter of the other axis or a letter with a minus sign", () => {
  for (const text of ["", " ", "abc", "41.3.2", "41 N 3", "N 41", "41,3,2", "--5", "1e1", "Infinity", "NaN", "41.3 X", "5 degrees", null, undefined]) {
    assert.equal(parseDegrees(text, "lat"), null, `${text}`);
  }
  assert.equal(parseDegrees("41.3 W", "lat"), null);
  assert.equal(parseDegrees("71.6 N", "lon"), null);
  assert.equal(parseDegrees("-41.3 S", "lat"), null);
  assert.equal(parseDegrees("-71.6 W", "lon"), null);
});

test("the sentences beside a field say what it takes", () => {
  assert.equal(DEGREES_HELP.lat, "Latitude goes from 90 S to 90 N.");
  assert.equal(DEGREES_HELP.lon, "Longitude goes from 180 W to 180 E.");
});

test("the list has the five groups, 4 to 6 places each, and starts off Rhode Island", () => {
  assert.deepEqual(
    GROUPS.map((g) => g.group),
    ["North Atlantic", "South Atlantic", "Indian Ocean", "Pacific", "Mediterranean and Caribbean"],
  );
  for (const g of GROUPS) assert.ok(g.places.length >= 4 && g.places.length <= 6, g.group);
  const all = GROUPS.flatMap((g) => g.places);
  assert.ok(all.length >= 20 && all.length <= 30, `${all.length}`);
  assert.equal(all[0].name, "Off Rhode Island");
  assert.equal(new Set(all.map((p) => p.name)).size, all.length);
  for (const p of all) assert.doesNotMatch(p.name, /confluence/i);
});

test("every place of the list is a starting place of the fleet, which is known to work", () => {
  for (const p of GROUPS.flatMap((g) => g.places)) {
    assert.ok(PLACES.some(([lat, lon]) => lat === p.lat && lon === p.lon), `${p.name} at ${p.lat}, ${p.lon}`);
  }
});
