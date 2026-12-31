import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { conditions, inShort, latest, nextAsk, rain, rainOf, snow, snowOf, surge, waves, wavesFrom, wind, windFrom } from "../../../static/tidepool/conditions.js";
import { PLACES } from "../../../static/tidepool/places.js";
import { VERSION, load } from "../../../static/tidepool/sim.js";

const HOUR = 3600;
const { quonnie, monterey, oahu } = PLACES;
const rows = [
  { from: 10 * HOUR, sky: "Clear", air: 67, wind: 112, windFrom: 220, weatherAt: 35000, water: 96, waterAt: 35500 },
  { from: 11 * HOUR, surge: -83, seaAt: 39000 },
  { from: 13 * HOUR, sky: "Light Rain", air: -31, wind: 0, weatherAt: 46000, water: 94, waterAt: 46100 },
];

test("a reading is shown from its time on, and until there is another", () => {
  assert.equal(latest(rows, 10 * HOUR - 1, "water", "waterAt"), undefined);
  assert.deepEqual(latest(rows, 12 * HOUR, "water", "waterAt"), { value: 96, at: 35500 });
  assert.deepEqual(latest(rows, 14 * HOUR, "water", "waterAt"), { value: 94, at: 46100 });
});

test("the conditions are said in words", () => {
  assert.equal(inShort(rows, 9 * HOUR, quonnie), "");
  assert.equal(inShort(rows, 12 * HOUR, quonnie), "Clear, 44\u00a0\u00b0F, wind 7\u00a0mph, water 49\u00a0\u00b0F");
  assert.equal(inShort(rows, 13 * HOUR, quonnie), "Light Rain, 26\u00a0\u00b0F, calm, water 49\u00a0\u00b0F");
  assert.equal(inShort([{ from: 0, water: 96, waterAt: 0 }], 1, quonnie), "Water 49\u00a0\u00b0F");
  const all = conditions(rows, 12 * HOUR, quonnie);
  assert.deepEqual(all.map((c) => c.name), ["Water", "Air", "Wind", "Sky", "Sea"]);
  assert.deepEqual(all[4], {
    name: "Sea",
    words: "3 inches lower than predicted",
    at: 39000,
    source: "Montauk",
  });
  assert.equal(all[2].words, "7 mph from the southwest");
  // Each reading says which station the water was measured at, when it isn't the gauge.
  const from = (row) => conditions([{ from: 0, water: 88, waterAt: 0, ...row }], 1, quonnie)[0].source;
  assert.equal(from({}), "Montauk");
  assert.equal(from({ waterStation: "413413071270400" }), "Wickford Harbor");
  assert.equal(from({ waterStation: "1" }), "Montauk");
  const gusty = [{ from: 0, wind: 320, gust: 560, windFrom: 350, weatherAt: 0 }];
  assert.equal(conditions(gusty, 1, quonnie)[0].words, "20 mph from the north, gusts of 35");
  assert.equal(wind(100), "6 mph");
  assert.deepEqual([surge(5), surge(26)], ["As predicted", "1 inch higher than predicted"]);
});

test("waves come from a buoy on the open coast, and from the wind in the pond", () => {
  const rows = [
    { from: 0, windFrom: 40, wind: 90, weatherAt: 0, waves: 210, wavesFrom: 296, wavesAt: 9 },
    { from: HOUR, windFrom: 60, wind: 90, weatherAt: 0 },
  ];
  const sea = conditions(rows, 2 * HOUR, monterey).at(-1);
  assert.deepEqual(sea, { name: "Waves", words: "7 feet from the northwest", at: 9, source: "Monterey Canyon buoy" });
  assert.deepEqual([waves(12), waves(30), waves(90, 180)], ["Hardly any", "1 foot", "3 feet from the south"]);
  assert.deepEqual([wavesFrom(rows, 2 * HOUR, monterey), windFrom(rows, 2 * HOUR, monterey)], [296, 60]);
  assert.equal(wavesFrom(rows, 2 * HOUR, quonnie), 60);
  assert.deepEqual([monterey, oahu, quonnie].map((place) => wavesFrom([], 5, place)), [295, 65, 225]);
  assert.equal(conditions(rows, 2 * HOUR, oahu).at(-1).source, "Mokapu buoy");
  assert.equal(conditions(rows, 2 * HOUR, PLACES["bar-harbor"]).at(-1).source, "Gulf of Maine buoy");
});

test("in Porthleven a buoy measures the water too, and another one stands in", () => {
  const { porthleven } = PLACES;
  const row = { from: 0, water: 108, waterAt: 5, waves: 210, wavesFrom: 240, wavesAt: 9, surge: 40, seaAt: 7 };
  const sources = (more) => conditions([{ ...row, ...more }], 1, porthleven).map((c) => [c.name, c.source]);
  assert.deepEqual(sources({}), [["Water", "Porthleven buoy"], ["Sea", "Newlyn"], ["Waves", "Porthleven buoy"]]);
  assert.deepEqual(sources({ waterStation: "75", wavesStation: "75" }), [
    ["Water", "Penzance buoy"],
    ["Sea", "Newlyn"],
    ["Waves", "Penzance buoy"],
  ]);
});

