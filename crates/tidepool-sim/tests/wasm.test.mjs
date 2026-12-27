// The page and the command line have to agree, to the last bit.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HEIGHT, KINDS, WIDTH, load } from "../../../static/tidepool/sim.js";

const at = (path) => new URL(path, import.meta.url);
const bytes = readFileSync(at("../../../static/tidepool/tidepool.wasm"));
const native = (time, ...more) =>
  execFileSync(at("../../../target/debug/tidepool-sim").pathname, ["fingerprint", "--at", time, ...more], {
    encoding: "utf8",
  }).trim();
const unix = (time) => Date.parse(time) / 1000;

test("the browser's pool is the command line's", async () => {
  const sim = await load(bytes);
  for (const [local, utc] of [
    ["2026-12-10T08:00", "2026-12-10T13:00Z"],
    ["2026-12-25T14:52", "2026-12-25T19:52Z"],
    ["2027-01-28T09:30", "2027-01-28T14:30Z"],
    ["2027-07-24T21:15", "2027-07-25T01:15Z"],
  ]) {
    const { start } = sim.open(unix(utc));
    const minute = (unix(utc) - start) / 60;
    assert.equal(sim.go(minute), minute);
    assert.equal(sim.fingerprint(), native(local), local);
  }
});

test("they agree on what was measured too", async (t) => {
  const sim = await load(bytes);
  const time = unix("2026-12-25T19:52Z");
  const { start } = sim.open(time);
  const rows = [];
  for (let hour = 30; hour < 380; hour++) {
    const row = { from: Math.floor(start / 3600 + hour) * 3600, water: 60 + (hour % 37) };
    // An hour here and there is missing, or a part of it.
    if (hour % 50 === 7) continue;
    if (hour % 11) Object.assign(row, { wind: (hour * 37) % 600, cloud: (hour * 13) % 101 });
    if (hour % 17) row.surge = Math.round(400 * Math.sin(hour / 20));
    rows.push(row);
    sim.read(row);
  }
  const folder = mkdtempSync(join(tmpdir(), "tidepool-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const file = join(folder, "readings");
  const line = (r) => [r.from, r.water, r.wind, r.cloud, r.surge].map((n) => n ?? "-").join(" ");
  writeFileSync(file, rows.map(line).join("\n"));
  sim.go((time - start) / 60);
  assert.equal(sim.fingerprint(), native("2026-12-25T14:52", "--readings", file));
  assert.notEqual(sim.fingerprint(), native("2026-12-25T14:52"));
});

test("the page can draw every kind there is", async () => {
  const drawing = readFileSync(at("../../../static/tidepool/draw.js"), "utf8");
  const order = drawing.slice(drawing.indexOf("const ORDER"));
  for (const kind of KINDS) {
    assert.match(drawing, new RegExp(`^  ${kind}\\(c, a`, "m"), kind);
    assert.ok(order.includes(`"${kind}"`), kind);
  }
  const sim = await load(bytes);
  const { start } = sim.open(unix("2027-07-25T01:15Z"));
  const seen = new Set();
  for (let minute = 60; minute < 30_000; minute += 600) {
    sim.go(minute);
    for (const animal of sim.animals(0.5, true)) {
      seen.add(animal.kind);
      assert.ok(sim.about(animal.id).kind);
    }
  }
  assert.ok(start && ["limpet", "lumpfish", "shorecrab"].every((kind) => seen.has(kind)));
});

test("the wasm does not say where it was built", () => {
  for (const place of [homedir(), at("../../..").pathname]) assert.ok(!bytes.includes(place), place);
});

test("what the page reads makes sense", async () => {
  const sim = await load(bytes);
  const time = unix("2026-12-25T19:52Z");
  const pool = sim.open(time);
  assert.equal(pool.number, 1);
  sim.go((time - pool.start) / 60);

  const animals = sim.animals(0.5, true);
  assert.ok(animals.length > 100);
  for (const animal of animals) {
    assert.ok(KINDS.includes(animal.kind) && animal.doing, JSON.stringify(animal));
    assert.ok(animal.x >= 0 && animal.x <= WIDTH && animal.y >= 0 && animal.y <= HEIGHT);
  }
  const crab = sim.about(animals.find((a) => a.kind === "crab").id);
  assert.equal(crab.kind, "green crab");
  assert.ok(crab.name && crab.doing);
  assert.equal(sim.about(999_999), null);

  const log = sim.log();
  assert.equal(log.length, sim.events());
  assert.match(log[0].text, /washed the pool clean/);
  assert.deepEqual(sim.log(log.length - 2), log.slice(-2));

  assert.ok(sim.film().some((cell) => cell > 0));
  assert.ok(sim.rock().some((height) => height < -100));
  // Afternoon: the sun is low in the southwest.
  assert.ok(sim.sunAzimuth(time) > 200 && sim.sunAzimuth(time) < 240);
  assert.ok(sim.moonAzimuth(time) >= 0 && sim.moonAzimuth(time) < 360);
  const high = sim.nextTide(time, true);
  assert.ok(sim.sea(high) > 0 && sim.sea(high) > sim.sea(high - 3600));
});
