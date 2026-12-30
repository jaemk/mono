import assert from "node:assert/strict";
import { test } from "node:test";
import { clock, hear, isEveDay, join, midnightAfter, plan, where } from "../../../../static/bells/eve.js";

const ZONES = ["UTC", "America/New_York", "Europe/London", "Asia/Kolkata", "Pacific/Auckland", "America/St_Johns"];

/** `h:m:s` on December 31, 2026 (or on January 1, 2027 for hours of 24 and more), local. */
const at = (h, m, s) => new Date(2026, 11, 31, h, m, s).getTime();

for (const zone of ZONES) {
  test(`the times of New Year's Eve, to the second, in ${zone}`, () => {
    process.env.TZ = zone;
    const midnight = midnightAfter(at(12, 0, 0));
    assert.equal(midnight, new Date(2027, 0, 1).getTime());
    const p = plan(midnight);
    const [out, twelve, inn] = p.parts;

    // 11:35:43 pm: the calls, 11:35:47: ten whole pulls of rounds
    assert.equal(out.intro[0].time, at(23, 35, 43));
    assert.deepEqual(out.intro.map((c) => c.text), ["Look to", "Treble's going", "She's gone"]);
    assert.equal(out.start, at(23, 35, 47));
    assert.equal(out.start + 10 * 3900, at(23, 36, 26), "the 720 starts at 11:36:26");
    assert.equal(out.touch.calls[0].text, "Go Plain Bob Minor");
    assert.equal(out.touch.calls[0].pull, 9);
    // 23 min 24 s of changes
    assert.equal(out.end - (out.start + 10 * 3900), (23 * 60 + 24) * 1000);
    assert.equal(out.touch.rows.length, 20 + 720);
    // 11:59:50 pm: the bells stand
    assert.equal(out.end, at(23, 59, 50));
    assert.equal(out.touch.muffled, "half");

    // midnight: the tenor strikes twelve, every 4 s
    assert.equal(twelve.times.length, 12);
    assert.equal(twelve.times[0], midnight);
    assert.equal(twelve.times[11], midnight + 44_000);
    assert.equal(twelve.bell, 6);
    twelve.times.forEach((t, i) => assert.equal(t, midnight + 4000 * i));

    // 12:01:00 am: open
    assert.equal(inn.start, midnight + 60_000);
    assert.equal(inn.touch.muffled, "none");
    assert.equal(inn.touch.pulls, 8 + 60 + 4 + 30 + 8);
    assert.deepEqual(
      inn.touch.calls.map((c) => c.text),
      ["Go Cambridge Surprise Minor", "That's all", "Go Plain Bob Minor", "That's all", "Stand"],
    );
    assert.equal(inn.end, inn.start + 110 * 3900);
    assert.equal(p.end, inn.end);
    assert.equal(p.start, at(23, 35, 43));
  });
}

test("the times follow midnight when the offset of the clock changes in the night", () => {
  process.env.TZ = "UTC";
  const a = plan(Date.UTC(2027, 0, 1));
  // the same plan an hour later by the clock of the wall: nothing in it moves relative to midnight
  const b = plan(Date.UTC(2027, 0, 1) + 3_600_000);
  for (let i = 0; i < 3; i++) {
    assert.equal(b.parts[i].start - a.parts[i].start, 3_600_000);
    assert.equal(b.parts[i].end - a.parts[i].end, 3_600_000);
  }
  // where midnight is comes from the local date: a clock that has its day 25 hours long
  process.env.TZ = "Pacific/Auckland";
  const day = at(10, 0, 0);
  assert.equal(midnightAfter(day), new Date(2027, 0, 1).getTime());
  assert.equal(midnightAfter(new Date(2027, 0, 1, 0, 0, 1).getTime()), new Date(2028, 0, 1).getTime());
});

test("what day it is, by the clock of the visitor", () => {
  process.env.TZ = "America/New_York";
  assert.equal(isEveDay(Date.UTC(2027, 0, 1, 4, 59)), true, "11:59 pm in New York");
  assert.equal(isEveDay(Date.UTC(2027, 0, 1, 5, 1)), false);
  assert.equal(isEveDay(Date.UTC(2026, 11, 31, 5, 1)), true);
  assert.equal(isEveDay(Date.UTC(2026, 11, 30, 4, 59)), false);
  assert.equal(isEveDay(Date.UTC(2026, 5, 30)), false);
  assert.equal(isEveDay(Date.UTC(2025, 11, 31, 15)), true);
});

