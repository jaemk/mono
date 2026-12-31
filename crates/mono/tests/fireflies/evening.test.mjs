// Sunset, the seasons, and who flies when (FIREFLY-4, FIREFLY-10, FIREFLY-11).

import assert from "node:assert/strict";
import { test } from "node:test";
import { KINDS, kindById } from "../../../../static/fireflies/species.js";
import {
  activity,
  clockText,
  dateOfDay,
  dayOfYear,
  headcount,
  isDaylightTime,
  laterStart,
  nextStart,
  population,
  seasonWeight,
  sunsetClock,
  whoFlies,
} from "../../../../static/fireflies/evening.js";
import { mulberry32 } from "../../../../static/fireflies/random.js";

const evening = (m, d, minutes, tempF = 72, y = 2026) => ({ y, m, d, minutes, tempF });
const names = (list) => list.map((kind) => kind.id);

test("sunset is within 2 minutes of the times of the US Naval Observatory for 41.4 N, 71.6 W", () => {
  // aa.usno.navy.mil/api/rstt/oneday, 2026, local time
  for (const [m, d, hour, minute] of [
    [6, 21, 20, 23],
    [6, 28, 20, 24],
    [12, 21, 16, 20],
    [3, 20, 18, 59],
    [9, 22, 18, 43],
    [1, 15, 16, 42],
  ]) {
    const set = sunsetClock(2026, m, d);
    const off = Math.abs(set.hour * 60 + set.minute + set.second / 60 - (hour * 60 + minute));
    assert.ok(off <= 2, `${m}/${d}: sunset ${set.hour}:${set.minute} is ${off} minutes from ${hour}:${minute}`);
  }
});

test("daylight saving time follows the United States rules", () => {
  assert.equal(isDaylightTime(2026, 3, 8), true);
  assert.equal(isDaylightTime(2026, 3, 7), false);
  assert.equal(isDaylightTime(2026, 11, 1), false);
  assert.equal(isDaylightTime(2026, 10, 31), true);
  assert.equal(isDaylightTime(2026, 7, 4), true);
  assert.equal(isDaylightTime(2026, 12, 25), false);
});

test("the clock after sunset is written in 12 hours", () => {
  assert.match(clockText(2026, 6, 28, 0), /^8:2[345] pm$/);
  assert.match(clockText(2026, 6, 28, 15), /^8:\d\d pm$/);
  assert.match(clockText(2026, 6, 28, 180), /^11:\d\d pm$/);
  assert.match(clockText(2026, 6, 28, 240), /^12:\d\d am$/);
});

test("days of the year and dates go back and forth", () => {
  assert.equal(dayOfYear(2026, 1, 1), 1);
  assert.equal(dayOfYear(2026, 6, 28), 179);
  assert.deepEqual(dateOfDay(2026, 179), { y: 2026, m: 6, d: 28 });
  assert.deepEqual(dateOfDay(2026, 365), { y: 2026, m: 12, d: 31 });
});

test("each kind flies in its season, most at its peak", () => {
  const pyralis = kindById("pyralis");
  assert.equal(seasonWeight(pyralis, 2026, 5, 31), 0);
  assert.ok(seasonWeight(pyralis, 2026, 6, 1) > 0);
  assert.equal(seasonWeight(pyralis, 2026, 7, 15), 1);
  assert.ok(seasonWeight(pyralis, 2026, 8, 31) > 0);
  assert.equal(seasonWeight(pyralis, 2026, 9, 1), 0);
  assert.ok(seasonWeight(pyralis, 2026, 7, 15) > seasonWeight(pyralis, 2026, 6, 10));
  assert.ok(seasonWeight(pyralis, 2026, 7, 15) > seasonWeight(pyralis, 2026, 8, 25));
  // the candle firefly is a kind of June, the double cousin of June and July
  const candle = kindById("angulata");
  assert.ok(seasonWeight(candle, 2026, 6, 30) > 0);
  assert.equal(seasonWeight(candle, 2026, 7, 1), 0);
  const cousin = kindById("consanguineus");
  assert.ok(seasonWeight(cousin, 2026, 7, 31) > 0);
  assert.equal(seasonWeight(cousin, 2026, 8, 1), 0);
  // the ignited firefly: June, into July
  const ignited = kindById("ignitus");
  assert.ok(seasonWeight(ignited, 2026, 7, 10) > 0);
  assert.equal(seasonWeight(ignited, 2026, 7, 20), 0);
  for (const kind of KINDS) assert.equal(seasonWeight(kind, 2026, 12, 15), 0, kind.id);
});

