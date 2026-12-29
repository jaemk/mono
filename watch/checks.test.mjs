// node --test watch/checks.test.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DB_MACHINES, PAGES, SITES, look, results, sources } from "./checks.mjs";
import { fresh, open, step } from "./incidents.mjs";

const MINUTE = 60_000;
const NOW = Date.parse("2026-12-29T10:00:00Z");

const machine = (id, role, more) => ({
  id,
  state: "started",
  host_status: "ok",
  image_ref: { tag: "deployment-1", digest: "sha256:1" },
  checks: [{ name: "role", status: "passing", output: role }],
  ...more,
});
const metric = (__name__, value, more) => ({
  metric: { __name__, app: "kom-db", instance: "a", ...more },
  value,
});
/** What the sources give when all is well. */
const well = () => ({
  pages: { value: Object.fromEntries(PAGES.map((url) => [url, 200])) },
  databases: { value: Object.fromEntries(SITES.map((name) => [name, true])) },
  db: { value: [machine("a", "primary"), machine("b", "replica"), machine("c", "replica")] },
  app: { value: [machine("d"), machine("e", undefined, { state: "stopped" })] },
  releases: { value: [{ version: 288, status: "complete" }, { version: 287, status: "failed" }] },
  metrics: {
    value: [
      metric("fly_instance_memory_mem_available", 600),
      metric("fly_instance_memory_mem_total", 1000),
      metric("fly_instance_memory_mem_available", 180, { app: "kom-mono", instance: "d" }),
      metric("fly_instance_memory_mem_total", 250, { app: "kom-mono", instance: "d" }),
      metric("fly_instance_memory_pressure_some", 3, { pressure_duration: "avg60" }),
      metric("fly_instance_memory_pressure_some", 50_239, { pressure_duration: "total" }),
      metric("fly_instance_filesystem_blocks_avail", 90, { mount: "/data" }),
      metric("fly_instance_filesystem_blocks", 100, { mount: "/data" }),
      metric("pg_up", 1),
      metric("pg_up", 1, { instance: "b" }),
      metric("pg_stat_replication_pg_wal_lsn_diff", 0, { state: "streaming", application_name: "b" }),
      metric("pg_stat_replication_pg_wal_lsn_diff", 0, { state: "streaming", application_name: "c" }),
      metric("pg_replication_slots_pg_wal_lsn_diff", 8_000_000),
      metric("pg_stat_archiver_last_archive_age", 60),
    ],
  },
  backups: { value: [{ backup_id: "20261229T012949", status: "DONE" }] },
});
/** The problems when some sources give something else: what each says, by id. */
const wrong = (change, now = NOW) =>
  Object.fromEntries(
    results({ ...well(), ...change }, now)
      .filter((r) => r.ok === false)
      .map((r) => [r.id, r.says]),
  );
const metrics = (...changed) => ({ metrics: { value: [...well().metrics.value, ...changed] } });

test("nothing is wrong when all is well", () => {
  assert.deepEqual(wrong({}), {});
  assert.ok(results(well(), NOW).every((r) => r.ok === true && r.rounds > 0));
});

test("a page that doesn't answer 200", () => {
  const pages = { value: { ...well().pages.value, "https://needanod.com/": 502, "https://detente.sh/status": "nothing in time" } };
  assert.deepEqual(wrong({ pages }), {
    "page needanod.com": "https://needanod.com/ answers 502",
    "page detente.sh": "https://detente.sh/status answers nothing in time",
  });
});

test("a database that doesn't answer, and one whose site is missing", () => {
  const { tidepool, ...sites } = well().databases.value;
  assert.equal(tidepool, true);
  assert.deepEqual(wrong({ databases: { value: { ...sites, nod: false } } }), {
    databases: "no answer, or no writes, from the database of nod, tidepool",
  });
});

test("the database's machines: stopped, on a lost host, failing checks", () => {
  const db = (...value) => wrong({ db: { value } });
  const [a, b, c] = well().db.value;
  assert.deepEqual(db(a, b, { ...c, state: "stopped" }), { "db machines": "kom-db has 2 of 3 machines running" });
  assert.deepEqual(db(a, b), { "db machines": "kom-db has 2 of 3 machines running" });
  assert.deepEqual(db(a, b, { ...c, host_status: "unreachable" }), {
    "db machines": "Fly can't reach the host of kom-db c",
  });
  const ill = { ...a, checks: [...a.checks, { name: "vm", status: "critical" }, { name: "pg", status: "critical" }] };
  assert.deepEqual(db(ill, b, c), { "db checks": "kom-db a fails its checks: vm, pg" });
  // a stopped one has no checks to pass
  assert.equal(db({ ...ill, state: "stopped" }, b, c)["db checks"], undefined);
});

