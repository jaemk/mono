// The fleet script: its places, names, track format, pace, and the trips it sails. Nothing here asks a
// server: the archive is a made-up field and the clock of the limiter is made up too.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildIndex, isLand, nearestLand, parseLand } from "./drift-geo.mjs";
import { Archive, FLEET_START, PLACES, encodeTrack, limiter, nameFor, sail, varint } from "./drift-fleet.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p));
const index = buildIndex(parseLand(read("crates/drift/data/land.bin")));
const words = JSON.parse(read("crates/drift/data/words.json"));

test("the fleet starts at 100 places, the first off Charlestown, none on land or in ice", () => {
  assert.equal(PLACES.length, 100);
  assert.deepEqual(PLACES[0].slice(0, 2), [41.28, -71.62]);
  assert.equal(new Set(PLACES.map(([a, o]) => `${a},${o}`)).size, 100);
  const wrong = [];
  for (const [lat, lon, where] of PLACES) {
    const near = nearestLand(index, lat, lon, 3);
    if (isLand(index, lat, lon)) wrong.push(`${where} is on land`);
    else if (near && near.km < 3) wrong.push(`${where} is ${near.km} km from land`);
    if (Math.abs(lat) > 72) wrong.push(`${where} is in the ice`);
  }
  assert.deepEqual(wrong, []);
});

test("a name and a glass follow from the id, and are the same each time", () => {
  assert.deepEqual(nameFor(7, words), nameFor(7, words));
  const names = new Set(Array.from({ length: 100 }, (_, i) => nameFor(i + 1, words).name));
  assert.ok(names.size > 90, `${names.size}`);
  for (let i = 1; i <= 100; i++) {
    const { name, glass } = nameFor(i, words);
    assert.match(name, /^[A-Za-z]+ [A-Za-z]+$/);
    assert.ok(["green", "amber", "blue", "clear"].includes(glass));
  }
});

function decode(bytes) {
  const out = [];
  let [i, la, lo] = [0, 0, 0];
  const next = () => {
    let [n, shift] = [0, 1];
    for (;;) {
      const b = bytes[i++];
      n += (b & 0x7f) * shift;
      if (b < 0x80) break;
      shift *= 0x80;
    }
    return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
  };
  while (i < bytes.length) {
    la += next();
    lo += next();
    out.push([la, lo]);
  }
  return out;
}

test("a track is zigzag varint steps that read back, as crates/drift/src/fleet.rs reads them", () => {
  const points = [[41_280_000, -71_620_000], [41_280_150, -71_619_000], [-89_999_999, 179_999_999], [0, 0]];
  assert.deepEqual(decode(Buffer.from(encodeTrack(points))), points);
  const small = [];
  varint(3, small);
  varint(-2, small);
  varint(100, small);
  varint(-100, small);
  assert.deepEqual(small, [6, 3, 200, 1, 199, 1]);
});

test("the fleet is dropped on January 1, 2022 at 00:00 UTC", () => {
  assert.equal(new Date(FLEET_START * 3_600_000).toISOString(), "2022-01-01T00:00:00.000Z");
  assert.equal(FLEET_START % 24, 0);
  assert.equal(FLEET_START % 6, 0);
});

/** A clock that moves only when every task is waiting, to the next time that one waits for. */
function fakeTime() {
  const clock = { t: 1_000_000 };
  const timers = [];
  const sleep = (ms) => new Promise((resolve) => timers.push({ at: clock.t + ms, resolve }));
  const drive = async (promise) => {
    let settled = false;
    promise.finally(() => (settled = true)).catch(() => {});
    while (!settled) {
      await new Promise((r) => setImmediate(r));
      if (!settled && timers.length) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift();
        clock.t = Math.max(clock.t, next.at);
        next.resolve();
      }
    }
    return promise;
  };
  return { clock, now: () => clock.t, sleep, drive };
}

