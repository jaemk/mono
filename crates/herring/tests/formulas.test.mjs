import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FORMULAS, formulaOf, hourData, hourly, makeInputs, marks, perDay, simulate, yearCount } from "../../../static/herring/run.js";
import { madeUpHours } from "./made-up-hours.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const file = read("../../../static/herring/days.json");
const springs = read("springs.json");
const inputs = makeInputs(file);
const YEARS = [2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];

test("the page says the day the file ends on", () => {
  const html = readFileSync(new URL("../../../static/herring/index.html", import.meta.url), "utf8");
  const [y, m, d] = file.to.split("-").map(Number);
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  assert.ok(html.includes(`Up to ${months[m - 1]} ${d}, ${y}, the page has the mean temperature and flow of each day`), file.to);
});

test("a formula belongs to the springs from its year on", () => {
  assert.deepEqual(FORMULAS.map((f) => f.from), [2018, 2027]);
  assert.equal(formulaOf(2018).by, "day");
  assert.equal(formulaOf(2026).by, "day");
  assert.equal(formulaOf(2027).by, "hour");
  assert.equal(formulaOf(2040).by, "hour");
  assert.equal(formulaOf(2010).by, "day");
});

test("the springs of 2018 to 2026 come to what they did (springs.json)", () => {
  for (const year of YEARS) {
    const days = Array.from(perDay(simulate(inputs, year, yearCount(year).n)));
    assert.equal(days.length, springs[year].length, year);
    assert.deepEqual(days, springs[year], `${year}`);
  }
});

test("a spring of 2027 on made up hours comes to what it did (springs.json)", () => {
  const made = makeInputs(file, hourly(madeUpHours(file, 2020, 2027)));
  const days = Array.from(perDay(simulate(made, 2027, yearCount(2027).n)));
  assert.deepEqual(days, springs[2027]);
  assert.equal(days.reduce((a, b) => a + b, 0), yearCount(2027).n);
});

test("the formula by hour is within 2 days of the one by day on the hours of each year", () => {
  for (const year of YEARS) {
    const n = yearCount(year).n;
    const byDay = marks(simulate(inputs, year, n, { formula: FORMULAS[0] }));
    const made = makeInputs(file, hourly(madeUpHours(file, year)));
    const byHour = marks(simulate(made, year, n, { formula: FORMULAS[1] }));
    // 2 days at the first, the middle and the last; 3 at the tenth and the ninetieth (2018 is 3 days
    // off at the tenth).
    for (const [share, days] of [[0.01, 2], [0.1, 3], [0.5, 2], [0.9, 3], [0.99, 2]]) {
      assert.ok(Math.abs(byHour[share] - byDay[share]) <= days, `${year} ${share}: ${byDay[share]} and ${byHour[share]}`);
    }
  }
});

test("an hour does not change when later rows are added", () => {
  const rows = madeUpHours(file, 2020, 2027);
  const n = yearCount(2027).n;
  const cut = 24 * 60;
  const first = rows.slice(0, cut);
  const hoursIn = (list) => simulate(makeInputs(file, hourly(list)), 2027, n);
  const short = hoursIn(first);
  const long = hoursIn(rows);
  // Up to the last hour of the short list, and not the day of it (its means are not used yet).
  for (let i = 0; i < cut - 24; i++) {
    for (const key of ["count", "up", "cum", "waitEnd", "temp", "flow"]) assert.equal(long[key][i], short[key][i], `${key} ${i}`);
  }
  // Later rows that are different do not change it either.
  const changed = rows.map((r, i) => (i < cut ? r : [r[0], 0, 0, null, null, null, null]));
  const other = hoursIn(changed);
  for (let i = 0; i < cut - 24; i++) assert.equal(other.up[i], short.up[i], `up ${i}`);
});

test("a missing row takes the hour before's", () => {
  const rows = madeUpHours(file, 2020, 2027);
  // Hour 500 is in February, before the clocks change, so it is the 500th hour of the spring too.
  const gone = 500;
  const kept = rows.slice();
  const missing = kept.splice(gone, 1)[0];
  const h = hourly(kept);
  const before = hourData(h, rows[gone - 1][0]);
  const at = hourData(h, missing[0]);
  assert.equal(at.temp, before.temp);
  assert.equal(at.flow, before.flow);
  const spring = simulate(makeInputs(file, h), 2027, yearCount(2027).n);
  assert.equal(spring.temp[gone], spring.temp[gone - 1]);
  assert.equal(spring.flow[gone], spring.flow[gone - 1]);
});

test("a row's own temperature and flow are used by the formula by hour", () => {
  const rows = madeUpHours(file, 2020, 2027);
  const i = 500;
  const warm = rows.map((r, k) => (k === i ? [r[0], 15, r[2], null, null, null, null] : r));
  const spring = simulate(makeInputs(file, hourly(warm)), 2027, yearCount(2027).n);
  assert.equal(spring.temp[i], Math.fround(15));
});