test("one primary, and nothing but primaries and replicas", () => {
  const db = (...roles) => wrong({ db: { value: roles.map((role, i) => machine("abc"[i], role)) } });
  assert.deepEqual(db("replica", "replica", "replica"), { "db primary": "kom-db has 0 primaries" });
  assert.deepEqual(db("primary", "primary", "replica"), { "db primary": "kom-db has 2 primaries" });
  // what it says is not repeated
  assert.deepEqual(db("primary", "replica", "zombie lock detected"), {
    "db primary": "kom-db c is neither primary nor replica",
  });
});

test("too little memory, and too long waits for it", () => {
  const ill = (value, more) => [
    metric("fly_instance_memory_mem_available", value, more),
    metric("fly_instance_memory_mem_total", 1000, more),
  ];
  assert.deepEqual(wrong(metrics(...ill(60, { instance: "b" }))), {
    "db memory": "kom-db b has 6% of its memory free",
  });
  assert.deepEqual(wrong(metrics(...ill(100, { app: "kom-mono", instance: "e" }))), {
    "app memory": "kom-mono e has 10% of its memory free",
  });
  const waits = metric("fly_instance_memory_pressure_some", 87.6, { instance: "b", pressure_duration: "avg60" });
  assert.deepEqual(wrong(metrics(waits)), { "db memory": "kom-db b spends 88% of its time waiting on memory" });
});

test("a disk that fills up", () => {
  const full = [
    metric("fly_instance_filesystem_blocks_avail", 20, { instance: "b", mount: "/data" }),
    metric("fly_instance_filesystem_blocks", 100, { instance: "b", mount: "/data" }),
  ];
  assert.deepEqual(wrong(metrics(...full)), { "db disk": "kom-db b has 20% of its disk free" });
});

test("replicas that don't follow, and the log that is kept for them", () => {
  const some = well().metrics.value.filter((s) => s.metric.application_name !== "c");
  assert.deepEqual(wrong({ metrics: { value: some } }), {
    "db replicas": "1 of 2 replicas follow kom-db's primary",
  });
  assert.deepEqual(wrong(metrics(metric("pg_replication_slots_pg_wal_lsn_diff", 5_637_134_392))), {
    "db replicas": "kom-db a keeps 5.2 GB of log for a replica",
  });
  assert.deepEqual(wrong(metrics(metric("pg_up", 0, { instance: "c" }))), {
    "db replicas": "postgres doesn't answer on kom-db c",
  });
});

test("a log that no longer reaches the backup, and a backup that is old", () => {
  assert.deepEqual(wrong(metrics(metric("pg_stat_archiver_last_archive_age", 3000))), {
    "db archive": "kom-db a last put its log in the backup 50 minutes ago",
  });
  assert.match(wrong({}, NOW + 24 * 60 * MINUTE)["db backup"], /last good backup is 32\.5 hours old/);
});

test("a release that failed, and machines with different versions", () => {
  assert.deepEqual(wrong({ releases: { value: [{ version: 289, status: "failed" }] } }), {
    "app release": "release v289 of kom-mono ended as failed",
  });
  assert.deepEqual(wrong({ releases: { value: [{ version: 289, status: "running" }] } }), {});
  const app = { value: [machine("d"), machine("e", undefined, { image_ref: { digest: "sha256:2" } })] };
  assert.deepEqual(wrong({ app }), { "app versions": "the machines of kom-mono run 2 different versions" });
});

test("what can't be read is unknown, and a problem of its own that needs no session", () => {
  const all = results({ ...well(), metrics: { why: "Fly answered 500" } }, NOW);
  const of = (id) => all.find((r) => r.id === id);
  for (const id of ["db memory", "db disk", "db replicas", "db archive", "app memory"]) assert.equal(of(id).ok, null, id);
  assert.deepEqual(of("sight metrics"), {
    id: "sight metrics",
    ok: false,
    says: "the watcher can't read Fly's metrics: Fly answered 500",
    rounds: 15,
    session: false,
  });
});

test("an answer of another form is unknown, not an error", (t) => {
  t.mock.method(console, "error", () => {});
  const all = results({ ...well(), releases: { value: [] }, db: { value: {} } }, NOW);
  assert.equal(all.find((r) => r.id === "app release").ok, null);
  assert.equal(all.find((r) => r.id === "db machines").ok, null);
});

