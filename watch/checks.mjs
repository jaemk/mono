// What the watcher looks at each round, and when that is a problem (spec/watch.md, WATCH-2). The limits
// of memory are from the outages of December 2026; checks.test.mjs has the readings.

const HOUR = 60 * 60_000;
const LONGEST = 15_000;
/** The postgres cluster that Fly manages, and what its metrics call it. */
export const CLUSTER = "kyzl60x3ekl0pj9g";
export const DB = "kom-pg";
export const DB_APP = "fly-mpg-rdwappz52iqgljej";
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
/** A primary and a replica. */
export const DB_MACHINES = 2;

/** The least share of memory free. Healthy machines had 0.19 or more, the ailing ones 0.02 to 0.11. */
export const LEAST_MEMORY = 0.15;
/** The most percent of a minute spent waiting on memory. Healthy: up to 24, ailing: 40 to 100. */
export const MOST_PRESSURE = 40;
/** The most bytes that the cluster keeps on a machine, of the 10 GB that it began with. */
export const MOST_STORED = 7.5 * 2 ** 30;
/** The most bytes that a replica is behind. */
export const MOST_BEHIND = 256 * 2 ** 20;
/** The most connections, as a share of those that postgres takes. */
export const MOST_CONNECTIONS = 0.8;
/**
 * The most seconds since a piece of the log was last put in the backup. Nothing is while nothing is written,
 * and tidepool writes once an hour.
 */
export const MOST_ARCHIVE_AGE = 2 * 60 * 60;
/** The most hours since the last good backup began. */
export const MOST_BACKUP_AGE = 26;

