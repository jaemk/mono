import assert from "node:assert/strict";
import { test } from "node:test";
import { BLOW_ANGLE, BLOW_FRACTION, LIFT, REACH, U_BLOW, bellAt, ropeHeight, stretched } from "../../../../static/bells/rope.js";

const TURN = Math.PI * 2;
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

/** A bell that strikes every `gap` seconds, starting with a handstroke at `first`. */
const bell = (count, gap, first = 10) => Array.from({ length: count }, (_, k) => ({ t: first + k * gap, hand: k % 2 === 0 }));

test("the stroke is a pendulum, stretched to rest at its balance at both ends", () => {
  near(stretched(-REACH), 0);
  near(stretched(REACH), TURN);
  near(stretched(0), Math.PI);
  // it falls from the balance, quickest at the bottom
  const early = stretched(-REACH + 0.5) - stretched(-REACH);
  const middle = stretched(0.25) - stretched(-0.25);
  assert.ok(middle > 4 * early);
  // a pendulum that is an exact 4 atan(e^u) away from the ends
  near(stretched(1), ((4 * Math.atan(Math.exp(1)) - 4 * Math.atan(Math.exp(-REACH))) / (4 * Math.atan(Math.exp(REACH)) - 4 * Math.atan(Math.exp(-REACH)))) * TURN);
});

test("the blow comes when the bell is three quarters round", () => {
  near(BLOW_ANGLE, 1.5 * Math.PI);
  near(stretched(U_BLOW), BLOW_ANGLE, 1e-9);
  assert.ok(BLOW_FRACTION > 0.5 && BLOW_FRACTION < 0.9);
  const blows = bell(6, 2);
  for (const blow of blows) near(bellAt(blows, blow.t).angle, BLOW_ANGLE, 1e-9);
  // and for unevenly spaced blows too
  const uneven = [{ t: 0, hand: true }, { t: 1.7, hand: false }, { t: 4.1, hand: true }, { t: 5.5, hand: false }];
  for (const blow of uneven) near(bellAt(uneven, blow.t).angle, BLOW_ANGLE, 1e-9);
});

test("a bell rests at its balance between blows and is at rest before and after", () => {
  const blows = bell(4, 2);
  const before = bellAt(blows, 0);
  assert.equal(before.angle, 0);
  assert.equal(before.hand, true);
  const after = bellAt(blows, 100);
  near(after.angle, TURN);
  assert.equal(after.hand, false);
  // between two blows it goes up to its balance and down again
  const end = blows[0].t + 2 * (1 - BLOW_FRACTION);
  near(bellAt(blows, end - 1e-9).angle, TURN, 1e-6);
  near(bellAt(blows, end + 1e-9).angle, 0, 1e-6);
  assert.equal(bellAt(blows, end - 1e-9).hand, true);
  assert.equal(bellAt(blows, end + 1e-9).hand, false);
  // the angle never goes backwards inside a stroke
  let last = -1;
  for (let t = blows[0].t - 0.2; t < blows[0].t + 2 * (1 - BLOW_FRACTION) - 1e-6; t += 0.005) {
    const { angle } = bellAt(blows, t);
    assert.ok(angle >= last - 1e-9);
    last = angle;
  }
});

test("the rope goes down a little as the handstroke starts, then up as it winds on the wheel", () => {
  assert.equal(ropeHeight(0, true), 0);
  near(ropeHeight(1, true), LIFT);
  assert.ok(LIFT > 1.8 && LIFT < 2, `lifts ${LIFT}`);
  let low = 0;
  for (let a = 0; a <= 1; a += 0.001) low = Math.min(low, ropeHeight(a, true));
  assert.ok(low < -0.35 && low > -0.45, `dips ${low}`);
  assert.ok(ropeHeight(0.1, true) < 0);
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
  assert.ok(low < -0.35 && low > -0.45, `dips ${low}`);
  assert.ok(high <= LIFT + 1e-9, `never above where it started: ${high}`);
  // it comes down first, below its resting height, and then settles up to it
  assert.ok(ropeHeight(0.95, false) < 0 && ropeHeight(0.999, false) < 0.02);
  assert.ok(ropeHeight(0.5, false) < ropeHeight(0.2, false));
});

test("the sally is where it was left: a stroke ends where the next starts", () => {
  const blows = bell(4, 2);
  const mid = blows[0].t + 2 * (1 - BLOW_FRACTION);
  near(bellAt(blows, mid - 1e-9).y, bellAt(blows, mid + 1e-9).y, 1e-6);
  near(bellAt(blows, mid - 1e-9).y, LIFT, 1e-6);
  const mid2 = blows[1].t + 2 * (1 - BLOW_FRACTION);
  near(bellAt(blows, mid2 - 1e-9).y, 0, 1e-6);
  near(bellAt(blows, mid2 + 1e-9).y, 0, 1e-6);
});

test("a bell with no blows stays at its balance", () => {
  assert.equal(bellAt([], 5).angle, 0);
  const one = bellAt([{ t: 3, hand: false }], 3);
  near(one.angle, BLOW_ANGLE, 1e-9);
});