// --- the outages of December 2026, a value a minute ---

function replay(name) {
  const { from, series } = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
  const state = fresh();
  const opened = {};
  for (let i = 0; i < series[0].values.length; i++) {
    const now = Date.parse(from) + i * MINUTE;
    const value = series
      .filter((s) => s.values[i] !== null)
      .map((s) => ({ metric: s.metric, value: s.values[i] }));
    step(state, results({ ...well(), metrics: { value } }, now), now);
    for (const p of open(state)) opened[p.id] ??= { at: new Date(now).toISOString().slice(11, 16), says: p.says };
  }
  return { opened, state };
}

test("the outage of 2026-12-28 is noticed within minutes", () => {
  const { opened, state } = replay("outage-2026-12-28");
  // the backup began at 18:59, and the kernel first killed it at 19:09
  assert.equal(opened["db memory"].at, "19:05");
  assert.match(opened["db memory"].says, /^kom-db 78414e5f91d9e8 has \d+% of its memory free/);
  // over by 20:30, with at most a few emails' worth of problems on the way
  assert.equal(state.problems["db memory"], undefined);
  assert.ok(state.past.filter((p) => p.id === "db memory").length <= 3);
});

test("so is that of 2026-12-23", () => {
  const { opened } = replay("outage-2026-12-23");
  assert.match(opened["db memory"].says, /^kom-db 68352d4a752718 /);
});

test("a day whose backup fit is no problem of memory", () => {
  assert.equal(replay("fine-2026-12-26").opened["db memory"], undefined);
});

// --- reading ---

test("each source is read by itself, and what fails says no more than why", async () => {
  const seen = await look({
    fine: async () => 1,
    broken: async () => {
      throw new Error("Fly answered 500");
    },
    odd: async () => JSON.parse("a visitor's words"),
    slow: async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    },
  });
  assert.deepEqual(seen, {
    fine: { value: 1 },
    broken: { why: "Fly answered 500" },
    odd: { why: "not JSON" },
    slow: { why: "no answer in time" },
  });
});

test("the pages and the page about the databases are asked as a visitor would", async () => {
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    if (url === "https://detente.sh/status") throw new TypeError("fetch failed");
    if (url === "https://strata.kominick.com/") throw new DOMException("late", "TimeoutError");
    if (url.endsWith("/databases")) return Response.json({ sites: { nod: false } }, { status: 503 });
    return new Response("", { status: url === "https://needanod.com/" ? 503 : 200 });
  };
  const from = sources({ fetcher, fly: {} });
  assert.deepEqual(await from.pages(), {
    "https://kominick.com/status": 200,
    "https://needanod.com/": 503,
    "https://detente.sh/status": "nothing",
    "https://strata.kominick.com/": "nothing in time",
  });
  assert.deepEqual(await from.databases(), { nod: false });
  assert.equal(asked.length, PAGES.length + 1);
  const gone = sources({ fetcher: async () => new Response("<html>", { status: 502 }), fly: {} });
  await assert.rejects(gone.databases(), /the page about the databases answered 502/);
});

test("the backups are listed every half hour, and no round waits for them but the first", async () => {
  let now = NOW;
  let listed = 0;
  let answer = () => Response.json({ stdout: JSON.stringify({ backups_list: [{ backup_id: String(listed) }] }) });
  const fetcher = async (url) => {
    if (url.endsWith("/machines")) return Response.json([{ id: "a", state: "started" }]);
    listed++;
    return answer();
  };
  const { backups } = sources({ fetcher, fly: {}, exec: "token", now: () => now });
  assert.deepEqual(await backups(), [{ backup_id: "1" }]);
  now += 29 * MINUTE;
  await backups();
  assert.equal(listed, 1);
  now += MINUTE;
  // the older list, while it is asked for again
  assert.deepEqual(await backups(), [{ backup_id: "1" }]);
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(await backups(), [{ backup_id: "2" }]);
  answer = () => new Response("", { status: 500 });
  now += 30 * MINUTE;
  await backups();
  await new Promise((done) => setTimeout(done, 20));
  await assert.rejects(backups(), /Fly answered 500/);
  now += 5 * MINUTE;
  await assert.rejects(backups());
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(listed, 4);
});

test("the number of machines is the one that the check expects", () => {
  assert.equal(DB_MACHINES, well().db.value.length);
});
