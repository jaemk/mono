// What the watcher looks at each round, and when that is a problem (spec/watch.md, WATCH-2). The limits
// are from the week of kom-db's outages, December 2026; checks.test.mjs has the readings.

import { setTimeout as sleep } from "node:timers/promises";
import { judge as judgeBackups, listBackups } from "../bin/backup-check.mjs";

const MINUTE = 60_000;
const LONGEST = 15_000;
export const DB = "kom-db";
export const APP = "kom-mono";
const DATABASES = "https://kominick.com/status/databases";

/** One page of each host that has its own way in. */
export const PAGES = [
  "https://kominick.com/status",
  "https://needanod.com/",
  "https://detente.sh/status",
  "https://strata.kominick.com/",
];
/** The sites that keep something. */
export const SITES = ["komino", "nod", "paste", "spot", "threeway", "tidepool"];
export const DB_MACHINES = 3;

/** The least share of memory free. Healthy machines had 0.19 or more, the ailing ones 0.02 to 0.11. */
export const LEAST_MEMORY = 0.15;
/** The most percent of a minute spent waiting on memory. Healthy: up to 24, ailing: 40 to 100. */
export const MOST_PRESSURE = 40;
export const LEAST_DISK = 0.25;
/** The most log that the primary keeps for a replica, in bytes. Healthy: up to 8 MB, cut off: 5.6 GB. */
export const MOST_KEPT_LOG = 256 * 2 ** 20;
/** The most seconds since a piece of the log was last put in the backup. Healthy: up to 60. */
export const MOST_ARCHIVE_AGE = 15 * 60;

const BACKUPS_KEPT = 30 * MINUTE;
const BACKUPS_AGAIN = 5 * MINUTE;

export const METRICS = `{app=~"${DB}|${APP}",__name__=~"${[
  "fly_instance_memory_mem_available",
  "fly_instance_memory_mem_total",
  "fly_instance_memory_pressure_some",
  "fly_instance_filesystem_blocks",
  "fly_instance_filesystem_blocks_avail",
  "pg_up",
  "pg_stat_replication_pg_wal_lsn_diff",
  "pg_replication_slots_pg_wal_lsn_diff",
  "pg_stat_archiver_last_archive_age",
].join("|")}"}`;

const percent = (share) => `${Math.round(share * 100)}%`;
const list = (parts) => (parts.length ? parts.join("; ") : null);

// --- what is read ---

async function page(fetcher, url) {
  try {
    const res = await fetcher(url, { redirect: "manual", signal: AbortSignal.timeout(LONGEST) });
    await res.body?.cancel();
    return res.status;
  } catch (err) {
    return err.name === "TimeoutError" ? "nothing in time" : "nothing";
  }
}

async function databases(fetcher) {
  const res = await fetcher(DATABASES, { signal: AbortSignal.timeout(LONGEST) });
  // 503 when one doesn't answer, with the same body
  const { sites } = await res.json().catch(() => ({}));
  if (!sites) throw new Error(`the page about the databases answered ${res.status}`);
  return sites;
}

/** The sources, by name: each gives what its checks need, or throws when it can't be told. */
export function sources({ fetcher = fetch, fly, exec, now = Date.now }) {
  // Listing the backups starts a program on one of kom-db's machines, so not every round. It can
  // take minutes when they are in trouble, so the rounds go on meanwhile with what was listed before.
  let backups = { err: new Error("they aren't listed yet"), until: 0 };
  let listing = null;
  const listed = async () => {
    const first = backups.until === 0;
    if (now() >= backups.until && !listing) {
      listing = listBackups(fetcher, exec).then(
        (value) => (backups = { value, until: now() + BACKUPS_KEPT }),
        (err) => (backups = { err, until: now() + BACKUPS_AGAIN }),
      );
      listing.finally(() => (listing = null));
    }
    if (first) await Promise.race([listing, sleep(LONGEST * 2, null, { ref: false })]);
    if (backups.err) throw backups.err;
    return backups.value;
  };
  return {
    pages: async () =>
      Object.fromEntries(await Promise.all(PAGES.map(async (url) => [url, await page(fetcher, url)]))),
    databases: () => databases(fetcher),
    db: () => fly.machines(DB),
    app: () => fly.machines(APP),
    releases: () => fly.releases(APP),
    metrics: () => fly.latest(METRICS),
    backups: listed,
  };
}

