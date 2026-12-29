// Fails when the watcher (spec/watch.md, WATCH-7) hasn't looked in the last ten minutes, for
// .github/workflows/watch-check.yml: it can't tell by itself that it stopped.
//
//   node bin/watch-check.mjs

import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const WATCHER = "https://kom-watch.fly.dev/";
const MOST_MINUTES = 10;

/** Whether the watcher still looks, after three tries, and what to say. */
export async function check({ fetcher = fetch, now = Date.now, pause = 20_000, url = WATCHER } = {}) {
  let why;
  for (let tries = 0; tries < 3; tries++) {
    if (tries) await sleep(pause);
    try {
      const res = await fetcher(url, { signal: AbortSignal.timeout(30_000) });
      const minutes = Math.round((now() - Date.parse((await res.json()).looked)) / 60_000);
      if (minutes <= MOST_MINUTES) return { ok: true, says: `the watcher last looked ${minutes} minutes ago` };
      why = Number.isNaN(minutes) ? "it doesn't say when it last looked" : `it last looked ${minutes} minutes ago`;
    } catch {
      why = "it doesn't answer";
    }
  }
  return { ok: false, says: `the watcher isn't watching: ${why}` };
}

/** The line to print. GitHub shows a marked one on the run's page. */
export const line = ({ ok, says }, github) => (ok || !github ? says : `::error::${says}`);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const found = await check({ url: process.env.WATCHER_URL || WATCHER });
  console.log(line(found, process.env.GITHUB_ACTIONS));
  process.exitCode = found.ok ? 0 : 1;
}
