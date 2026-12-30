#!/usr/bin/env node
// Writes static/herring/days.json: the daily mean water temperature (degC) of USGS 01115170 and
// the daily mean flow (ft^3/s) of USGS 01117350, one value a day from 2018-01-01, null where
// there is none. The server adds the days after the last one (spec/herring.md, HERRING-4).
//
//   node bin/herring-days.mjs [LAST_DAY]     LAST_DAY defaults to yesterday, UTC
//
// Only the daily means (statistic 00003) exist for these two gauges. The fetch is a few requests.

import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const API = "https://api.waterdata.usgs.gov/ogcapi/v1";
const FIRST = "2018-01-01";
const SERIES = {
  temp: { gauge: "01115170", parameter: "00010", unit: "degC", min: -1, max: 40 },
  flow: { gauge: "01117350", parameter: "00060", unit: "ft^3/s", min: 0, max: 5000 },
};

const DAY = 86_400_000;
export const addDays = (day, n) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);

/** The means of one series in an answer of the `daily` collection: a Map of day -> value. */
export function parseDaily(answer, kind) {
  const { unit, min, max, parameter, gauge } = SERIES[kind];
  const out = new Map();
  for (const feature of answer?.features ?? []) {
    const p = feature?.properties ?? {};
    if (p.statistic_id !== "00003" || p.unit_of_measure !== unit) continue;
    if (p.parameter_code !== parameter || p.monitoring_location_id !== `USGS-${gauge}`) continue;
    if (!/^\d{4}-\d\d-\d\d$/.test(p.time ?? "")) continue;
    const value = Number(p.value);
    if (p.value === null || p.value === "" || !Number.isFinite(value) || value < min || value > max) continue;
    out.set(p.time, value);
  }
  return out;
}

/** The compact file: `from`, `to`, and one array a series with a value or null for each day. */
export function compact(first, last, series) {
  const days = Math.round((Date.parse(last) - Date.parse(first)) / DAY) + 1;
  const out = { from: first, to: last };
  for (const [kind, values] of Object.entries(series)) {
    out[kind] = Array.from({ length: days }, (_, i) => {
      const v = values.get(addDays(first, i));
      return v === undefined ? null : Math.round(v * 100) / 100;
    });
  }
  return out;
}

async function fetchSeries(kind, last) {
  const { gauge, parameter } = SERIES[kind];
  const values = new Map();
  let url = `${API}/collections/daily/items?f=json&skipGeometry=true&limit=5000&monitoring_location_id=USGS-${gauge}&parameter_code=${parameter}&datetime=${FIRST}/${last}`;
  for (let page = 0; url && page < 20; page++) {
    const response = await fetch(url, { headers: { "user-agent": "herring-days" } });
    if (!response.ok) throw new Error(`${response.status} for ${url}`);
    const answer = await response.json();
    for (const [day, value] of parseDaily(answer, kind)) values.set(day, value);
    url = answer.links?.find((l) => l.rel === "next")?.href;
  }
  return values;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const last = process.argv[2] ?? addDays(new Date().toISOString().slice(0, 10), -1);
  const series = {};
  for (const kind of Object.keys(SERIES)) series[kind] = await fetchSeries(kind, last);
  const file = compact(FIRST, last, series);
  const target = new URL("../static/herring/days.json", import.meta.url);
  await writeFile(target, JSON.stringify(file));
  for (const kind of Object.keys(SERIES)) {
    console.log(kind, file[kind].filter((v) => v !== null).length, "of", file[kind].length, "days");
  }
}