test("who flies 15 minutes after sunset on the night the page opens", () => {
  assert.deepEqual(names(whoFlies(evening(6, 28, 15))), ["pyralis", "marginellus", "consanguineus"]);
});

test("who flies when, across an evening in June", () => {
  assert.deepEqual(names(whoFlies(evening(6, 20, -30))), []);
  assert.ok(names(whoFlies(evening(6, 20, -15))).includes("pyralis"));
  assert.ok(!names(whoFlies(evening(6, 20, -15))).includes("marginellus"));
  // the ignited firefly starts from 35 to 45 minutes after sunset, the big dipper is over by then
  assert.ok(!names(whoFlies(evening(6, 20, 30))).includes("ignitus"));
  assert.ok(names(whoFlies(evening(6, 20, 50))).includes("ignitus"));
  assert.ok(activity(kindById("pyralis"), 60) < 0.1);
  assert.ok(!names(whoFlies(evening(6, 20, 105))).includes("pyralis"));
  assert.ok(!names(whoFlies(evening(6, 20, 60))).includes("consanguineus"));
  // the little gray: most 30 minutes later, a few an hour after
  assert.ok(activity(kindById("marginellus"), 30) > 0.5);
  const hour = activity(kindById("marginellus"), 60);
  assert.ok(hour > 0 && hour < 0.1, `an hour after sunset: ${hour}`);
  // the candle firefly and the predator fly after dark
  assert.ok(!names(whoFlies(evening(6, 20, 30))).includes("angulata"));
  assert.ok(names(whoFlies(evening(6, 20, 140))).includes("angulata"));
  assert.ok(names(whoFlies(evening(6, 20, 140))).includes("photuris"));
});

test("the big dipper flies from 20 minutes before sunset for 30 to 45 minutes, a few for 90", () => {
  const pyralis = kindById("pyralis");
  assert.equal(activity(pyralis, -21), 0);
  assert.ok(activity(pyralis, -19) > 0);
  const males = population(pyralis, 4000, mulberry32(9));
  const lasts = males.map((male) => male.end - male.start).sort((a, b) => a - b);
  assert.ok(lasts[0] >= 30);
  assert.ok(lasts[Math.floor(lasts.length * 0.8)] <= 45);
  assert.ok(lasts[lasts.length - 1] <= 90 && lasts[lasts.length - 1] > 70);
  const starts = males.map((male) => male.start);
  assert.ok(Math.min(...starts) >= -20 && Math.max(...starts) <= 11);
});

test("it is too cold below 50 F, and in winter there are none", () => {
  assert.deepEqual(whoFlies(evening(6, 28, 15, 49)), []);
  assert.equal(nextStart(evening(6, 28, 15, 49)), null);
  assert.ok(whoFlies(evening(6, 28, 15, 50)).length > 0);
  assert.deepEqual(whoFlies(evening(12, 28, 15, 60)), []);
  assert.equal(nextStart(evening(12, 28, 15, 60)), null);
});

test("what starts next, and where Later goes", () => {
  const next = nextStart(evening(6, 28, -40));
  assert.equal(next.kind.id, "pyralis");
  assert.equal(next.from, -20);
  const later = laterStart(evening(6, 28, 15));
  assert.equal(later.kind.id, "ignitus");
  assert.equal(later.to, 45);
  // after the last kind has started there is nothing next
  assert.equal(nextStart(evening(6, 28, 150)), null);
  // a kind that is out of season is not next
  assert.equal(nextStart(evening(7, 20, 15)).kind.id, "photuris");
});

test("more fly at the peak of the season than at its edge", () => {
  const pyralis = kindById("pyralis");
  assert.ok(headcount(pyralis, 2026, 7, 15) > headcount(pyralis, 2026, 6, 2));
  assert.equal(headcount(pyralis, 2026, 12, 1), 0);
  assert.ok(headcount(pyralis, 2026, 8, 31) >= 1);
});
