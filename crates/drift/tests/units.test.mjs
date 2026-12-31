import assert from "node:assert/strict";
import test from "node:test";
import { createUnits, KEY } from "../../../static/drift/units.js";

const store = (initial = {}) => {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = String(v)) };
};

test("American English gets miles, everything else kilometers, and a stored choice wins", () => {
  assert.equal(createUnits({ language: "en-US" }).system, "imperial");
  assert.equal(createUnits({ language: "en-GB" }).system, "metric");
  assert.equal(createUnits({ language: "de" }).system, "metric");
  assert.equal(createUnits({ language: "en-US", storage: store({ [KEY]: "metric" }) }).system, "metric");
  assert.equal(createUnits({ language: "de", storage: store({ [KEY]: "imperial" }) }).system, "imperial");
  assert.equal(createUnits({ language: "de", storage: store({ [KEY]: "furlongs" }) }).system, "metric");
});

test("a choice is stored, announced once, and survives a storage that throws", () => {
  const s = store();
  const u = createUnits({ language: "en-US", storage: s });
  const seen = [];
  u.onChange((x) => seen.push(x));
  u.set("metric");
  u.set("metric");
  u.set("nonsense");
  assert.deepEqual(seen, ["metric"]);
  assert.equal(s.data[KEY], "metric");
  const broken = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } };
  const b = createUnits({ language: "en-US", storage: broken });
  b.set("metric");
  assert.equal(b.system, "metric");
});

test("distances: one mile, fractions, thousands, and steps", () => {
  const mi = createUnits({ language: "en-US" });
  const km = createUnits({ language: "de" });
  assert.equal(mi.distance(1.609), "1 mile");
  assert.equal(mi.distance(1), "0.6 miles");
  assert.equal(mi.distance(502.1), "312 miles");
  assert.equal(mi.distance(40000), "24,855 miles");
  assert.equal(mi.distance(10000, 1000), "6,000 miles");
  assert.equal(km.distance(1240), "1,240 km");
  assert.equal(km.distance(1), "1 km");
  assert.equal(km.distance(0.44), "0.4 km");
});

test("speeds and heights", () => {
  const mi = createUnits({ language: "en-US" });
  const km = createUnits({ language: "de" });
  assert.equal(mi.speed(0.5), "1.1 mph");
  assert.equal(km.speed(1), "3.6 km/h");
  assert.equal(mi.height(2), "7 feet");
  assert.equal(mi.height(0.3), "1 foot");
  assert.equal(km.height(2.14), "2.1 m");
});

test("kilometers in a sentence of the server are written in the units shown", () => {
  const mi = createUnits({ language: "en-US" });
  const km = createUnits({ language: "de" });
  assert.equal(mi.place("8 km from Charlestown, Rhode Island"), "5 miles from Charlestown, Rhode Island");
  assert.equal(km.place("8 km from Charlestown, Rhode Island"), "8 km from Charlestown, Rhode Island");
  assert.equal(mi.place(""), "");
});

test("the scale is a round length that fits, in feet or meters when it is short", () => {
  const km = createUnits({ language: "de" });
  const mi = createUnits({ language: "en-US" });
  const a = km.scale(10, 110);
  assert.equal(a.text, "1,000 km");
  assert.ok(a.px <= 110 && a.px > 0);
  assert.equal(km.scale(0.001, 110).text, "100 m");
  const b = mi.scale(2, 110);
  assert.match(b.text, /mi$/);
  assert.ok(b.px <= 110);
  assert.match(mi.scale(0.0005, 110).text, /ft$/);
});
