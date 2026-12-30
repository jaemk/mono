import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS, bellsOf, format, parse } from "../../../../static/bells/address.js";

test("an empty address opens the defaults: Plain Bob Minor, plain course, bell 2", () => {
  for (const hash of ["", "#"]) {
    const state = parse(hash);
    assert.equal(state.method, "plain-bob-minor");
    assert.equal(state.extent, false);
    assert.equal(state.bell, 2);
    assert.equal(state.pull, 3.9);
  }
});

test("a link opens the same ringing", () => {
  const state = { method: "plain-bob-doubles", extent: true, pull: 5.5, bell: 4, bells: 6, notation: "" };
  const hash = format(state);
  assert.equal(hash, "#method=plain-bob-doubles&length=extent&speed=5.5&bell=4");
  assert.deepEqual(parse(hash), state);
  const own = { method: "own", extent: false, pull: 3, bell: 3, bells: 5, notation: "&-16-16,12" };
  assert.deepEqual(parse(format(own)), own);
  assert.equal(parse(format(own)).notation, "&-16-16,12");
});

test("an address that cannot be read opens the defaults", () => {
  for (const hash of [
    "#method=nothing",
    "#method=plain-bob-minor&length=forever",
    "#method=plain-bob-minor&speed=2",
    "#method=plain-bob-minor&speed=9",
    "#method=plain-bob-minor&speed=fast",
    "#method=plain-bob-minor&bell=7",
    "#method=plain-bob-minor&bell=0",
    "#method=plain-bob-minor&bell=two",
    "#method=kent-treble-bob-minor&length=extent",
    "#method=own&bells=9",
    "#method=own&bells=2",
  ]) {
    assert.deepEqual(parse(hash), { ...DEFAULTS }, hash);
  }
});

test("parts that are left out take their defaults", () => {
  assert.equal(parse("#method=grandsire-triples").bell, 2);
  assert.equal(parse("#method=grandsire-triples").pull, 3.9);
  assert.equal(parse("#speed=6").method, "plain-bob-minor");
  assert.equal(parse("#method=own&bells=3&notation=1").bell, 2);
});

test("a cover counts as a bell, so that it can be followed", () => {
  assert.equal(bellsOf({ method: "plain-bob-doubles" }), 6);
  assert.equal(parse("#method=plain-bob-doubles&bell=6").bell, 6);
  assert.equal(bellsOf({ method: "own", bells: 3 }), 4);
  assert.equal(bellsOf({ method: "plain-bob-major" }), 8);
});
