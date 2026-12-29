// What a session gets to go by: it has no way into Fly itself (WATCH-5).

import { APP, DB, role } from "./checks.mjs";
import { scrub } from "./logs.mjs";

const HOUR = 60 * 60_000;
/** The most characters that starting a session takes is 65,536. */
export const MOST = 60_000;
const STEP = 600;

const at = (ms) => `${new Date(ms).toISOString().slice(0, 16)}Z`;

const SERIES = [
  ["share of memory free", `fly_instance_memory_mem_available{app=~"${DB}|${APP}"} / fly_instance_memory_mem_total{app=~"${DB}|${APP}"}`],
  ["percent of the time spent waiting on memory", `fly_instance_memory_pressure_some{app="${DB}",pressure_duration="avg60"}`],
  ["share of disk free", `fly_instance_filesystem_blocks_avail{app="${DB}",mount="/data"} / fly_instance_filesystem_blocks{app="${DB}",mount="/data"}`],
  ["load over 5 minutes", `fly_instance_load_average{app="${DB}",minutes="5"}`],
  ["open connections", `sum by (instance) (pg_stat_activity_count{app="${DB}"})`],
  ["bytes of log kept for a replica", `max by (instance) (pg_replication_slots_pg_wal_lsn_diff{app="${DB}"})`],
  ["replicas that follow", `count by (instance) (pg_stat_replication_pg_wal_lsn_diff{app="${DB}",state="streaming"})`],
  ["seconds since the log was last put in the backup", `pg_stat_archiver_last_archive_age{app="${DB}"}`],
  ["answers of 5xx in ten minutes", `sum(increase(fly_edge_http_responses_count{app="${APP}",status=~"5.."}[10m]))`],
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
  return `${metric.instance ?? "all"}: ${parts.join(" ")}`;
}

function machines(app, all) {
  return all.map((m) => {
    const events = (m.events ?? [])
      .slice(0, 5)
      .map((e) => `${e.type} ${e.status} by ${e.source} ${at(e.timestamp)}`);
    const checks = (m.checks ?? []).map((c) => {
      const says = c.status === "passing" ? "" : ` since ${c.updated_at}: ${scrub(c.output ?? "").slice(0, 600)}`;
      return `  check ${c.name}: ${c.status}${says}`;
    });
    const what = app === DB ? `, ${role(m).slice(0, 80)}` : "";
    const { cpus, cpu_kind: kind, memory_mb: mb } = m.config?.guest ?? {};
    return [
      `${m.id} ${m.region} ${m.state}${what}, host ${m.host_status}, ${kind} ${cpus} cpus ${mb} MB, version ${(m.image_ref?.tag ?? "").slice(-12)}`,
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

/** The last lines of dmesg, but for what every start prints in its first seconds. */
export function kernel(said) {
  const later = said.split("\n").filter((l) => Number(/^\[\s*(\d+\.\d+)\]/.exec(l)?.[1]) > 10);
  return later.length ? later.slice(-40) : ["nothing since it started"];
}

/** The end of `text`, which has the latest, in `most` characters. */
const ending = (text, most) =>
  text.length > most ? `(the first ${text.length - most} characters are left out)\n${text.slice(-most)}` : text;

/** The text that a session is started with. */
export async function evidence({ told, state, seen, fly, followers, now }) {
  const dmesg = async () => {
    const up = seen.db.value?.filter((m) => m.state === "started") ?? [];
    const parts = await Promise.all(
      up.map(async (m) => {
        const said = await settled(async () => kernel(await fly.dmesg(DB, m.id)));
        return `${m.id}:\n${scrub(said)}`;
      }),
    );
    return parts;
  };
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
    [`Machines of ${DB}`, 6000, known(seen, "db", (v) => machines(DB, v))],
    [`Machines of ${APP}`, 4000, known(seen, "app", (v) => machines(APP, v))],
    [`Releases of ${APP}, the last one first`, 1000, known(seen, "releases", (v) => v.map((r) => `v${r.version} ${r.status} ${r.createdAt}`))],
    [`Backups of ${DB}, by when they started`, 1500, known(seen, "backups", (v) => v.slice(-12).map((b) => `${b.backup_id} ${b.status}`))],
    ["Metrics of the last 6 hours, every 10 minutes, by machine", 14_000, metrics],
    [`The end of dmesg on ${DB}`, 8000, dmesg],
    ...followers.map((f) => [`Trouble in the log of ${f.app}, ${f.reach(now - 6 * HOUR)}`, 7000, () => f.text(now - 6 * HOUR)]),
  ];
  const parts = await Promise.all(
    sections.map(async ([title, most, get]) => `## ${title}\n${ending(await settled(get), most)}`),
  );
  return [`Gathered ${at(now)}. All times are in UTC.`, ...parts].join("\n\n").slice(0, MOST);
}
