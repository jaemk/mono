// node --test watch/checks.test.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { APP, DB_APP, PAGES, SITES, look, results, sources } from "./checks.mjs";
import { fresh, open, step } from "./incidents.mjs";

const MINUTE = 60_000;
const NOW = Date.parse("2026-12-29T10:00:00Z");

const machine = (id, more) => ({
  id,
  state: "started",
  host_status: "ok",
  image_ref: { tag: "deployment-1", digest: "sha256:1" },
  checks: [{ name: "status", status: "passing" }],
  ...more,
});
const metric = (__name__, value, more) => ({ metric: { __name__, app: APP, instance: "d", ...more }, value });
const ofDb = (__name__, value, more) => metric(__name__, value, { app: DB_APP, instance: "a", ...more });
const count = (what, value, more) => ({ metric: { what, ...more }, value });
/** What the sources give when all is well. */
const well = () => ({
  pages: { value: Object.fromEntries(PAGES.map((url) => [url, 200])) },
  databases: { value: Object.fromEntries(SITES.map((name) => [name, true])) },
  db: { value: { status: "ready", plan: "basic" } },
  app: { value: [machine("d"), machine("e", { state: "stopped" })] },
  releases: { value: [{ version: 288, status: "complete" }, { version: 287, status: "failed" }] },
  metrics: {
    value: [
      metric("fly_instance_memory_mem_available", 180),
      metric("fly_instance_memory_mem_total", 250),
      metric("fly_instance_memory_pressure_some", 3, { pressure_duration: "avg60" }),
      metric("fly_instance_memory_pressure_some", 50_239, { pressure_duration: "total" }),
    ],
  },
  traffic: {
    value: [
      count("answers", 416),
      count("slow", 5),
      count("errors", 1),
      count("held back", 67, { instance: "d" }),
      count("held back", 0, { instance: "e" }),
    ],
  },
  dbMetrics: {
    value: [
      count("busy", 0.07, { instance: "a" }),
      count("busy", 0.004, { instance: "b" }),
      ofDb("pg_activity_max_tx_duration", 8.2, { datname: "komino" }),
      ofDb("pg_wait_count", 7, { datname: "nod", event: "Client" }),
      ofDb("pg_wait_count", 1, { datname: "nod", event: "Lock" }),
      ofDb("patroni_postgres_running", 1),
      ofDb("patroni_postgres_running", 1, { instance: "b" }),
      ofDb("patroni_primary", 1),
      ofDb("patroni_primary", 0, { instance: "b" }),
      ofDb("pg_archiver_finish_time", NOW / 1000 - 320),
      // from when it was the primary
      ofDb("pg_archiver_finish_time", NOW / 1000 - 90_000, { instance: "b" }),
      ofDb("pg_db_numbackends", 11, { datname: "nod" }),
      ofDb("pg_db_numbackends", 9, { datname: "komino" }),
      ofDb("pg_db_numbackends", 10, { datname: "postgres", instance: "b" }),
      ofDb("pg_downstream_count", 1, { state: "streaming" }),
      ofDb("pg_downstream_count", 0, { state: "catchup" }),
      ofDb("pg_downstream_count", 0, { state: "streaming", instance: "b" }),
      ofDb("pg_repl_replay_diff", 0, { appname: "b" }),
      ofDb("pg_setting_max_connections", 112),
      ofDb("pg_setting_max_connections", 112, { instance: "b" }),
      ofDb("pg_size_bytes", 49_059_519, { datname: "komino" }),
      ofDb("pg_size_bytes", 2_301_990_259, { datname: "wal" }),
    ],
  },
  backups: {
    value: [
      { id: "20261229-041601F", type: "full", status: "completed", started_at: "2026-12-29T04:16:01Z" },
      { id: "20261228-041601F", type: "full", status: "completed", started_at: "2026-12-28T04:16:01Z" },
    ],
  },
});
/** The problems when some sources give something else: what each says, by id. */
const wrong = (change, now = NOW) =>
  Object.fromEntries(
    results({ ...well(), ...change }, now)
      .filter((r) => r.ok === false)
      .map((r) => [r.id, r.says]),
  );
