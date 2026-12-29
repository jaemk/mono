// Fails when kom-db has no good backup from the last 26 hours (spec/database.md), or when the watcher
// is gone, for .github/workflows/backup-check.yml. bin/backup-check-setup.sh makes the token.
//
//   KOM_DB_BACKUP_TOKEN="FlyV1 ..." node bin/backup-check.mjs [HOURS]

import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const MACHINES = "https://api.machines.dev/v1/apps/kom-db/machines";
// the one command that the token may run, word for word
export const LIST = ["flexctl", "backup", "list", "--json"];
// backups are 24 hours apart, and one that fails is tried again for a while
export const MOST_HOURS = 26;
const HOUR = 60 * 60 * 1000;
const WATCHER = "https://kom-watch.fly.dev/";
const MOST_MINUTES = 10;

/** When a backup started, from its id: `20261229T012949`, in UTC. */
export function startedAt(id) {
  const parts = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)$/.exec(id);
  if (!parts) throw new Error("a backup's id is not a time");
  const [, year, month, day, hour, minute, second] = parts;
  return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
}

/** Whether one of `backups` is good and at most `most` hours old at `now`, and what to say. */
export function judge(backups, now, most = MOST_HOURS) {
  const times = (status) =>
    backups.filter((b) => b.status === status).map((b) => startedAt(b.backup_id));
  const good = times("DONE");
  if (good.length === 0) return { ok: false, says: "kom-db has no good backup" };
  const last = Math.max(...good);
  const failed = times("FAILED").filter((at) => at > last).length;
  const hours = (now - last) / HOUR;
  const at = new Date(last).toISOString().replace("T", " ").slice(0, 16);
  return {
    ok: hours <= most,
    says: `kom-db's last good backup is ${hours.toFixed(1)} hours old (${at} UTC), with ${failed} failed since`,
  };
}

async function ask(fetcher, token, url, body) {
  const res = await fetcher(url, {
    method: body ? "POST" : "GET",
    headers: { authorization: token, "content-type": "application/json" },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  // the log is public, so nothing of the answer goes in it
  if (!res.ok) throw new Error(`Fly answered ${res.status}`);
  return res.json();
}

/** The backups in the bucket, as listed by the first machine that can. */
export async function listBackups(fetcher, token) {
  const machines = await ask(fetcher, token, MACHINES);
  let why = new Error("no machine of kom-db is running");
  for (const { id } of machines.filter((m) => m.state === "started")) {
    try {
      const ran = await ask(fetcher, token, `${MACHINES}/${id}/exec`, { command: LIST, timeout: 60 });
      if (ran.exit_code) throw new Error(`listing the backups ended with ${ran.exit_code}`);
      const { backups_list: backups } = JSON.parse(ran.stdout);
      if (!Array.isArray(backups)) throw new Error("the list of backups has another form");
      return backups;
    } catch (err) {
      // what a parser says can quote what it read
      why = err instanceof SyntaxError ? new Error("the list of backups is not JSON") : err;
    }
  }
  throw why;
}

/** [`judge`] of what Fly lists now. Not being able to tell is a failure too, after three tries. */
export async function check({ fetcher = fetch, token, now = Date.now, most, pause = 20_000 }) {
  if (!token) return { ok: false, says: "KOM_DB_BACKUP_TOKEN is not set" };
  let why;
  for (let tries = 0; tries < 3; tries++) {
    if (tries) await sleep(pause);
    try {
      return judge(await listBackups(fetcher, token), now(), most);
    } catch (err) {
      why = err.message;
    }
  }
  return { ok: false, says: `can't tell whether kom-db is backed up: ${why}` };
}

/** Whether the watcher still looks (spec/watch.md, WATCH-7), as it can't tell that it stopped. */
export async function checkWatcher({ fetcher = fetch, now = Date.now, pause = 20_000 } = {}) {
  let why;
  for (let tries = 0; tries < 3; tries++) {
    if (tries) await sleep(pause);
    try {
      const res = await fetcher(WATCHER, { signal: AbortSignal.timeout(30_000) });
      const minutes = Math.round((now() - Date.parse((await res.json()).looked)) / 60_000);
      if (minutes <= MOST_MINUTES) return { ok: true, says: `the watcher last looked ${minutes} minutes ago` };
      why = Number.isNaN(minutes) ? "it doesn't say when it last looked" : `it last looked ${minutes} minutes ago`;
    } catch {
      why = "it doesn't answer";
    }
  }
  return { ok: false, says: `the watcher isn't watching: ${why}` };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const most = process.argv[2] ? Number(process.argv[2]) : MOST_HOURS;
  if (Number.isNaN(most)) throw new Error("HOURS is not a number");
  const token = process.env.KOM_DB_BACKUP_TOKEN;
  const found = [await check({ token, most })];
  // without the secret this is not the workflow, or it isn't set up
  if (token) found.push(await checkWatcher());
  for (const { ok, says } of found) console.log(ok || !process.env.GITHUB_ACTIONS ? says : `::error::${says}`);
  process.exitCode = found.every(({ ok }) => ok) ? 0 : 1;
}