test("the pace: at most 8 at a time and 40 a second", async () => {
  const { clock, now, sleep, drive } = fakeTime();
  const { run, stats } = limiter({ now, sleep });
  const starts = [];
  let active = 0;
  let peak = 0;
  await drive(
    Promise.all(
      Array.from({ length: 200 }, () =>
        run(async () => {
          starts.push(now());
          active++;
          peak = Math.max(peak, active);
          // longer than the time between two requests, so that they overlap
          await sleep(100);
          active--;
          return { status: 200 };
        }),
      ),
    ),
  );
  assert.ok(peak <= 8, `${peak}`);
  assert.equal(stats.requests, 200);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 25 - 1e-9, `${i}`);
  // 200 requests at 40 a second take 5 seconds
  assert.ok(clock.t - 1_000_000 >= 4_900, `${clock.t - 1_000_000}`);
});

test("after a 503 or a 429 nothing is sent for 5 minutes, and the pace is halved", async () => {
  for (const status of [503, 429]) {
    const { clock, now, sleep, drive } = fakeTime();
    const { run, stats } = limiter({ now, sleep });
    const starts = [];
    let sent = 0;
    const answers = await drive(
      Promise.all(
        Array.from({ length: 10 }, () =>
          run(async () => {
            starts.push(now());
            return { status: ++sent === 4 ? status : 200 };
          }),
        ),
      ),
    );
    assert.ok(answers.every((a) => a.status === 200), `${status}`);
    assert.equal(stats.pauses, 1);
    const gap = Math.max(...starts.slice(1).map((s, i) => s - starts[i]));
    assert.ok(gap >= 300_000, `${status}: ${gap}`);
    // the requests after it are 50 ms apart at the least
    const after = starts.slice(starts.findIndex((s, i) => i > 0 && s - starts[i - 1] >= 300_000));
    for (let i = 1; i < after.length; i++) assert.ok(after[i] - after[i - 1] >= 50 - 1e-9);
    assert.ok(clock.t > 0);
  }
});

/** A field that knows a cell only after it was loaded, with the current of `at(row, col)`. */
function field(at) {
  const loaded = new Set();
  return {
    loads: [],
    look(row, col) {
      return loaded.has(`${row},${col}`) ? at(row, col) : undefined;
    },
    async load(row, col, hour) {
      this.loads.push([row, col, hour]);
      loaded.add(`${row},${col}`);
    },
  };
}

const east = () => ({ u: 1000, v: 0, wave: null });

test("a trip loads what it needs, and keeps a point every 6 hours and then every hour", async () => {
  const f = field(east);
  const trip = await sail({
    field: f,
    load: (r, c, h) => f.load(r, c, h),
    land: () => false,
    latU: 35_000_000,
    lonU: -45_000_000,
    start: 480_000,
    end: 480_048,
    hourlyFrom: 480_024,
  });
  assert.equal(trip.state, "sea");
  assert.ok(f.loads.length >= 2);
  // 3 six-hourly points, 25 hourly, and the start
  assert.equal(trip.entries.length, 1 + 3 + 25);
  assert.equal(trip.hour, 480_048);
  // 1 m/s for 48 hours
  assert.ok(Math.abs(trip.meters - 172_800) < 100, `${trip.meters}`);
  assert.ok(trip.lon > -45_000_000 && Math.abs(trip.lat - 35_000_000) < 200);
});

test("a trip that runs ashore ends at the last water point, with the time", async () => {
  const f = field(east);
  const trip = await sail({
    field: f,
    load: (r, c, h) => f.load(r, c, h),
    land: (lat, lon) => lon > -44.9,
    latU: 35_000_000,
    lonU: -45_000_000,
    start: 480_000,
    end: 480_048,
    hourlyFrom: 480_024,
  });
  assert.equal(trip.state, "ashore");
  // 0.1 degree east at 35 N is about 9.1 km: 2.5 hours
  assert.ok(trip.ended_at > 480_002 * 3600 && trip.ended_at < 480_003 * 3600, `${trip.ended_at}`);
  assert.ok(trip.lon <= -44_900_000 && trip.lon > -44_920_000, `${trip.lon}`);
  assert.equal(trip.entries.length, 1 + 0);
});

test("a bottle without a current for 7 days is stuck", async () => {
  const f = field(() => null);
  const trip = await sail({
    field: f,
    load: (r, c, h) => f.load(r, c, h),
    land: () => false,
    latU: 0,
    lonU: 0,
    start: 480_000,
    end: 480_000 + 24 * 30,
    hourlyFrom: 480_000 + 24 * 29,
  });
  assert.equal(trip.state, "stuck");
  assert.equal(trip.ended_at, (480_000 + 168) * 3600);
  assert.equal(trip.calm, 168);
});