test("where the ringing is at any moment", () => {
  process.env.TZ = "UTC";
  const midnight = Date.UTC(2027, 0, 1);
  const p = plan(midnight);
  assert.deepEqual(where(p, at(23, 0, 0)), { state: "before" });
  assert.deepEqual(where(p, at(23, 35, 42)), { state: "before" });
  assert.deepEqual(where(p, at(23, 35, 43)), { state: "ringing", part: 0, w: null });
  assert.deepEqual(where(p, at(23, 35, 47)), { state: "ringing", part: 0, w: 0 });
  assert.deepEqual(where(p, at(23, 35, 47) + 3899), { state: "ringing", part: 0, w: 0 });
  assert.deepEqual(where(p, at(23, 35, 47) + 3900), { state: "ringing", part: 0, w: 1 });
  assert.deepEqual(where(p, at(23, 59, 49)), { state: "ringing", part: 0, w: 369 });
  assert.deepEqual(where(p, at(23, 59, 50)), { state: "ringing", part: null, w: null });
  assert.deepEqual(where(p, midnight + 3000), { state: "ringing", part: 1, w: null });
  assert.deepEqual(where(p, midnight + 30_000), { state: "ringing", part: 1, w: null });
  assert.deepEqual(where(p, midnight + 50_000), { state: "ringing", part: null, w: null });
  assert.deepEqual(where(p, midnight + 60_000), { state: "ringing", part: 2, w: 0 });
  assert.deepEqual(where(p, midnight + 60_000 + 110 * 3900 - 1), { state: "ringing", part: 2, w: 109 });
  assert.deepEqual(where(p, p.end), { state: "over" });
});

test("joining at any moment starts with the next whole pull, the next strike, or the next part", () => {
  process.env.TZ = "UTC";
  const midnight = Date.UTC(2027, 0, 1);
  const p = plan(midnight);
  const out = p.parts[0];
  // before the start: the start
  assert.deepEqual(join(p, at(22, 0, 0)), { part: 0, from: 0, time: out.start });
  // in the middle of a whole pull: the next
  const now = out.start + 5 * 3900 + 1500;
  assert.deepEqual(join(p, now), { part: 0, from: 6, time: out.start + 6 * 3900 });
  // on the dot of a whole pull: that pull
  assert.deepEqual(join(p, out.start + 5 * 3900), { part: 0, from: 5, time: out.start + 5 * 3900 });
  // with time to get ready: later
  assert.deepEqual(join(p, out.start + 5 * 3900, 100), { part: 0, from: 6, time: out.start + 6 * 3900 });
  // after the last whole pull of the first part: midnight's first strike
  assert.deepEqual(join(p, out.end - 100), { part: 1, from: 0, time: midnight });
  // between strikes
  assert.deepEqual(join(p, midnight + 4100), { part: 1, from: 2, time: midnight + 8000 });
  // after the last strike: the new year in
  assert.deepEqual(join(p, midnight + 45_000), { part: 2, from: 0, time: midnight + 60_000 });
  // late in the last part
  const inn = p.parts[2];
  assert.deepEqual(join(p, inn.end - 3900 + 1), null);
  assert.deepEqual(join(p, inn.end - 3900 * 2 + 1), { part: 2, from: 109, time: inn.end - 3900 });
  assert.equal(join(p, p.end), null);
  // every moment of the night has a place that is not before it
  for (let t = p.start; t < p.end; t += 7919) {
    const j = join(p, t);
    if (j) assert.ok(j.time >= t);
  }
});

test("Hear how the year ends joins 45 seconds before midnight, whatever the day", () => {
  process.env.TZ = "UTC";
  const now = Date.UTC(2026, 5, 3, 10, 0, 0);
  const { plan: p, at: start } = hear(now, 400);
  assert.equal(start.time, now + 400);
  assert.equal(start.part, 0);
  assert.equal(start.from, 361);
  // the whole pull that it starts with is at 45.1 s before midnight
  assert.equal(p.midnight - start.time, 45_100);
  const out = p.parts[0];
  assert.equal(out.start + start.from * 3900, start.time);
  // the rest is the same ringing
  assert.equal(p.parts[1].times[0], p.midnight);
  assert.equal(p.parts[2].start, p.midnight + 60_000);
  assert.equal(out.touch.pulls - start.from, 9);
});

test("the time of day, as it is said on the page", () => {
  process.env.TZ = "America/New_York";
  assert.equal(clock(new Date(2026, 11, 31, 23, 35, 43).getTime()), "11:35 pm");
  assert.equal(clock(new Date(2026, 11, 31, 0, 5, 0).getTime()), "12:05 am");
  assert.equal(clock(new Date(2026, 11, 31, 12, 0, 0).getTime()), "12:00 pm");
});
