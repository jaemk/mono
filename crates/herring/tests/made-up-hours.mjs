// Hours that were not measured, for the tests: rows as `GET /herring/api/hours/{year}` has them, for
// every hour from February 1 to June 30 of `asYear`, made from the days of `year` in days.json with
// the swing of the day (`hourTemp`). The day of `asYear` that is as far from February 1 as a day of
// `year` is takes its means.

import { hourTemp, makeInputs } from "../../../static/herring/run.js";
import { dayNumber, localParts, localToMs } from "../../../static/herring/season.js";

const HOUR = 3_600_000;

export function madeUpHours(file, year, asYear = year) {
  const first = dayNumber(asYear, 2, 1);
  const source = dayNumber(year, 2, 1);
  const days = makeInputs(file);
  const from = days.first;
  const rows = [];
  for (let ms = localToMs(asYear, 2, 1, 0); ms < localToMs(asYear, 7, 1, 0); ms += HOUR) {
    const p = localParts(ms);
    const k = source + dayNumber(p.y, p.m, p.d) - first - from;
    rows.push([ms / HOUR, hourTemp(days.temp[k], p.h), days.flow[k], null, null, null, null]);
  }
  return rows;
}
