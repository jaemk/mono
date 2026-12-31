// What a male takes for an answer (FIREFLY-5), at both edges of the window.

import assert from "node:assert/strict";
import { test } from "node:test";
import { kindById, answerOf } from "../../../../static/fireflies/species.js";
import {
  answerWindow,
  isFlicker,
  judge,
  lengthVerdict,
  overlaps,
  tolerance,
  MAX_HOLD,
} from "../../../../static/fireflies/answer.js";

const FLASH_END = 100;
const flash = (kindId, tempF) => {
  const kind = kindById(kindId);
  const dur = kind.flash.dur * 1; // the length does not matter here
  return { kind, tempF, flashEnd: FLASH_END, pulses: [{ at: FLASH_END - dur, dur, level: 1 }] };
};
const press = (one, start) => judge({ ...one, start }).verdict;

test("a press is right within 20% of the delay or 0.25 s, whichever is more", () => {
  assert.equal(MAX_HOLD, 1);
  assert.equal(tolerance(2.0), 0.4);
  assert.equal(tolerance(1.0), 0.25);
  assert.equal(tolerance(0.36), 0.25);
  // the big dipper, whose 20% is the larger
  const big = answerOf(kindById("pyralis"), 72).delay;
  assert.ok(0.2 * big > 0.25);
  assert.equal(answerWindow(kindById("pyralis"), 72, FLASH_END).tol, 0.2 * big);
  // the little gray, whose 0.25 s is the larger
  const gray = answerOf(kindById("marginellus"), 72).delay;
  assert.ok(0.2 * gray < 0.25);
  assert.equal(answerWindow(kindById("marginellus"), 72, FLASH_END).tol, 0.25);
});

for (const [id, tempF] of [
  ["pyralis", 72],
  ["pyralis", 67],
  ["marginellus", 72],
  ["marginellus", 60],
  ["consanguineus", 70],
  ["ignitus", 57],
  ["ignitus", 80],
]) {
  test(`${id} at ${tempF} F: the window ends are right, a hundredth of a second outside is early or late`, () => {
    const one = flash(id, tempF);
    const window = answerWindow(one.kind, tempF, FLASH_END);
    const delay = answerOf(one.kind, tempF).delay;
    assert.equal(window.center, FLASH_END + delay);
    assert.equal(press(one, window.center), "right");
    assert.equal(press(one, window.center - window.tol), "right");
    assert.equal(press(one, window.center + window.tol), "right");
    const early = judge({ ...one, start: window.center - window.tol - 0.01 });
    assert.equal(early.verdict, "early");
    assert.ok(Math.abs(early.by - (window.tol + 0.01)) < 1e-9);
    const late = judge({ ...one, start: window.center + window.tol + 0.01 });
    assert.equal(late.verdict, "late");
    assert.ok(Math.abs(late.by - (window.tol + 0.01)) < 1e-9);
  });
}

test("a press during his flash answers no one", () => {
  const one = flash("pyralis", 72);
  const pulse = one.pulses[0];
  assert.equal(press(one, pulse.at + pulse.dur / 2), "during");
  assert.equal(judge({ ...one, start: pulse.at + 0.001 }).verdict, "during");
  assert.equal(overlaps(one.pulses, pulse.at - 0.5, pulse.at + 0.1), true);
  assert.equal(overlaps(one.pulses, pulse.at + pulse.dur + 0.1, pulse.at + pulse.dur + 0.6), false);
});

test("a light that is on and off all the time answers no one", () => {
  assert.equal(isFlicker([1, 2, 3], 3), false);
  assert.equal(isFlicker([1, 2, 3, 4], 4), true);
  assert.equal(isFlicker([1, 2, 3, 4], 20), false);
  // one press for each flash of a male who flashes every 1.8 s is not a flicker, two for each is
  assert.equal(isFlicker([1, 2.8, 4.6, 6.4], 6.4, 1.8), false);
  assert.equal(isFlicker([1, 1.9, 2.8, 3.7], 3.7, 1.8), true);
});

test("kinds whose answer is not known cannot be answered", () => {
  for (const id of ["angulata", "photuris"]) {
    const kind = kindById(id);
    assert.equal(answerWindow(kind, 72, FLASH_END), null);
    assert.equal(judge({ kind, tempF: 72, flashEnd: FLASH_END, pulses: [], start: 103 }).verdict, "unknown");
  }
});

test("a press shorter than a third or longer than three times her flash is the wrong length", () => {
  const kind = kindById("pyralis");
  const dur = answerOf(kind, 72).dur;
  assert.equal(lengthVerdict(kind, 72, dur), "ok");
  assert.equal(lengthVerdict(kind, 72, dur / 3 - 0.01), "short");
  assert.equal(lengthVerdict(kind, 72, dur / 3 + 0.01), "ok");
  assert.equal(lengthVerdict(kind, 72, dur * 3 + 0.01), "long");
  assert.equal(lengthVerdict(kind, 72, dur * 2.9), "ok");
});
