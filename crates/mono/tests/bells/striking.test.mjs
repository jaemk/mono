import assert from "node:assert/strict";
import { test } from "node:test";
import { ENOUGH, claim, sentences, summary } from "../../../../static/bells/striking.js";

/** Blows of one bell every 2 s with half a row of 0.5 s either side. */
const blows = Array.from({ length: 10 }, (_, k) => ({ t: 10 + k * 2, half: 0.5 }));

test("a press belongs to the nearest blow if it is less than half a row away", () => {
  const taken = new Set();
  assert.equal(claim(blows, taken, 10), 0);
  assert.equal(claim(blows, taken, 10.49), 0);
  assert.equal(claim(blows, taken, 9.51), 0);
  assert.equal(claim(blows, taken, 10.5), -1, "half a row away is not less than half a row");
  assert.equal(claim(blows, taken, 11), -1, "between two blows, in neither window");
  assert.equal(claim(blows, taken, 11.6), 1);
  assert.equal(claim(blows, taken, 100), -1);
  assert.equal(claim(blows, taken, 0), -1);
  assert.equal(claim([], taken, 3), -1);
});

test("a blow that has a press takes no other, and the next one is not taken for it", () => {
  const taken = new Set();
  assert.equal(claim(blows, taken, 12.2), 1);
  taken.add(1);
  assert.equal(claim(blows, taken, 12.1), -1);
  assert.equal(claim(blows, taken, 11.9), -1);
  assert.equal(claim(blows, taken, 13.9), 2, "the next blow has none yet");
});

test("the window is that of the blow it is nearest to", () => {
  const uneven = [{ t: 0, half: 0.3 }, { t: 1, half: 0.9 }];
  assert.equal(claim(uneven, new Set(), 0.4), -1);
  assert.equal(claim(uneven, new Set(), 0.55), 1, "nearer to the second");
});

test("the average and the spread need at least 4 blows", () => {
  for (let n = 0; n < ENOUGH; n++) {
    const s = summary(Array.from({ length: n }, () => 30), 1);
    assert.equal(s.mean, null);
    assert.equal(s.spread, null);
    assert.equal(s.count, n);
    assert.equal(sentences(s).line, "");
  }
  const four = summary([10, 20, 30, 40], 0);
  assert.equal(four.count, 4);
  assert.equal(four.mean, 25);
  assert.ok(Math.abs(four.spread - Math.sqrt(500 / 3)) < 1e-12, "the standard deviation of the sample");
});

test("the numbers, early and late", () => {
  const late = summary([35 - 48, 35 + 48, 35, 35, 35 - 48 / 2, 35 + 48 / 2], 2);
  assert.ok(Math.abs(late.mean - 35) < 1e-9);
  assert.equal(sentences({ mean: 35.4, spread: 48.2, missed: 2 }).line, "Your blows are 35 ms late on average and vary by 48 ms.");
  assert.equal(sentences({ mean: -12.6, spread: 20, missed: 0 }).line, "Your blows are 13 ms early on average and vary by 20 ms.");
  assert.equal(sentences({ mean: 0.2, spread: 20, missed: 0 }).line, "Your blows are on time on average and vary by 20 ms.");
  assert.match(sentences({ mean: 35, spread: 48, missed: 2 }).note, /^A delay in your device's sound or keys can shift the average\./);
  assert.equal(sentences({ mean: 35, spread: 48, missed: 2 }).missed, "2 blows missed.");
  assert.equal(sentences({ mean: 35, spread: 48, missed: 1 }).missed, "1 blow missed.");
  assert.equal(sentences({ mean: 35, spread: 48, missed: 0 }).missed, "");
  assert.equal(sentences({ mean: null, spread: null, missed: 3 }).missed, "3 blows missed.");
});

test("a delay of the device goes into the average only", () => {
  const steady = [0, 3, -3, 1, -1, 2].map((x) => x);
  const delayed = steady.map((x) => x + 60);
  const a = summary(steady, 0);
  const b = summary(delayed, 0);
  assert.ok(Math.abs(b.mean - a.mean - 60) < 1e-9);
  assert.ok(Math.abs(b.spread - a.spread) < 1e-9);
});
