import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { AREA, COUNTED, ASSUMED, UNDER, busiestDay, busiestHour, firstFish, hourIndex, hourData, hourly, makeInputs, marks, normal, perDay, simulate, yearCount } from "../../../static/herring/run.js";
import { dayKey, dayNumber, localToMs } from "../../../static/herring/season.js";

const file = JSON.parse(readFileSync(new URL("../../../static/herring/days.json", import.meta.url), "utf8"));
const inputs = makeInputs(file);
const YEARS = [2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];

const spring = (year) => simulate(inputs, year, yearCount(year).n);

test("the counts are those of the state, and what is assumed is told apart", () => {
  assert.equal(yearCount(1998).n, 262_315);
  assert.equal(yearCount(2020).n, 125_196);
  assert.equal(yearCount(2023).n, 4104);
  assert.deepEqual(yearCount(2022), { n: UNDER, kind: "under" });
  for (const year of [2021, 2024, 2025, 2026, 2027]) assert.deepEqual(yearCount(year), { n: ASSUMED, kind: "assumed" }, year);
  assert.equal(yearCount(2019).kind, "counted");
  assert.equal(Object.keys(COUNTED).length, 24);
});

test("the normal distribution is right where it is known", () => {
  assert.ok(Math.abs(normal(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(normal(1) - 0.841344746) < 1e-5);
  assert.ok(Math.abs(normal(-1.96) - 0.0249979) < 1e-5);
});

test("the days of a spring add up to the count of its year", () => {
  for (const year of YEARS) {
    const s = spring(year);
    const total = yearCount(year).n;
    const days = perDay(s);
    assert.equal(days.reduce((a, b) => a + b, 0), total, `${year} by day`);
    assert.equal(s.count.reduce((a, b) => a + b, 0), total, `${year} by hour`);
    assert.ok(s.count.every((n) => n >= 0));
  }
});

test("half are up between April 19 and May 3, and the last leave by mid May", () => {
  for (const year of YEARS) {
    const m = marks(spring(year));
    const key = (share) => dayKey(m[share]).slice(5);
    assert.ok(key(0.5) >= "04-19" && key(0.5) <= "05-03", `${year} half ${key(0.5)}`);
    assert.ok(key(0.99) <= "05-17", `${year} last ${key(0.99)}`);
    // The first 1 in 100 are up in March or the first days of April.
    assert.ok(key(0.01) >= "03-06" && key(0.01) <= "03-31", `${year} first ${key(0.01)}`);
  }
});

test("none are up before March", () => {
  for (const year of YEARS) {
    const s = spring(year);
    const march = (dayNumber(year, 3, 1) - s.startDay) * 24;
    for (let i = 0; i < march; i++) assert.equal(s.count[i], 0);
  }
});

test("the first ones are found over the springs", () => {
  const { earliest, latest, years } = firstFish(inputs, YEARS);
  assert.equal(years, 9);
  assert.equal(dayKey(earliest).slice(5), "03-14");
  assert.equal(dayKey(latest).slice(5), "03-31");
});

test("a spring under way is the finished one up to that hour", () => {
  const whole = spring(2020);
  for (const hours of [1, 700, 1500, 2000, 2900]) {
    const part = simulate(inputs, 2020, yearCount(2020).n, { hours });
    assert.equal(part.hours, hours);
    for (const key of ["count", "cumCount", "up", "cum", "waitEnd", "temp", "flow"]) {
      assert.deepEqual(Array.from(part[key]), Array.from(whole[key].subarray(0, hours)), `${key} ${hours}`);
    }
  }
});

test("rows are carried to the hours that have none", () => {
  const hour = 500_000;
  const w = (sky) => [sky, 20, null, 5];
  const h = hourly([
    [hour + 3, 8, null, ...w("Clear")],
    [hour, 6, 100, null, null, null, null],
    [hour + 1, null, 110, null, null, null, null],
  ]);
  assert.equal(h.first, hour);
  assert.equal(h.last, hour + 3);
  assert.equal(h.count, 4);
  assert.deepEqual(h.temp, [6, 6, 6, 8]);
  assert.deepEqual(h.flow, [100 * AREA, 110 * AREA, 110 * AREA, 110 * AREA]);
  assert.deepEqual(h.gotTemp, [6, null, null, 8]);
  assert.equal(h.weather[2], null);
  assert.deepEqual(h.weather[3], { sky: "Clear", cloud: 20, precip: null, wind: 5 });
  assert.equal(hourData(h, hour - 1), null);
  assert.equal(hourData(h, hour + 2).temp, 6);
  assert.equal(hourData(h, hour + 99).temp, 8, "after the last row it is the last");
  assert.equal(hourly([]).count, 0);
  assert.equal(hourly(null).count, 0);
  assert.equal(hourData(hourly([]), hour), null);
});

test("days after the file take the mean of their rows, and only days that are over", () => {
  const next = dayNumber(2027, 1, 1);
  const last = inputs.first + inputs.temp.length - 1;
  assert.ok(last < next);
  const hoursOf = (day, hour) => Math.floor(localToMs(...ymdOf(day), hour, 0) / 3_600_000);
  const day = last + 1;
  const rows = [
    [hoursOf(day, 3), 4, 10, null, null, null, null],
    [hoursOf(day, 9), 6, 30, null, null, null, null],
    [hoursOf(day + 1, 3), 8, 40, null, null, null, null],
  ];
  const made = makeInputs(file, hourly(rows));
  assert.equal(made.temp[day - made.first], 5);
  assert.equal(made.flow[day - made.first], 20);
  assert.equal(made.measuredTemp[day - made.first], true);
  // The day of the last row is not over: it has no mean, and none is made up for it.
  assert.equal(made.measuredTemp[day + 1 - made.first], undefined);
  assert.equal(made.last, day);
  assert.equal(makeInputs(file, hourly([])).last, inputs.last);
});

function ymdOf(day) {
  const d = new Date(day * 86_400_000);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

test("a spring that has not begun has no fish", () => {
  const none = simulate(inputs, 2027, yearCount(2027).n, { hours: 0 });
  assert.equal(busiestDay(none).count, 0);
  assert.equal(busiestHour(none, busiestDay(none).day).count, 0);
});

test("the busiest hour and day", () => {
  const s = spring(2020);
  const { day, count } = busiestDay(s);
  assert.equal(count, Math.max(...perDay(s)));
  const { hour, count: n } = busiestHour(s, day);
  assert.equal(n, Math.max(...Array.from({ length: 24 }, (_, h) => s.count[hourIndex(s, day, h)])));
  assert.ok(hour >= 8 && hour <= 20, `hour ${hour}`);
  assert.equal(hourIndex(s, s.startDay - 1, 0), -1);
});

test("the fish go up by day, not at night", () => {
  const s = spring(2020);
  let night = 0;
  let day = 0;
  for (let i = 0; i < s.hours; i++) {
    const h = new Date(s.startMs[i]).getUTCHours();
    const local = (h + 24 - 5) % 24;
    if (local >= 22 || local < 5) night += s.count[i];
    else day += s.count[i];
  }
  assert.ok(night < day / 10, `${night} at night, ${day} by day`);
  assert.ok(localToMs(2020, 4, 24, 16) > 0);
});
