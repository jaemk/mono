import assert from "node:assert/strict";
import { test } from "node:test";

import { dayKey, dayNumber, dayOfKey, dayOfYear, iced, localParts, localToMs, sun, trees, who } from "../../../static/herring/season.js";
import { about, age, clock, fahrenheit, flowWord, herringLine, line, number } from "../../../static/herring/words.js";

test("local time is Rhode Island's, whatever the machine's", () => {
  // 4 pm EDT is 20:00 UTC; 9 am EST is 14:00 UTC.
  assert.equal(localToMs(2020, 4, 24, 16), Date.UTC(2020, 3, 24, 20));
  assert.equal(localToMs(2026, 12, 30, 9), Date.UTC(2026, 11, 30, 14));
  assert.deepEqual(localParts(Date.UTC(2020, 3, 24, 20, 5)), { y: 2020, m: 4, d: 24, h: 16, mi: 5 });
  // The night the clocks go forward.
  assert.equal(localToMs(2020, 3, 8, 3) - localToMs(2020, 3, 8, 1), 3_600_000);
});

test("days are numbered and keyed", () => {
  const n = dayNumber(2020, 4, 24);
  assert.equal(dayKey(n), "2020-04-24");
  assert.equal(dayOfKey("2020-04-24"), n);
  assert.equal(dayOfYear(n), 115);
  assert.equal(dayOfYear(dayNumber(2021, 1, 1)), 1);
});

test("the sun is up at noon and down at midnight, and days are longer in June", () => {
  assert.ok(sun(localToMs(2020, 6, 20, 13)).sin > 0.8);
  assert.ok(sun(localToMs(2020, 6, 20, 0)).sin < -0.3);
  assert.ok(sun(localToMs(2020, 12, 21, 12)).sin < 0.5);
  const hours = (y, m, d) => Array.from({ length: 24 }, (_, h) => sun(localToMs(y, m, d, h)).sin > 0).filter(Boolean).length;
  assert.ok(hours(2020, 6, 20) >= 14 && hours(2020, 6, 20) <= 16);
  assert.ok(hours(2020, 12, 21) >= 8 && hours(2020, 12, 21) <= 10);
});

test("the trees are bare, in bloom, green, colored, and bare again", () => {
  const at = (m, d) => trees(dayOfYear(dayNumber(2020, m, d)));
  assert.equal(at(1, 15).leaf, 0);
  assert.equal(at(1, 15).bloom, 0);
  assert.ok(at(4, 20).bloom > 0.9);
  assert.ok(at(4, 20).leaf < 0.3);
  assert.ok(at(7, 15).leaf > 0.95);
  assert.equal(at(7, 15).turned, 0);
  assert.ok(at(10, 28).turned > 0.9);
  assert.ok(at(12, 20).leaf < 0.05);
});

test("water has ice after three days with means under 1 C", () => {
  const cold = [3, 0.5, 0.2, 0.1, 0.4, 0.9, 2];
  assert.equal(iced(cold, 3), false);
  assert.equal(iced(cold, 4), true);
  assert.equal(iced(cold, 5), true);
  assert.equal(iced(cold, 6), true);
  assert.equal(iced(cold, 7), false);
  assert.equal(iced(cold, 1), false);
});

test("who is there follows the season, the hour, and the water", () => {
  const day = (m, d, h, temp, up = 0) => who({ ms: localToMs(2020, m, d, h), temp, up });
  assert.equal(day(1, 10, 12, 1).mergansers, true);
  assert.equal(day(7, 10, 12, 20).mergansers, false);
  assert.equal(day(4, 24, 16, 13, 100).heron, true);
  assert.equal(day(4, 24, 16, 13, 0).heron, false);
  assert.equal(day(4, 24, 2, 13, 100).heron, false);
  assert.equal(day(7, 10, 12, 20).osprey, true);
  assert.equal(day(1, 10, 12, 1).osprey, false);
  assert.equal(day(6, 10, 12, 20).turtles, true);
  assert.equal(day(6, 10, 12, 10).turtles, false);
  assert.equal(day(5, 10, 23, 12).eels, true);
  assert.equal(day(5, 10, 12, 12).eels, false);
  assert.equal(day(5, 10, 23, 5).eels, false);
  assert.equal(day(9, 10, 23, 12).eels, false);
});

test("words keep what is measured, what is counted, and what is worked out apart", () => {
  assert.equal(Math.round(fahrenheit(6.9)), 44);
  assert.equal(number(125196), "125,196");
  assert.equal(clock(16), "4 pm");
  assert.equal(clock(0), "12 am");
  assert.equal(flowWord(2), "runs very low");
  assert.equal(flowWord(10), "runs at its usual level");
  assert.equal(flowWord(10, true), "ran at its usual level");
  assert.equal(flowWord(100), "runs very high");
  assert.ok(age(30).length > 0 && age(7200).includes("2"));
  const text = line({ temp: 6.9, flow: 100, present: true, herring: "None." });
  assert.equal(text, "The water is 44 F and the stream runs very high. None.");
  assert.equal(line({ temp: 10, flow: 20, present: false, herring: "None." }), "The water was 50 F and the stream ran high. None.");
});

test("calculated numbers are rounded, and small ones are given as they are", () => {
  assert.equal(about(0), "0");
  assert.equal(about(99.4), "99");
  assert.equal(about(104), "about 100");
  assert.equal(about(2998), "about 3,000");
  assert.equal(about(2027), "about 2,000");
  assert.equal(about(12_860), "about 13,000");
});

test("the line about the herring speaks of the present or the past", () => {
  const run = { phase: "run", waiting: 2998, up: 2027 };
  assert.equal(herringLine({ ...run, present: true }), "About 3,000 herring wait at the foot of the ladder, and about 2,000 have gone up today.");
  assert.equal(herringLine({ ...run, present: false }), "About 3,000 herring were waiting at the foot of the ladder, and about 2,000 had gone up that day.");
  assert.equal(herringLine({ phase: "run", present: true, waiting: 1, up: 0 }), "1 herring waits at the foot of the ladder, and none have gone up today.");
  assert.equal(herringLine({ phase: "run", present: false, waiting: 0.2, up: 1 }), "No herring were waiting at the foot of the ladder, and 1 had gone up that day.");
  const may = dayNumber(2020, 5, 12);
  assert.equal(herringLine({ phase: "over", present: false, last: may }), "The herring had gone. The last ones went up around May 12.");
  assert.equal(herringLine({ phase: "summer", present: true }), "The grown herring have gone back to sea. The young ones leave the pond from July to November.");
  const march = dayNumber(2020, 3, 14);
  assert.equal(
    herringLine({ phase: "before", present: false, coming: [march, march] }),
    "There were no herring yet. The first ones came around March 14.",
  );
  assert.equal(herringLine({ phase: "before", present: true, late: true, coming: [march, march] }), "There are no herring now. The first ones are later than in other years.");
  assert.equal(herringLine({ phase: "before", present: false }), "There were no herring. They come from the middle of March.");
});