const metrics = (...changed) => ({ metrics: { value: [...well().metrics.value, ...changed] } });
/** The metrics of the cluster, with those that `changed` has instead of the ones of the same name. */
const db = (...changed) => {
  const names = new Set(changed.map((s) => s.metric.__name__));
  return { dbMetrics: { value: [...well().dbMetrics.value.filter((s) => !names.has(s.metric.__name__)), ...changed] } };
};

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
  const { tidepool, herring, drift, plume, ...sites } = well().databases.value;
  assert.equal(tidepool, true);
  assert.equal(herring, true);
  assert.equal(drift, true);
  assert.equal(plume, true);
  assert.deepEqual(wrong({ databases: { value: { ...sites, nod: false } } }), {
    databases: "no answer, or no writes, from the database of nod, tidepool, herring, drift, plume",
  });
});

test("a cluster that Fly calls anything but ready", () => {
  assert.deepEqual(wrong({ db: { value: { status: "failed" } } }), { "db cluster": "Fly says that kom-pg is failed" });
});

test("one primary", () => {
  const primary = (a, b) => wrong(db(ofDb("patroni_primary", a), ofDb("patroni_primary", b, { instance: "b" })));
  assert.deepEqual(primary(0, 0), { "db primary": "kom-pg has 0 primaries" });
  assert.equal(primary(1, 1)["db primary"], "kom-pg has 2 primaries");
  // the other one took over, and has put nothing in the backup for a day
  assert.deepEqual(primary(0, 1), { "db archive": "kom-pg b last put its log in the backup 1500 minutes ago" });
});

test("a replica that is down, that doesn't follow, or that is far behind", () => {
  const running = (...up) => ofDb("patroni_postgres_running", up[0], { instance: up[1] });
  assert.deepEqual(wrong(db(running(1, "a"), running(0, "b"))), {
    "db replicas": "postgres runs on 1 of 2 machines of kom-pg",
  });
  assert.deepEqual(wrong(db(ofDb("pg_downstream_count", 0, { state: "streaming" }))), {
    "db replicas": "0 of 1 replicas follow kom-pg's primary",
  });
  assert.deepEqual(wrong(db(ofDb("pg_repl_replay_diff", 5_637_134_392, { appname: "b" }))), {
    "db replicas": "kom-pg's replica b is 5.2 GB behind",
  });
  // with nobody following there is nothing to say how far behind
  const { value } = db().dbMetrics;
  const none = value.filter((s) => s.metric.__name__ !== "pg_repl_replay_diff");
  assert.deepEqual(wrong({ dbMetrics: { value: none } }), {});
});

test("connections of all databases together that come near to what postgres takes", () => {
  const open = (nod, komino) =>
    wrong(db(ofDb("pg_db_numbackends", nod, { datname: "nod" }), ofDb("pg_db_numbackends", komino, { datname: "komino" })));
  assert.deepEqual(open(44, 45), {});
  assert.deepEqual(open(45, 45), { "db connections": "kom-pg a has 90 of its 112 connections open" });
});

test("a database that works all the time", () => {
  const busy = (...some) => wrong({ dbMetrics: { value: [...well().dbMetrics.value.filter((s) => !s.metric.what), ...some] } });
  assert.deepEqual(busy(count("busy", 1, { instance: "a" })), {});
  assert.deepEqual(busy(count("busy", 1.84, { instance: "a" })), {
    "db busy": "kom-pg a has 1.8 connections at work all the time",
  });
  // with no transaction counted yet
  assert.deepEqual(busy(), {});
});

test("a transaction that stays open", () => {
  const open = (nod, komino, on = "a") =>
    wrong(
      db(
        ofDb("pg_activity_max_tx_duration", nod, { datname: "nod" }),
        ofDb("pg_activity_max_tx_duration", 310, { datname: "komino", state: "active" }),
        ofDb("pg_activity_max_tx_duration", komino, { datname: "komino", instance: on }),
      ),
    );
  // the longest of each database
  assert.deepEqual(open(300, 660, "b"), { "db transactions": "a transaction in komino is open for 11 minutes" });
  assert.deepEqual(open(420, 0), {
    "db transactions": "a transaction in nod is open for 7 minutes; a transaction in komino is open for 5 minutes",
  });
});

test("connections of all databases together that wait for a lock", () => {
  const waiting = (nod, komino) =>
    wrong(
      db(
        ofDb("pg_wait_count", nod, { datname: "nod", event: "Lock" }),
        ofDb("pg_wait_count", komino, { datname: "komino", event: "Lock" }),
        ofDb("pg_wait_count", 40, { datname: "komino", event: "Client" }),
      ),
    );
  assert.deepEqual(waiting(1, 1), {});
  assert.deepEqual(waiting(1, 2), { "db locks": "3 connections of kom-pg a wait for a lock" });
});

