import assert from "node:assert/strict";
import { test } from "node:test";

import { addDays, compact, parseDaily } from "./herring-days.mjs";

const item = (kind, time, value, unit, extra = {}) => ({
  properties: {
    monitoring_location_id: kind === "temp" ? "USGS-01115170" : "USGS-01117350",
    parameter_code: kind === "temp" ? "00010" : "00060",
    statistic_id: "00003",
    time,
    value,
    unit_of_measure: unit,
    ...extra,
  },
});

test("only the means of the right gauge, in the right unit, that could be right, are kept", () => {
  const answer = {
    features: [
      item("temp", "2026-12-27", "6.5", "degC"),
      item("temp", "2026-12-28", "41", "degC"),
      item("temp", "2026-12-26", "-2", "degC"),
      item("temp", "2026-12-25", "40", "degF"),
      item("temp", "2026-12-24", "", "degC"),
      item("temp", "2026-12-23", null, "degC"),
      item("temp", "2026-12-22", "5", "degC", { statistic_id: "00001" }),
      item("temp", "2026-12-21", "5", "degC", { parameter_code: "00060" }),
      item("temp", "2026-12-20", "5", "degC", { monitoring_location_id: "USGS-01117350" }),
      item("temp", "2026-12-20T10:00:00Z", "5", "degC"),
      item("temp", "2026-12-19", "x", "degC"),
      { properties: null },
      null,
    ],
  };
  assert.deepEqual([...parseDaily(answer, "temp")], [["2026-12-27", 6.5]]);
  assert.equal(parseDaily({}, "flow").size, 0);
  assert.equal(parseDaily(null, "flow").size, 0);
  const flow = { features: [item("flow", "2026-12-27", "142", "ft^3/s"), item("flow", "2026-12-28", "5001", "ft^3/s")] };
  assert.deepEqual([...parseDaily(flow, "flow")], [["2026-12-27", 142]]);
});

test("the file has a value or null for each day", () => {
  const temp = new Map([["2018-01-01", 1.234], ["2018-01-03", 2]]);
  assert.deepEqual(compact("2018-01-01", "2018-01-04", { temp }), { from: "2018-01-01", to: "2018-01-04", temp: [1.23, null, 2, null] });
  assert.equal(addDays("2018-12-31", 1), "2019-01-01");
});
