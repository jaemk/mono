// The page and the command line have to agree, to the last bit.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ABOUT, ELSEWHERE, aboutOf, sizeOf } from "../../../static/tidepool/kinds.js";
import { PLACES as known } from "../../../static/tidepool/places.js";
import { alongLayers } from "../../../static/tidepool/water.js";
import { COLUMNS, HEIGHT, KINDS, PLACES, ROWS, VERSION, WIDTH, load } from "../../../static/tidepool/sim.js";

const at = (path) => new URL(path, import.meta.url);
const bytes = readFileSync(at("../../../static/tidepool/tidepool.wasm"));
const program = at("../../../target/debug/tidepool-sim").pathname;
const native = (time, ...more) =>
  execFileSync(program, ["fingerprint", "--at", time, ...more], { encoding: "utf8" }).trim();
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
  // The second is in summer time.
  ["porthleven", [["2026-12-25T19:52", "2026-12-25T19:52Z"], ["2027-07-24T22:15", "2027-07-24T21:15Z"]]],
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
  ["porthleven", "2026-12-25T19:52"],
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
  const all = [drawing, ...["coast.js", "reef.js", "maine.js", "cornwall.js"].map(read)].join("\n");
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
  const all = [ABOUT, ...Object.values(ELSEWHERE)].flatMap(Object.entries);
  for (const [kind, words] of all) assert.match(words, /^[A-Z][ -~]{30,120}\.$/, kind);
  assert.equal(new Set(all.map(([, words]) => words)).size, all.length);
  assert.ok(Object.keys(ELSEWHERE).every((place) => PLACES.includes(place)));
  // Green crabs came to America. They have always lived in Cornwall.
  assert.match(aboutOf("crab", "bar-harbor"), /came to America/);
  assert.match(aboutOf("crab", "porthleven"), /are from Europe/);
  assert.equal(aboutOf("limpet", "porthleven"), ABOUT.limpet);
});

test("the slate is painted along its layers", async () => {
  const { ground, lean } = known.porthleven;
  assert.equal(ground, 4);
  const sim = await load(bytes, "porthleven");
  sim.open(unix("2026-12-31T12:00Z"));
  const rock = sim.rock();
  /** How much the height changes, on average, within 60 mm in a direction. */
  const change = (angle) => {
    const [dx, dy] = [Math.round(6 * Math.cos(angle)), Math.round(6 * Math.sin(angle))];
    let [sum, count] = [0, 0];
    for (let row = 20; row < ROWS - 20; row++)
      for (let column = 30; column < COLUMNS - 30; column++) {
        sum += Math.abs(rock[(row + dy) * COLUMNS + column + dx] - rock[row * COLUMNS + column]);
        count++;
      }
    return sum / count;
  };
  for (const off of [0.6, -0.6, Math.PI / 2]) assert.ok(change(lean) < 0.8 * change(lean + off), `${off}`);
  // What is painted has the same shape on a finer grid.
  const { values, columns, rows } = alongLayers(rock, lean);
  assert.equal(values.length, columns * rows);
  assert.deepEqual([columns / COLUMNS, rows / ROWS], [3, 3]);
  const mean = (all) => all.reduce((sum, z) => sum + z, 0) / all.length;
  assert.ok(Math.abs(mean(values) - mean(rock)) < 3);
  assert.ok(values.every((z) => z > -180 && z <= 125));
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
    // What those who measure the waves there ask for.
    assert.equal(page.includes('<p id="credit">'), place === "porthleven");
    return page
      .replace(/<title>.*?<\/title>|<h1>.*?<\/h1>|<p(?: id="credit")?>[^]*?<\/p>|<a [^]*?<\/a>|<!--.*?-->|<base .*?>/g, "")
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
    assert.equal("coralweed" in sim.rules.kinds, place === "porthleven");
    assert.equal("sucker" in sim.rules.kinds, place === "porthleven");
  }
});

test("a build of another version is refused", async (t) => {
  const { instance } = await WebAssembly.instantiate(bytes, {});
  let version = () => VERSION;
  t.mock.method(WebAssembly, "instantiate", async () => ({
    instance: { exports: { ...instance.exports, version } },
  }));
  await load(bytes, "monterey");
  // The first ones did not say.
  for (version of [() => VERSION - 1, () => VERSION + 1, undefined])
    await assert.rejects(load(bytes, "monterey"), /another version/);
});

/** What the command line writes and reads, in a folder that is gone after the test. */
function files(t) {
  const folder = mkdtempSync(join(tmpdir(), "tidepool-"));
  t.after(() => rmSync(folder, { recursive: true }));
  return {
    at: (name) => join(folder, name),
    write(name, rows) {
      writeFileSync(join(folder, name), rows.map((row) => row.join(" ")).join("\n"));
      return join(folder, name);
    },
  };
}
const run = (...args) => execFileSync(program, args, { encoding: "utf8" });

