// What a session gets to go by: it has no way into Fly itself (WATCH-5).

import { APP, DB, DB_APP } from "./checks.mjs";
import { scrub } from "./logs.mjs";

const HOUR = 60 * 60_000;
/** The most characters that starting a session takes is 65,536. */
export const MOST = 60_000;
const STEP = 600;

const at = (ms) => `${new Date(ms).toISOString().slice(0, 16)}Z`;

const ofDb = (name, more = "") => `${name}{app="${DB_APP}"${more}}`;
const took = (part, more = "") =>
  `sum by (region) (increase(fly_app_http_response_time_seconds_${part}{app="${APP}"${more}}[10m]))`;
const SERIES = [
  [`share of memory free on ${APP}`, `fly_instance_memory_mem_available{app="${APP}"} / fly_instance_memory_mem_total{app="${APP}"}`],
  [`percent of the time spent waiting on memory on ${APP}`, `fly_instance_memory_pressure_some{app="${APP}",pressure_duration="avg60"}`],
  [`which machine of ${DB} is the primary`, ofDb("patroni_primary")],
  ["whether postgres runs", ofDb("patroni_postgres_running")],
  ["replicas that follow", ofDb("pg_downstream_count", ',state="streaming"')],
  ["bytes that the replica is behind", `max by (instance) (${ofDb("pg_repl_replay_diff")})`],
  ["open connections, by who has them", `sum by (instance, datname) (${ofDb("pg_db_numbackends")}) > 0`],
  ["connections at work, as an average of ten minutes", `sum by (instance) (rate(${ofDb("pg_db_active_time")}[10m]))`],
  ["connections that wait for a lock", `sum by (instance, datname) (${ofDb("pg_wait_count", ',event="Lock"')})`],
  ["seconds that the oldest transaction is open", `max by (instance) (${ofDb("pg_activity_max_tx_duration")})`],
  ["transactions a second", `sum by (instance) (rate(${ofDb("pg_db_xact_total")}[10m]))`],
  ["deadlocks in ten minutes", `sum by (instance) (increase(${ofDb("pg_db_deadlocks")}[10m]))`],
  ["bytes kept", `sum by (instance) (${ofDb("pg_size_bytes")})`],
  ["seconds since the log was last put in the backup", `time() - ${ofDb("pg_archiver_finish_time")}`],
  ["failed tries to put the log in the backup, all together", ofDb("pg_archiver_failed_count")],
  ["when postgres started, in seconds since 1970", ofDb("pg_boot_time")],
  ["answers of 5xx in ten minutes, by status", `sum by (status) (increase(fly_edge_http_responses_count{app="${APP}",status=~"5.."}[10m])) > 0`],
  ["answers that took over a second in ten minutes, by region", `${took("count")} - ${took("bucket", ',le="1"')}`],
  ["seconds of ten minutes that Fly kept a machine from its cpu", `increase(fly_instance_cpu_throttle{app="${APP}"}[10m]) / 100`],
  ["all answers in ten minutes", `sum(increase(fly_edge_http_responses_count{app="${APP}"}[10m]))`],
];

const short = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(2));

/** One series on a line. Values that repeat are given once, with the time they begin. */
export function line({ metric, values }) {
  const parts = [];
  let last;
  for (const [ms, value] of values) {
    const now = short(value);
    if (now !== last) parts.push(`${new Date(ms).toISOString().slice(11, 16)}=${now}`);
    last = now;
  }
  const end = values.at(-1);
  if (end) parts.push(`(until ${new Date(end[0]).toISOString().slice(11, 16)})`);
  const who = [metric.instance ?? metric.region, metric.datname, metric.status].filter(Boolean).join(" ");
  return `${who || "all"}: ${parts.join(" ")}`;
}