test("the next hour is asked for in the last minute of this one", () => {
  for (const random of [0, 0.5, 0.999]) {
    const early = nextAsk(100 * HOUR, random);
    assert.ok(early >= 100 * HOUR + 90 && early < 100 * HOUR + 390);
    const last = nextAsk(100 * HOUR + 600, random);
    assert.ok(last >= 101 * HOUR - 50 && last <= 101 * HOUR - 15);
    assert.ok(nextAsk(last, random) > 101 * HOUR);
  }
});

test("the simulation goes back for a reading that comes late", async () => {
  const sim = await load(readFileSync(new URL("../../../static/tidepool/tidepool.wasm", import.meta.url)));
  const { start } = sim.open(Date.parse("2026-12-25T19:52Z") / 1000);
  sim.go(3000);
  const without = sim.fingerprint();
  const from = Math.ceil(start / HOUR) * HOUR + 40 * HOUR;
  const row = { from, water: 40, wind: 500, cloud: 100, surge: 300 };
  assert.equal(sim.read(row), true);
  assert.equal(sim.read(row), false);
  assert.ok(sim.go(3000) === 3000 && sim.fingerprint() !== without);
  assert.equal(sim.cloud(from + 1800), 0.5);
  assert.equal(sim.swell(from + 2 * HOUR), 1);
  // What is missing leaves the last one in place.
  sim.read({ from: from + 2 * HOUR });
  assert.equal(sim.cloud(from + 4 * HOUR), 1);
});

test("rules go to the simulation whole, or not at all", async () => {
  const sim = await load(readFileSync(new URL("../../../static/tidepool/tidepool.wasm", import.meta.url)));
  const { start } = sim.open(Date.parse("2026-12-25T19:52Z") / 1000);
  const change = (what) => {
    const rules = { from: start + 50 * HOUR, ...structuredClone(sim.rules) };
    what(rules);
    return rules;
  };
  assert.ok(sim.knows(change(() => {})));
  for (const strange of [
    (r) => (r.needs = VERSION + 1),
    (r) => (r.kinds.seal = r.kinds.fish),
    (r) => (r.kinds.fish.jumps = 1),
    (r) => delete r.kinds.crab.room,
    (r) => delete r.kinds.crab,
    (r) => delete r.general,
  ])
    assert.ok(!sim.knows(change(strange)), String(strange));

  // Readings say what they need too.
  assert.ok(sim.follows({ from: start, needs: VERSION }) && sim.follows({ from: start }));
  assert.ok(!sim.follows({ from: start, needs: VERSION + 1 }));

  // The numbers that are built in change nothing, in whatever order they come.
  sim.go(20_000);
  const before = sim.fingerprint();
  const sorted = change((r) => {
    for (const kind in r.kinds)
      r.kinds[kind] = Object.fromEntries(Object.entries(r.kinds[kind]).sort());
  });
  assert.equal(sim.rule(sorted), true);
  sim.go(20_000);
  assert.equal(sim.fingerprint(), before);
  sim.rule(change((r) => (r.kinds.shrimp.come = 0)));
  sim.go(20_000);
  assert.notEqual(sim.fingerprint(), before);
});

test("it rains and snows as hard as the airport says", () => {
  for (const [sky, hard] of [
    [undefined, 0],
    ["Clear", 0],
    ["Light Snow", 0],
    ["Showers in Vicinity", 0],
    ["Light Drizzle", 0.15],
    ["Light Rain and Fog/Mist", 0.35],
    ["Rain", 0.65],
    ["Rain and Snow", 0.65],
    ["Thunderstorms and Heavy Rain", 1],
  ])
    assert.equal(rainOf(sky), hard, sky);
  const rows = [
    { from: 0, sky: "Clear", windFrom: 350 },
    { from: HOUR, sky: "Heavy Rain", windFrom: 30 },
    { from: 2 * HOUR },
  ];
  assert.deepEqual([rain([], 5), rain(rows, 60), rain(rows, HOUR + 300), rain(rows, 3 * HOUR)], [0, 0, 0.5, 1]);
  for (const [sky, hard] of [
    [undefined, 0],
    ["Rain", 0],
    ["Light Snow and Fog/Mist", 0.35],
    ["Rain and Snow", 0.65],
    ["Heavy Snow and Blowing Snow", 1],
    ["Blowing Snow", 0],
    ["Snow Showers in Vicinity", 0],
  ])
    assert.equal(snowOf(sky), hard, sky);
  assert.equal(snow([{ from: 0, sky: "Rain" }, { from: HOUR, sky: "Heavy Snow" }], HOUR + 300), 0.5);
  // The wind turns the short way, past north.
  const from = [windFrom([], 5, quonnie), windFrom(rows, HOUR + 300, quonnie), windFrom(rows, 3 * HOUR, quonnie)];
  assert.deepEqual(from, [225, 10, 30]);
});