/** Everything that the sources give now: by name, `{ value }` or `{ why }`. */
export async function look(from) {
  const read = async ([name, get]) => {
    try {
      return [name, { value: await get() }];
    } catch (err) {
      // what a parser says can quote what it read
      const why = err.name === "TimeoutError" ? "no answer in time" : err instanceof SyntaxError ? "not JSON" : err.message;
      return [name, { why }];
    }
  };
  return Object.fromEntries(await Promise.all(Object.entries(from).map(read)));
}

// --- what is a problem ---

/** The values of one metric, with the share it is of another when `of` is given. */
function values(metrics, app, name, of) {
  const named = (n) => metrics.filter(({ metric: m }) => m.app === app && m.__name__ === n);
  const key = ({ metric: m }) => `${m.instance} ${m.mount ?? ""}`;
  const whole = of && new Map(named(of).map((s) => [key(s), s.value]));
  return named(name)
    .map((s) => ({ ...s.metric, value: of ? s.value / whole.get(key(s)) : s.value }))
    .filter((s) => Number.isFinite(s.value));
}

const memory = (app) => (metrics) => {
  const free = values(metrics, app, "fly_instance_memory_mem_available", "fly_instance_memory_mem_total")
    .filter((s) => s.value < LEAST_MEMORY)
    .map((s) => `${app} ${s.instance} has ${percent(s.value)} of its memory free`);
  const waits = values(metrics, app, "fly_instance_memory_pressure_some")
    .filter((s) => s.pressure_duration === "avg60" && s.value > MOST_PRESSURE)
    .map((s) => `${app} ${s.instance} spends ${Math.round(s.value)}% of its time waiting on memory`);
  return list([...free, ...waits]);
};

const failing = (app) => (machines) =>
  list(
    machines
      .filter((m) => m.state === "started")
      .flatMap((m) => {
        const checks = (m.checks ?? []).filter((c) => c.status === "critical").map((c) => c.name);
        return checks.length ? [`${app} ${m.id} fails its checks: ${checks.join(", ")}`] : [];
      }),
  );

/** Which of a kom-db machine's roles its check says: primary, replica, or something worse. */
export const role = (machine) =>
  (machine.checks ?? []).find((c) => c.name === "role")?.output?.trim() ?? "unknown";

