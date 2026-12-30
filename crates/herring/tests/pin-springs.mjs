// Writes springs.json: the herring that went up on each day (February 1 to June 30) of the springs
// 2018 to 2026, as calculated from the daily means in days.json, and of a spring of 2027 on made up
// hours (`madeUpHours` in made-up-hours.mjs: the days of 2020 as hours with the swing). The 2018 to
// 2026 days were first written with the code from before the formulas had years (HERRING-19), and
// the 2027 ones with the formula of 2027. A spring that is in the file is kept as it is. Run it only
// to add a spring that has become over, never to change one:
// `node crates/herring/tests/pin-springs.mjs`.

import { readFileSync, writeFileSync } from "node:fs";

import { hourly, makeInputs, perDay, simulate, yearCount } from "../../../static/herring/run.js";
import { madeUpHours } from "./made-up-hours.mjs";

const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const file = read("../../../static/herring/days.json");
const out = new URL("springs.json", import.meta.url);

let pinned = {};
try {
  pinned = read("springs.json");
} catch {
  // the first time
}

const days = {};
for (const year of [2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]) {
  // What was written before is kept.
  days[year] = pinned[year] ?? Array.from(perDay(simulate(makeInputs(file), year, yearCount(year).n)));
}
const made = makeInputs(file, hourly(madeUpHours(file, 2020, 2027)));
days[2027] = pinned[2027] ?? Array.from(perDay(simulate(made, 2027, yearCount(2027).n)));

const lines = Object.entries(days).map(([year, list]) => `  "${year}": [${list.join(",")}]`);
writeFileSync(out, `{\n${lines.join(",\n")}\n}\n`);
