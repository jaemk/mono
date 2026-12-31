// The numbers of FIREFLY-2 and FIREFLY-3, read back out of the light that the page draws.

import assert from "node:assert/strict";
import { test } from "node:test";
import { KINDS, Q, kindById, timeScale, answerOf, meanInterval } from "../../../../static/fireflies/species.js";
import { cycle, flashTrain, lightOf, nextInterval, newRate, Male } from "../../../../static/fireflies/flight.js";
import { mulberry32, gauss } from "../../../../static/fireflies/random.js";

/** A generator for which a normal deviate is exactly 0. */
const middle = () => 0.25;
const near = (actual, expected, tolerance, what) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} is not ${expected} +- ${tolerance}`);

/** The runs of light above half the brightness of a train, as [on, off] pairs, sampled every millisecond. */
function flashes(train, to) {
  const found = [];
  let on = null;
  for (let t = 0; t <= to; t += 0.001) {
    const lit = lightOf(train, t) >= 0.5 * Math.max(...train.map((p) => p.level));
    if (lit && on === null) on = t;
    if (!lit && on !== null) {
      found.push([on, t]);
      on = null;
    }
  }
  return found;
}

test("middle gives a normal deviate of 0", () => {
  assert.ok(Math.abs(gauss(middle)) < 1e-12);
});

test("the factor is 1.8 for each 10 C colder, and matches the kinds that Lloyd measured twice", () => {
  assert.equal(Q, 1.8);
  near(timeScale(50, 50 + 18), 1 / 1.8, 1e-9, "10 C warmer");
  near(timeScale(50 + 18, 50), 1.8, 1e-9, "10 C colder");
  near(2.0 * timeScale(73, 62), 2.8, 0.1, "macdermotti");
  near(0.84 * timeScale(77, 62), 1.37, 0.05, "australis");
});

// one flash, how long it lasts at the temperature it was measured at, and the time between flashes
for (const [id, flashF, intervalF, long, count, between] of [
  ["pyralis", 70, 73, 0.5, 1, 5.9],
  ["marginellus", 72, 74, 0.3, 1, 2.9],
  ["consanguineus", 74, 78, 0.2, 2, 5.5],
  ["ignitus", 52, 54, 0.16, 1, 5.1],
]) {
  test(`${id}: the flash is ${long} s at ${flashF} F and repeats every ${between} s at ${intervalF} F`, () => {
    const kind = kindById(id);
    const one = flashTrain(kind, flashF, { rate: 1, rng: middle, from: 0, to: 1 });
    const seen = flashes(one, 3);
    assert.equal(seen.length, count);
    for (const [on, off] of seen) near(off - on, long, 0.004, "length");
    if (count === 2) near(seen[1][0] - seen[0][0], 0.5, 0.004, "the second comes 0.5 s after the first starts");
    const train = flashTrain(kind, intervalF, { rate: 1, rng: middle, from: 0, to: 60 });
    const starts = flashes(train, 60).map(([on]) => on);
    const firsts = starts.filter((_, i) => i % count === 0);
    for (let i = 1; i < firsts.length; i++) near(firsts[i] - firsts[i - 1], between, 0.004, "interval");
    near(meanInterval(kind, intervalF), between, 1e-9, "the mean");
  });
}

test("the answers of the females are those of FIREFLY-2 at the temperatures they were measured at", () => {
  for (const [id, f, dur, delay] of [
    ["pyralis", 67, 0.5, 2.8],
    ["marginellus", 70, 0.21, 0.38],
    ["consanguineus", 70, 0.38, 1.31],
    ["ignitus", 57, 0.24, 3.06],
  ]) {
    const answer = answerOf(kindById(id), f);
    near(answer.dur, dur, 1e-9, `${id} length`);
    near(answer.delay, delay, 1e-9, `${id} delay`);
  }
  assert.equal(answerOf(kindById("angulata"), 70), null);
  assert.equal(answerOf(kindById("photuris"), 70), null);
});

test("at other temperatures every time is 1.8 times longer for each 10 C colder", () => {
  const kind = kindById("pyralis");
  const warm = flashTrain(kind, 80, { rate: 1, rng: middle, from: 0, to: 1 });
  const cold = flashTrain(kind, 80 - 18, { rate: 1, rng: middle, from: 0, to: 1 });
  near(flashes(cold, 3)[0].reduce((a, b) => b - a), flashes(warm, 3)[0].reduce((a, b) => b - a) * 1.8, 0.005, "flash");
  near(meanInterval(kind, 55), meanInterval(kind, 73) * 1.8 ** ((18 * 5) / 9 / 10), 1e-9, "interval");
  near(answerOf(kind, 49).delay, 2.8 * 1.8 ** (((67 - 49) * 5) / 9 / 10), 1e-9, "answer");
  assert.ok(meanInterval(kind, 90) < meanInterval(kind, 73));
});

test("the candle firefly flickers orange for 0.5 to 1 s every 2 to 4 s", () => {
  const kind = kindById("angulata");
  assert.equal(kind.color, "#FF9A3D");
  const train = flashTrain(kind, 68, { rate: 1, rng: mulberry32(3), from: 0, to: 120 });
  const seen = flashes(train, 120);
  assert.ok(seen.length > 20);
  for (const [on, off] of seen) assert.ok(off - on >= 0.45 && off - on <= 1.1, `flicker of ${off - on}`);
  for (let i = 1; i < seen.length; i++) {
    const gap = seen[i][0] - seen[i - 1][0];
    assert.ok(gap >= 1.9 && gap <= 4.1, `every ${gap}`);
  }
  // it is not steady: the light goes up and down inside one flicker
  const inside = [];
  for (let t = seen[0][0] + 0.1; t < seen[0][1] - 0.1; t += 0.01) inside.push(lightOf(train, t));
  assert.ok(Math.max(...inside) - Math.min(...inside) > 0.1);
});

test("the predator flashes three to six times, each brighter, in green", () => {
  const kind = kindById("photuris");
  assert.equal(kind.color, "#B9F27A");
  const seen = new Set();
  for (let seed = 1; seed <= 60; seed++) {
    const { pulses } = cycle(kind, 70, 1, mulberry32(seed));
    seen.add(pulses.length);
    for (let i = 1; i < pulses.length; i++) assert.ok(pulses[i].level > pulses[i - 1].level);
  }
  assert.deepEqual([...seen].sort(), [3, 4, 5, 6]);
});

test("each male has his own rate, within 8% of the mean, and the intervals vary", () => {
  const rng = mulberry32(5);
  const rates = Array.from({ length: 500 }, () => newRate(rng));
  assert.ok(Math.min(...rates) >= 0.92 && Math.max(...rates) <= 1.08);
  assert.ok(Math.max(...rates) - Math.min(...rates) > 0.1);
  const kind = kindById("pyralis");
  const values = Array.from({ length: 300 }, () => nextInterval(kind, 73, 1, rng, 0.5));
  const mean = values.reduce((a, b) => a + b) / values.length;
  near(mean, 5.9, 0.15, "mean");
  assert.ok(Math.max(...values) - Math.min(...values) > 0.5);
  const slow = new Male(kind, mulberry32(1), { id: "a", tempF: 73, minutes: 15 });
  assert.ok(slow.rate >= 0.92 && slow.rate <= 1.08);
});

test("each kind has a source for its numbers and the colors of the brief", () => {
  const colors = {
    pyralis: "#FFD75E",
    marginellus: "#FFE68A",
    consanguineus: "#FFC845",
    ignitus: "#F5E9A0",
    angulata: "#FF9A3D",
    photuris: "#B9F27A",
  };
  assert.equal(KINDS.length, 6);
  for (const kind of KINDS) {
    assert.equal(kind.color, colors[kind.id]);
    assert.ok(kind.measured.length > 20 && kind.notes.length > 40, kind.id);
  }
});
