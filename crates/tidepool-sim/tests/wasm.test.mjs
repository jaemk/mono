// The page and the command line have to agree, to the last bit.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ABOUT, sizeOf } from "../../../static/tidepool/kinds.js";
import { PLACES as known } from "../../../static/tidepool/places.js";
import { HEIGHT, KINDS, PLACES, WIDTH, load } from "../../../static/tidepool/sim.js";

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

for (const [place, times] of [
  ["monterey", [["2026-12-25T11:52", "2026-12-25T19:52Z"], ["2027-07-24T21:15", "2027-07-25T04:15Z"]]],
  // The second is while the corals spawn.
  ["oahu", [["2026-12-25T09:52", "2026-12-25T19:52Z"], ["2027-05-22T07:20", "2027-05-22T17:20Z"]]],
  ["bar-harbor", [["2026-12-25T14:52", "2026-12-25T19:52Z"], ["2027-07-24T21:15", "2027-07-25T01:15Z"]]],
])
test(`the browser's ${place} is the command line's`, async () => {
  const sim = await load(bytes, place);
  for (const [local, utc] of times) {
    const { start } = sim.open(unix(utc));
    sim.go((unix(utc) - start) / 60);
    assert.equal(sim.fingerprint(), native(local, "--place", place), local);
  }
});

for (const [place, local] of [
  ["quonnie", "2026-12-25T14:52"],
  ["monterey", "2026-12-25T11:52"],
  ["oahu", "2026-12-25T09:52"],
  ["bar-harbor", "2026-12-25T14:52"],
])
test(`they agree on what was measured in ${place} too`, async (t) => {
  const sim = await load(bytes, place);
  const time = unix("2026-12-25T19:52Z");
  const { start } = sim.open(time);
  const rows = [];
  for (let hour = 30; hour < 380; hour++) {
    const row = { from: Math.floor(start / 3600 + hour) * 3600, water: 60 + (hour % 37) };
    // An hour here and there is missing, or a part of it.
    if (hour % 50 === 7) continue;
    if (hour % 11) Object.assign(row, { wind: (hour * 37) % 600, cloud: (hour * 13) % 101 });
    if (hour % 17) row.surge = Math.round(400 * Math.sin(hour / 20));
    if (place !== "quonnie" && hour % 13) row.waves = (hour * 29) % 600;
    rows.push(row);
    sim.read(row);
  }
  const folder = mkdtempSync(join(tmpdir(), "tidepool-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const file = join(folder, "readings");
  const line = (r) => [r.from, r.water, r.wind, r.cloud, r.surge, r.waves].map((n) => n ?? "-").join(" ");
  writeFileSync(file, rows.map(line).join("\n"));
  sim.go((time - start) / 60);
  assert.equal(sim.fingerprint(), native(local, "--place", place, "--readings", file));
  assert.notEqual(sim.fingerprint(), native(local, "--place", place));
});

test("the page can draw every kind there is", async () => {
  const read = (name) => readFileSync(at(`../../../static/tidepool/${name}`), "utf8");
  const [drawing, app] = ["draw.js", "app.js"].map(read);
  const all = [drawing, ...["coast.js", "reef.js", "maine.js"].map(read)].join("\n");
  const tour = app.slice(app.indexOf("const TOUR"), app.indexOf("const ALIKE"));
  const order = drawing.slice(drawing.indexOf("const ORDER"));
  for (const kind of KINDS) {
    assert.match(all, new RegExp(`^  ${kind}\\(c, a`, "m"), kind);
    assert.ok(order.includes(`"${kind}"`) && tour.includes(`"${kind}"`), kind);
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

test("the page has something to say about every kind", () => {
  assert.deepEqual(Object.keys(ABOUT), KINDS);
  for (const [kind, words] of Object.entries(ABOUT)) assert.match(words, /^[A-Z][ -~]{30,120}\.$/, kind);
  assert.equal(new Set(Object.values(ABOUT)).size, KINDS.length);
});

test("sizes are in inches, and in millimeters", () => {
  assert.equal(sizeOf(14), "0.6 inches (14\u00a0mm)");
  assert.equal(sizeOf(25), "1 inch (25\u00a0mm)");
  assert.equal(sizeOf(51), "2 inches (51\u00a0mm)");
  assert.equal(sizeOf(314), "12 inches (314\u00a0mm)");
});

test("every place has a page, and they are the same but for the words", async () => {
  assert.deepEqual(Object.keys(known), PLACES);
  const pages = PLACES.map((place) => {
    const path = place === "quonnie" ? "index.html" : `${place}/index.html`;
    const page = readFileSync(at(`../../../static/tidepool/${path}`), "utf8");
    assert.ok(page.includes(`<body data-place="${place}">`), place);
    assert.equal(page.includes('<base href="../" />'), place !== "quonnie");
    return page
      .replace(/<title>.*?<\/title>|<h1>.*?<\/h1>|<p>[^]*?<\/p>|<a [^]*?<\/a>|<!--.*?-->|<base .*?>/g, "")
      .replace(/ (content|data-place)="[^"]*"/g, "")
      .replace(/\s+/g, " ");
  });
  for (const page of pages) assert.equal(page, pages[0]);
  for (const place of PLACES) {
    new Intl.DateTimeFormat("en-US", { timeZone: known[place].zone });
    const sim = await load(bytes, place);
    // Only the kinds that live there.
    assert.equal("grass" in sim.rules.kinds, place === "monterey");
    assert.equal("horseshoe" in sim.rules.kinds, place === "quonnie");
    assert.equal("coral" in sim.rules.kinds, place === "oahu");
    assert.equal("lobster" in sim.rules.kinds, place === "bar-harbor");
  }
});

test("a build from before there were places is refused", async (t) => {
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const older = { ...instance.exports, open: (time) => instance.exports.open(time, 0) };
  t.mock.method(WebAssembly, "instantiate", async () => ({ instance: { exports: older } }));
  await assert.rejects(load(bytes, "monterey"), /another version/);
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
  assert.equal(KINDS[crab.is], "crab");
  assert.ok(crab.name && crab.doing);
  assert.equal(sim.about(999_999), null);

  const log = sim.log();
  assert.equal(log.length, sim.events());
  assert.match(log[0].text, /washed everything out/);
  assert.deepEqual(sim.log(log.length - 2), log.slice(-2));
  // Who it was can be told from the log alone, also of those that are gone.
  assert.equal(log[0].whoIs, null);
  const came = log.filter((event) => event.text.endsWith(" came in with the tide."));
  const gone = came.filter((event) => !sim.about(event.who));
  assert.ok(gone.length > 5 && gone.length < came.length);
  for (const { text, whoIs } of came) {
    const { name, kind, is } = whoIs;
    assert.ok(name ? text.startsWith(`${name} the ${kind} `) : text.includes(` ${kind} `), text);
    assert.ok(KINDS[is], text);
  }

  assert.ok(sim.film().some((cell) => cell > 0));
  assert.ok(sim.rock().some((height) => height < -100));
  // Afternoon: the sun is low in the southwest.
  assert.ok(sim.sunAzimuth(time) > 200 && sim.sunAzimuth(time) < 240);
  assert.ok(sim.moonAzimuth(time) >= 0 && sim.moonAzimuth(time) < 360);
  const high = sim.nextTide(time, true);
  assert.ok(sim.sea(high) > 0 && sim.sea(high) > sim.sea(high - 3600));
});