for (const [place, zone] of [["quonnie", "-05:00"], ["monterey", "-08:00"], ["oahu", "-10:00"], ["bar-harbor", "-05:00"], ["porthleven", "+00:00"]])
test(`they agree on a pool in ${place} that goes on from checkpoints`, async (t) => {
  const { at: file, write } = files(t);
  const sim = await load(bytes, place);
  const here = ["--place", place];
  const local = (time) => unix(`${time}${zone}`);
  // The second and the third simulation from a minute in the first chapter on, and the state at the end
  // of it.
  const first = sim.open(local("2026-12-25T12:00"));
  const changes = [
    { from: local("2026-12-28T10:17"), simulation: 2, how: "carried" },
    { from: local("2026-12-29T23:02"), simulation: 3, how: "carried" },
  ];
  const early = write("early", changes.map(({ from, simulation, how }) => [from, simulation, how, "-"]));
  const end = new Date((first.end + Number.parseInt(zone) * 3600) * 1000).toISOString().slice(0, 16);
  for (const change of changes) sim.plan(change);
  sim.go((first.end - first.start) / 60);
  assert.equal(sim.fingerprint(), native(end, ...here, "--checkpoints", early));
  run("state", ...here, "--at", end, "--checkpoints", early, "--out", file("end"));
  const base = { from: first.end, simulation: 3, how: "carried", state: readFileSync(file("end")) };
  const rows = [[base.from, 3, "carried", file("end")]];

  const time = local("2027-01-29T06:44");
  const ends = () => {
    const { number, start } = sim.open(time, base);
    assert.equal(number, 2);
    return (time - start) / 60;
  };
  const goal = ends();
  assert.equal(sim.go(goal), goal);
  const carried = native("2027-01-29T06:44", ...here, "--checkpoints", write("later", rows));
  assert.equal(sim.fingerprint(), carried);
  // The same without that state, all the way from the first chapter.
  sim.open(time, "first");
  for (const change of changes) sim.plan(change);
  assert.equal(sim.go(goal), goal);
  assert.equal(sim.fingerprint(), carried);

  // Back to that state in the middle of the chapter, and another pool later on.
  const given = { ...base, from: local("2027-01-20T03:03"), how: "given" };
  rows.push([given.from, 3, "given", file("end")]);
  assert.equal(sim.plan(given), true);
  assert.equal(sim.plan(given), false);
  sim.go(goal);
  const restored = native("2027-01-29T06:44", ...here, "--checkpoints", write("given", rows));
  assert.equal(sim.fingerprint(), restored);
  assert.notEqual(restored, carried);

  const fresh = { from: local("2027-01-25T23:59"), simulation: 3, how: "fresh" };
  rows.push([fresh.from, 3, "fresh", "-"]);
  ends();
  for (const checkpoint of [given, fresh]) assert.equal(sim.plan(checkpoint), false);
  sim.go(goal);
  assert.equal(sim.fingerprint(), native("2027-01-29T06:44", ...here, "--checkpoints", write("fresh", rows)));
  assert.match(sim.log().find((event) => event.minute === (fresh.from - first.end) / 60).text, /new pool/);
});

test("a page can start before its chapter", async (t) => {
  const { at: file } = files(t);
  const sim = await load(bytes);
  const middle = unix("2026-12-28T15:17Z");
  run("state", "--at", "2026-12-28T10:17", "--out", file("state"));
  const base = { from: middle, simulation: 1, how: "carried", state: readFileSync(file("state")) };
  const { start, end } = sim.open(unix("2027-01-10T12:00Z"), base);
  assert.equal(sim.go(3000, 0), (middle - start) / 60);
  assert.equal(sim.go(3000, 100), (middle - start) / 60 + 100);
  assert.deepEqual([sim.log(), sim.gull() < 0], [[], true]);
  assert.equal(sim.go(3000), 3000);
  const log = sim.log();
  assert.ok(log.length > 50 && log.every(({ minute }) => minute > 0 && minute <= 3000));
  // Some have been there from the start, and others came in this chapter or the one before.
  const came = sim.animals(0.5, true).map(({ id }) => sim.about(id).came);
  assert.ok(came.every((time) => time === 0 || (time > unix("2026-12-09T00:00Z") && time < end)));
  for (const some of [(time) => time === 0, (time) => time > 0 && time < start, (time) => time > start])
    assert.ok(came.some(some));

  // The first state is of a time after this one.
  assert.throws(() => sim.open(unix("2026-12-25T12:00Z"), base), /can't start/);
  // Nothing that is left out or broken gets in, and the pool stays as it was.
  const before = sim.fingerprint();
  const broken = Uint8Array.from(base.state, (byte, i) => (i === 5000 ? byte ^ 1 : byte));
  for (const other of [
    { state: broken },
    { state: undefined, how: "given" },
    { how: "fresh" },
    { how: "melted" },
    { simulation: 0 },
    { simulation: 99 },
  ])
    assert.throws(() => sim.plan({ ...base, ...other }), /can't be read/, JSON.stringify(Object.keys(other)));
  assert.equal(sim.fingerprint(), before);
  assert.equal(sim.follows({ needs: VERSION, simulation: 4 }), true);
  for (const row of [{ needs: VERSION + 1 }, { needs: VERSION, simulation: 5 }]) assert.equal(sim.follows(row), false);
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
  assert.equal(log[0].text, "A new pool started.");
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
