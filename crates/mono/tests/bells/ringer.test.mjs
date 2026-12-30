import assert from "node:assert/strict";
import { test } from "node:test";
import { CUE, Ringer } from "../../../../static/bells/ringer.js";
import { LIFT, TO_BLOW, bellAt } from "../../../../static/bells/rope.js";

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

/** The blows due of one bell, a row every 2 s from 10 s on, with half a row of 0.9 s either side. */
const due = (rows) => Array.from({ length: rows }, (_, r) => ({ t: 10 + r * 2, half: 0.9, r }));
const ringer = (rows = 8) => {
  const blows = due(rows);
  return { blows, r: new Ringer(() => blows, rows) };
};
/** The time that the pull for row `k` is due. */
const pull = (k) => 10 + k * 2 - TO_BLOW;

test("taking hold of the rope moves nothing, and letting go is the first blow", () => {
  const { r } = ringer();
  assert.equal(r.hand(true, 6), null);
  assert.equal(r.held, true);
  assert.equal(bellAt(r.strokes, 8).y, 0, "the sally is down, in the hand");
  const stroke = r.hand(false, pull(0));
  near(stroke.t, 10);
  assert.equal(stroke.hand, true);
  near(r.offsets[0], 0);
  // the rope is up a second and a half later
  near(bellAt(r.strokes, 11.5).y, LIFT, 1e-9);
});

test("the rope is down while it is held and up while it is not, with a blow for each move", () => {
  const { r } = ringer();
  r.hand(true, 6);
  let held = true;
  for (let k = 0; k < 6; k++) {
    held = !held;
    const stroke = r.hand(held, pull(k) + 0.02);
    near(stroke.t, 10 + k * 2 + 0.02);
    assert.equal(stroke.hand, !held, "letting go is a handstroke, pressing a backstroke");
    // it starts at once
    const before = bellAt(r.strokes, pull(k) + 0.02 - 1e-6).y;
    assert.ok(bellAt(r.strokes, pull(k) + 0.02 + 0.1).y < before - 0.05);
    near(bellAt(r.strokes, pull(k) + 1.5).y, held ? 0 : LIFT, 1e-9);
  }
  assert.equal(r.taken.size, 6);
  for (const offset of r.offsets) near(offset, 20, 1e-6);
});

test("letting go before the first pull is due moves nothing, nor does taking hold again", () => {
  const { r } = ringer();
  r.hand(true, 5);
  assert.equal(r.hand(false, 6), null);
  assert.equal(r.hand(true, pull(0) - 0.4), null, "the hand closes on the rope, also just before the pull");
  assert.ok(r.hand(false, pull(0)));
  // nothing is known of the blows yet when the calls begin
  const early = new Ringer(() => [], 8);
  assert.equal(early.hand(true, 1), null);
  assert.equal(early.hand(false, 2), null);
  assert.deepEqual(early.cue(2), { say: "take", fill: 0 });
});

test("a short tap is one pull", () => {
  const { r } = ringer();
  for (let k = 0; k < 6; k++) {
    // the first tap is a little early, so it takes hold and lets go; the others press on time
    const at = pull(k) + (k ? 0.01 : -0.05);
    r.hand(true, at);
    r.hand(false, at + 0.12);
    assert.equal(r.strokes.length, k + 1);
  }
  assert.equal(r.taken.size, 6);
  assert.deepEqual(r.strokes.map((s) => s.hand), [true, false, true, false, true, false]);
});

test("a pull far from any blow rings the bell and counts for none", () => {
  const { r } = ringer();
  r.hand(true, 6);
  r.hand(false, pull(0));
  const stroke = r.hand(true, pull(0) + 0.99);
  assert.ok(stroke, "the bell moves");
  assert.equal(r.taken.size, 1);
  assert.equal(r.offsets.length, 1);
  assert.equal(r.missed, 0);
  r.miss(13);
  assert.equal(r.missed, 1, "the blow that was due had no pull");
});

test("a blow without a pull is missed, and the next one can be rung", () => {
  const { r } = ringer();
  r.hand(true, 6);
  r.miss(10.8);
  assert.equal(r.missed, 0);
  r.miss(10.95);
  assert.equal(r.missed, 1);
  assert.equal(r.press.get(0), null);
  r.miss(11);
  assert.equal(r.missed, 1, "once");
  assert.equal(r.next(11).r, 1);
  const stroke = r.hand(false, pull(1) - 0.03);
  assert.equal(stroke.hand, true, "the bell still stood at handstroke");
  near(r.press.get(1), -30, 1e-6);
});

test("the button says what is next, and the bar is full when the pull is due", () => {
  const { r } = ringer();
  assert.deepEqual(r.cue(8), { say: "take", fill: 0 });
  r.hand(true, 8);
  assert.equal(r.cue(pull(0) - CUE - 0.1).fill, 0);
  near(r.cue(pull(0) - CUE / 2).fill, 0.5);
  assert.deepEqual(r.cue(pull(0)), { say: "go", fill: 1 });
  assert.deepEqual(r.cue(pull(0) + 0.3), { say: "go", fill: 1 }, "it stays full while there is time");
  r.hand(false, pull(0) + 0.3);
  assert.equal(r.cue(pull(0) + 0.4).say, "pull");
  assert.equal(r.cue(pull(0) + 0.4).fill, 0);
  assert.deepEqual(r.cue(pull(1)), { say: "pull", fill: 1 });
  // a visitor who taps never took hold
  const tapping = ringer().r;
  assert.deepEqual(tapping.cue(pull(0) + 0.01), { say: "pull", fill: 1 });
});

test("after the last blow the bell stands", () => {
  const { r } = ringer(4);
  r.hand(true, 6);
  let held = true;
  for (let k = 0; k < 4; k++) {
    held = !held;
    r.hand(held, pull(k));
  }
  assert.equal(r.taken.size, 4);
  assert.equal(r.over, true);
  assert.equal(r.hand(!held, pull(4)), null);
  assert.equal(r.cue(pull(4)).fill, 0);
});

test("a hand that is lost lets go without a pull", () => {
  const { r } = ringer();
  r.hand(true, 6);
  r.hand(false, pull(0));
  r.hand(true, pull(1));
  r.drop();
  assert.equal(r.strokes.length, 2);
  assert.equal(r.held, false);
  assert.ok(r.hand(true, pull(2)), "the next press is a pull");
});