function machines(all) {
  return all.map((m) => {
    const events = (m.events ?? [])
      .slice(0, 5)
      .map((e) => `${e.type} ${e.status} by ${e.source} ${at(e.timestamp)}`);
    const checks = (m.checks ?? []).map((c) => {
      const says = c.status === "passing" ? "" : ` since ${c.updated_at}: ${scrub(c.output ?? "").slice(0, 600)}`;
      return `  check ${c.name}: ${c.status}${says}`;
    });
    const { cpus, cpu_kind: kind, memory_mb: mb } = m.config?.guest ?? {};
    return [
      `${m.id} ${m.region} ${m.state}, host ${m.host_status}, ${kind} ${cpus} cpus ${mb} MB, version ${(m.image_ref?.tag ?? "").slice(-12)}`,
      ...checks,
      `  events: ${events.join("; ")}`,
    ].join("\n");
  });
}

const settled = async (get) => {
  try {
    const lines = await get();
    return lines.length ? lines.join("\n") : "nothing";
  } catch (err) {
    return `could not be read: ${err instanceof SyntaxError ? "not JSON" : err.message}`;
  }
};

const known = (seen, source, lines) => () => {
  if (seen[source].why !== undefined) throw new Error(seen[source].why);
  return lines(seen[source].value);
};

/** What Fly says about the cluster, without its addresses and who owns it. */
const cluster = (c) => [
  `${c.status}, plan ${c.plan}, ${c.region}, ${c.replicas} replicas, ${c.cpu_kind} ${c.cpus} cpus ${c.memory_mb} MB, ${c.disk_size_gb} GB disk, postgres ${c.pg_major_version}`,
];

/** The end of `text`, which has the latest, in `most` characters. */
const ending = (text, most) =>
  text.length > most ? `(the first ${text.length - most} characters are left out)\n${text.slice(-most)}` : text;

/** The text that a session is started with. */
export async function evidence({ told, state, seen, fly, followers, now }) {
  const metrics = async () => {
    const parts = SERIES.map(async ([name, query]) => {
      const lines = async () => (await fly.range(query, now - 6 * HOUR, now, STEP)).map(line);
      return `${name}\n${await settled(lines)}`;
    });
    return Promise.all(parts);
  };
  const sections = [
    ["Problems", 4000, () => told.still.map((p) => `- ${p.says} (since ${at(p.since)})`)],
    ["Over again in the last 7 days", 3000, () => state.past.map((p) => `- ${p.says} (${at(p.since)} to ${at(p.until)})`)],
    ["What can't be read now", 2000, () => Object.entries(seen).flatMap(([name, { why }]) => (why === undefined ? [] : [`${name}: ${why}`]))],
    ["Pages, and what they answer", 1500, known(seen, "pages", (v) => Object.entries(v).map(([url, said]) => `${url} ${said}`))],
    ["Whether each site's database answers and takes writes", 1000, known(seen, "databases", (v) => Object.entries(v).map(([name, ok]) => `${name} ${ok}`))],
    [`The database cluster ${DB}`, 1000, known(seen, "db", cluster)],
    [`Machines of ${APP}`, 4000, known(seen, "app", machines)],
    [`Releases of ${APP}, the last one first`, 1000, known(seen, "releases", (v) => v.map((r) => `v${r.version} ${r.status} ${r.createdAt}`))],
    [`Backups of ${DB}, by when they started`, 1500, known(seen, "backups", (v) =>
      v
        .map((b) => `${b.started_at} ${b.type} ${b.status}`)
        .sort()
        .slice(-12),
    )],
    ["Metrics of the last 6 hours, every 10 minutes, by machine", 20_000, metrics],
    ...followers.flatMap((f) => {
      const since = now - 6 * HOUR;
      const log = `in the log of ${f.app}, ${f.reach(since)}`;
      return [
        [`Requests that took over a second, by kind, ${log}`, 4000, () => f.requests.text(since)],
        [`What was slow behind them, ${log}`, 4000, () => f.causes.text(since)],
        [`Trouble ${log}`, 7000, () => f.trouble.text(since)],
      ];
    }),
  ];
  const parts = await Promise.all(
    sections.map(async ([title, most, get]) => `## ${title}\n${ending(await settled(get), most)}`),
  );
  return [`Gathered ${at(now)}. All times are in UTC.`, ...parts].join("\n\n").slice(0, MOST);
}
