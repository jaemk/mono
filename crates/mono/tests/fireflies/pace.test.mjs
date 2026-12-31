// The level of detail that goes with the time between frames.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Pace } from "../../../../static/fireflies/pace.js";

/** Draws `n` frames with a screen whose frames take `cost(level)` milliseconds; the levels it went through. */
function run(cost, n = 1000, pace = new Pace(3)) {
  const seen = [pace.level];
  for (let i = 0; i < n; i++) {
    const next = pace.frame(cost(pace.level, i));
    if (next !== null) seen.push(next);
  }
  return seen;
}

test("a fast screen keeps the finest level", () => {
  assert.deepEqual(run(() => 16.7), [0]);
  assert.deepEqual(run((_, i) => (i % 10 === 0 ? 60 : 16.7)), [0], "a slow frame now and then does not count");
});

test("a slow screen goes down until it is fast enough", () => {
  assert.deepEqual(run((level) => [40, 22, 14][level]), [0, 1]);
  assert.deepEqual(run((level) => [90, 50, 30][level]), [0, 1, 2], "and stays at the last level");
});

test("when fewer pixels make no difference it goes back and stays", () => {
  assert.deepEqual(run(() => 33.3), [0, 1, 0], "a phone that shows 30 frames a second to save power");
  assert.deepEqual(run((level) => [60, 40, 39][level]), [0, 1, 2, 1]);
});

test("the time while the page was away does not count", () => {
  const pace = new Pace(3);
  for (let i = 0; i < 200; i++) assert.equal(pace.frame(i % 2 ? 5000 : 0), null);
  assert.equal(pace.times.length, 0);
});