test("a disk that fills up, with the log that is kept", () => {
  const size = [ofDb("pg_size_bytes", 1e9, { datname: "komino" }), ofDb("pg_size_bytes", 7.5e9, { datname: "wal" })];
  assert.deepEqual(wrong(db(...size)), { "db disk": "kom-pg a keeps 7.9 GB" });
});

test("a log that no longer reaches the backup", () => {
  const last = (done, failed) =>
    wrong(
      db(
        ofDb("pg_archiver_finish_time", NOW / 1000 - done),
        ofDb("pg_archiver_failed_time", NOW / 1000 - failed),
      ),
    );
  const fails = { "db archive": "kom-pg a fails to put its log in the backup" };
  assert.deepEqual(last(300, 20), fails);
  // a try that failed, and went well the next time
  assert.deepEqual(last(20, 80), {});
  // a quiet hour has nothing to put there
  assert.deepEqual(last(3700, 9000), {});
  assert.deepEqual(last(7260, 9000), { "db archive": "kom-pg a last put its log in the backup 121 minutes ago" });
  // no try ever went well
  const { value } = db(ofDb("pg_archiver_failed_time", NOW / 1000 - 20)).dbMetrics;
  const never = value.filter((s) => s.metric.__name__ !== "pg_archiver_finish_time");
  assert.deepEqual(wrong({ dbMetrics: { value: never } }), fails);
});

test("a backup that is old, that failed, or that there isn't", () => {
  const { backups } = well();
  assert.equal(wrong({}, NOW + 24 * 60 * MINUTE)["db backup"], "kom-pg's last good backup is 29.7 hours old");
  const failed = { value: backups.value.map((b, i) => (i ? b : { ...b, status: "failed" })) };
  assert.deepEqual(wrong({ backups: failed }), { "db backup": "kom-pg's last good backup is 29.7 hours old" });
  assert.deepEqual(wrong({ backups: { value: [] } }), { "db backup": "kom-pg has no good backup" });
});

test("machines of the sites that fail their checks", () => {
  const ill = machine("d", { checks: [{ name: "status", status: "critical" }, { name: "other", status: "passing" }] });
  assert.deepEqual(wrong({ app: { value: [ill] } }), { "app checks": "kom-mono d fails its checks: status" });
  // a stopped one has no checks to pass
  assert.deepEqual(wrong({ app: { value: [{ ...ill, state: "stopped" }] } }), {});
});

test("too little memory, and too long waits for it", () => {
  const ill = [
    metric("fly_instance_memory_mem_available", 100, { instance: "e" }),
    metric("fly_instance_memory_mem_total", 1000, { instance: "e" }),
  ];
  assert.deepEqual(wrong(metrics(...ill)), { "app memory": "kom-mono e has 10% of its memory free" });
  const waits = metric("fly_instance_memory_pressure_some", 87.6, { pressure_duration: "avg60" });
  assert.deepEqual(wrong(metrics(waits)), { "app memory": "kom-mono d spends 88% of its time waiting on memory" });
});

/** The problems with some of what the sites did changed. */
const traffic = (what, value, more) =>
  wrong({ traffic: { value: [...well().traffic.value.filter((s) => s.metric.what !== what), count(what, value, more)] } });

test("answers that are errors", () => {
  // each ten minutes of the outages of 2026-12-28 and 23 had 5 and 13, and no other time of that week over 1
  assert.deepEqual(traffic("errors", 4), {});
  assert.deepEqual(traffic("errors", 5), { "app errors": "kom-mono answered 5 requests with an error in ten minutes" });
  assert.deepEqual(traffic("errors", 13), { "app errors": "kom-mono answered 13 requests with an error in ten minutes" });
  // Fly has no count of what there never was
  const none = well().traffic.value.filter((s) => s.metric.what === "answers");
  assert.deepEqual(wrong({ traffic: { value: none } }), {});
});

test("answers that are slow", () => {
  assert.deepEqual(traffic("slow", 9), {});
  assert.deepEqual(traffic("slow", 11), {
    "app speed": "kom-mono took over a second for 11 of 416 requests in ten minutes",
  });
});

test("a machine that is kept from its cpu", () => {
  assert.deepEqual(traffic("held back", 120, { instance: "d" }), {});
  assert.deepEqual(traffic("held back", 312.4, { instance: "d" }), {
    "app cpu": "Fly kept kom-mono d from its cpu for 312 seconds of ten minutes",
  });
});