const CHECKS = [
  ...PAGES.map((url) => ({
    id: `page ${new URL(url).host}`,
    source: "pages",
    rounds: 3,
    judge: (pages) => (pages[url] === 200 ? null : `${url} answers ${pages[url]}`),
  })),
  {
    id: "databases",
    source: "databases",
    rounds: 3,
    judge: (sites) => {
      const bad = SITES.filter((name) => sites[name] !== true);
      return bad.length ? `no answer, or no writes, from the database of ${bad.join(", ")}` : null;
    },
  },
  {
    id: "db machines",
    source: "db",
    rounds: 5,
    judge: (machines) => {
      const up = machines.filter((m) => m.state === "started").length;
      const lost = machines.filter((m) => (m.host_status ?? "ok") !== "ok").map((m) => m.id);
      return list([
        ...(up < DB_MACHINES ? [`${DB} has ${up} of ${DB_MACHINES} machines running`] : []),
        ...(lost.length ? [`Fly can't reach the host of ${DB} ${lost.join(", ")}`] : []),
      ]);
    },
  },
  { id: "db checks", source: "db", rounds: 5, judge: failing(DB) },
  {
    id: "db primary",
    source: "db",
    rounds: 5,
    judge: (machines) => {
      const up = machines.filter((m) => m.state === "started");
      const odd = up.filter((m) => !["primary", "replica"].includes(role(m)));
      const primaries = up.filter((m) => role(m) === "primary").length;
      return list([
        ...(primaries === 1 ? [] : [`${DB} has ${primaries} primaries`]),
        // what a check says there can be anything
        ...(odd.length ? [`${DB} ${odd.map((m) => m.id).join(", ")} is neither primary nor replica`] : []),
      ]);
    },
  },
  { id: "db memory", source: "metrics", rounds: 5, judge: memory(DB) },
  {
    id: "db disk",
    source: "metrics",
    rounds: 5,
    judge: (metrics) =>
      list(
        values(metrics, DB, "fly_instance_filesystem_blocks_avail", "fly_instance_filesystem_blocks")
          .filter((s) => s.mount === "/data" && s.value < LEAST_DISK)
          .map((s) => `${DB} ${s.instance} has ${percent(s.value)} of its disk free`),
      ),
  },
  {
    id: "db replicas",
    source: "metrics",
    // a machine's last values stay for five minutes after it is gone
    rounds: 10,
    judge: (metrics) => {
      const up = values(metrics, DB, "pg_up").filter((s) => s.value !== 1);
      const following = new Set(
        values(metrics, DB, "pg_stat_replication_pg_wal_lsn_diff")
          .filter((s) => s.state === "streaming")
          .map((s) => s.application_name),
      ).size;
      const kept = values(metrics, DB, "pg_replication_slots_pg_wal_lsn_diff").filter(
        (s) => s.value > MOST_KEPT_LOG,
      );
      return list([
        ...up.map((s) => `postgres doesn't answer on ${DB} ${s.instance}`),
        ...(following < DB_MACHINES - 1 ? [`${following} of ${DB_MACHINES - 1} replicas follow ${DB}'s primary`] : []),
        ...kept.map((s) => `${DB} ${s.instance} keeps ${(s.value / 2 ** 30).toFixed(1)} GB of log for a replica`),
      ]);
    },
  },
  {
    id: "db archive",
    source: "metrics",
    rounds: 5,
    judge: (metrics) =>
      list(
        values(metrics, DB, "pg_stat_archiver_last_archive_age")
          .filter((s) => s.value > MOST_ARCHIVE_AGE)
          .map((s) => `${DB} ${s.instance} last put its log in the backup ${Math.round(s.value / 60)} minutes ago`),
      ),
  },
  {
    id: "db backup",
    source: "backups",
    rounds: 3,
    judge: (backups, now) => {
      const { ok, says } = judgeBackups(backups, now);
      return ok ? null : says;
    },
  },
  { id: "app checks", source: "app", rounds: 5, judge: failing(APP) },
  { id: "app memory", source: "metrics", rounds: 5, judge: memory(APP) },
  {
    id: "app release",
    source: "releases",
    rounds: 2,
    judge: ([last]) =>
      /fail|interrupt|error|cancel/i.test(last.status) ? `release v${last.version} of ${APP} ended as ${last.status}` : null,
  },
  {
    id: "app versions",
    source: "app",
    // longer than a deployment takes
    rounds: 30,
    judge: (machines) => {
      const versions = new Set(machines.map((m) => m.image_ref?.digest)).size;
      return versions > 1 ? `the machines of ${APP} run ${versions} different versions` : null;
    },
  },
];

/** What each source is, for the problem of not being able to read it. */
const NAMES = {
  pages: "the pages",
  databases: "whether the databases answer",
  db: `the machines of ${DB}`,
  app: `the machines of ${APP}`,
  releases: `the releases of ${APP}`,
  metrics: "Fly's metrics",
  backups: `the backups of ${DB}`,
};

/** What `seen` ([`look`]) says about each check, for incidents.mjs. */
export function results(seen, now) {
  const judged = CHECKS.map(({ id, source, rounds, judge }) => {
    const { why, value } = seen[source];
    if (why !== undefined) return { id, ok: null, rounds };
    try {
      const says = judge(value, now);
      return { id, ok: says === null, says, rounds };
    } catch (err) {
      // Fly answered with something of another form
      console.error(`can't judge ${id}:`, err);
      return { id, ok: null, rounds };
    }
  });
  const sight = Object.entries(seen).map(([source, { why }]) => ({
    id: `sight ${source}`,
    ok: why === undefined,
    says: `the watcher can't read ${NAMES[source]}: ${why}`,
    rounds: 15,
    // there would be nothing to go by
    session: false,
  }));
  return [...judged, ...sight];
}