const named = (app, ...names) => `{app="${app}",__name__=~"${names.join("|")}"}`;
export const METRICS = named(
  APP,
  "fly_instance_memory_mem_available",
  "fly_instance_memory_mem_total",
  "fly_instance_memory_pressure_some",
);
export const DB_METRICS = named(
  DB_APP,
  "patroni_postgres_running",
  "patroni_primary",
  "pg_archiver_failed_time",
  "pg_archiver_finish_time",
  "pg_db_numbackends",
  "pg_downstream_count",
  "pg_repl_replay_diff",
  "pg_setting_max_connections",
  "pg_size_bytes",
);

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
export function sources({ fetcher = fetch, fly }) {
  return {
    pages: async () =>
      Object.fromEntries(await Promise.all(PAGES.map(async (url) => [url, await page(fetcher, url)]))),
    databases: () => databases(fetcher),
    db: () => fly.cluster(CLUSTER),
    app: () => fly.machines(APP),
    releases: () => fly.releases(APP),
    metrics: () => fly.latest(METRICS),
    dbMetrics: async () => {
      const found = await fly.latest(DB_METRICS);
      // without these a check would find no primary where there is one
      for (const name of ["patroni_primary", "patroni_postgres_running"]) {
        if (!found.some((s) => s.metric.__name__ === name)) throw new Error(`${name} is missing`);
      }
      return found;
    },
    backups: () => fly.backups(CLUSTER),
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

/** The values of one metric, each with its labels. */
const values = (metrics, name) =>
  metrics
    .filter((s) => s.metric.__name__ === name && Number.isFinite(s.value))
    .map((s) => ({ ...s.metric, value: s.value }));

const memory = (metrics) => {
  const total = new Map(values(metrics, "fly_instance_memory_mem_total").map((s) => [s.instance, s.value]));
  const free = values(metrics, "fly_instance_memory_mem_available")
    .map((s) => ({ ...s, share: s.value / total.get(s.instance) }))
    .filter((s) => s.share < LEAST_MEMORY)
    .map((s) => `${APP} ${s.instance} has ${percent(s.share)} of its memory free`);
  const waits = values(metrics, "fly_instance_memory_pressure_some")
    .filter((s) => s.pressure_duration === "avg60" && s.value > MOST_PRESSURE)
    .map((s) => `${APP} ${s.instance} spends ${Math.round(s.value)}% of its time waiting on memory`);
  return list([...free, ...waits]);
};

const failing = (machines) =>
  list(
    machines
      .filter((m) => m.state === "started")
      .flatMap((m) => {
        const failed = (m.checks ?? []).filter((c) => c.status === "critical").map((c) => c.name);
        return failed.length ? [`${APP} ${m.id} fails its checks: ${failed.join(", ")}`] : [];
      }),
  );

/** The sum of one of the cluster's metrics on each of its machines. */
function byMachine(metrics, name, which = () => true) {
  const sums = new Map();
  for (const s of values(metrics, name).filter(which)) sums.set(s.instance, (sums.get(s.instance) ?? 0) + s.value);
  return sums;
}

/** The machines that say they are the primary. */
const primaries = (metrics) =>
  values(metrics, "patroni_primary")
    .filter((s) => s.value === 1)
    .map((s) => s.instance);

const gigabytes = (bytes) => `${(bytes / 2 ** 30).toFixed(1)} GB`;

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
    id: "db cluster",
    source: "db",
    rounds: 5,
    judge: ({ status }) => (status === "ready" ? null : `Fly says that ${DB} is ${status}`),
  },
  {
    id: "db primary",
    source: "dbMetrics",
    // a machine's last values stay for five minutes after it is gone
    rounds: 10,
    judge: (metrics) => {
      const count = primaries(metrics).length;
      return count === 1 ? null : `${DB} has ${count} primaries`;
    },
  },
  {
    id: "db replicas",
    source: "dbMetrics",
    rounds: 10,
    judge: (metrics) => {
      const running = values(metrics, "patroni_postgres_running").filter((s) => s.value === 1).length;
      const following = [...byMachine(metrics, "pg_downstream_count", (s) => s.state === "streaming").values()];
      const most = Math.max(0, ...following);
      return list([
        ...(running < DB_MACHINES ? [`postgres runs on ${running} of ${DB_MACHINES} machines of ${DB}`] : []),
        ...(most < DB_MACHINES - 1 ? [`${most} of ${DB_MACHINES - 1} replicas follow ${DB}'s primary`] : []),
        ...values(metrics, "pg_repl_replay_diff")
          .filter((s) => s.value > MOST_BEHIND)
          .map((s) => `${DB}'s replica ${s.appname} is ${gigabytes(s.value)} behind`),
      ]);
    },
  },
  {
    id: "db connections",
    source: "dbMetrics",
    rounds: 5,
    judge: (metrics) => {
      const most = new Map(values(metrics, "pg_setting_max_connections").map((s) => [s.instance, s.value]));
      return list(
        [...byMachine(metrics, "pg_db_numbackends")]
          .filter(([id, count]) => count > most.get(id) * MOST_CONNECTIONS)
          .map(([id, count]) => `${DB} ${id} has ${count} of its ${most.get(id)} connections open`),
      );
    },
  },
  {
    id: "db disk",
    source: "dbMetrics",
    rounds: 5,
    judge: (metrics) =>
      list(
        [...byMachine(metrics, "pg_size_bytes")]
          .filter(([, size]) => size > MOST_STORED)
          .map(([id, size]) => `${DB} ${id} keeps ${gigabytes(size)}`),
      ),
  },
  {
    id: "db archive",
    source: "dbMetrics",
    rounds: 5,
    judge: (metrics, now) => {
      const last = (name) => new Map(values(metrics, name).map((s) => [s.instance, s.value]));
      const done = last("pg_archiver_finish_time");
      const failed = last("pg_archiver_failed_time");
      // a replica still has the times from when it was the primary
      return list(
        primaries(metrics).flatMap((id) => {
          // a try that failed is made again within a minute
          if (failed.get(id) > (done.get(id) ?? 0)) return [`${DB} ${id} fails to put its log in the backup`];
          const age = now / 1000 - done.get(id);
          return age > MOST_ARCHIVE_AGE
            ? [`${DB} ${id} last put its log in the backup ${Math.round(age / 60)} minutes ago`]
            : [];
        }),
      );
    },
  },
  {
    id: "db backup",
    source: "backups",
    rounds: 3,
    judge: (backups, now) => {
      const good = backups.filter((b) => b.status === "completed").map((b) => Date.parse(b.started_at));
      if (good.length === 0) return `${DB} has no good backup`;
      const hours = (now - Math.max(...good)) / HOUR;
      if (Number.isNaN(hours)) throw new Error("a backup doesn't say when it began");
      return hours > MOST_BACKUP_AGE ? `${DB}'s last good backup is ${hours.toFixed(1)} hours old` : null;
    },
  },
  { id: "app checks", source: "app", rounds: 5, judge: failing },
  { id: "app memory", source: "metrics", rounds: 5, judge: memory },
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
  db: `the state of ${DB}`,
  app: `the machines of ${APP}`,
  releases: `the releases of ${APP}`,
  metrics: `the metrics of ${APP}`,
  dbMetrics: `the metrics of ${DB}`,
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
