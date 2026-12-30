import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BLOW_ANGLE, LIFT, PULLED, REST, TO_BLOW, TO_REST, U_BLOW, bellAt, ropeHeight, stretched, through,
} from "../../../../static/bells/rope.js";
import { MIN_PULL, allBlows, standard } from "../../../../static/bells/touch.js";
import { METHODS, prepare } from "../../../../static/bells/methods.js";

const TURN = Math.PI * 2;
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

/** A bell that strikes every `gap` seconds, starting with a handstroke at `first`. */
const bell = (count, gap, first = 10) => Array.from({ length: count }, (_, k) => ({ t: first + k * gap, hand: k % 2 === 0 }));

test("the stroke is a pendulum that a pull has set moving, stretched to a whole turn", () => {
  near(stretched(PULLED), 0);
  near(stretched(REST), TURN);
  const angle = (u) => 4 * Math.atan(Math.exp(u));
  near(stretched(1), ((angle(1) - angle(PULLED)) / (angle(REST) - angle(PULLED))) * TURN);
  // quickest at the bottom, almost at rest at the end
  const middle = stretched(0.25) - stretched(-0.25);
  assert.ok(middle > 2 * (stretched(PULLED + 0.5) - stretched(PULLED)));
  assert.ok(middle > 7 * (stretched(REST) - stretched(REST - 0.5)));
});

test("the blow comes 0.7 s after the pull, when the bell is three quarters round", () => {
  assert.equal(TO_BLOW, 0.7);
  near(BLOW_ANGLE, 1.5 * Math.PI);
  near(stretched(U_BLOW), BLOW_ANGLE);
  near(through(TO_BLOW), 0.75);
  assert.equal(through(-1), 0);
  assert.equal(through(TO_BLOW + TO_REST), 1);
  assert.ok(TO_REST > 0.4 && TO_REST < 0.6, `at rest ${TO_REST} s after the blow`);
  const blows = bell(6, 2);
  for (const blow of blows) near(bellAt(blows, blow.t).angle, BLOW_ANGLE);
  // and for unevenly spaced blows too
  const uneven = [{ t: 0, hand: true }, { t: 1.7, hand: false }, { t: 4.1, hand: true }, { t: 5.5, hand: false }];
  for (const blow of uneven) near(bellAt(uneven, blow.t).angle, BLOW_ANGLE);
});

test("a bell and its rope stand still until the pull, and move from that moment on", () => {
  const blows = bell(4, 2);
  for (const [k, blow] of blows.entries()) {
    const pull = blow.t - TO_BLOW;
    const still = bellAt(blows, pull - 1e-6);
    const same = bellAt(blows, pull - 0.1);
    near(same.y, still.y, 1e-6);
    near(same.y, k % 2 === 0 ? 0 : LIFT, 1e-6);
    // a tenth of a second later it can be seen
    const moved = bellAt(blows, pull + 0.1);
    assert.ok(moved.angle > 0.15, `turned by ${moved.angle}`);
    assert.ok(moved.y < still.y - 0.05, `the rope went from ${still.y} to ${moved.y}: both strokes start downward`);
  }
});

test("a bell stands at its balance between strokes and before and after them", () => {
  const blows = bell(4, 2);
  const before = bellAt(blows, 0);
  assert.equal(before.angle, 0);
  assert.equal(before.hand, true);
  const after = bellAt(blows, 100);
  near(after.angle, TURN);
  assert.equal(after.hand, false);
  // the angle never goes backwards inside a stroke, and it never jumps
  let last = 0;
  for (let t = blows[0].t - TO_BLOW; t < blows[1].t - TO_BLOW - 1e-6; t += 0.005) {
    const { angle, hand } = bellAt(blows, t);
    assert.equal(hand, true);
    assert.ok(angle >= last - 1e-9 && angle - last < 0.1);
    last = angle;
  }
  near(last, TURN);
});