test("a release that failed, and machines with different versions", () => {
  assert.deepEqual(wrong({ releases: { value: [{ version: 289, status: "failed" }] } }), {
    "app release": "release v289 of kom-mono ended as failed",
  });
  assert.deepEqual(wrong({ releases: { value: [{ version: 289, status: "running" }] } }), {});
  const app = { value: [machine("d"), machine("e", { image_ref: { digest: "sha256:2" } })] };
  assert.deepEqual(wrong({ app }), { "app versions": "the machines of kom-mono run 2 different versions" });
});

test("what can't be read is unknown, and a problem of its own that needs no session", () => {
  const all = results({ ...well(), dbMetrics: { why: "Fly answered 500" } }, NOW);
  const of = (id) => all.find((r) => r.id === id);
  for (const id of [
    "db primary",
    "db replicas",
    "db connections",
    "db busy",
    "db transactions",
    "db locks",
    "db disk",
    "db archive",
  ]) {
    assert.equal(of(id).ok, null, id);
  }
  assert.equal(of("app memory").ok, true);
  assert.deepEqual(of("sight dbMetrics"), {
    id: "sight dbMetrics",
    ok: false,
    says: "the watcher can't read the metrics of kom-pg: Fly answered 500",
    rounds: 15,
    session: false,
  });
});

test("an answer of another form is unknown, not an error", (t) => {
  t.mock.method(console, "error", () => {});
  const undated = { value: [{ status: "completed" }] };
  const all = results({ ...well(), releases: { value: [] }, app: { value: {} }, backups: undated }, NOW);
  for (const id of ["app release", "app checks", "db backup"]) assert.equal(all.find((r) => r.id === id).ok, null, id);
});

// --- the outages of December 2026, a value a minute. They were on the machines of the database that the
// sites had then, and the limits of memory come from them. ---

function replay(name) {
  const { from, series } = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
  const state = fresh();
  const opened = {};
  for (let i = 0; i < series[0].values.length; i++) {
    const now = Date.parse(from) + i * MINUTE;
    const value = series
      .filter((s) => s.values[i] !== null)
      .map((s) => ({ metric: { ...s.metric, app: APP }, value: s.values[i] }));
    step(state, results({ ...well(), metrics: { value } }, now), now);
    for (const p of open(state)) opened[p.id] ??= { at: new Date(now).toISOString().slice(11, 16), says: p.says };
  }
  return { opened, state };
}

test("the outage of 2026-12-28 is noticed within minutes", () => {
  const { opened, state } = replay("outage-2026-12-28");
  // the backup began at 18:59, and the kernel first killed it at 19:09
  assert.equal(opened["app memory"].at, "19:05");
  assert.match(opened["app memory"].says, /^kom-mono 78414e5f91d9e8 has \d+% of its memory free/);
  // over by 20:30, with at most a few emails' worth of problems on the way
  assert.equal(state.problems["app memory"], undefined);
  assert.ok(state.past.filter((p) => p.id === "app memory").length <= 3);
});

test("so is that of 2026-12-23", () => {
  const { opened } = replay("outage-2026-12-23");
  assert.match(opened["app memory"].says, /^kom-mono 68352d4a752718 /);
});

test("a day whose backup fit is no problem of memory", () => {
  assert.equal(replay("fine-2026-12-26").opened["app memory"], undefined);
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
    "https://tidepools.earth/": 200,
  });
  assert.deepEqual(await from.databases(), { nod: false });
  assert.equal(asked.length, PAGES.length + 1);
  const gone = sources({ fetcher: async () => new Response("<html>", { status: 502 }), fly: {} });
  await assert.rejects(gone.databases(), /the page about the databases answered 502/);
});

test("what the sites did can't be read without the count of all answers", async () => {
  const from = (...some) => sources({ fly: { latest: async () => some.map((what) => count(what, 0)) } }).traffic();
  assert.equal((await from("answers", "slow")).length, 2);
  await assert.rejects(from("slow", "errors"), /the count of answers is missing/);
});

test("metrics of the cluster that lack who the primary is can't be read", async () => {
  const names = ["patroni_primary", "patroni_postgres_running", "pg_size_bytes"];
  const from = (...some) => sources({ fly: { latest: async () => some.map((name) => ofDb(name, 1)) } }).dbMetrics();
  assert.equal((await from(...names)).length, 3);
  await assert.rejects(from("patroni_postgres_running", "pg_size_bytes"), /patroni_primary is missing/);
  await assert.rejects(from("patroni_primary"), /patroni_postgres_running is missing/);
});