/** The reader of the archive, as far as the script uses it: every block 0.5 m/s east, or north. */
function fakeReader(reads) {
  return {
    OmDataType: { FloatArray: "float" },
    OmHttpBackend: class {
      constructor({ url }) {
        this.url = url;
      }
    },
    OmFileReader: {
      create: async (backend) => ({
        read: async ({ ranges }) => {
          reads.push([backend.url, ranges[0].start, ranges[1].start]);
          const north = backend.url.includes("ocean_v_current");
          return new Float32Array(8 * 360).fill(north ? 0 : 0.5);
        },
      }),
    },
  };
}

test("a read that fails is tried again after a wait, with the file opened again, and then it stops", async () => {
  const cache = join(root, "local", "test-fleet-retry");
  rmSync(cache, { recursive: true, force: true });
  mkdirSync(cache, { recursive: true });
  let opened = 0;
  let failures = 2;
  const reader = {
    OmDataType: { FloatArray: "float" },
    OmHttpBackend: class {},
    OmFileReader: {
      create: async () => {
        opened++;
        return {
          read: async () => {
            if (failures-- > 0) throw new Error("fetch failed");
            return new Float32Array(8 * 360).fill(0.5);
          },
        };
      },
    },
  };
  const waits = [];
  const archive = new Archive({ reader, cache, sleep: async (ms) => waits.push(ms) });
  const block = await archive.block("ocean_u_current", 1000, 5, 7);
  assert.equal(block.length, 8 * 360);
  assert.deepEqual(waits, [2000, 4000]);
  assert.equal(opened, 3);
  // for ever failing: an error after the tries, and not a loop
  failures = Infinity;
  const stuck = new Archive({ reader, cache, sleep: async () => {} });
  await assert.rejects(stuck.block("ocean_u_current", 1000, 6, 7), /fetch failed/);
  rmSync(cache, { recursive: true, force: true });
});

test("a trip over the end of a chunk of the archive loads the next one, and blocks are kept on disk", async () => {
  const cache = join(root, "local", "test-fleet-cache");
  rmSync(cache, { recursive: true, force: true });
  mkdirSync(cache, { recursive: true });
  const reads = [];
  const archive = new Archive({ reader: fakeReader(reads), cache });
  const run = () =>
    sail({
      field: archive,
      load: (r, c, h) => archive.ensure(r, c, h),
      land: () => false,
      latU: 35_000_000,
      lonU: -45_000_000,
      start: 360 * 1000 + 340,
      end: 360 * 1000 + 380,
      hourlyFrom: 360 * 1000 + 356,
    });
  const trip = await run();
  assert.equal(trip.hour, 360 * 1000 + 380);
  assert.ok(Math.abs(trip.meters - 40 * 1800) < 50, `${trip.meters}`);
  const chunks = new Set(reads.map(([url]) => url.match(/chunk_(\d+)/)[1]));
  assert.deepEqual([...chunks].sort(), ["1000", "1001"]);
  assert.ok(reads.every(([url]) => url.includes("/data/meteofrance_currents/")));
  assert.ok(existsSync(join(cache, "ocean_u_current", "1001")));
  // a second run reads nothing: the blocks are on disk
  const before = reads.length;
  const again = new Archive({ reader: fakeReader(reads), cache });
  const copy = await sail({
    field: again,
    load: (r, c, h) => again.ensure(r, c, h),
    land: () => false,
    latU: 35_000_000,
    lonU: -45_000_000,
    start: 360 * 1000 + 340,
    end: 360 * 1000 + 380,
    hourlyFrom: 360 * 1000 + 356,
  });
  assert.equal(reads.length, before);
  assert.deepEqual(copy, trip);
  assert.ok(again.stats.kept > 0 && again.stats.read === 0);
  rmSync(cache, { recursive: true, force: true });
});

test("a field that does not know a cell after it was loaded is an error, not a loop", async () => {
  await assert.rejects(
    sail({
      field: { look: () => undefined },
      load: async () => {},
      land: () => false,
      latU: 0,
      lonU: 1_000_000,
      start: 0,
      end: 5,
      hourlyFrom: 0,
    }),
    /it is loaded and not known/,
  );
});