test("ropes are pulled in the order that the bells strike in", () => {
  const touch = standard(prepare(METHODS.find((m) => m.id === "plain-bob-minor")));
  const blows = allBlows(touch, 3.9);
  const of = (b) => blows.filter((blow) => blow.bell === b);
  const ropes = new Map(Array.from({ length: touch.n }, (_, k) => [k + 1, of(k + 1)]));
  for (const blow of blows) {
    const pull = blow.t - TO_BLOW;
    for (const [b, own] of ropes) {
      const moving = bellAt(own, pull + 0.02).y !== bellAt(own, pull - 0.02).y;
      if (b === blow.bell) assert.ok(moving, `rope ${b} is pulled`);
    }
  }
});

test("no bell is ever pulled before its last blow, at the quickest speed of every method", () => {
  for (const m of METHODS) {
    const touch = standard(prepare(m));
    const last = new Map();
    for (const blow of allBlows(touch, MIN_PULL)) {
      if (last.has(blow.bell)) assert.ok(blow.t - last.get(blow.bell) > TO_BLOW, `${m.name}, bell ${blow.bell}`);
      last.set(blow.bell, blow.t);
    }
  }
});

test("a stroke that starts before the last one is over goes on from where the bell was", () => {
  const blows = [{ t: 10, hand: true }, { t: 10.9, hand: false }];
  const pull = blows[1].t - TO_BLOW;
  const was = bellAt(blows, pull - 1e-6);
  const is = bellAt(blows, pull + 1e-6);
  assert.equal(was.hand, true);
  assert.equal(is.hand, false);
  near(was.y, is.y, 1e-3);
  near(was.angle, TURN - is.angle, 1e-3);
  assert.ok(was.angle < TURN - 0.1, "it was still rising");
  near(bellAt(blows, blows[1].t).angle, BLOW_ANGLE);
  for (let t = pull; t < 12; t += 0.01) {
    const { a } = bellAt(blows, t);
    assert.ok(a >= 0 && a <= 1);
  }
});

test("the rope goes down a little as the handstroke starts, then up as it winds on the wheel", () => {
  assert.equal(ropeHeight(0, true), 0);
  near(ropeHeight(1, true), LIFT);
  assert.ok(LIFT > 1.8 && LIFT < 2, `lifts ${LIFT}`);
  let low = 0;
  for (let a = 0; a <= 1; a += 0.001) low = Math.min(low, ropeHeight(a, true));
  assert.ok(low < -0.18 && low > -0.28, `dips ${low}`);
  assert.ok(ropeHeight(0.05, true) < 0);
  assert.ok(ropeHeight(0.9, true) > ropeHeight(0.6, true));
});

test("the backstroke is the same curve run back: down past the rest and up to it", () => {
  near(ropeHeight(0, false), LIFT);
  near(ropeHeight(1, false), 0);
  let low = 0;
  let high = -1;
  for (let a = 0; a <= 1; a += 0.001) {
    low = Math.min(low, ropeHeight(a, false));
    high = Math.max(high, ropeHeight(a, false));
    near(ropeHeight(a, false), ropeHeight(1 - a, true));
  }
  assert.ok(low < -0.18 && low > -0.28, `dips ${low}`);
  assert.ok(high <= LIFT + 1e-9, `never above where it started: ${high}`);
  assert.ok(ropeHeight(0.5, false) < ropeHeight(0.2, false));
});

test("the sally is where it was left: a stroke ends where the next starts", () => {
  const blows = bell(4, 2);
  for (const [k, y] of [[1, LIFT], [2, 0], [3, LIFT]]) {
    const pull = blows[k].t - TO_BLOW;
    near(bellAt(blows, pull - 1e-9).y, y, 1e-6);
    near(bellAt(blows, pull + 1e-9).y, y, 1e-6);
  }
});

test("a bell with no blows stays at its balance", () => {
  assert.equal(bellAt([], 5).angle, 0);
  near(bellAt([{ t: 3, hand: false }], 3).angle, BLOW_ANGLE);
});
