import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { MAX_WAITING, atLadder, burst, fishOfHour, hash, hourAt, inPondAt, wentUp, waitingAt } from "../../../static/herring/fish.js";
import { boardFish, perHour, result } from "../../../static/herring/count.js";
import { hourIndex, makeInputs, simulate, yearCount } from "../../../static/herring/run.js";
import { dayNumber, localToMs } from "../../../static/herring/season.js";

const file = JSON.parse(readFileSync(new URL("../../../static/herring/days.json", import.meta.url), "utf8"));
const inputs = makeInputs(file);
const spring = simulate(inputs, 2020, yearCount(2020).n);
const HOUR = 3_600_000;
const busy = () => {
  const i = hourIndex(spring, dayNumber(2020, 4, 24), 16);
  return { i, ms: spring.startMs[i] };
};

test("each fish of an hour is one fish of the year's run, the same every time", () => {
  const { i } = busy();
  const a = fishOfHour(spring, i);
  const b = fishOfHour(spring, i);
  assert.equal(a.length, spring.count[i]);
  assert.ok(a.length > 100);
  assert.deepEqual(a, b);
  assert.equal(new Set(a.map((f) => f.id)).size, a.length);
  for (const f of a) {
    assert.ok(f.at >= spring.startMs[i] && f.at < spring.startMs[i] + HOUR);
    assert.ok(f.size >= 0.88 && f.size <= 1.12);
  }
  assert.notEqual(hash(2020, 1, 2), hash(2020, 2, 1));
});

test("the same moment looks the same however it is reached", () => {
  const { ms } = busy();
  const direct = atLadder(spring, ms + 1_234_000);
  // After visiting other moments.
  for (const t of [ms, ms + 600_000, ms - 4 * HOUR, ms + 3_000_000]) atLadder(spring, t);
  assert.deepEqual(atLadder(spring, ms + 1_234_000), direct);
  // And from a spring that is under way up to that hour.
  const hours = hourAt(spring, ms + 1_234_000) + 1;
  const part = simulate(inputs, 2020, yearCount(2020).n, { hours });
  const partial = atLadder(part, ms + 1_234_000).filter((f) => f.phase !== "approach");
  assert.deepEqual(partial, direct.filter((f) => f.phase !== "approach"));
  assert.equal(waitingAt(part, ms + 1_234_000), waitingAt(spring, ms + 1_234_000));
});

test("the fish at the ladder are on their way, climbing, or leaving, and climb in bursts", () => {
  const { ms } = busy();
  const all = atLadder(spring, ms + 30 * 60_000);
  assert.ok(all.some((f) => f.phase === "climb"));
  for (const f of all) {
    assert.ok(["approach", "climb", "leave"].includes(f.phase));
    assert.ok(f.u >= 0 && f.u <= 1.0001, `${f.phase} ${f.u}`);
  }
  const steps = Array.from({ length: 201 }, (_, k) => burst(k / 200, 6));
  assert.equal(steps[0], 0);
  assert.equal(steps[200], 1);
  assert.ok(steps.every((v, k) => k === 0 || v >= steps[k - 1]));
  // A burst takes 0.4 of a step, so a fish rests in between.
  assert.ok(Math.abs(burst(0.4 / 6 + 0.01, 6) - 1 / 6) < 1e-9);
});

test("the fish that went up between two moments are counted by the hour", () => {
  const { ms, i } = busy();
  assert.equal(wentUp(spring, ms, ms + HOUR), spring.count[i]);
  assert.equal(wentUp(spring, ms, ms + 2 * HOUR), spring.count[i] + spring.count[i + 1]);
  const first = wentUp(spring, ms, ms + HOUR / 2);
  const second = wentUp(spring, ms + HOUR / 2, ms + HOUR);
  assert.equal(first + second, spring.count[i]);
});

test("waiting fish are drawn up to a limit, and the page can give their number", () => {
  const { ms } = busy();
  assert.ok(waitingAt(spring, ms) >= 0);
  assert.equal(MAX_WAITING, 250);
  const day = localToMs(2020, 4, 24, 16);
  assert.ok(inPondAt(spring, day) >= 0);
  assert.ok(inPondAt(spring, localToMs(2020, 5, 10, 12)) > inPondAt(spring, localToMs(2020, 3, 20, 12)));
  assert.equal(inPondAt(spring, localToMs(2020, 3, 1, 12)), 0);
});

test("the board counts what crosses it, and an hour that is counted is told as one", () => {
  const { ms } = busy();
  const fish = boardFish(spring, ms, ms + 60_000);
  assert.ok(Array.isArray(fish));
  const other = boardFish(spring, ms, ms + 60_000);
  assert.deepEqual(other, fish);
  assert.equal(perHour(30), 1800);
  const r = result({ counted: 30, there: 31, hour: 1800 });
  assert.equal(
    r,
    "You counted 30. There were 31 in that minute. 30 in a minute comes to 1,800 for the hour; the calculated number for that hour is 1,800.",
  );
});
